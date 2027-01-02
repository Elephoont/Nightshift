// Takes a pull request into the source that Nightshift is built from. New versions are made from that folder, with
// work in it that isn't committed yet, so a merge on GitHub wouldn't reach it and the next version would undo it.
//   1. The source as it is now becomes a commit in a Git folder of its own, on top of main.
//   2. The pull request is fetched there and merged with it. No file of it is run or even written out for that.
//   3. What the merge changes is kept next to what was there before. The updater tests it (see updates.ts).
//   4. Only then is it written to the source, and put back if the version isn't installed after all.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { findProgram, readFile } from "./config.ts";
import { git } from "./git.ts";
import { ValidationError } from "./store/validate.ts";

export interface PullToTake {
  repo: string;
  number: number;
  /** The commit that the user said yes to, in full. */
  sha: string;
  title: string;
  author: string;
  authorId: number | null;
  /** The branch it goes into. */
  base: string;
}

/** Both sides changed the same lines. "onMain" is null if that's only with work that isn't on main, which the author can't see. */
export class PullConflict extends ValidationError {
  /** The files that conflict with main on GitHub too, and only those that the pull request itself changes. */
  readonly onMain: string[] | null;
  constructor(pull: PullToTake, files: string[], onMain: string[] | null) {
    super([`Pull request #${pull.number} conflicts with the source as it is now, so nothing was changed. Both changed the same lines in: ${list(files)}. ${onMain
      ? `It conflicts with ${pull.base} on GitHub too, so its author has to merge ${pull.base} into it and solve that.`
      : `That's with work on this PC that isn't on ${pull.base} yet, so its author can't solve it and isn't asked to. It can be tried again once ${pull.base} has that version.`}`]);
    this.onMain = onMain;
  }
}

/** Main has moved on, as it does with every release, and the source folder's Git hasn't followed yet. That passes. */
export class NotLevel extends ValidationError {}

/** One file that the merge changes. The hashes are of the file as it is on this PC. Null means that it isn't there. */
interface Changed {
  path: string;
  before: string | null;
  after: string | null;
}

/** What's in merge.json. */
export interface Merged {
  source: string;
  /** Of the source at the time of the merge. */
  state: string;
  /** All files that Git tracks or would add, after the merge. */
  names: string[];
  files: Changed[];
  version: string;
}

const LIMIT = 64 * 1024 * 1024;
const MAIN = "refs/nightshift/main";
const PULL = "refs/nightshift/pull";
const SOURCE = "refs/nightshift/source";
/** They decide what Git does with other files, or which private ones it leaves out. */
const GITS_OWN = new Set([".gitattributes", ".gitignore", ".gitmodules"]);
const NEVER_IN = new Set(["node_modules", "runtime", "data", ".git"]);
const MANIFEST = "merge.json";
/** There from just before the first file is written to the source. */
const WRITING = "writing";

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const blobHash = (data: Buffer) => createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex");
export const hasCrLf = (data: Buffer) => data.includes("\r\n");
export const isText = (data: Buffer) => !data.subarray(0, 8_000).includes(0);
export const withLf = (data: Buffer) => Buffer.from(data.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
export const withCrLf = (data: Buffer) => Buffer.from(withLf(data).toString("latin1").replaceAll("\n", "\r\n"), "latin1");
const short = (sha: string) => sha.slice(0, 7);
export const list =(names: string[]) => `${names.slice(0, 20).join(", ")}${names.length > 20 ? ` and ${names.length - 20} more` : ""}`;

/** The repository that a folder's Git calls origin or upstream, if that's on GitHub. Read from its settings, so nothing runs. */
export function originOf(folder: string, remote: "origin" | "upstream" = "origin"): string | null {
  const section = new RegExp(`^\\[remote "${remote}"\\]\\s*\\r?\\n((?:[ \\t]+.*\\r?\\n?)*)`, "m").exec(readFile(path.join(folder, ".git", "config")))?.[1] ?? "";
  return /^\s*url\s*=\s*(?:https:\/\/(?:[^/@\s]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w-]+\/[\w.-]+?)(?:\.git)?\/?\s*$/im.exec(section)?.[1] ?? null;
}

/** The commit that the source folder is at. Throws if it has no Git of its own. */
async function headOf(source: string): Promise<string> {
  if (!fs.existsSync(path.join(source, ".git"))) throw new ValidationError([`${source} isn't a Git checkout, so a pull request can't be taken in.`]);
  return (await git(source, ["rev-parse", "--verify", "HEAD^{commit}"])).trim();
}

/**
 * Throws unless the source folder's Git is exactly at main on GitHub. Otherwise a merge would take work that's on
 * main already for a change of its own, or the other way round.
 */
export async function checkLevel(source: string, main: string): Promise<void> {
  const head = await headOf(source);
  if (head !== main) throw new NotLevel([`The source folder isn't level with main on GitHub, so no pull request can be taken in yet. Its Git is at ${short(head)}, and main is at ${short(main)}. Nothing was changed. The README says how the user brings it level, under "Take in a pull request".`]);
}

/** What Git is needed for, as the end of a message. */
interface Purpose {
  cant: string;
  part: string;
}
const TAKING_IN: Purpose = { cant: "a pull request can't be taken in", part: "taking in the pull request" };

/** Runs Git in a folder that only has settings made here: none of the PC's, no hooks and no helpers. */
export function isolated(dir: string, secret: Record<string, string> = {}, purpose = TAKING_IN) {
  const exe = findProgram("NIGHTSHIFT_GIT", null, (at) => [path.join(at, process.platform === "win32" ? "git.exe" : "git")]);
  if (!exe) throw new ValidationError([`Git isn't installed where Nightshift can find it, so ${purpose.cant}.`]);
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|GCM_|SSH_ASKPASS|XDG_CONFIG_HOME$)/i.test(k))),
    GIT_DIR: path.join(dir, "git"), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(dir, "empty"), GIT_ATTR_NOSYSTEM: "1", XDG_CONFIG_HOME: path.join(dir, "none"),
    GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_NO_REPLACE_OBJECTS: "1", LC_ALL: "C",
  };
  return (args: string[], { input, fine = [0], minutes = 2 }: { input?: Buffer | string; fine?: number[]; minutes?: number } = {}) => new Promise<{ code: number; out: Buffer }>((resolve, reject) => {
    const child = spawn(exe, args, { cwd: dir, windowsHide: true, timeout: minutes * 60_000, env: { ...env, ...secret }, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let size = 0;
    let said = "";
    child.stdout.on("data", (d: Buffer) => {
      size += d.length;
      if (size > LIMIT) child.kill();
      else out.push(d);
    });
    child.stderr.on("data", (d: Buffer) => (said = (said + d).slice(-2_000)));
    child.stdin.on("error", () => {}); // it ended early, which the code says
    child.stdin.end(input ?? "");
    child.once("error", reject);
    child.once("close", (code) => {
      if (code !== null && fine.includes(code)) return resolve({ code, out: Buffer.concat(out) });
      let text = said.trim();
      for (const s of Object.values(secret)) if (s.length > 8) text = text.replaceAll(s, "[redacted]");
      reject(new ValidationError([`Git couldn't do its part of ${purpose.part}, so nothing was changed. ${code === null ? "It took too long or gave too much." : `It said: ${text.slice(0, 500) || `code ${code}`}`}`]));
    });
  });
}
export type IsolatedGit = ReturnType<typeof isolated>;

/** Makes the folder that isolated() runs in, with no commits yet. */
export async function emptyRepo(dir: string, run: IsolatedGit, online: boolean): Promise<void> {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "empty"), "");
  const own = (name: string) => JSON.stringify(path.join(dir, name).replaceAll("\\", "/"));
  await run(["init", "--quiet", "--bare", "--template="]);
  fs.appendFileSync(path.join(dir, "git", "config"), [
    "", "[core]", `\thooksPath = ${own("none")}`, `\tattributesFile = ${own("empty")}`, "\tsymlinks = false", "\tfsmonitor = false", "\tautocrlf = false",
    '[protocol]', "\tallow = never", `[protocol "${online ? "https" : "file"}"]`, "\tallow = always",
    "[http]", "\tfollowRedirects = false", ...(process.platform === "win32" ? ["\tsslBackend = schannel"] : []),
    "[credential]", "\thelper =", "[transfer]", "\tfsckObjects = true", "[fetch]", "\trecurseSubmodules = false", "[gc]", "\tauto = 0", "[maintenance]", "\tauto = false", "",
  ].join("\n"));
  fs.mkdirSync(path.join(dir, "git", "info"), { recursive: true });
  // This goes before what any fetched file says, such as a way to merge that hides conflicts.
  fs.writeFileSync(path.join(dir, "git", "info", "attributes"), "* !merge !text !eol !filter !ident !diff !working-tree-encoding\n");
}

/** What a commit or tree has, by path. */
export async function readTree(run: IsolatedGit, of: string): Promise<Map<string, { mode: string; sha: string }>> {
  return new Map((await run(["ls-tree", "-r", "-z", of])).out.toString().split("\0").filter(Boolean).map((row) => {
    const [, mode, , sha, name] = /^(\d+) (\w+) (\w+)\t([\s\S]+)$/.exec(row)!;
    return [name, { mode, sha }] as const;
  }));
}

export async function readBlobs(run: IsolatedGit, shas: string[]): Promise<Buffer[]> {
  if (!shas.length) return [];
  const { out } = await run(["cat-file", "--batch"], { input: shas.map((s) => `${s}\n`).join("") });
  let at = 0;
  return shas.map(() => {
    const end = out.indexOf(10, at);
    const size = Number(out.toString("latin1", at, end).split(" ")[2]);
    at = end + 1 + size + 1;
    return out.subarray(end + 1, end + 1 + size);
  });
}

/** Merges two commits without writing any file. "conflicts" is null if there are none. */
export async function mergeTrees(run: IsolatedGit, ours: string, theirs: string): Promise<{ tree: string; conflicts: string[] | null }> {
  const { code, out } = await run(["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", ours, theirs], { fine: [0, 1] });
  const [tree, ...conflicts] = out.toString().split("\0").filter(Boolean);
  return { tree, conflicts: code ? [...new Set(conflicts)] : null };
}

/** What Git tracks in the source and new files that it doesn't ignore, as they are now. Ignored ones are never in it. */
async function readSource(source: string): Promise<{ state: string; files: Map<string, Buffer> }> {
  const head = await headOf(source);
  const named = (await git(source, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"])).split("\0").filter((n) => n && !n.endsWith("/"));
  const files = new Map<string, Buffer>();
  let size = 0;
  for (const name of [...new Set(named)].sort()) {
    const at = path.join(source, name);
    const stat = fs.lstatSync(at, { throwIfNoEntry: false });
    if (!stat) continue; // deleted, and Git hasn't been told
    if (!stat.isFile()) throw new ValidationError([`${name} in the source folder isn't an ordinary file, so no pull request can be taken in.`]);
    size += stat.size;
    if (size > LIMIT) throw new ValidationError(["The source folder has more than 64 MB in files that Git doesn't ignore, so no pull request can be taken in."]);
    files.set(name, fs.readFileSync(at));
  }
  return { state: sha256(JSON.stringify([head, ...[...files].map(([name, data]) => [name, sha256(data)])])), files };
}

/** Whether the source is still what it was when it was merged. */
export async function unchangedSince(merged: Merged): Promise<boolean> {
  return (await readSource(merged.source)).state === merged.state;
}

/** Parts of a path that could lead elsewhere on Windows, or that it can't have. */
export const oddPath =(name: string) => name.split("/").some((part) => !/^[\w.@+()[\] -]+$/.test(part) || /^ |[. ]$/.test(part) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part));

function checkPaths(source: string, known: Map<string, Buffer>, after: Set<string>, changed: string[]): void {
  const no = (why: string, names: string[]) => {
    if (names.length) throw new ValidationError([`This pull request can't be taken in, and nothing was changed. ${why}: ${list(names)}.`]);
  };
  no("It changes Git's own settings files, which decide what stays private and how files are merged. Only the user changes those", changed.filter((n) => GITS_OWN.has(n.split("/").at(-1)!.toLowerCase())));
  no("It has files with a name or in a folder that the source can't have", changed.filter((n) => oddPath(n) || NEVER_IN.has(n.split("/")[0].toLowerCase()) || n.toLowerCase().split("/").some((p) => p === ".git" || p === "node_modules")));
  // To Windows, Src and src are the same.
  const spelled = new Map<string, string>();
  const twice = new Set<string>();
  for (const name of after) {
    const parts = name.split("/");
    for (let n = 1; n <= parts.length; n++) {
      const part = parts.slice(0, n).join("/");
      const other = spelled.get(part.toLowerCase());
      if (other !== undefined && other !== part) twice.add(part);
      spelled.set(part.toLowerCase(), part);
    }
  }
  no("It has names that only differ in capitals from others", [...twice]);
  no("These are on this PC already, but Git leaves them out because they're private or made here", changed.filter((n) => !known.has(n) && fs.lstatSync(path.join(source, n), { throwIfNoEntry: false })));
}

/** Sets the version in package.json, or both places of it in package-lock.json. */
function withVersion(name: string, data: Buffer, version: string): Buffer {
  let left = name === "package.json" ? 1 : 2;
  const text = data.toString("utf8").replace(/("version"\s*:\s*")[^"]*(")/g, (all, a, b) => (left-- > 0 ? `${a}${version}${b}` : all));
  const json = JSON.parse(text);
  if (json.version !== version || (name !== "package.json" && json.packages?.[""]?.version !== version)) throw new ValidationError([`The version in ${name} isn't where it should be, so the pull request wasn't taken in.`]);
  return Buffer.from(text);
}

const versionIn = (data: Buffer | undefined): string => {
  try {
    return String(JSON.parse(data?.toString("utf8") ?? "{}").version);
  } catch {
    return "";
  }
};

/**
 * Merges the pull request with the source as it is now, and keeps the result in "dir". Writes nothing outside of that.
 * It can be called again on the same folder after the source has changed. "remote" is only given by tests.
 */
export async function mergePull(dir: string, source: string, pull: PullToTake, token: string, nextVersion: (found: string[]) => string, remote = `https://github.com/${pull.repo}.git`): Promise<Merged> {
  const online = remote.startsWith("https://");
  // In the environment, because every program can read another one's arguments.
  const secret: Record<string, string> = online && token ? { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.https://github.com/.extraHeader", GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}` } : {};
  const run = isolated(dir);
  const has = async (ref: string) => (await run(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { fine: [0, 1] })).out.toString().trim();

  if (!fs.existsSync(path.join(dir, "git"))) {
    await emptyRepo(dir, run, online);
    await isolated(dir, secret)(["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", remote, `+refs/heads/${pull.base}:${MAIN}`, `+refs/pull/${pull.number}/head:${PULL}`], { minutes: 5 });
  }
  const fetched = await has(PULL);
  if (fetched !== pull.sha.toLowerCase()) throw new ValidationError([`Pull request #${pull.number} has changed since the user said yes to ${short(pull.sha)}, so nothing was taken in. It's at ${short(fetched)} now. That commit needs a yes of its own.`]);
  const main = await has(MAIN);
  await checkLevel(source, main);

  const { state, files } = await readSource(source);
  const onMain = await readTree(run, MAIN);
  const blobs = (shas: string[]) => readBlobs(run, shas);

  // Git may hold a text file with other line ends than this PC. Left like that, every line would count as changed.
  const unclear = [...files].filter(([name, data]) => hasCrLf(data) && isText(data) && onMain.has(name) && ![blobHash(data), blobHash(withLf(data))].includes(onMain.get(name)!.sha)).map(([name]) => name);
  const keepsCrLf = new Set((await blobs(unclear.map((n) => onMain.get(n)!.sha))).flatMap((data, i) => (hasCrLf(data) ? [unclear[i]] : [])));
  const inGit = (name: string, data: Buffer) => (!hasCrLf(data) || !isText(data) || keepsCrLf.has(name) || onMain.get(name)?.sha === blobHash(data) ? data : withLf(data));
  const parts: (string | Buffer)[] = [`commit ${SOURCE}\ncommitter Nightshift <nightshift@localhost> ${Math.floor(Date.now() / 1_000)} +0000\ndata 6\nsource\nfrom ${main}\ndeleteall\n`];
  for (const [name, data] of files) {
    const blob = inGit(name, data);
    parts.push(`M ${onMain.get(name)?.mode === "100755" ? "100755" : "100644"} inline "${name.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"\ndata ${blob.length}\n`, blob, "\n");
  }
  await run(["fast-import", "--quiet", "--force", "--date-format=raw"], { input: Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p) : p))) });

  const mergeWith = (ours: string) => mergeTrees(run, ours, pull.sha);
  const { tree, conflicts } = await mergeWith(SOURCE);
  if (conflicts) {
    const withMain = (await mergeWith(MAIN)).conflicts;
    if (!withMain) throw new PullConflict(pull, conflicts, null);
    const from = (await run(["merge-base", MAIN, pull.sha], { fine: [0, 1] })).out.toString().trim();
    const theirs = new Set(from ? (await run(["diff-tree", "-r", "-z", "--name-only", "--no-renames", from, pull.sha])).out.toString().split("\0") : []);
    throw new PullConflict(pull, conflicts, withMain.filter((name) => theirs.has(name)));
  }

  const rows = (await run(["diff-tree", "-r", "-z", "--raw", "--no-renames", "--no-abbrev", `${SOURCE}^{tree}`, tree])).out.toString().split("\0").filter(Boolean);
  const entries = Array.from({ length: rows.length / 2 }, (_, i) => {
    const [, mode, , sha, kind] = rows[i * 2].slice(1).split(" ");
    return { name: rows[i * 2 + 1], mode, sha, gone: kind === "D" };
  });
  if (!entries.length) throw new ValidationError([`Everything in pull request #${pull.number} is in the source already, so there's nothing to take in.`]);
  const links = entries.filter((e) => !e.gone && !/^100(644|755)$/.test(e.mode)).map((e) => e.name);
  if (links.length) throw new ValidationError([`This pull request can't be taken in, and nothing was changed. It has links or other repositories in it, and the source can only have real files: ${list(links)}.`]);
  const after = new Set(files.keys());
  for (const e of entries) e.gone ? after.delete(e.name) : after.add(e.name);
  checkPaths(source, files, after, entries.map((e) => e.name));

  const kept = entries.filter((e) => !e.gone);
  const contents = await blobs(kept.map((e) => e.sha));
  const now = new Map<string, Buffer | null>(entries.map((e) => [e.name, null]));
  for (const [i, { name }] of kept.entries()) {
    const was = files.get(name);
    // As it was on this PC. A new script for cmd needs these line ends to work.
    const crLf = was ? hasCrLf(was) : /\.(cmd|bat)$/i.test(name);
    now.set(name, crLf && isText(contents[i]) ? withCrLf(contents[i]) : contents[i]);
  }
  const package_ = now.get("package.json") ?? files.get("package.json");
  const version = nextVersion([versionIn(files.get("package.json")), versionIn(package_)]);
  for (const name of ["package.json", "package-lock.json"]) {
    const data = now.has(name) ? now.get(name) : files.get(name);
    if (data) now.set(name, withVersion(name, data, version));
  }

  const changed = [...now].filter(([name, data]) => !(data && files.get(name)?.equals(data))).sort(([a], [b]) => (a < b ? -1 : 1));
  for (const part of ["before", "after"]) {
    fs.rmSync(path.join(dir, part), { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, part));
  }
  const merged: Merged = {
    source, state, version, names: [...after].sort(),
    files: changed.map(([name, data], i) => {
      const was = files.get(name) ?? null;
      if (was) fs.writeFileSync(path.join(dir, "before", String(i)), was);
      if (data) fs.writeFileSync(path.join(dir, "after", String(i)), data);
      return { path: name, before: was && sha256(was), after: data && sha256(data) };
    }),
  };
  fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify(merged));
  return merged;
}

/** Puts the files of the merge over a copy of the source, but only those that the copy is meant to have. */
export function overlay(dir: string, merged: Merged, folder: string, items: readonly string[]): void {
  for (const [i, file] of merged.files.entries()) {
    if (!items.includes(file.path.split("/")[0])) continue;
    const at = path.join(folder, file.path);
    if (file.after === null) fs.rmSync(at, { force: true });
    else {
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.copyFileSync(path.join(dir, "after", String(i)), at);
    }
  }
}

const hashAt = (at: string): string | null => {
  const stat = fs.lstatSync(at, { throwIfNoEntry: false });
  return !stat ? null : stat.isFile() ? sha256(fs.readFileSync(at)) : "something else";
};

/** A file is there completely or not at all, also if the PC goes off halfway. */
function put(from: string | null, at: string): void {
  if (from === null) return fs.rmSync(at, { force: true });
  fs.mkdirSync(path.dirname(at), { recursive: true });
  const fresh = `${at}.nightshift-new`;
  fs.copyFileSync(from, fresh);
  fs.renameSync(fresh, at);
}

/** Writes the merge to the source. If it can't write all of it, it puts everything back and throws. */
export function writeMerge(dir: string): void {
  const { source, files } = JSON.parse(readFile(path.join(dir, MANIFEST))) as Merged;
  const real = fs.realpathSync.native(source);
  for (const { path: name, before } of files) {
    // A folder that's a link would lead out of the source.
    let folder = path.dirname(path.join(real, name));
    while (!fs.existsSync(folder)) folder = path.dirname(folder);
    if (fs.realpathSync.native(folder).toLowerCase() !== folder.toLowerCase()) throw new Error(`${name} is in a folder that's a link, so the pull request wasn't written to the source.`);
    if (hashAt(path.join(source, name)) !== before) throw new Error(`${name} changed in the source just now, so the pull request wasn't written to it.`);
  }
  fs.writeFileSync(path.join(dir, WRITING), "");
  try {
    for (const [i, file] of files.entries()) put(file.after === null ? null : path.join(dir, "after", String(i)), path.join(source, file.path));
  } catch (e) {
    const left = settleMerge(dir, false);
    throw new Error(`The pull request couldn't be written to the source: ${(e as Error).message}${left.length ? ` These couldn't be put back: ${list(left)}.` : " What was written has been put back."}`);
  }
}

/**
 * Finishes what writeMerge began: all of it if the version is installed, or else back to how it was. Nothing happens
 * if it hadn't begun. It can run twice. Gives the files it left alone, because someone else has changed them since.
 */
export function settleMerge(dir: string, installed: boolean): string[] {
  if (!fs.existsSync(path.join(dir, WRITING))) return [];
  const { source, files } = JSON.parse(readFile(path.join(dir, MANIFEST))) as Merged;
  const left: string[] = [];
  for (const [i, file] of files.entries()) {
    const at = path.join(source, file.path);
    const [from, to, kept] = installed ? [file.before, file.after, "after"] : [file.after, file.before, "before"];
    try {
      fs.rmSync(`${at}.nightshift-new`, { force: true });
      const now = hashAt(at);
      if (now === to) continue;
      if (now === from) put(to === null ? null : path.join(dir, kept, String(i)), at);
      else left.push(file.path);
    } catch {
      left.push(file.path);
    }
  }
  if (!left.length) fs.rmSync(path.join(dir, WRITING), { force: true });
  return left;
}
