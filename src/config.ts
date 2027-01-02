import fs from "node:fs";
import path from "node:path";

export const APP_ROOT = path.resolve(import.meta.dirname, "..");

/** Set by the installer: the program's folder, which holds this version, the data folder and where it was installed from. */
const installed: { root: string; data: string; source?: string } | null =JSON.parse(readFile(path.join(APP_ROOT, "installed.json")).replace(/^\uFEFF/, "") || "null");
/** The code that enforces the rules, so no routine may change it. */
export const PROGRAM = installed?.root ?? APP_ROOT;
export const INSTALLED = installed !== null;
/** Where new versions come from, unless you've set another folder. */
export const SOURCE = installed?.source ?? null;

export interface Paths {
  data: string;
  routines: string;
  trash: string;
  sandboxes: string;
  homes: string;
  /** Copies of your folders that runs work in. */
  copies: string;
  /** How files were before a run changed them directly. */
  undo: string;
  /** Codex's sign-in and conversations for Nightshift. Made when it's first used. */
  codex: string;
  /** Antigravity's sign-in and conversations for Nightshift. Made when it's first used. */
  antigravity: string;
  /** The profiles of browsers that runs use right now. Each is deleted when its run is over. */
  browsers: string;
  /** Pictures that runs took of web pages, in a folder for each run. */
  screenshots: string;
  /** Pictures in conversations: what you sent, and what agents attached for you (see pictures.ts). */
  pictures: string;
  db: string;
  aboutMe: string;
  uiToken: string;
  log: string;
}

export function makePaths(data = process.env.NIGHTSHIFT_DATA ?? installed?.data ?? path.join(APP_ROOT, "data")): Paths {
  const at = (...p: string[]) => path.join(path.resolve(data), ...p);
  const paths: Paths = {
    data: at(),
    routines: at("routines"),
    trash: at("trash"),
    sandboxes: at("sandboxes"),
    homes: at("homes"),
    copies: at("copies"),
    undo: at("undo"),
    codex: at("codex"),
    antigravity: at("antigravity"),
    browsers: at("browsers"),
    screenshots: at("screenshots"),
    pictures: at("pictures"),
    db: at("nightshift.db"),
    aboutMe: at("about-me.md"),
    uiToken: at("ui-token"),
    log: at("nightshift.log"),
  };
  for (const dir of [paths.routines, paths.trash, paths.sandboxes, paths.homes, paths.copies, paths.undo]) fs.mkdirSync(dir, { recursive: true });
  return paths;
}

/** Write via a temp file so a crash can't leave half a file behind. */
export function writeFile(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, content);
  fs.renameSync(temp, file);
}

export function readFile(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw e;
  }
}

/**
 * Looks for a program: the path you set, then the copy in this folder, then every folder on PATH.
 * "places" gives the files to try in each one.
 */
export function findProgram(variable: string, bundled: string | null, places: (dir: string) => string[], extra: string[] = []): string | null {
  const candidates = [process.env[variable], bundled && path.join(APP_ROOT, bundled), ...(process.env.PATH ?? "").split(path.delimiter).filter(path.isAbsolute).flatMap(places), ...extra];
  return candidates.find((c): c is string => !!c && fs.existsSync(c)) ?? null;
}
