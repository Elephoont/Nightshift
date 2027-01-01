// Copies of your folders for runs to work in, and putting back what a run changed.
//
// A copy holds what git would commit: files it tracks and new ones it doesn't ignore, as they are on disk
// right now. Without git, it's everything except folders that programs fill by themselves. Files that the
// routine may not read stay out, and so do ones that usually hold secrets.
//
// Commands in the copy can change anything in it, also its .git. So git is only ever run on your own folder,
// and what's in the copy is looked at as plain files.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { type Paths, readFile, writeFile } from "./config.ts";
import { lineDiff } from "./diff.ts";
import { git } from "./git.ts";
import { FilePolicy, isInside, isName, isProtected, type PolicyContext, realPath } from "./policy.ts";
import { globToRegExp, SKIPPED } from "./search.ts";
import { stamp } from "./store/routines.ts";
import { ValidationError } from "./store/validate.ts";
import type { FileChange, Permissions } from "./types.ts";

const MAX_FILES = 100_000;
const MAX_SIZE = 5_000_000_000;
/** Enough for an agent to see how things were done lately. The rest is in your own repository. */
const COMMITS = 50;
const MAX_DIFF_FILE = 1_000_000;
const MAX_DIFF = 60_000;
/** Differences are kept in the database, so a run that rewrites a whole project mustn't fill it up. */
const MAX_DIFFS = 5_000_000;
const AT_ONCE = 16;
const SECRETS = /^(\.env(\..+)?|.+\.(pem|key|pfx|p12)|id_(rsa|dsa|ecdsa|ed25519))$/i;
const EXAMPLES = /\.(example|sample|template|dist)$/i;

/** Size and time of a file. If both are the same, its contents are too. */
type Stamp = [size: number, time: number];
interface Meta {
  project: string;
  git: boolean;
  /** By path with forward slashes: the file in the copy, and the one it was made from. */
  files: Record<string, [copy: Stamp, original: Stamp]>;
}

const WINDOWS = process.platform === "win32";
const fold = (p: string) => (WINDOWS ? p.toLowerCase() : p);
const hashOf = (content: Buffer) => createHash("sha256").update(content).digest("hex");
const stampOf = (s: fs.Stats): Stamp => [s.size, s.mtimeMs];
const same = (a: Stamp, b: Stamp) => a[0] === b[0] && a[1] === b[1];

function read(file: string): Buffer | null {
  try {
    return fs.readFileSync(file);
  } catch (e) {
    if (["ENOENT", "ENOTDIR", "EISDIR"].includes((e as NodeJS.ErrnoException).code!)) return null;
    throw e;
  }
}

/** A file that usually holds secrets, unless one of your rules opens it by name. */
function isSecret(file: string, project: string, { files }: Permissions): boolean {
  const name = path.basename(file);
  if (!SECRETS.test(name) || EXAMPLES.test(name)) return false;
  return !files.some((f) => f.read === "allow" && (isName(f.path) ? globToRegExp(f.path).test(name) : fold(path.resolve(project, f.path)) === fold(file)));
}

async function each<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  const left = items.values();
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (const item of left) await work(item);
  }));
}

const visible = (list: string[]) => `${list.slice(0, 5).join(", ")}${list.length > 5 ? ` and ${list.length - 5} more` : ""}`;

/** What git would commit, or null if this isn't a git project. */
async function listGit(project: string): Promise<string[] | null> {
  try {
    const list = await git(project, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { minutes: 2 });
    // Nothing at all usually means that this folder is itself ignored, by a repository further up.
    return list ? [...new Set(list.split("\0").filter(Boolean))] : null;
  } catch {
    return null; // no git, no repository, or one that git won't open
  }
}

function listPlain(project: string, policy: FilePolicy): string[] {
  const found: string[] = [];
  const folders = [""];
  while (folders.length) {
    const at = folders.pop()!;
    for (const entry of fs.readdirSync(path.join(project, at), { withFileTypes: true })) {
      const rel = at ? `${at}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIPPED.has(entry.name.toLowerCase()) && !policy.canSkip(path.join(project, rel))) folders.push(rel);
      } else if (entry.isFile()) found.push(rel);
    }
    if (found.length > MAX_FILES) break;
  }
  return found;
}

export class Copies {
  readonly #paths: Paths;
  readonly #root: string;

  constructor(paths: Paths) {
    this.#paths = paths;
    this.#root = realPath(paths.copies);
  }

  /** Where this copy is, or would be. A conversation can only go on in the same place, so it never moves. */
  folder(key: string, project: string): string {
    return path.join(this.#root, key, path.basename(project) || "project");
  }

  #metaFile = (key: string) => path.join(this.#root, `${key}.json`);

  /** Whether it's there and complete. */
  has(key: string): boolean {
    return fs.existsSync(this.#metaFile(key));
  }

  /** Makes a fresh copy. Returns what you'd want to know about it, for the log. */
  async make(key: string, rules: PolicyContext): Promise<string[]> {
    await this.remove(key);
    const project = realPath(rules.folder);
    const to = this.folder(key, project);
    const policy = new FilePolicy(rules);
    const tracked = await listGit(project);
    const wanted = new Set(tracked ?? listPlain(project, policy));
    // A file that git ignores comes along if one of your rules opens it by its path.
    for (const f of rules.permissions.files) {
      const at = path.resolve(project, f.path);
      if (!isName(f.path) && f.read === "allow" && isInside(at, project) && fs.statSync(at, { throwIfNoEntry: false })?.isFile()) wanted.add(path.relative(project, at).replaceAll("\\", "/"));
    }
    const tooBig = (what: string) => new ValidationError([`${project} is too big to copy for each run (${what}). Pick a smaller folder, or let the routine work directly in it.`]);
    if (wanted.size > MAX_FILES) throw tooBig(`more than ${MAX_FILES.toLocaleString("en-US")} files`);

    const secret: string[] = [];
    const separate: string[] = [];
    const locked: string[] = [];
    const files: Meta["files"] = {};
    const folders = new Set<string>();
    let size = 0;
    await each([...wanted], async (rel) => {
      const from = path.join(project, rel);
      const stat = await fs.promises.lstat(from).catch(() => null);
      if (stat?.isDirectory()) return void separate.push(rel.replace(/\/$/, "")); // another repository inside this one
      if (!stat?.isFile() || rel.toLowerCase().split("/").includes(".git")) return; // deleted, or a link that could lead anywhere
      if (policy.checkReal(from, "read").action === "refuse") return;
      if (isSecret(from, project, rules.permissions)) return void secret.push(rel);
      if ((size += stat.size) > MAX_SIZE) throw tooBig(`more than ${MAX_SIZE / 1e9} GB`);
      const at = path.join(to, rel);
      const folder = path.dirname(at);
      if (!folders.has(folder)) {
        await fs.promises.mkdir(folder, { recursive: true });
        folders.add(folder);
      }
      try {
        await fs.promises.copyFile(from, at);
      } catch (e) {
        if (!["EBUSY", "EPERM", "EACCES"].includes((e as NodeJS.ErrnoException).code!)) throw e;
        return void locked.push(rel);
      }
      if (!(stat.mode & 0o200)) await fs.promises.chmod(at, 0o666); // read-only files couldn't be edited or deleted
      files[rel] = [stampOf(await fs.promises.stat(at)), stampOf(stat)];
    });
    fs.mkdirSync(to, { recursive: true });
    const history = tracked !== null && (await this.#history(project, to));
    writeFile(this.#metaFile(key), JSON.stringify({ project, git: tracked !== null, files } satisfies Meta));
    return [
      `Made a copy of ${project} to work in: ${Object.keys(files).length.toLocaleString("en-US")} files${history ? ` and the last ${COMMITS} commits` : ""}`,
      ...(secret.length ? [`Left out because they usually hold secrets: ${visible(secret)}. To include one, add a file rule with its full path`] : []),
      ...(separate.length ? [`Left out because they're repositories of their own: ${visible(separate)}`] : []),
      ...(locked.length ? [`Couldn't copy, probably because another program has them open: ${visible(locked)}`] : []),
    ];
  }

  /** Gives the copy a .git of its own, so git commands work in it and can't reach yours. */
  async #history(project: string, to: string): Promise<boolean> {
    if (!fs.existsSync(path.join(project, ".git"))) return false; // it's a folder further down
    const temp = `${to}.git`;
    try {
      const source = pathToFileURL(project).href;
      await git(project, ["clone", "--quiet", "--no-checkout", "--template=", "--depth", String(COMMITS), "--single-branch", "--no-tags", source, temp], { minutes: 5 });
      // Without this, a push would end up in your own repository.
      await git(temp, ["remote", "remove", "origin"]);
      fs.renameSync(path.join(temp, ".git"), path.join(to, ".git"));
      await git(to, ["reset", "--quiet"], { minutes: 2 });
      return true;
    } catch {
      fs.rmSync(path.join(to, ".git"), { recursive: true, force: true }); // nothing committed yet, for example
      return false;
    } finally {
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
    }
  }

  #meta(key: string): Meta {
    const text = readFile(this.#metaFile(key));
    if (!text) throw new ValidationError(["The copy this run worked in is gone."]);
    return JSON.parse(text);
  }

  /** Which of these new paths git ignores in your folder. Folders end with a slash. */
  async #ignored(project: string, list: string[]): Promise<Set<string>> {
    if (!list.length) return new Set();
    const out = await git(project, ["check-ignore", "-z", "--stdin"], { input: `${list.join("\0")}\0`, literal: false }).catch(() => ""); // it also fails if none are ignored. At worst you see too much
    return new Set(out.split("\0"));
  }

  /** What's different in the copy from how it was made. "rules" are the routine's, for the original folder. */
  async compare(key: string, rules: PolicyContext | null): Promise<FileChange[]> {
    const meta = this.#meta(key);
    const { project } = meta;
    const at = this.folder(key, project);
    const policy = rules && new FilePolicy({ ...rules, folder: project });
    const before = new Map(Object.entries(meta.files).map(([rel, stamps]) => [fold(rel), { rel, stamps }]));
    const folders = new Set<string>();
    for (const rel of before.keys()) for (let end = rel.lastIndexOf("/"); end > 0; end = rel.lastIndexOf("/", end - 1)) folders.add(rel.slice(0, end));

    const changes: FileChange[] = [];
    let kept = 0;
    const note = (rel: string, kind: FileChange["kind"], now: Buffer | null, copied: Stamp | null) => {
      const own = path.join(project, rel);
      const current = read(own);
      if (now === null ? current === null : current?.equals(now)) return; // yours is like that already
      const untouched = copied ? current !== null && same(stampOf(fs.statSync(own)), copied) : current === null;
      const texts = [current, now].map((b) => (b === null ? "" : b.length > MAX_DIFF_FILE || b.subarray(0, 8_000).includes(0) ? null : b.toString("utf8")));
      let diff = texts[0] === null || texts[1] === null ? null : lineDiff(texts[0], texts[1]);
      if (diff !== null && diff.length > MAX_DIFF) diff = `${diff.slice(0, MAX_DIFF)}\n[cut short]`;
      if (diff !== null && (kept += diff.length) > MAX_DIFFS) diff = null;
      const flag = isProtected(rel) ? "Files like this can make other programs run code." : policy && policy.checkReal(own, "change").action === "refuse" ? "This routine's rules don't let it change this file, so a command did." : null;
      changes.push({ path: rel, kind, hash: now && hashOf(now), was: untouched ? current && hashOf(current) : "?", diff, flag });
    };

    const seen = new Set<string>();
    let level = [""];
    while (level.length) {
      const next: string[] = [];
      const fresh: string[] = [];
      for (const dir of level) {
        for (const entry of fs.readdirSync(path.join(at, dir), { withFileTypes: true })) {
          const rel = dir + entry.name;
          const id = fold(rel);
          if (entry.name.toLowerCase() === ".git") continue;
          if (entry.isDirectory()) (folders.has(id) ? next : fresh).push(`${rel}/`);
          else if (entry.isFile()) {
            const known = before.get(id);
            if (!known) {
              fresh.push(rel);
              continue;
            }
            seen.add(id);
            const file = path.join(at, rel);
            if (!same(stampOf(fs.statSync(file)), known.stamps[0])) note(known.rel, "changed", fs.readFileSync(file), known.stamps[1]);
          }
        }
      }
      const ignored = meta.git ? await this.#ignored(project, fresh) : new Set(fresh.filter((f) => SKIPPED.has(path.basename(f).toLowerCase())));
      for (const rel of fresh) {
        if (ignored.has(rel)) continue;
        if (rel.endsWith("/")) next.push(rel);
        else note(rel, "added", fs.readFileSync(path.join(at, rel)), null);
      }
      level = next;
    }
    for (const [id, { rel, stamps }] of before) if (!seen.has(id)) note(rel, "deleted", null, stamps[1]);
    return changes.sort((a, b) => a.path.localeCompare(b.path));
  }

  /** The files you've changed yourself since the copy was made, so a change to them doesn't fit any more. */
  conflicts(project: string, changes: FileChange[]): string[] {
    return changes.filter((c) => {
      const now = read(path.join(project, c.path));
      const hash = now && hashOf(now);
      return hash !== c.hash && hash !== c.was;
    }).map((c) => c.path);
  }

  /** Puts the changes in your folder: all of them, or none if something goes wrong. Returns where the old files went. */
  apply(key: string, changes: FileChange[], overwrite: boolean): string | null {
    const { project } = this.#meta(key);
    const from = this.folder(key, project);
    if (!fs.existsSync(project)) throw new ValidationError([`${project} doesn't exist any more, so there's nowhere to put the changes.`]);
    const conflicts = this.conflicts(project, changes);
    if (conflicts.length && !overwrite) throw new ValidationError([`You've changed ${visible(conflicts)} since this run started, so nothing was applied.`]);

    const backup = path.join(this.#paths.trash, `changes-${stamp()}-${key}`);
    const undo: (() => void)[] = [];
    let saved = false;
    try {
      for (const c of changes) {
        const target = path.join(project, c.path);
        if (!isInside(target, project)) throw new Error(`${c.path} leads out of the folder`);
        const content = c.hash === null ? null : read(path.join(from, c.path));
        if (c.hash !== null && (!content || hashOf(content) !== c.hash)) throw new Error(`${c.path} in the copy isn't what you looked at any more`);
        const old = read(target);
        if (old) {
          writeFile(path.join(backup, c.path), "");
          fs.writeFileSync(path.join(backup, c.path), old);
          saved = true;
          undo.push(() => (fs.mkdirSync(path.dirname(target), { recursive: true }), fs.writeFileSync(target, old)));
        } else if (content) undo.push(() => fs.rmSync(target, { force: true }));
        if (content) {
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, content);
        } else fs.rmSync(target, { force: true });
      }
    } catch (e) {
      const stuck = undo.reverse().filter((back) => {
        try {
          return back(), false;
        } catch {
          return true;
        }
      });
      throw new ValidationError([`Nothing was applied, because ${(e as Error).message}.${stuck.length ? ` ${stuck.length} files couldn't be put back. Their old versions are in ${backup}.` : ""}`]);
    }
    // Folders that a deleted file leaves empty, if the run has them gone too.
    for (const c of changes) {
      if (c.hash !== null) continue;
      for (let rel = path.dirname(c.path); rel !== "." && !fs.existsSync(path.join(from, rel)); rel = path.dirname(rel)) {
        try {
          fs.rmdirSync(path.join(project, rel));
        } catch {
          break; // there's something of yours in it
        }
      }
    }
    return saved ? backup : null;
  }

  async remove(key: string): Promise<void> {
    fs.rmSync(this.#metaFile(key), { force: true });
    await fs.promises.rm(path.join(this.#root, key), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  /** Deletes the copies nobody needs, such as one a program still had open. */
  async tidy(needed: () => string[]): Promise<void> {
    const keys = new Set(fs.readdirSync(this.#root).map((name) => name.replace(/\.json$/, "")));
    for (const key of keys) if (!needed().includes(key)) await this.remove(key).catch((e: Error) => console.error(`Couldn't delete an old copy: ${e.message}`));
  }
}
