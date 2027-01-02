// Keeps what someone changed in Nightshift themselves when a new release comes in. Their own changes are how the
// installed version differs from the release with the same number, so what they're still working on in a source folder
// is never installed, and that folder isn't even looked at.
//   1. Both releases are fetched as tags into a Git folder of its own, and have to be the same as the tested files.
//   2. Git merges three ways: from the old release to the installed version, and from the old release to the new one.
//   3. The updater tests and installs what comes out (see updates.ts). A conflict changes nothing.
import fs from "node:fs";
import path from "node:path";
import { ALSO, ITEMS, releasePaths } from "./release-update.ts";
import { ValidationError } from "./store/validate.ts";
import { emptyRepo, hasCrLf, isolated, type IsolatedGit, isText, list, mergeTrees, oddPath, readBlobs, readTree, withCrLf, withLf } from "./take-in.ts";

/** By path, with slashes. */
export type Files = ReadonlyMap<string, Buffer>;

/** The same lines were changed on both sides. */
export class OwnConflict extends ValidationError {
  readonly files: string[];
  constructor(files: string[]) {
    super([`It conflicts with your own changes in: ${list(files)}.`]);
    this.files = files;
  }
}

export interface Kept {
  /** Everything of the merged version, or null if the release is the same without a merge. */
  files: Files | null;
  /** The files in which it differs from the release. */
  own: string[];
  /** Whether there was anything of their own before. */
  had: boolean;
}

/** They say which programs are watched on someone's PCs, and Git ignores them. Known here, because this has to work without Git. */
const PRIVATE = new Set(["server-watch/watch.json", "server-watch/linux-watch.json"]);
const [BASE, NEXT, OURS, THEIRS] = ["base", "next", "ours", "theirs"].map((name) => `refs/nightshift/${name}`);
const PURPOSE = { cant: "your own changes can't be merged with a release", part: "merging your own changes with the release" };

const isTest = (name: string) => name.startsWith("test/");
const isSame = (a: Buffer, b: Buffer) => a.equals(b) || (isText(a) && isText(b) && withLf(a).equals(withLf(b)));

/**
 * The files of the installed version that differ from its own release. Line ends and private files don't count. A release
 * only has one test, so others can't be judged here. They don't change what runs, so on their own they don't count either.
 */
export function ownChanges(installed: Files, release: Files): string[] {
  return [...new Set([...installed.keys(), ...release.keys()])].sort().filter((name) => {
    const [mine, theirs] = [installed.get(name), release.get(name)];
    if (!ITEMS.includes(name.split("/")[0]) || (PRIVATE.has(name) && !theirs)) return false; // what isn't in ITEMS is never installed
    return mine && theirs ? !isSame(mine, theirs) : !isTest(name);
  });
}

type Tree = Awaited<ReturnType<typeof readTree>>;

/** The files that a version consists of, with all its tests. Throws unless the tag has exactly what was tested and published. */
async function tagged(run: IsolatedGit, ref: string, tag: string, release: Files): Promise<{ tree: Tree; files: Map<string, Buffer> }> {
  const tree = new Map([...(await readTree(run, ref))].filter(([name]) => [...ITEMS, ...ALSO].includes(name.split("/")[0])));
  const odd = [...tree].filter(([name, { mode }]) => !/^100(644|755)$/.test(mode) || oddPath(name)).map(([name]) => name);
  if (odd.length) throw new ValidationError([`${tag} has files that Nightshift can't have: ${list(odd)}.`]);
  const names = [...tree.keys()];
  const blobs = await readBlobs(run, names.map((name) => tree.get(name)!.sha));
  const files = new Map(names.map((name, i) => [name, blobs[i]]));
  const wanted = new Set(releasePaths(names));
  const wrong = [...new Set([...wanted, ...release.keys()])].filter((name) => !wanted.has(name) || !release.has(name) || !isSame(files.get(name)!, release.get(name)!));
  if (wrong.length) throw new ValidationError([`The code on GitHub for ${tag} isn't the same as the file of that release: ${list(wrong)}.`]);
  return { tree, files };
}

/** Those of "names" that the version's own .gitignore leaves out. */
async function ignored(dir: string, run: IsolatedGit, names: string[]): Promise<Set<string>> {
  if (!names.length) return new Set();
  const at = path.join(dir, "ignore");
  fs.mkdirSync(at);
  const rules = [...(await readTree(run, BASE))].filter(([name, { mode }]) => /^100(644|755)$/.test(mode) && name.split("/").at(-1) === ".gitignore" && !oddPath(name.replace(".gitignore", "x")));
  const texts = await readBlobs(run, rules.map(([, { sha }]) => sha));
  for (const [i, [name]] of rules.entries()) {
    fs.mkdirSync(path.dirname(path.join(at, name)), { recursive: true });
    fs.writeFileSync(path.join(at, name), texts[i]);
  }
  const { out } = await run(["-C", at, `--work-tree=${at}`, "check-ignore", "--no-index", "-z", "--stdin"], { input: names.join("\0") + "\0", fine: [0, 1] });
  return new Set(out.toString().split("\0").filter(Boolean));
}

/**
 * Merges the installed version with a release, in "dir". Nothing outside of that is written. Throws an OwnConflict, or a
 * ValidationError if it can't be told what's their own. Any other error can pass by itself, such as a lost connection.
 */
export async function keepOwn(dir: string, { installed, base, next, remote }: { installed: Files; base: { tag: string; files: Files }; next: { tag: string; files: Files }; remote: string }): Promise<Kept> {
  const run = isolated(dir, {}, PURPOSE);
  await emptyRepo(dir, run, remote.startsWith("https://"));
  try {
    await run(["fetch", "--quiet", "--depth=1", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", remote, `+refs/tags/${base.tag}:${BASE}`, `+refs/tags/${next.tag}:${NEXT}`], { minutes: 5 });
  } catch (e) {
    const { message } = e as Error;
    if (/couldn't find remote ref/i.test(message)) throw new ValidationError([`GitHub doesn't have the code of both ${base.tag} and ${next.tag}.`]);
    throw new Error(`The code of the release couldn't be fetched, so it's tried again later. ${message}`);
  }
  const old = await tagged(run, BASE, base.tag, base.files);
  const fresh = await tagged(run, NEXT, next.tag, next.files);

  const added = [...installed.keys()].filter((name) => !old.files.has(name));
  const left = await ignored(dir, run, added);
  const inGit = (name: string, data: Buffer) => {
    const like = old.files.get(name) ?? fresh.files.get(name);
    return !isText(data) ? data : like && hasCrLf(like) ? (hasCrLf(data) ? data : withCrLf(data)) : withLf(data);
  };
  // Files that are only in the source, and tests that a release comes without, were never installed. That's no change.
  const changes: [string, Buffer | null][] = [
    ...[...installed].filter(([name, data]) => !left.has(name) && !(old.files.has(name) && isSame(data, old.files.get(name)!))),
    ...[...old.files.keys()].filter((name) => !installed.has(name) && !isTest(name) && !ALSO.includes(name)).map((name): [string, null] => [name, null]),
  ];
  if (!changes.length) return { files: null, own: [], had: false };
  const strange = changes.map(([name]) => name).filter(oddPath);
  if (strange.length) throw new ValidationError([`These files of your own have names that can't be merged: ${list(strange)}.`]);

  const sha = async (ref: string, kind: string) => (await run(["rev-parse", "--verify", `${ref}^{${kind}}`])).out.toString().trim();
  const commit = (ref: string, from: string) => `commit ${ref}\ncommitter Nightshift <nightshift@localhost> ${Math.floor(Date.now() / 1_000)} +0000\ndata 0\nfrom ${from}\n`;
  const from = await sha(BASE, "commit");
  // The new release as a step from the old one, whatever lies between them on GitHub.
  const parts: (string | Buffer)[] = [commit(THEIRS, from), `M 040000 ${await sha(NEXT, "tree")} ""\n\n`, commit(OURS, from)];
  for (const [name, data] of changes) {
    const blob = data && inGit(name, data);
    if (blob) parts.push(`M ${old.tree.get(name)?.mode ?? "100644"} inline "${name}"\ndata ${blob.length}\n`, blob, "\n");
    else parts.push(`D "${name}"\n`);
  }
  await run(["fast-import", "--quiet", "--force", "--date-format=raw"], { input: Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p) : p))) });
  const { tree, conflicts } = await mergeTrees(run, OURS, THEIRS);
  if (conflicts) throw new OwnConflict(conflicts);

  const merged = new Map([...(await readTree(run, tree))].filter(([name]) => [...ITEMS, ...ALSO].includes(name.split("/")[0])));
  const own = [...new Set([...merged.keys(), ...fresh.tree.keys()])].filter((name) => merged.get(name)?.sha !== fresh.tree.get(name)?.sha).sort();
  if (!own.length) return { files: null, own, had: true };

  const changed = own.filter((name) => merged.has(name));
  const contents = new Map((await readBlobs(run, changed.map((name) => merged.get(name)!.sha))).map((data, i) => [changed[i], data]));
  const files = new Map([...merged.keys()].map((name) => {
    const data = contents.get(name);
    if (!data) return [name, next.files.get(name) ?? fresh.files.get(name)!]; // as it was published
    const was = installed.get(name);
    return [name, was && hasCrLf(was) && isText(data) ? withCrLf(data) : data];
  }));
  // To Windows, Src and src are the same.
  const spelled = new Map<string, string>();
  const clash = new Set<string>();
  for (const name of [...files.keys(), ...left]) {
    const key = name.toLowerCase();
    if (spelled.has(key)) clash.add(name);
    spelled.set(key, name);
  }
  if (clash.size) throw new OwnConflict([...clash]);
  for (const name of left) files.set(name, installed.get(name)!);
  return { files, own, had: true };
}
