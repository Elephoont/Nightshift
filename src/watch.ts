// Notices when files change, for routines that start on that. The scheduler asks it on every tick.
import fs from "node:fs";
import path from "node:path";
import { globToRegExp, SKIPPED } from "./search.ts";

/** Saving a project touches many files, so wait until it has been quiet for this long. */
export const SETTLE = 60_000;
/** Some folders never go quiet, such as one with a log in it. */
const LONGEST_WAIT = 10 * 60_000;
const MAX_NAMES = 200;
/** What editors and Office leave behind for a moment while you work. */
const PASSING = /^~\$|~$|\.(tmp|swp|crdownload|partial)$/i;

export interface Watched {
  folder: string;
  /** A file name pattern, or null for any file. */
  files: string | null;
}

interface Watch extends Watched {
  watcher: fs.FSWatcher | null;
  matches: RegExp | null;
  changed: Set<string>;
  first: number;
  last: number;
}

export class Watcher {
  readonly #watches = new Map<string, Watch>();
  readonly #busy: (id: string) => boolean;

  /** "busy" says whether a routine is at work. Its own changes must not start it again. */
  constructor(busy: (id: string) => boolean) {
    this.#busy = busy;
  }

  /** Watches exactly these from now on. Returns the ones that can't be watched right now, and why. */
  sync(wanted: Map<string, Watched>): Map<string, string> {
    const failed = new Map<string, string>();
    for (const [id, watch] of this.#watches) {
      const now = wanted.get(id);
      if (now?.folder === watch.folder && now.files === watch.files && watch.watcher) continue;
      watch.watcher?.close();
      this.#watches.delete(id);
    }
    for (const [id, { folder, files }] of wanted) {
      if (this.#watches.has(id)) continue;
      const watch: Watch = { folder, files, watcher: null, matches: files ? globToRegExp(files.replaceAll("\\", "/")) : null, changed: new Set(), first: 0, last: 0 };
      try {
        watch.watcher = fs.watch(folder, { recursive: true, persistent: false }, (event, name) => this.#note(id, watch, event, name));
        // The folder was moved or its drive went away. The next sync tries again.
        watch.watcher.on("error", () => (watch.watcher?.close(), (watch.watcher = null)));
        this.#watches.set(id, watch);
      } catch (e) {
        failed.set(id, (e as Error).message);
      }
    }
    return failed;
  }

  #note(id: string, watch: Watch, event: string, name: string | null): void {
    if (this.#busy(id)) return;
    // Windows gives no name when too much changed at once.
    if (name !== null && !this.#counts(watch, event, name)) return;
    if (name !== null && watch.changed.size < MAX_NAMES) watch.changed.add(path.join(watch.folder, name));
    watch.last = Date.now();
    watch.first ||= watch.last;
  }

  #counts(watch: Watch, event: string, name: string): boolean {
    const parts = name.split(path.sep);
    const file = parts.at(-1)!;
    if (PASSING.test(file) || parts.some((p) => SKIPPED.has(p.toLowerCase()))) return false;
    if (watch.matches && !watch.matches.test(/[\\/]/.test(watch.files!) ? parts.join("/") : file)) return false;
    const now = fs.statSync(path.join(watch.folder, name), { throwIfNoEntry: false });
    if (!now) return event === "rename"; // deleted or moved away
    if (now.isDirectory()) return false;
    // Windows also reports a file that was only opened or had its security changed.
    return event === "rename" || now.mtimeMs > Date.now() - 60_000;
  }

  /** Whether files have changed and things have gone quiet since. */
  ready(id: string, now: number): boolean {
    const w = this.#watches.get(id);
    return !!w?.last && (now - w.last >= SETTLE || now - w.first >= LONGEST_WAIT);
  }

  /** The files that changed, and a clean slate. Empty if Windows didn't say which. */
  take(id: string): string[] {
    const w = this.#watches.get(id);
    if (!w) return [];
    const changed = [...w.changed].sort();
    Object.assign(w, { changed: new Set(), first: 0, last: 0 });
    return changed;
  }

  close(): void {
    this.sync(new Map());
  }
}
