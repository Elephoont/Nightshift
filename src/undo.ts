// Undo for files that runs change directly, without a copy of the folder in between.
//
// Before a run's first change to a file, the file as it was is kept in Nightshift's data folder, where no
// routine can get at it. This covers Claude's own tools for writing and editing. What a command does to
// other files isn't known beforehand, so that can't be undone here.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type Paths, readFile, writeFile } from "./config.ts";
import { lineDiff } from "./diff.ts";
import { realPath } from "./policy.ts";
import { stamp } from "./store/routines.ts";
import { ValidationError } from "./store/validate.ts";
import type { FileChange } from "./types.ts";

const MAX_FILE = 50_000_000;
const MAX_RUN = 500_000_000;
const MAX_DIFF_FILE = 1_000_000;
const MAX_DIFF = 60_000;
/** Differences are read as a whole each time a run's page loads. */
const MAX_DIFFS = 2_000_000;
const KEEP_DAYS = 30;

interface Kept {
  /** Its full path, with links followed. */
  path: string;
  /** The name of the old version in the run's folder. Null if there was no such file. */
  copy: string | null;
  size: number;
  /** It was too big to keep, or keeping it failed, so it can only be shown. */
  lost: boolean;
  /** Someone else changed it while the run waited to carry on, so what's in it isn't only the run's. */
  mixed?: boolean;
  /** The highest folder that wasn't there yet either. */
  folder: string | null;
  // From here on: known once the run is over.
  kind: FileChange["kind"];
  diff: string | null;
  /** What the run left, as a hash. Null if it's gone, "?" if you may have changed it since. */
  after: string | null;
  /** Size and time that go with "after", so an unchanged file needn't be read again. */
  seen: string | null;
  undone: boolean;
}

interface Index {
  /** The run is over and what it left is known. */
  settled: boolean;
  /** The run waits to carry on, and "after" holds what it had left when that began. */
  paused?: boolean;
  files: Kept[];
}

export interface Edit {
  path: string;
  kind: FileChange["kind"];
  diff: string | null;
  /** "changed": it isn't what the run left any more. "lost": the old version wasn't kept. */
  state: "ready" | "changed" | "lost" | "undone";
}

const fold = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
const hashOf = (content: Buffer) => createHash("sha256").update(content).digest("hex");

function read(file: string): Buffer | null {
  try {
    return fs.readFileSync(file);
  } catch (e) {
    if (["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code!)) return null;
    throw e;
  }
}

function sizeAndTime(file: string): string | null {
  const s = fs.statSync(file, { throwIfNoEntry: false });
  return s ? `${s.size} ${s.mtimeMs}` : null;
}

const asText = (b: Buffer | null) => (b === null ? "" : b.length > MAX_DIFF_FILE || b.subarray(0, 8_000).includes(0) ? null : b.toString("utf8"));

/** Whether the file is still what the run left. */
function asLeft(f: Kept): boolean {
  if (f.after === "?") return false;
  try {
    if (f.seen !== null && sizeAndTime(f.path) === f.seen) return true;
    const now = read(f.path);
    return (now && hashOf(now)) === f.after;
  } catch {
    return false; // it can't be read, so don't claim that it's the same
  }
}

export class Undo {
  readonly #root: string;
  readonly #trash: string;
  /** By run: files that couldn't be written to its index, such as on a full disk. The next time that works includes them. */
  readonly #unsaved = new Map<string, Kept[]>();

  constructor(paths: Paths) {
    this.#root = paths.undo;
    this.#trash = paths.trash;
  }

  #at = (runId: string, ...names: string[]) => path.join(this.#root, runId, ...names);

  #load(runId: string): Index | null {
    const text = readFile(this.#at(runId, "index.json"));
    const index: Index | null = text ? JSON.parse(text) : null;
    const unsaved = this.#unsaved.get(runId);
    if (!unsaved) return index;
    return { ...(index ?? { settled: false }), files: [...(index?.files ?? []), ...unsaved] };
  }

  #save(runId: string, index: Index): void {
    writeFile(this.#at(runId, "index.json"), JSON.stringify(index));
    this.#unsaved.delete(runId); // #load had added them
  }

  /**
   * Keeps a file as it is now, unless this run has changed it before. Call it right before the change. If it
   * throws, the file is remembered as one that can't be undone: a later version isn't the one from before the run.
   */
  keep(runId: string, target: string): void {
    const file = realPath(target);
    const index = this.#load(runId) ?? { settled: false, files: [] };
    if (index.files.some((f) => fold(f.path) === fold(file))) return;
    const kept: Kept = { path: file, copy: null, size: 0, lost: false, folder: null, kind: "changed", diff: null, after: null, seen: null, undone: false };
    let failed: unknown = null;
    try {
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (stat && !stat.isFile()) return; // the change can't work either
      if (stat) {
        kept.size = stat.size;
        kept.lost = stat.size > MAX_FILE || index.files.reduce((sum, f) => sum + (f.lost ? 0 : f.size), stat.size) > MAX_RUN;
        if (!kept.lost) {
          const copy = String(index.files.length);
          fs.mkdirSync(this.#at(runId), { recursive: true });
          fs.writeFileSync(this.#at(runId, copy), fs.readFileSync(file));
          kept.copy = copy;
        }
      } else {
        kept.kind = "added";
        for (let dir = path.dirname(file); !fs.existsSync(dir) && dir !== path.dirname(dir); dir = path.dirname(dir)) kept.folder = dir;
      }
    } catch (e) {
      failed = e;
      kept.lost = true;
    }
    index.files.push(kept);
    try {
      this.#save(runId, index);
    } catch (e) {
      failed ??= e;
      kept.lost = true;
      kept.copy = null;
      this.#unsaved.set(runId, [...(this.#unsaved.get(runId) ?? []), kept]);
    }
    if (failed) throw failed;
  }

  /** Records what a run has left so far, when it's cut off and waits to carry on. That can take hours. */
  pause(runId: string): void {
    const index = this.#load(runId);
    if (!index || index.settled) return;
    for (const f of index.files) {
      try {
        f.seen = sizeAndTime(f.path);
        const now = read(f.path);
        f.after = now && hashOf(now);
      } catch {
        [f.after, f.seen] = ["?", null];
      }
    }
    index.paused = true;
    this.#save(runId, index);
  }

  /** Call it before the run carries on. Marks what someone else changed meanwhile, so an undo asks about it first. */
  resume(runId: string): void {
    const index = this.#load(runId);
    if (!index || index.settled) return;
    // If it wasn't recorded, nobody knows.
    for (const f of index.files) if (!index.paused || !asLeft(f)) f.mixed = true;
    index.paused = false;
    this.#save(runId, index);
  }

  /**
   * Looks at what a run left, once it's over. If that's only known later, such as after a crash, "sure" is
   * false: you may have changed the same files meanwhile, so undoing asks you first. For a run that ends while
   * it waits to carry on, what it left was recorded when the wait began.
   */
  settle(runId: string, sure = true): void {
    const index = this.#load(runId);
    if (!index || index.settled) return;
    let shown = 0;
    index.files = index.files.filter((f) => {
      try {
        const seen = sizeAndTime(f.path);
        const now = read(f.path);
        const old = f.copy === null ? null : fs.readFileSync(this.#at(runId, f.copy));
        if (!f.lost && (old === null ? now === null : now?.equals(old))) return false; // refused, failed or put back
        f.kind = now === null ? "deleted" : old || f.lost ? "changed" : "added";
        if (f.mixed || (!index.paused && !sure)) [f.after, f.seen] = ["?", null];
        else if (!index.paused) [f.after, f.seen] = [now && hashOf(now), seen];
        const [before, after] = [asText(old), asText(now)];
        const diff = f.lost || before === null || after === null ? null : lineDiff(before, after);
        f.diff = diff !== null && diff.length > MAX_DIFF ? `${diff.slice(0, MAX_DIFF)}\n[cut short]` : diff;
        if (f.diff !== null && (shown += f.diff.length) > MAX_DIFFS) f.diff = null;
      } catch {
        f.after = "?"; // a program has it open, for example
      }
      return true;
    });
    index.settled = true;
    if (index.files.length) this.#save(runId, index);
    else fs.rmSync(this.#at(runId), { recursive: true, force: true });
  }

  /** What a run changed directly, and what can be undone. Empty while it's still running. */
  edits(runId: string): Edit[] {
    const index = this.#load(runId);
    if (!index?.settled) return [];
    return index.files.map((f) => ({ path: f.path, kind: f.kind, diff: f.diff, state: f.undone ? "undone" : f.lost ? "lost" : asLeft(f) ? "ready" : "changed" }));
  }

  /**
   * Puts back the files as they were before the run, or just one of them: all or none. "overwrite" also
   * replaces ones that have changed since. Returns what was put back, and where the versions it replaced are.
   */
  undo(runId: string, only: string | null, overwrite: boolean): { files: string[]; backup: string | null } {
    const index = this.#load(runId);
    if (!index?.settled) throw new ValidationError([`There's nothing to undo here. Old versions are kept for ${KEEP_DAYS} days.`]);
    const files = index.files.filter((f) => !f.undone && !f.lost && (only === null || f.path === only));
    if (!files.length) throw new ValidationError(["That can't be undone, or it already was."]);
    const changed = files.filter((f) => !asLeft(f));
    if (changed.length && !overwrite) throw new ValidationError([`${changed[0].path}${changed.length > 1 ? ` and ${changed.length - 1} more` : ""} changed after this run, so nothing was undone.`]);

    const backup = path.join(this.#trash, `undone-${stamp()}-${runId.slice(0, 8)}`);
    const back: (() => void)[] = [];
    let saved = 0;
    try {
      for (const f of files) {
        // A folder may have become a link meanwhile, and then this would end up somewhere else.
        if (fold(realPath(f.path)) !== fold(f.path)) throw new Error(`${f.path} leads somewhere else now`);
        const old = f.copy === null ? null : fs.readFileSync(this.#at(runId, f.copy));
        const now = read(f.path);
        if (now) {
          fs.mkdirSync(backup, { recursive: true });
          fs.writeFileSync(path.join(backup, `${++saved} ${path.basename(f.path)}`), now);
          back.push(() => (fs.mkdirSync(path.dirname(f.path), { recursive: true }), fs.writeFileSync(f.path, now)));
        } else if (old) back.push(() => fs.rmSync(f.path, { force: true }));
        if (old) {
          fs.mkdirSync(path.dirname(f.path), { recursive: true });
          fs.writeFileSync(f.path, old);
        } else fs.rmSync(f.path, { force: true });
      }
    } catch (e) {
      const stuck = back.reverse().filter((again) => {
        try {
          return again(), false;
        } catch {
          return true;
        }
      });
      throw new ValidationError([`Nothing was undone, because ${(e as Error).message}.${stuck.length ? ` ${stuck.length} files couldn't be put back. What they were is in ${backup}.` : ""}`]);
    }
    for (const f of files) {
      f.undone = true;
      if (!f.folder) continue;
      for (let dir = path.dirname(f.path); dir.length >= f.folder.length; dir = path.dirname(dir)) {
        try {
          fs.rmdirSync(dir);
        } catch {
          break; // there's something else in it
        }
      }
    }
    this.#save(runId, index);
    return { files: files.map((f) => f.path), backup: saved ? backup : null };
  }

  /** Deletes old versions after a month. "busy" are the runs that aren't over. */
  tidy(busy: string[], now = Date.now()): void {
    for (const runId of fs.readdirSync(this.#root)) {
      const age = now - (fs.statSync(this.#at(runId), { throwIfNoEntry: false })?.mtimeMs ?? now);
      if (age > KEEP_DAYS * 86_400_000 && !busy.includes(runId)) fs.rmSync(this.#at(runId), { recursive: true, force: true });
    }
  }
}
