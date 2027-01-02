// Updates Nightshift from the folder its source is in, while it's running:
//   1. Takes a private copy of the source, where no routine can reach it. What you look at and approve
//      is that copy, so it's exactly what gets installed.
//   2. Runs its tests, with the Node and packages of the version that's running.
//   3. Waits until no routine is running, and holds back new ones.
//   4. Has the normal installer switch over. That puts the old version back if the new one doesn't start.
// The installer stops this app, so the version that starts afterwards says how it went (see started()).
import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { withoutSecrets } from "./agy.ts";
import { killTree } from "./claude.ts";
import { APP_ROOT, INSTALLED, type Paths, PROGRAM, readFile, SOURCE } from "./config.ts";
import { lineDiff } from "./diff.ts";
import { parseGitHubRepo } from "./github-management.ts";
import { keepOwn, type Kept, ownChanges, OwnConflict } from "./keep-own.ts";
import { type FromLine, type PullInLine, PullLine } from "./pull-line.ts";
import type { KeptRelease } from "./release-publish.ts";
import { ALSO, ASSET, buildRelease, ITEMS, MAX_FILES, newer, publishedFiles, readReleaseAsset, type ReleaseCheck, releaseFiles, releasePaths, releaseUpdate, SMOKE, stageRelease, trackedReleasePaths } from "./release-update.ts";
import { updateFailureDetails } from "./prompt.ts";
import type { Runner } from "./runner.ts";
import type { Db } from "./store/db.ts";
import { type Routines, stamp } from "./store/routines.ts";
import { sameRepo, setStanding, type Standing, standing } from "./role.ts";
import { ValidationError } from "./store/validate.ts";
import { checkLevel, list, type Merged,mergePull, NotLevel, originOf, overlay, type PullToTake, settleMerge, unchangedSince, writeMerge } from "./take-in.ts";
import type { FileChange, Routine } from "./types.ts";

export { ITEMS } from "./release-update.ts";

const NAME = "nightshift-personal";
const LONGEST = 20 * 60_000;
const SMOKE_LIMIT = 15_000;
/** Of how many versions the tested release file is kept, because publishing one is often only possible after the next is installed. */
const KEPT = 5;
const RELEASE_CHECK_EVERY = 6 * 60 * 60_000;
/** How long until it looks again. A release that's to be tried again sooner is on time, also after a restart. */
export const nextReleaseLook = (tryAt: number | undefined, now = Date.now()): number => (tryAt && tryAt > now ? Math.min(tryAt - now + 1_000, RELEASE_CHECK_EVERY) : RELEASE_CHECK_EVERY);
/** Minutes before a release is tried again that couldn't be made ready, such as when npm was offline. One try more than these, and it's over. */
const RELEASE_WAITS = [30, 180];
const RELEASE_TRIES = RELEASE_WAITS.length + 1;
type Smoke = "passed" | "failed" | "timed out";
const FLAG = "--disable-warning=ExperimentalWarning";
/** How often in a row a routine may try to fix an update, so that it can't go on using tokens for one that keeps failing. */
const FIXES = 3;
/** Minutes before the next try, if the one before it ended without having done anything. */
const FIX_WAITS = [2, 5];
/** In bytes, more than preinstall-evidence.mjs ever writes. */
const EVIDENCE_LIMIT = 16_384;
/**
 * How many test files run side by side. Node would use nearly every core, but each file starts several programs itself.
 * Next to your own work and other runs, that was too much, and tests failed that had nothing wrong with them.
 */
export const testsAtOnce = (cores = availableParallelism()): number => Math.max(2, Math.floor(cores / 2));
const tryWords =(n: number) => `This is try ${n} of ${FIXES}.`;

export type UpdateStage = "checking" | "waiting" | "installing";
/** The run that asked for it, or null if you did. */
export type AskedBy = { runId: string; routineId: string } | null;
export type UpdateFile = Pick<FileChange, "path" | "kind" | "diff">;

type TestOutcome = "pass" | "fail" | "skip" | "todo";

interface TestProgress {
  completed: number;
  filesCompleted: number;
  filesTotal: number;
  remainingMs: number | null;
  results: { name: string; status: TestOutcome }[];
}

interface Job {
  id: string;
  version: string;
  stage: UpdateStage;
  by: AskedBy;
  /** The folder of the version that was running, to tell afterwards whether it changed. */
  app: string;
  /** Which release it is, if it comes from GitHub. */
  release?: string;
  /** Its packages are there. What goes wrong before that isn't the fault of the version. */
  ready?: boolean;
  testsPassed?: boolean;
  testEvidence?: string;
  beganAt?: number;
  preinstall?: TestProgress;
  sourceDigest?: string;
  assetDigest?: string;
  stagedSmoke?: Smoke;
  /** Why that didn't pass. Only for the notice, so it isn't part of the evidence that's kept. */
  smokeReason?: string;
  tracked?: string[];
  /** The pull request that this version takes in, and the folder in "updates" with the merge (see take-in.ts). */
  takes?: PullToTake & FromLine & { folder: string };
  /** For a release on a PC where someone had changed Nightshift: the files in which this version differs from it (see keep-own.ts). */
  own?: string[];
  /** You said that the release replaces your own changes. */
  replaces?: boolean;
}

/** What's known about the installed version: the files in which it differs from its release. It only counts for the folder it was found in. */
interface OwnChanges {
  app: string;
  files: string[];
}

/** A release that wasn't installed because of your own changes, and the version that had them. */
interface HeldRelease {
  key: string;
  version: string;
  app: string;
  why: string;
  /** It's sure that this won't pass by itself, so it isn't even looked at again. */
  final: boolean;
}

/** What only counts for one copy, if the source changed and a new one has to be tested. */
const OF_ONE_COPY = ["ready", "testsPassed", "testEvidence", "preinstall", "sourceDigest", "assetDigest", "stagedSmoke", "smokeReason", "tracked"] as const;
/** How often a pull request is merged and tested, if the source keeps changing meanwhile. */
const MERGES = 3;

/** A pull request that's in a version installed here. The commit of that version on main has to name its author. */
export interface TakenIn {
  repo: string;
  number: number;
  sha: string;
  title: string;
  author: string;
  credit: string;
  version: string;
  at: number;
}

const aboutPull = (p: PullToTake) => `pull request #${p.number} by ${p.author}, commit ${p.sha}`;
const creditOf = (p: PullToTake) => `Co-authored-by: ${p.author} <${p.authorId === null ? "" : `${p.authorId}+`}${p.author}@users.noreply.github.com>`;

/** What's kept next to a release file. */
interface Evidence {
  folder: string;
  version: string;
  preinstall: string;
  assetDigest: string;
  stagedSmoke?: Smoke;
}

/** The run that fixes a failed update, which try that is, and the version that failed. */
interface Fixing {
  runId: string;
  n: number;
  version?: string;
}

/** A release that couldn't be made ready: how often that was tried, and when it may be tried again. */
interface ReleaseTry {
  key: string;
  n: number;
  at: number;
}

/** How the last look for a release went. */
export interface ReleaseLook {
  at: number;
  ok: boolean;
  text: string;
  /** A release that was there and wasn't installed, because you only asked what there is. */
  version?: string;
}

export interface UpdaterDeps {
  paths: Paths;
  db: Db;
  runner: Runner;
  routines: Routines;
  /** To look at a pull request again when its turn comes. */
  githubToken?: () => string | null;
  /** These four are only given by tests. The first is how long the tests of an update may take, in ms. */
  testLimit?: number;
  app?: string;
  source?: string | null;
  installed?: boolean;
  /** Also only for tests: where pull requests are fetched from, and what installs a version. */
  remote?: string;
  install?: (folder: string) => Promise<number | null>;
}

function filesIn(root: string, items: string[]): string[] {
  const found: string[] = [];
  const visit = (rel: string) => {
    const stat = fs.lstatSync(path.join(root, rel), { throwIfNoEntry: false });
    if (!stat) return;
    // A link could lead to something that isn't part of the source.
    if (stat.isSymbolicLink()) throw new ValidationError([`${rel} is a link, and an update can only have real files.`]);
    if (stat.isDirectory()) for (const name of fs.readdirSync(path.join(root, rel))) visit(path.join(rel, name));
    else if (stat.isFile()) found.push(rel);
    if (found.length > MAX_FILES) throw new ValidationError([`There are more than ${MAX_FILES} files in it, so it doesn't look like Nightshift's source.`]);
  };
  for (const item of items) visit(item);
  return found.sort();
}

/** SHA-256 of the UTF-8 JSON array of [slash-separated path, file SHA-256] pairs. */
export function sourceManifestDigest(root: string): string {
  const paths = filesIn(root, [...ITEMS, ...ALSO]).map((file) => file.split(path.sep).join("/")).sort();
  const manifest = paths.map((file) => [file, createHash("sha256").update(fs.readFileSync(path.join(root, file))).digest("hex")]);
  return createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
}

function snapshotDigest(folder: string): string | undefined {
  try {
    return sourceManifestDigest(folder);
  } catch {
    // Missing evidence must not change the local install gate.
    return undefined;
  }
}

/** Packages only the recorded paths, and only while the tested snapshot still matches. */
export function testedReleaseAsset(folder: string, tracked: readonly string[], sourceDigest: string): Buffer | undefined {
  try {
    if (sourceManifestDigest(folder) !== sourceDigest) return undefined;
    const asset = buildRelease(folder, tracked);
    if (sourceManifestDigest(folder) === sourceDigest) return asset;
  } catch {} // Packaging is evidence only and cannot block a local install.
}

/** Why the test of a release failed, in a few lines: the test that did and its error, or else the error that stopped it. */
export function smokeReason(output: string, root: string): string {
  // The paths in it are of a temporary folder, as a path or as an address.
  const places = [pathToFileURL(root).href, root, root.replaceAll("\\", "/")];
  const text = places.reduce((t, place) => t.replaceAll(`${place}/`, "").replaceAll(`${place}${path.sep}`, "").replaceAll(place, "."), stripVTControlCharacters(output));
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // Node's own report names a failed test behind a cross, or as "not ok 1 - name".
  const test = lines.map((l) => /^(?:✖|not ok \d+ -) (?!failing tests)(.+?)(?: \([\d.]+ms\))?$/.exec(l)?.[1]).find(Boolean);
  const error = lines.find((l) => /^(?:\[?\w*(?:Error|Exception)\b.*:|error: )/.test(l));
  const said = [test, error].filter(Boolean).join("\n") || lines.slice(-3).join("\n") || "It said nothing.";
  return withoutSecrets(said).slice(0, 500);
}

function preinstallTests(folder: string): string[] {
  const directory = path.join(folder, "test");
  if (!fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return [];
  return fs.readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".test.ts"))
    .map((entry) => `test/${entry.name}`)
    .sort();
}

const span = (ms: number) => (ms < 90_000 ? `${Math.round(ms / 1_000)} s` : `${Math.round(ms / 60_000)} min`);
/** How many of each the notice of stopped tests names. */
const NAMED = 10;

/** Node only knows the number of cases once all files have run. Estimate using completed files. */
export function summarizeTests(progress: string, files: readonly string[], began: number, now = Date.now()): TestProgress {
  const pending = new Set(files);
  const results: TestProgress["results"] = [];
  let completed = 0;
  let lastEnd = began;
  for (const row of progress.split("\n")) {
    try {
      const { at, what, file, name, status } = JSON.parse(row);
      if (what === "end" && pending.delete(file) && Number.isFinite(at)) lastEnd = Math.max(lastEnd, at);
      if (what === "result" && typeof name === "string" && ["pass", "fail", "skip", "todo"].includes(status)) {
        completed++;
        results.push({ name: withoutSecrets(name).slice(0, 300), status });
        if (results.length > 50) results.shift();
      }
    } catch {} // The reporter may still be writing the last line.
  }
  const filesCompleted = files.length - pending.size;
  const sampledMs = lastEnd - began;
  const remainingMs = pending.size && filesCompleted >= 2 && sampledMs >= 1_000
    ? Math.max(1_000, sampledMs * (files.length / filesCompleted) - (now - began))
    : null;
  return { completed, filesCompleted, filesTotal: files.length, remainingMs, results };
}

/** Which test files weren't done when the tests were stopped after "took" ms, from what preinstall-progress.mjs wrote until then. */
export function stoppedTests(progress: string, files: readonly string[], took: number, now = Date.now()): string {
  const begun = new Map<string, number>();
  const ended = new Set<string>();
  const failed: string[] = [];
  for (const row of progress.split("\n")) {
    try {
      const { at, what, file, text } = JSON.parse(row) as { at: number; what: string; file?: string; text?: string };
      if (what === "begin" && file) begun.set(file, at);
      else if (what === "end" && file) ended.add(file);
      else if (what === "fail" && text) failed.push(text);
    } catch {} // the last line may be cut off
  }
  const some = (all: string[]) => [...all.slice(0, NAMED), ...(all.length > NAMED ? [`and ${all.length - NAMED} more`] : [])];
  const open = files.filter((f) => begun.has(f) && !ended.has(f)).sort((a, b) => begun.get(a)! - begun.get(b)!);
  const waiting = files.filter((f) => !begun.has(f) && !ended.has(f));
  return [
    `Preinstall timed out after ${span(took)}: ${files.filter((f) => ended.has(f)).length} of ${files.length} test files were done.`,
    ...(open.length ? ["Not done yet:", ...some(open.map((f) => `  ${f}, at it for ${span(now - begun.get(f)!)}`))] : []),
    ...(waiting.length ? ["Not begun yet:", ...some(waiting.map((f) => `  ${f}`))] : []),
    ...(!open.length && !waiting.length ? ["All files were done, so something kept the test program itself from ending."] : []),
    ...(failed.length ? ["Failed before that:", ...some(failed)] : []),
  ].join("\n");
}

/** What would change in "app" if it became "next". */
export function compare(app: string, next: string): UpdateFile[] {
  const [old, fresh] = [new Set(filesIn(app, ITEMS)), new Set(filesIn(next, ITEMS))];
  return [...new Set([...old, ...fresh])].sort().flatMap((file): UpdateFile[] => {
    const before = old.has(file) ? fs.readFileSync(path.join(app, file)) : null;
    const after = fresh.has(file) ? fs.readFileSync(path.join(next, file)) : null;
    if (before && after && before.equals(after)) return [];
    const isText = [before, after].every((b) => !b?.includes(0));
    return [{ path: file, kind: !before ? "added" : !after ? "deleted" : "changed", diff: isText ? lineDiff(before?.toString("utf8") ?? "", after?.toString("utf8") ?? "") : null }];
  });
}

function versionOf(folder: string): string {
  let json: { name?: unknown; version?: unknown } = {};
  try {
    json = JSON.parse(readFile(path.join(folder, "package.json")) || "{}");
  } catch {} // the next line says what's wrong
  if (json?.name !== NAME) throw new ValidationError([`There's no Nightshift source in ${folder}.`]);
  if (typeof json.version !== "string" || !/^\d+\.\d+\.\d+$/.test(json.version)) throw new ValidationError(["The version in its package.json must look like 1.2.3."]);
  return json.version;
}

export class Updater {
  readonly #d: UpdaterDeps;
  readonly #app: string;
  #job: Job | null = null;
  #liveTests: { file: string; files: string[]; began: number } | null = null;
  /** The pull request that's being fetched and merged, so there's no job yet. */
  #merging: PullToTake | null = null;
  /** The routine that's to fix a failed update, until its run is queued. */
  #fixComing: string | null = null;
  /** Pull requests that the user said yes to, until their turn comes. */
  readonly pulls: PullLine;
  #child: ChildProcess | null = null;
  #closed = false;
  /** Folders in "updates" that a release is being made ready in, before there's a job. */
  #preparing: string[] = [];
  #releaseTimer?: NodeJS.Timeout;
  #releaseStop = new AbortController();

  constructor(deps: UpdaterDeps) {
    this.#d = deps;
    this.#app = deps.app ?? APP_ROOT;
    this.pulls = new PullLine({ db: deps.db, routines: deps.routines, runner: deps.runner, updater: this, githubToken: deps.githubToken, data: deps.paths.data });
    deps.runner.on("change", this.#fixAgain);
    // After that one, so the fix of a failed update is there already when this looks whose turn it is.
    deps.runner.on("change", this.pulls.look);
  }

  get #folder(): string {
    return path.join(this.#d.paths.data, "updates");
  }

  get #log(): string {
    return path.join(this.#folder, "install.log");
  }

  #at(id: string): string {
    if (!/^[\w-]+$/.test(id)) throw new ValidationError(["That isn't an update."]);
    return path.join(this.#folder, id);
  }

  get busy(): boolean {
    return this.#job !== null || this.#merging !== null;
  }

  /** The pull request that's being merged, tested or installed now. */
  get taking(): PullToTake | null {
    return this.#job ? (this.#job.takes ?? null) : this.#merging;
  }

  get fixComing(): string | null {
    return this.#fixComing;
  }

  /** What this Nightshift is for. */
  get standing(): Standing {
    return standing(this.#d.db);
  }

  setStanding(role: unknown, repo: unknown, fork?: unknown): void {
    setStanding(this.#d.db, role, repo, fork);
    this.#d.runner.emit("change");
  }

  /** The repository that the source comes from, as its own Git says. */
  get origin(): string | null {
    return this.source && originOf(this.source);
  }

  /** The newest pull requests that were taken in, newest first. */
  get takenIn(): TakenIn[] {
    return JSON.parse(this.#d.db.setting("takenIn") || "[]");
  }

  /** The folder you've set, or else the one it was installed from. */
  get source(): string | null {
    return this.#d.db.setting("updateSource") || (this.#d.source === undefined ? SOURCE : this.#d.source);
  }

  setSource(folder: string): void {
    if (folder && !path.isAbsolute(folder)) throw new ValidationError(["Enter the full path of the folder."]);
    if (folder) versionOf(folder);
    this.#d.db.setSetting("updateSource", folder);
  }

  /** Whether a routine is started to fix an update that failed. */
  get fixes(): boolean {
    return this.#d.db.setting("fixUpdates") !== "no";
  }

  set fixes(on: boolean) {
    this.#d.db.setSetting("fixUpdates", on ? "yes" : "no");
  }

  /** Whether it updates from the releases of a GitHub repository. Until you choose, an environment variable can say so. */
  get releases(): { on: boolean; repo: string } {
    const { db } = this.#d;
    const given = process.env.NIGHTSHIFT_RELEASE_REPO ?? "";
    const chosen = db.setting("releaseUpdates");
    return { on: chosen ? chosen === "yes" : !!given, repo: db.setting("releaseRepo") || given };
  }

  setReleases(on: boolean, repo: string): void {
    const name = repo ? parseGitHubRepo(repo) : "";
    if (name === undefined) throw new ValidationError(["Enter the repository as owner/repository, like octocat/hello-world."]);
    if (on && !name) throw new ValidationError(["Enter the repository first, as owner/repository."]);
    const { db, runner } = this.#d;
    db.transaction(() => {
      db.setSetting("releaseUpdates", on ? "yes" : "no");
      db.setSetting("releaseRepo", name);
      db.setSetting("releaseCheck", "");
    });
    this.#watchReleases(1_000);
    runner.emit("change");
  }

  get #releaseTry(): ReleaseTry | null {
    return JSON.parse(this.#d.db.setting("releaseTry") || "null");
  }

  get #fixing(): Fixing | null {
    return JSON.parse(this.#d.db.setting("fixingUpdate") || "null");
  }

  /** The release that this version's own changes kept from being installed. */
  get #held(): HeldRelease | null {
    const held = JSON.parse(this.#d.db.setting("releaseHeld") || "null") as HeldRelease | null;
    return held?.app === path.basename(this.#app) && held.key.startsWith(`${this.releases.repo}@`) ? held : null;
  }

  /** The version of a release that failed here and is still newer than this one. */
  #failedRelease(): string | null {
    for (const key of [this.#d.db.setting("releaseAttempt"), this.#releaseTry?.key, this.#held?.key]) {
      const [, repo, version] = /^(.+)@([\d.]+):/.exec(key ?? "") ?? [];
      if (repo && repo === this.releases.repo && newer(version, versionOf(this.#app))) return version;
    }
    return null;
  }

  /** Looks for the release again that failed, because you asked for it. */
  retryRelease(): void {
    if (!this.releases.on) throw new ValidationError(["Turn on updates from GitHub releases first."]);
    if (this.busy) throw new ValidationError(["An update is being installed already."]);
    if (!this.#failedRelease()) throw new ValidationError(["There's no release that failed here, so there's nothing to try again."]);
    for (const key of ["releaseAttempt", "releaseTry", "releaseCheck", "releaseHeld"]) this.#d.db.setSetting(key, "");
    this.#watchReleases(1_000);
    this.#d.runner.emit("change");
  }

  /** Installs the release over your own changes. Only you can ask for that, for this release and the version you have now. */
  replaceOwn(version: unknown): void {
    const held = this.#held;
    if (!this.releases.on) throw new ValidationError(["Turn on updates from GitHub releases first."]);
    if (this.busy) throw new ValidationError(["An update is being installed already."]);
    if (!held || held.version !== version) throw new ValidationError(["That release isn't waiting because of your own changes any more. Look at the page again."]);
    this.#d.db.setSetting("releaseReplaces", JSON.stringify({ key: held.key, app: held.app }));
    this.retryRelease();
  }

  /**
   * Looks for a release once because you asked, also if it doesn't do that by itself. It only installs the version that
   * "install" names, which is the one you saw, and then also if that one failed here before.
   */
  async lookNow(install?: string): Promise<void> {
    const { repo } = this.releases;
    if (!this.#installed) throw new ValidationError(["This copy runs straight from its source, so there's nothing to install. Run install.cmd once, then it can update itself."]);
    if (!repo) throw new ValidationError(["Enter the repository under From GitHub first, as owner/repository."]);
    if (this.busy) throw new ValidationError(["An update is being installed already."]);
    let version: string | undefined;
    try {
      const text = await this.#checkRelease(repo, AbortSignal.timeout(300_000), this.#testBase, (_key, found) => {
        version = found;
        return found === install ? null : `Version ${found} is out.`;
      });
      if (this.#closed) return;
      if (text === null) throw new ValidationError(["Something else changed meanwhile, so nothing was installed. Look again."]);
      this.#sayRelease(true, text, this.busy ? undefined : version);
    } catch (error) {
      if (error instanceof ValidationError || this.#closed) throw error;
      this.#releaseProblem(error as Error);
      return;
    }
    if (install && version !== install) throw new ValidationError([version ? `Version ${version} is the newest one now, so ${install} wasn't installed.` : `Version ${install} isn't there any more.`]);
  }

  /** Why a release isn't tried now, or null if it may be. */
  #holdsBack(key: string, version: string): string | null {
    if (key === this.#d.db.setting("releaseAttempt")) return `Version ${version} was tried already, so it isn't installed again by itself.`;
    const held = this.#held;
    if (held?.key === key && held.final) return `Version ${version} wasn't installed. ${held.why}`;
    const last = this.#releaseTry;
    return last?.key === key && last.at > Date.now() ? `Version ${version} couldn't be made ready, so it's tried again later, ${RELEASE_TRIES} times at most.` : null;
  }

  /** What comes after a release that failed. Only what may pass by itself is tried again, and not for ever. */
  #releaseFailed(job: Job, key: string): string {
    const { db } = this.#d;
    const byHand = "You can try it again under Settings, under Updates.";
    const last = this.#releaseTry;
    db.setSetting("releaseTry", "");
    if (job.own?.length && job.ready) {
      const why = `It was tested with your own changes in ${list(job.own)}.`;
      db.setSetting("releaseHeld", JSON.stringify({ key, version: job.version, app: job.app, why, final: true } satisfies HeldRelease));
      db.setSetting("releaseAttempt", ""); // that would also hold it back once you've installed a version that fits
      return `${why} They may be the cause, so nothing is tried again by itself and no routine is started. ${this.#mergeByHand()}`;
    }
    if (job.stage !== "checking" || job.ready) return `It isn't tried again by itself. ${byHand}`;
    const n = last?.key === key ? last.n + 1 : 1;
    if (n >= RELEASE_TRIES) return `That was try ${n} of ${RELEASE_TRIES}, so it isn't tried again by itself. ${byHand}`;
    const minutes = RELEASE_WAITS[n - 1];
    db.setSetting("releaseAttempt", "");
    db.setSetting("releaseTry", JSON.stringify({ key, n, at: Date.now() + minutes * 60_000 } satisfies ReleaseTry));
    if (!this.releases.on) return "";
    this.#watchReleases(minutes * 60_000 + 1_000);
    return `That may pass by itself, so it's tried again in ${minutes < 60 ? `${minutes} minutes` : `${minutes / 60} hours`}. That's try ${n + 1} of ${RELEASE_TRIES}. ${byHand}`;
  }

  /** How to get the newest version into the source folder, in words. In a contributor's clone, the main repository is called upstream. */
  get #mergeCommands(): string {
    const { source } = this;
    const main = this.releases.repo || this.standing.repo;
    const remote = source && main && !sameRepo(originOf(source, "upstream") ?? "", main) && sameRepo(originOf(source) ?? "", main) ? "origin" : "upstream";
    return `\`git fetch ${remote}\` and \`git merge ${remote}/main\``;
  }

  #mergeByHand(): string {
    return `To solve it, commit your work in ${this.source ? `\`${this.source}\`` : "your clone"}, run ${this.#mergeCommands} there, and solve what Git or the tests report. Then press **Install** under **Settings**, **Updates**. If you don't need your changes any more, you can have the release replace them there.`;
  }

  get #installed(): boolean {
    return this.#d.installed ?? INSTALLED;
  }

  #check(): string {
    if (!this.#installed) throw new ValidationError(["This copy runs straight from its source, so there's nothing to install. Run install.cmd once, then it can update itself."]);
    if (!this.source) throw new ValidationError(["It isn't known where Nightshift's source is. Enter the folder under Settings."]);
    return this.source;
  }

  /** For the Settings page. */
  look(): { own: string[] | null; held: { version: string; why: string } | null; older: boolean; source: string | null; version: string | null; files: string[]; problem: string | null; stage: UpdateStage | null; fixes: boolean; standing: Standing & { suggested: string; upstream: string; origin: string | null }; releases: { on: boolean; repo: string; last: ReleaseLook | null; failed: string | null; found: string | null }; taking: { number: number; author: string } | null; pulls: PullInLine[] } {
    const last = JSON.parse(this.#d.db.setting("releaseCheck") || "null") as ReleaseLook | null;
    const { source, origin } = this;
    // In a contributor's clone, origin is their fork, and the main repository goes by the name upstream.
    const upstream = (source && originOf(source, "upstream")) ?? this.releases.repo;
    const own = JSON.parse(this.#d.db.setting("ownChanges") || "null") as OwnChanges | null;
    const held = this.#held;
    const waits = held && newer(held.version, versionOf(this.#app)) ? { version: held.version, why: held.why } : null;
    const base = { own: own?.app === path.basename(this.#app) ? own.files : null, held: waits, older: false, source, version: null, files: [], stage: this.#job?.stage ?? null, fixes: this.fixes, standing: { ...this.standing, suggested: origin ?? this.releases.repo, upstream, origin }, releases: { ...this.releases, last, failed: this.#failedRelease(), found: (last?.version && newer(last.version, versionOf(this.#app))) || null }, taking: this.#job?.takes ? { number: this.#job.takes.number, author: this.#job.takes.author } : null, pulls: this.pulls.list() };
    try {
      const source = this.#check();
      const version = versionOf(source);
      return { ...base, version, older: this.#isOlder(version), files: compare(this.#app, source).map((f) => f.path), problem: null };
    } catch (e) {
      return { ...base, problem: (e as Error).message };
    }
  }

  progress() {
    const job = this.#job;
    if (!job) {
      // Keep the result through a successful restart and after a failed attempt.
      return JSON.parse(this.#d.db.setting("lastUpdateProgress") || "null") as {
        version: string; elapsedMs: number | null; tests: TestProgress | null;
        stage: "succeeded" | "failed"; detail: string;
      } | null;
    }
    const live = this.#liveTests;
    return {
      version: job.version,
      stage: job.stage === "checking" ? live ? "testing" : job.preinstall ? "verifying" : "preparing" : job.stage,
      elapsedMs: job.beganAt === undefined ? null : Math.max(0, Date.now() - job.beganAt),
      tests: live ? summarizeTests(readFile(live.file), live.files, live.began) : job.preinstall ?? null,
    };
  }

  #isOlder(version: string): boolean {
    return newer(versionOf(this.#app), version) !== null;
  }

  /** Throws if installing this version would undo an update. */
  #notOlder(version: string): void {
    if (!this.#isOlder(version)) return;
    throw new ValidationError([`That's version ${version}, and ${versionOf(this.#app)} is installed, so installing it would undo an update. Get the newest version into the source folder first: commit what's there, then run ${this.#mergeCommands} there. Only the user can install an older version, under Settings, Updates.`]);
  }

  /** Takes the private copy. Nothing in it has run yet. "older" says that you know it's older than what's installed. */
  prepare(older = false): { id: string; from: string; version: string; files: UpdateFile[]; tests: boolean } {
    const source = this.#check();
    const version = versionOf(source);
    if (!older) this.#notOlder(version);
    const id = `${stamp()}-${randomBytes(4).toString("hex")}`;
    const to = this.#at(id);
    try {
      let tracked: string[] = [];
      try {
        tracked = trackedReleasePaths(source);
      } catch {} // A local install can proceed without Git evidence.
      this.#copy(source, to);
      try {
        if (tracked.length) fs.writeFileSync(path.join(to, ".release-inputs.json"), JSON.stringify(tracked), { flag: "wx" });
      } catch {} // A local install can proceed without a recorded path list.
      const files = compare(this.#app, to);
      if (!files.length) throw new ValidationError(["The source is the same as the version that's running, so there's nothing to install."]);
      return { id, from: versionOf(this.#app), version, files, tests: preinstallTests(to).length > 0 };
    } catch (e) {
      this.discard(id);
      throw e;
    }
  }

  /** Throws if this Nightshift can't take in pull requests of this repository. One that may only has to wait for its turn. */
  mayTakeIn(repo: string): void {
    const { role, repo: main } = this.standing;
    if (role !== "main") throw new ValidationError([`${role ? "This isn't the main Nightshift" : "It hasn't been chosen yet what this Nightshift is for"}, and only the main one takes in pull requests. Only the user can change that, under Settings, Updates.`]);
    if (!sameRepo(main, repo)) throw new ValidationError([`The main repository is ${main}, so only its pull requests can be taken in.`]);
    this.#check();
  }

  /** Throws unless the source folder's Git is at this commit, which is the newest on main. */
  checkLevel(main: string): Promise<void> {
    return checkLevel(this.#check(), main);
  }

  /**
   * Merges a pull request with the source in a folder of its own, and then tests and installs that like any update.
   * The source itself only changes once the tests have passed. Call it only with the user's yes for this commit, and
   * when it's its turn (see pull-line.ts). "check" throws if it isn't wanted any more once it's merged.
   */
  async takeIn(pull: PullToTake & FromLine, token: string, by: AskedBy, check: () => void = () => {}): Promise<{ id: string; version: string; files: string[] }> {
    this.mayTakeIn(pull.repo);
    if (this.busy) throw new ValidationError(["An update is being installed already. Take in the pull request after that."]);
    const folder = `take-in-${stamp()}-${randomBytes(4).toString("hex")}`;
    this.#merging = pull;
    try {
      const merged = await this.#merge(pull, folder, token);
      if (this.#closed) throw new ValidationError(["Nightshift was closed."]);
      check();
      const id = this.#stage(folder, merged);
      try {
        this.start(id, by, undefined, { ...pull, folder });
      } catch (e) {
        this.discard(id);
        throw e;
      }
      return { id, version: merged.version, files: merged.files.map((f) => f.path) };
    } catch (e) {
      this.discard(folder);
      throw e;
    } finally {
      this.#merging = null;
      if (!this.#job && !this.#closed) this.#d.runner.release(); // what waited for this can start
    }
  }

  #merge(pull: PullToTake, folder: string, token: string): Promise<Merged> {
    const next = (found: string[]) => {
      const highest = [versionOf(this.#app), ...found].reduce((a, b) => newer(b, a) ?? a);
      const [major, minor, patch] = highest.split(".").map(Number);
      return `${major}.${minor}.${patch + 1}`;
    };
    return mergePull(this.#at(folder), this.#check(), pull, token, next, this.#d.remote);
  }

  /** Makes the copy that's tested and installed: the source, with the merge over it. */
  #stage(folder: string, merged: Merged): string {
    const id = `${stamp()}-${randomBytes(4).toString("hex")}`;
    const to = this.#at(id);
    try {
      this.#copy(merged.source, to);
      overlay(this.#at(folder), merged, to, [...ITEMS, ...ALSO]);
      fs.writeFileSync(path.join(to, ".release-inputs.json"), JSON.stringify(releasePaths(merged.names)), { flag: "wx" });
      if (versionOf(to) !== merged.version) throw new Error("The merged copy has another version than it should.");
      if (!preinstallTests(to).length) throw new ValidationError(["The source has no tests, and a pull request is only taken in if they pass."]);
      return id;
    } catch (e) {
      this.discard(id);
      throw e;
    }
  }

  #copy(source: string, to: string): void {
    for (const file of filesIn(source, [...ITEMS, ...ALSO])) {
      fs.mkdirSync(path.dirname(path.join(to, file)), { recursive: true });
      fs.copyFileSync(path.join(source, file), path.join(to, file));
    }
  }

  /** What a copy that hasn't been installed yet would change. */
  changes(id: string): UpdateFile[] {
    const folder = this.#at(id);
    if (!fs.existsSync(folder)) throw new ValidationError(["That update isn't there any more."]);
    return compare(this.#app, folder);
  }

  discard(id: string): void {
    try {
      fs.rmSync(this.#at(id), { recursive: true, force: true });
    } catch {} // the next start tidies up
  }

  /** Tests and installs a copy. It goes on by itself, and the inbox gets the outcome. "release" says which one it is, if it's from GitHub, and "takes" which pull request is in it. "about" is what became of your own changes. */
  start(id: string, by: AskedBy, release?: string, takes?: Job["takes"], about: Pick<Job, "own" | "replaces"> = {}): void {
    if (this.#job) throw new ValidationError([`Version ${this.#job.version} is being installed already. Wait until that's done.`]);
    if (this.#merging && !takes) throw new ValidationError([`Pull request #${this.#merging.number} is being merged with the source right now. Wait until it's installed.`]);
    const folder = this.#at(id);
    if (!fs.existsSync(folder)) throw new ValidationError(["That update isn't there any more. Ask for it again."]);
    const job: Job = { id, version: versionOf(folder), beganAt: Date.now(), stage: "checking", by, app: path.basename(this.#app), release, takes, ...about };
    // A routine's update can wait for your yes while a release gets installed.
    if (by && !takes) this.#notOlder(job.version);
    this.#job = job;
    this.#dropFix(job);
    this.#go("checking");
    void this.#work(job, folder).catch((e: Error) => {
      if (this.#closed) return; // the next start tells you
      const left = this.#settle(job, false);
      // Main moved on during its tests and the source folder followed, so it starts over with the main of then.
      const again = this.#again(job, e instanceof NotLevel && !left);
      this.#job = null;
      this.discard(job.id);
      this.#tell(job, false, left + e.message, { broken: !again, left: !!left, again });
      this.#d.runner.emit("change");
      this.#d.runner.release();
    });
  }

  /** Ends an update that didn't get installed. If "may" says so, its pull request goes back in line, unless that has happened too often. */
  #again(job: Job, may: boolean): boolean {
    const { db } = this.#d;
    let again = false;
    db.transaction(() => {
      if (may && job.takes && job.by) {
        const { folder: _, ...pull } = job.takes;
        again = this.pulls.putBack(pull, job.by);
      }
      db.setSetting("updating", "");
    });
    return again;
  }

  /** Whether a pull request's commit waits for its turn, is being tested, or is in the source already. */
  handles(repo: string, number: number, sha: string): boolean {
    return [...this.pulls.list(), this.taking, ...this.takenIn].some((p) => p?.number === number && p.sha.toLowerCase() === sha.toLowerCase() && sameRepo(p.repo, repo));
  }

  #go(stage: UpdateStage): void {
    this.#job!.stage = stage;
    this.#d.db.setSetting("updating", JSON.stringify(this.#job));
    this.#d.runner.emit("change");
  }

  /** Finishes writing a pull request to the source, or puts the source back. Says what it couldn't do. */
  #settle(job: Job, installed: boolean): string {
    if (!job.takes) return "";
    const { folder } = job.takes;
    let problem: string;
    try {
      const left = settleMerge(this.#at(folder), installed);
      if (!left.length) {
        this.discard(folder);
        return "";
      }
      problem = `These files of the source had changed meanwhile, so they were left as they are: ${left.join(", ")}.`;
    } catch (e) {
      problem = `The source couldn't be ${installed ? "finished" : "put back"}: ${(e as Error).message}`;
    }
    this.#d.db.setSetting("keptMerge", folder); // tidy() leaves it, because it has the files from before
    return `${problem} What they were before and after the pull request is in ${this.#at(folder)}.\n\n`;
  }

  /** A pull request goes to the source once its tests have passed and nothing runs. If the source has changed, that's merged and tested first. */
  async #work(job: Job, folder: string): Promise<void> {
    for (let n = 1; ; n++) {
      await this.#test(job, folder);
      if (this.#closed) return;
      this.#go("waiting");
      await this.#idle();
      if (this.#closed) return;
      if (!job.takes) break;
      const at = this.#at(job.takes.folder);
      if (await unchangedSince(JSON.parse(readFile(path.join(at, "merge.json"))) as Merged)) {
        if (this.#closed) return;
        writeMerge(at);
        break;
      }
      if (n === MERGES) throw new Error(`The source changed each of the ${MERGES} times that the pull request had been tested with it, so it wasn't installed and the source stays as it is.`);
      this.#d.runner.release();
      // Everything of the pull request is there already, so this doesn't need the token.
      const merged = await this.#merge(job.takes, job.takes.folder, "");
      if (this.#closed) return;
      const id = this.#stage(job.takes.folder, merged);
      this.discard(job.id);
      for (const key of OF_ONE_COPY) delete job[key];
      Object.assign(job, { id, version: merged.version });
      folder = this.#at(id);
      this.#go("checking");
    }
    if (job.sourceDigest && snapshotDigest(folder) !== job.sourceDigest) {
      delete job.sourceDigest;
      delete job.assetDigest;
    }
    this.#go("installing");
    const code = await (this.#d.install ?? ((at) => this.#install(at)))(folder);
    // If it had worked, this process would be gone by now.
    throw new Error(`The installer stopped (code ${code}), and the version you had is still running.\n\n${this.#said()}`);
  }

  async #test(job: Job, folder: string): Promise<void> {
    let tracked: string[] = [];
    try {
      const saved: unknown = JSON.parse(readFile(path.join(folder, ".release-inputs.json")) || "[]");
      if (Array.isArray(saved) && saved.length <= MAX_FILES && saved.every((name) => typeof name === "string")) tracked = saved;
    } catch {} // A local install can proceed without a recorded path list.
    for (const part of ["runtime", "node_modules"]) await fs.promises.cp(path.join(this.#app, part), path.join(folder, part), { recursive: true });
    // Preinstall tests start their own runner, including when the app was launched by an installer test.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(NIGHTSHIFT_|NODE_TEST_CONTEXT$)/i.test(k)));
    const beforeSetup = preinstallTests(folder).length ? snapshotDigest(folder) : undefined;
    const ready = await this.#run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(folder, "scripts", "setup.ps1")], folder, env);
    if (ready.code !== 0) throw new Error(`Its packages couldn't be installed, so nothing has changed.\n\n${ready.output}`);
    job.ready = true;
    const files = preinstallTests(folder);
    const beforeTests = beforeSetup && files.length ? snapshotDigest(folder) : undefined;
    if (files.length) {
      const evidence = path.join(folder, ".preinstall-evidence");
      const progress = path.join(folder, ".preinstall-progress");
      const reporter = (name: string) => pathToFileURL(path.join(this.#app, "src", name)).href;
      const args = [FLAG, "--test", `--test-concurrency=${testsAtOnce()}`, "--test-reporter=tap", "--test-reporter-destination=stdout",
        `--test-reporter=${reporter("preinstall-evidence.mjs")}`, `--test-reporter-destination=${evidence}`,
        `--test-reporter=${reporter("preinstall-progress.mjs")}`, `--test-reporter-destination=${progress}`, ...files];
      const began = Date.now();
      this.#liveTests = { file: progress, files, began };
      const tests = await this.#run(path.join(folder, "runtime", "node", "node.exe"), args, folder, env, this.#d.testLimit).finally(() => {
        job.preinstall = { ...summarizeTests(readFile(progress), files, began), remainingMs: null };
        this.#liveTests = null;
      });
      if (tests.timedOut) {
        // Whatever evidence there is now is only a part, so it isn't kept and can't count as passed.
        const done = stoppedTests(readFile(progress), files, Date.now() - began);
        throw new Error(`Its tests weren't done in time and were stopped, so it wasn't installed and nothing has changed. That's a timeout and not a failed test: something hung, or the PC was too busy.\n\n${done}`);
      }
      // The reporter writes once, with a bounded summary. Evidence is optional
      // and never determines whether a candidate passes the exit-code gate.
      try {
        const fd = fs.openSync(evidence, "r");
        try {
          const buffer = Buffer.alloc(EVIDENCE_LIMIT);
          const bytes = fs.readSync(fd, buffer);
          if (bytes < buffer.length) job.testEvidence = buffer.toString("utf8", 0, bytes) || undefined;
        } finally {
          fs.closeSync(fd);
        }
      } catch {} // No evidence if the reporter couldn't finish.
      if (tests.code !== 0) {
        // The end of the log is mostly tests that passed, so it's only worth showing if it isn't known which one failed.
        const named = /^fail /m.test(job.testEvidence ?? "");
        throw new Error(`Its tests failed, so it wasn't installed and nothing has changed.${named ? "" : `\n\n${tests.output}`}`);
      }
    }
    if (this.#closed) return;
    job.testsPassed = files.length > 0;
    if (beforeTests && beforeTests === beforeSetup && /^Preinstall outcomes: [1-9]\d* passed, 0 failed, \d+ skipped, \d+ todo\.($|\r?\n)/.test(job.testEvidence ?? "") &&
        beforeTests === snapshotDigest(folder)) {
      job.sourceDigest = beforeTests;
      if (tracked.length) await this.#package(job, folder, tracked, beforeTests, env);
    }
  }

  async #package(job: Job, folder: string, tracked: string[], sourceDigest: string, env: NodeJS.ProcessEnv): Promise<void> {
    const asset = testedReleaseAsset(folder, tracked, sourceDigest);
    if (!asset) return;
    try {
      const assetDigest = createHash("sha256").update(asset).digest("hex");
      const evidence = path.join(folder, ".release-evidence");
      fs.mkdirSync(evidence);
      const file = path.join(evidence, ASSET);
      fs.writeFileSync(file, asset, { flag: "wx" });
      const smoke = await this.#smoke(folder, file, assetDigest, env);
      job.stagedSmoke = smoke.outcome;
      job.smokeReason = smoke.reason;
      job.assetDigest = assetDigest;
      job.tracked = tracked;
    } catch {} // Evidence cannot block a local install.
  }

  async #smoke(folder: string, file: string, digest: string, env: NodeJS.ProcessEnv): Promise<{ outcome: Smoke; reason?: string }> {
    let staged: string | undefined;
    try {
      const bytes = readReleaseAsset(file, digest);
      // Keep the fresh source tree separate. Node resolves its dependencies from the
      // already set up snapshot's node_modules, one directory above the staged tree.
      staged = fs.mkdtempSync(path.join(folder, ".release-smoke-"));
      stageRelease(staged, JSON.parse(bytes.toString("utf8")), [...ITEMS, ...ALSO], MAX_FILES);
      const node = path.join(folder, "runtime", "node", "node.exe");
      const run = await this.#run(node, [FLAG, "--test", "--test-isolation=none", SMOKE], staged, env, SMOKE_LIMIT);
      if (run.timedOut) return { outcome: "timed out", reason: `It wasn't done after ${SMOKE_LIMIT / 1_000} seconds.` };
      return run.code === 0 && !this.#closed ? { outcome: "passed" } : { outcome: "failed", reason: smokeReason(run.output, staged) };
    } catch (e) {
      return { outcome: "failed", reason: smokeReason((e as Error).message, staged ?? folder) };
    } finally {
      if (staged) await fs.promises.rm(staged, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  }

  #keepRelease(job: Job): string | undefined {
    if (!job.assetDigest || !job.sourceDigest || !job.testsPassed) return;
    try {
      if (versionOf(this.#app) !== job.version) return;
      const name = `release-${job.id}`;
      const retained = this.#at(name);
      const pending = path.join(this.#at(job.id), ".release-evidence");
      const alreadyMoved = fs.existsSync(retained);
      const evidence = alreadyMoved ? retained : pending;
      readReleaseAsset(path.join(evidence, ASSET), job.assetDigest);
      if (!alreadyMoved) {
        if (job.tracked) {
          fs.writeFileSync(path.join(pending, "evidence.json"), JSON.stringify({
            attempt: job.id, version: job.version, preinstall: "passed", sourceDigest: job.sourceDigest,
            assetDigest: job.assetDigest, tracked: job.tracked, stagedSmoke: job.stagedSmoke,
          }, null, 2) + "\n");
        }
        fs.renameSync(pending, retained);
      }
      return name;
    } catch {
      // Missing or changed bytes cannot produce a passing notice.
      return undefined;
    }
  }

  /** The release files that are kept, newest first. */
  #keptReleases(): Evidence[] {
    const names = fs.existsSync(this.#folder) ? fs.readdirSync(this.#folder).filter((name) => name.startsWith("release-")) : [];
    return names.sort().reverse().flatMap((folder) => {
      try {
        return [{ ...(JSON.parse(readFile(path.join(this.#folder, folder, "evidence.json"))) as Evidence), folder }];
      } catch {
        return []; // without evidence it can't be published
      }
    });
  }

  /** The tested file of a version that was installed here, to publish it. Throws if it may not be. */
  keptRelease(version: string): KeptRelease {
    const kept = this.#keptReleases().filter((k) => k.version === version);
    if (!kept.length) throw new ValidationError([`There's no tested file of Nightshift ${version} on this PC. Nightshift keeps those of the last ${KEPT} versions that it tested and installed from a Git checkout.`]);
    const passed = kept.find((k) => k.preinstall === "passed" && k.stagedSmoke === "passed");
    if (!passed) throw new ValidationError([`The release file of Nightshift ${version} didn't pass its own test (${kept[0].stagedSmoke ?? "no result"}), so it can't be published. The notice of its installation says why.`]);
    let data: Buffer;
    try {
      data = readReleaseAsset(path.join(this.#folder, passed.folder, ASSET), passed.assetDigest);
    } catch {
      throw new ValidationError([`The kept file of Nightshift ${version} is gone or isn't the one that was tested any more, so it can't be published.`]);
    }
    return { version, digest: passed.assetDigest, data };
  }

  #run(exe: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, limit = LONGEST): Promise<{ code: number | null; output: string; timedOut: boolean }> {
    return new Promise((resolve, reject) => {
      if (this.#closed) return reject(new Error("Nightshift was closed."));
      const child = spawn(exe, args, { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      this.#child = child;
      let output = "";
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => (output = (output + d).slice(-4_000)));
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        output += "\n\nIt took too long and was stopped.";
        killTree(child);
      }, limit);
      child.once("error", (e) => {
        clearTimeout(timer);
        this.#child = null;
        reject(e);
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        this.#child = null;
        setTimeout(() => resolve({ code, output: output.trim(), timedOut }), 200); // for the last of its output
      });
    });
  }

  /** Resolves once nothing is running. From that moment on, nothing new starts. */
  #idle(): Promise<void> {
    const { runner } = this.#d;
    return new Promise((resolve) => {
      const look = () => {
        if (runner.working || this.#closed) return;
        runner.off("change", look);
        runner.hold();
        resolve();
      };
      runner.on("change", look);
      look();
    });
  }

  /** In a process of its own, because the installer stops this one halfway. */
  #install(folder: string): Promise<number | null> {
    return new Promise((resolve, reject) => {
      const args = [path.join(folder, "scripts", "install.ps1"), PROGRAM, this.#d.paths.data, this.source ?? folder, this.#log];
      const child = spawn(process.execPath, [FLAG, path.join(this.#app, "src", "install.ts"), ...args], { cwd: this.#app, detached: true, windowsHide: true, stdio: "ignore" });
      child.once("error", reject);
      child.once("exit", resolve);
      child.unref();
    });
  }

  #said(): string {
    return readFile(this.#log).trim().slice(-3_000) || "The installer said nothing.";
  }

  /** The routine that fixes a failed update: the one that asked for it, or if you did, one that may update Nightshift. */
  #fixer(by: AskedBy): Routine | null {
    const { db, routines } = this.#d;
    const may = routines.all().flatMap((r) => (r.ok && r.routine.updates !== "refuse" && r.routine.enabled && r.routine.approved && !db.pauseOf(r.routine.id) ? [r.routine] : []));
    if (by) return may.find((r) => r.id === by.routineId) ?? null;
    return may.find((r) => r.updates === "allow") ?? may[0] ?? null;
  }

  /** Starts a run that fixes a failed update, and says so for the inbox. */
  #fix(job: Job, notice: string): { routineId: string | null; words: string } {
    const { db, runner } = this.#d;
    if (!this.fixes) return { routineId: null, words: "" };
    const routine = this.#fixer(job.by);
    if (!routine) return { routineId: null, words: job.by ? "" : "No routine that's turned on may update Nightshift, so none was started to fix it." };
    const last = this.#fixing;
    const n = last && last.runId === job.by?.runId ? last.n + 1 : 1;
    if (n > FIXES) return { routineId: routine.id, words: `${routine.name} has tried to fix it ${FIXES} times in a row, so it isn't started again by itself.` };

    const cause = [
      `Nightshift ${job.version} didn't get installed. This run is only for fixing that, so leave the rest of your task for another time.`,
      `- The source is in \`${this.source}\`. Find the cause there before you change anything. It may be a test that only fails now and then, and not the update. Then make that test reliable.\n- Never remove, skip or weaken a test just to get past it.\n- When it's fixed, call install_update.\n- If you can't find the cause, or only the user can solve it, don't install anything and say in your report what you found.`,
      tryWords(n),
      updateFailureDetails(notice),
    ].join("\n\n");
    const over = () => {
      runner.off("change", start);
      this.#fixComing = null;
    };
    const start = () => {
      if (this.#closed || (this.#job && !this.#job.release)) return over(); // another update of the source is on its way already
      try {
        const run = runner.queue(routine.id, "update", { cause });
        if (!run) return; // it's still busy, so try again when something changes
        db.setSetting("fixingUpdate", JSON.stringify({ runId: run.id, n, version: job.version } satisfies Fixing));
      } catch (e) {
        console.error(`Couldn't start "${routine.name}" to fix the update:`, e);
      }
      over();
    };
    this.#fixComing = routine.id;
    // Let #tell record the outcome before a fix run is queued.
    runner.on("change", start);
    return { routineId: routine.id, words: `${routine.name} is started to fix it, try ${n} of ${FIXES}. You can turn that off under Settings.` };
  }

  /** Starts a fix again if its run failed before it did anything, such as when its provider didn't answer. It counts as a try. */
  readonly #fixAgain = (): void => {
    if (this.#closed || this.#job) return;
    const { db, runner } = this.#d;
    const last = this.#fixing;
    const run = last && db.run(last.runId);
    if (!run || run.trigger !== "update" || run.status !== "failed" || !run.unreached) return;
    // Settle it first, because queueing a run emits "change" again.
    db.setSetting("fixingUpdate", "");
    const n = last.n + 1;
    if (!this.fixes || this.#fixer({ runId: run.id, routineId: run.routineId }) === null) return;
    if (n > FIXES) {
      db.addInbox(run, "problem", "The update of Nightshift wasn't fixed", `${run.routineName} was started ${FIXES} times, and the last time it ended before it could do anything: ${run.error}\n\nIt isn't started again by itself. Your version of Nightshift keeps running.`);
      return;
    }
    const minutes = FIX_WAITS[n - 2];
    try {
      const next = runner.queue(run.routineId, "update", { cause: run.cause?.replace(tryWords(last.n), tryWords(n)), notBefore: Date.now() + minutes * 60_000 });
      if (!next) return; // another run of it is on its way, and that one is told about the update too
      db.setSetting("fixingUpdate", JSON.stringify({ ...last, runId: next.id, n } satisfies Fixing));
      db.addEvent(run.id, "note", `It hadn't done anything yet, so it starts again in ${minutes} minutes, try ${n} of ${FIXES}`);
    } catch (e) {
      console.error(`Couldn't start "${run.routineName}" again to fix the update:`, e);
    }
  };

  /**
   * Ends a fix that still waits when another update of the source begins: what it would fix is out of date. If this one
   * fails too, it gets a fix of its own. A release may still fail and never gets one, so that only counts once it's installed.
   */
  #dropFix(job: Job): void {
    const { db, runner } = this.#d;
    const last = this.#fixing;
    if (!last || job.release || job.takes || last.runId === job.by?.runId) return;
    if (runner.drop(last.runId, `Nightshift ${job.version} is being installed now, so the failed update that this run was for doesn't need fixing any more.`)) db.setSetting("fixingUpdate", "");
  }

  /** Ends a fix that still waits if the release that's installed now is the version it was for, or a newer one. */
  #replaceFix(job: Job): void {
    const { db, runner } = this.#d;
    const last = this.#fixing;
    if (!last?.version || newer(last.version, job.version)) return;
    if (runner.drop(last.runId, `Nightshift ${job.version} was installed from GitHub, so the failed update to ${last.version} that this run was for doesn't need fixing any more.`)) db.setSetting("fixingUpdate", "");
  }

  /** "left" means that the source couldn't be finished or put back, which the text then begins with. "again" means that its pull request is back in line. */
  #tell(job: Job, worked: boolean, text: string, { broken = false, left = false, again = false } = {}): void {
    const { db } = this.#d;
    const run = job.by && db.run(job.by.runId);
    const title = worked ? `Nightshift ${job.version} is installed` : `Nightshift ${job.version} wasn't installed`;
    const failedBefore = db.setting("sourceFailed");
    if (job.takes) text = worked
      ? `It has ${aboutPull(job.takes)}, ${left ? "but the source doesn't have all of it" : "which is in the source now"}. ${text} The commit of this version on main has to name its author: ${creditOf(job.takes)}`
      : `It would have taken in ${aboutPull(job.takes)}, ${left ? "and parts of it may still be in the source" : "which isn't in the source now"}. ${again ? "Your yes still counts, so it's tried again by itself." : "To try again, it has to be taken in again, with a new yes."} ${broken && failedBefore ? `The source had failed as version ${failedBefore} before that, without the pull request, so it may not be the cause. ` : ""}${text}`;
    if (worked) db.setSetting("sourceFailed", "");
    else if (broken && !job.release && !job.takes) db.setSetting("sourceFailed", job.version);
    if (job.testEvidence) text = `${text}\n\nUpdate attempt ${job.id}\n${job.testEvidence}`;
    if (worked && job.testsPassed && job.sourceDigest) {
      text += `\nSource provenance: attempt ${job.id}, version ${job.version}, preinstall passed, manifest SHA-256 ${job.sourceDigest}.`;
      if (job.assetDigest) {
        const smoke = job.stagedSmoke ?? "pending";
        text += `\nRelease asset SHA-256 ${job.assetDigest}. Staged smoke ${smoke}.`;
        if (job.smokeReason) text += `\nWhy the staged smoke didn't pass, which only matters for a release: ${job.smokeReason}`;
      }
    }
    const notice = `(From Nightshift itself) ${title}. ${text}`;
    // What's wrong with a pull request is for its author to fix, and the source doesn't have it.
    const fix = broken && !job.release && !job.takes ? this.#fix(job, notice) : null;
    const next = broken && job.release ? this.#releaseFailed(job, job.release) : fix?.words;
    const noted = job.by?.routineId ?? fix?.routineId;
    const [first, ...output] = text.split("\n\n");
    const body = [first, next, output.length && `\`\`\`\n${output.join("\n\n").replaceAll("```", "'''")}\n\`\`\``].filter(Boolean).join("\n\n");
    db.addInbox(run || null, worked ? "update" : "problem", title, body);
    db.setSetting("lastUpdateProgress", JSON.stringify({
      version: job.version,
      stage: worked ? "succeeded" : "failed",
      elapsedMs: job.beganAt === undefined ? null : Math.max(0, Date.now() - job.beganAt),
      tests: job.preinstall ?? null,
      detail: first.slice(0, 2_000),
    }));
    if (noted) db.addReply(noted, job.by ? "the update of Nightshift you asked for" : "an update of Nightshift that the user started", notice);
  }

  /** Called when the app has started: says how an update went, and clears up after it. */
  started(): void {
    const { db } = this.#d;
    const job: Job | null = JSON.parse(db.setting("updating") || "null");
    if (job) {
      // A restart during checks or the idle wait should let GitHub offer the same asset again.
      // Keep the attempt after installation starts so a release that rolls back can't loop.
      if (job.release && job.stage !== "installing") db.setSetting("releaseAttempt", "");
      const installed = job.stage === "installing" && path.basename(this.#app) !== job.app;
      const left = this.#settle(job, installed);
      if (installed) {
        const retained = this.#keepRelease(job);
        if (!retained) delete job.assetDigest;
        const tested = job.testsPassed === true ? "Its preinstall tests passed. " : "";
        const noTests = job.testsPassed === false ? "No preinstall tests ran. " : "";
        db.transaction(() => {
          if (retained) db.setSetting("latestReleaseEvidence", retained);
          if (job.takes) {
            const { repo, number, sha, title, author } = job.takes;
            db.setSetting("takenIn", JSON.stringify([{ repo, number, sha, title, author, credit: creditOf(job.takes), version: job.version, at: Date.now() } satisfies TakenIn, ...this.takenIn].slice(0, 20)));
          }
          if (job.own) db.setSetting("ownChanges", JSON.stringify({ app: path.basename(this.#app), files: job.own } satisfies OwnChanges));
          for (const key of ["releaseHeld", "releaseReplaces"]) db.setSetting(key, "");
          const own = job.replaces ? "It replaced your own changes, as you asked. "
            : job.own?.length ? `Your own changes were merged with it and kept, in ${list(job.own)}. `
            : job.own ? "Everything you had changed yourself is in this release, so nothing of your own is left. " : "";
          this.#tell(job, true, `${left}${own}${tested}It was installed and is running now. ${noTests}The version before it is still in ${path.join(PROGRAM, job.app)}.`, { left: !!left });
          db.setSetting("updating", "");
        });
        if (job.release) this.#replaceFix(job);
      } else {
        // A pull request whose tests were cut off gets another turn, because the yes for it still counts.
        const again = this.#again(job, !left && job.stage !== "installing");
        if (job.stage !== "installing") this.#tell(job, false, left || "Nightshift was closed before it got to that. Nothing has changed.", { left: !!left, again });
        else this.#tell(job, false, `${left}The version you had is running again.\n\n${this.#said()}`, { broken: true, left: !!left });
      }
      this.#d.runner.emit("change");
    }
    if (this.#installed && !this.standing.role && !db.setting("roleAsked")) {
      db.setSetting("roleAsked", "yes");
      db.addInbox(null, "message", "What is this Nightshift for?", "Nightshift can now know whether it's the main one, which takes in pull requests and publishes versions, a contributor's, or one that's only used. Choose it under **Settings**, **Updates**. Until then everything goes on as before, except that no pull request can be taken in.");
      this.#d.runner.emit("change");
    }
    this.#watchReleases(60_000);
    // The installer may still be busy with its last steps.
    setTimeout(() => this.tidy(), 60_000).unref();
  }

  get #testBase(): string | undefined {
    const fixture = process.env.NIGHTSHIFT_TEST_KEY && process.env.NIGHTSHIFT_TEST_GITHUB;
    return fixture && /^http:\/\/127\.0\.0\.1:\d+$/.test(fixture) ? fixture : undefined;
  }

  /** Keeps what a look for a release found, for the Settings page. */
  #sayRelease(ok: boolean, text: string, version?: string): void {
    this.#d.db.setSetting("releaseCheck", JSON.stringify({ at: Date.now(), ok, text: text.slice(0, 500), version } satisfies ReleaseLook));
    this.#d.runner.emit("change");
  }

  #releaseProblem(error: Error): void {
    console.error("Couldn't check Nightshift releases:", error);
    this.#sayRelease(false, error.message === "fetch failed" ? "GitHub couldn't be reached." : error.name === "TimeoutError" ? "GitHub took too long to answer." : error.message);
  }

  /** Looks for a release after a while and then every few hours, if that's on. Ends the looking that went on before. */
  #watchReleases(wait: number): void {
    clearTimeout(this.#releaseTimer);
    this.#releaseStop.abort();
    const { on, repo } = this.releases;
    if (this.#closed || !this.#installed || !on || !repo) return;
    const { signal } = (this.#releaseStop = new AbortController());
    const testBase = this.#testBase;
    const poll = async () => {
      try {
        const found = await this.#checkRelease(repo, signal, testBase);
        if (found && !signal.aborted) this.#sayRelease(true, found);
      } catch (error) {
        if (!signal.aborted) this.#releaseProblem(error as Error);
      } finally {
        if (!signal.aborted) this.#releaseTimer = setTimeout(poll, testBase ? 500 : nextReleaseLook(this.#releaseTry?.at)).unref();
      }
    };
    this.#releaseTimer = setTimeout(poll, testBase ? 500 : wait).unref();
  }

  /** Returns what it found, or null if it didn't look. */
  async #checkRelease(repo: string, signal: AbortSignal, testBase?: string, holdsBack = (key: string, version: string) => this.#holdsBack(key, version)): Promise<string | null> {
    if (this.busy) return null;
    const { db } = this.#d;
    const { text, update } = await releaseUpdate(repo, versionOf(this.#app), holdsBack, signal, testBase);
    if (signal.aborted || this.busy || this.#closed || repo !== this.releases.repo) return null;
    if (!update) return text;
    const id = `${stamp()}-${randomBytes(4).toString("hex")}`;
    const merging = `own-${id}`;
    const folder = this.#at(id);
    this.#preparing = [id, merging];
    try {
      stageRelease(folder, update.files, [...ITEMS, ...ALSO], MAX_FILES);
      if (versionOf(folder) !== update.version) throw new Error("The source version does not match the GitHub release tag.");
      let about: Pick<Job, "own" | "replaces">;
      try {
        about = await this.#withOwn(update, repo, folder, this.#at(merging), signal, testBase);
      } catch (error) {
        // Anything else may pass by itself, such as when GitHub can't be reached.
        if (!(error instanceof ValidationError)) throw error;
        return signal.aborted || this.busy ? null : this.#hold(update, error);
      }
      if (signal.aborted || this.busy) return null;
      this.start(id, null, update.key, undefined, about);
      db.setSetting("releaseAttempt", update.key);
      return text;
    } finally {
      if (this.#job?.id !== id) this.discard(id);
      this.discard(merging);
      this.#preparing = [];
    }
  }

  /**
   * Puts your own changes into the copy of a release that's in "folder", and says which those are. Throws a
   * ValidationError if they conflict with it, or if it can't be told what's yours.
   */
  async #withOwn(update: NonNullable<ReleaseCheck["update"]>, repo: string, folder: string, merging: string, signal: AbortSignal, testBase?: string): Promise<Pick<Job, "own" | "replaces">> {
    const replaces = JSON.parse(this.#d.db.setting("releaseReplaces") || "null") as { key: string; app: string } | null;
    if (replaces?.key === update.key && replaces.app === path.basename(this.#app)) return { own: [], replaces: true };

    const installed = new Map(filesIn(this.#app, ITEMS).map((file) => [file.split(path.sep).join("/"), fs.readFileSync(path.join(this.#app, file))]));
    const current = versionOf(this.#app);
    const tag = `${update.tag.startsWith("v") ? "v" : ""}${current}`;
    const published = await publishedFiles(repo, tag, signal, testBase);
    if (!published) throw new ValidationError([`${repo} has no release of the version you have, ${current}, so it can't be told whether you've changed something in it yourself.`]);
    const suspects = ownChanges(installed, published);
    if (!suspects.length) return {};
    let kept: Kept;
    try {
      kept = await keepOwn(merging, { installed, base: { tag, files: published }, next: { tag: update.tag, files: releaseFiles(update.files) }, remote: this.#d.remote ?? `https://github.com/${repo}.git` });
    } catch (error) {
      if (!(error instanceof ValidationError) || error instanceof OwnConflict) throw error;
      throw new ValidationError([`These files aren't as in the release of the version you have: ${list(suspects)}. Your changes in them can't be merged with the new one: ${error.message}`]);
    }
    if (!kept.files) return kept.had ? { own: [] } : {};
    fs.rmSync(folder, { recursive: true, force: true });
    for (const [name, data] of kept.files) {
      const at = path.join(folder, name);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, data, { flag: "wx" });
    }
    if (versionOf(folder) !== update.version) throw new ValidationError(["Your own changes include the version number in package.json, which only a release may set."]);
    return { own: kept.own };
  }

  /** Leaves everything as it is, and says so once for each release and installed version. Returns it for the Settings page. */
  #hold(update: NonNullable<ReleaseCheck["update"]>, error: ValidationError): string {
    const { db } = this.#d;
    const conflict = error instanceof OwnConflict;
    const before = this.#held;
    const held: HeldRelease = { key: update.key, version: update.version, app: path.basename(this.#app), why: error.message, final: conflict };
    db.transaction(() => {
      db.setSetting("releaseHeld", JSON.stringify(held));
      if (before?.key === held.key && before.final === conflict) return;
      const next = conflict
        ? `${this.#mergeByHand()} Nightshift looks at it again when there's a newer release or you've installed another version.`
        : `It's looked at again every few hours. If you have changes of your own: ${this.#mergeByHand()}`;
      db.addInbox(null, "problem", `Nightshift ${update.version} wasn't installed`, `${error.message} Nothing was changed, and the version you have keeps running.\n\n${next}`);
    });
    this.#d.runner.emit("change");
    return `Version ${update.version} wasn't installed. ${error.message}`;
  }

  /** Deletes the copies and release files that nothing needs any more. */
  tidy(): void {
    if (this.#closed || !fs.existsSync(this.#folder)) return;
    // One per version, and only those that may be published. What came of the latest is kept either way.
    const publishable = new Map(this.#keptReleases().filter((k) => k.stagedSmoke === "passed").reverse().map((k) => [k.version, k.folder]));
    const kept = [...publishable.values()].sort().slice(-KEPT);
    const needed = new Set([...this.#preparing, this.#job?.id, this.#job?.takes?.folder, this.#d.db.setting("keptMerge"), this.#d.db.setting("latestReleaseEvidence"), ...kept, ...this.#d.db.inbox(1_000).filter((i) => i.kind === "update" && i.answer === "pending").map((i) => i.about)]);
    for (const entry of fs.readdirSync(this.#folder, { withFileTypes: true })) if (entry.isDirectory() && !needed.has(entry.name)) this.discard(entry.name);
  }

  close(): void {
    this.#closed = true;
    this.#d.runner.off("change", this.#fixAgain);
    this.#d.runner.off("change", this.pulls.look);
    this.pulls.close();
    clearTimeout(this.#releaseTimer);
    this.#releaseStop.abort();
    if (this.#child) killTree(this.#child);
  }
}
