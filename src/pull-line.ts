// The line for the source that Nightshift is built from. The user can say yes to a pull request at any time, also while
// a run is changing the source or an update is being installed. It then waits here, and gets in by itself:
//   1. Runs that are changing the source finish first, with the update they ask for. So does the fix of a failed one.
//   2. Runs that haven't begun and could change the source wait for the pull request. All others go on.
//   3. When its turn comes, everything the yes depended on is checked again (take_in_pull in github-management.ts).
// It's kept in the database, so a restart or an update doesn't lose it. The token never is.
import path from "node:path";
import { githubManagementAccess, manageGitHubRepo, type TakesIn } from "./github-management.ts";
import { GitHubPosts } from "./github-posts.ts";
import { abilities, FilePolicy, isInside, isName, realPath } from "./policy.ts";
import { GitHubError } from "./release-publish.ts";
import { sameRepo } from "./role.ts";
import { type Runner, usesCopy } from "./runner.ts";
import type { Db } from "./store/db.ts";
import type { Routines } from "./store/routines.ts";
import { ValidationError } from "./store/validate.ts";
import { NotLevel, PullConflict, type PullToTake } from "./take-in.ts";
import type { Routine, Run } from "./types.ts";
import type { Updater } from "./updates.ts";

const LINE = "pullLine";
/** So that one that can't get its turn doesn't wait for ever. */
const DAYS = 3;
const LONGEST = DAYS * 86_400_000;
/** When GitHub couldn't be reached, or the source folder isn't level with main. */
const RETRY = 10 * 60_000;
/** How often its tests begin again after they were cut off, because Nightshift was closed or main moved on. */
const CUT_OFF = 3;

/** Who asked for it. The routine's access to GitHub is used, so it's gone when that is. */
export type Asked = { runId: string; routineId: string };

interface Entry {
  pull: PullToTake;
  by: Asked;
  /** When the user said yes. */
  at: number;
  cutOff: number;
}

/** What goes along while it's being tested, to put it back in line after a restart. */
export type FromLine = { asked?: number; cutOff?: number };

/** For the page and for agents. */
export interface PullInLine {
  repo: string;
  number: number;
  title: string;
  author: string;
  sha: string;
  since: number;
  /** What it waits for, in a sentence. */
  state: string;
}

/** "asleep" is for what can take hours, such as a usage limit. Other work goes on meanwhile. */
type Blocker = { why: string; asleep: boolean };

export interface LineDeps {
  db: Db;
  routines: Routines;
  runner: Runner;
  updater: Updater;
  githubToken?: () => string | null;
  /** Where Nightshift keeps its data. No routine writes there. */
  data: string;
}

const isSame = (a: PullToTake, b: PullToTake) => sameRepo(a.repo, b.repo) && a.number === b.number && a.sha === b.sha;
const named = (p: PullToTake) => `pull request #${p.number} by ${p.author}`;
const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

/** Whether a routine may change the source without asking, or may install it. Its copy doesn't count unless that's applied by itself. */
export function maySource(routine: Routine, folder: string, source: string, data: string): boolean {
  if (routine.updates !== "refuse") return true;
  const { permissions } = routine;
  const inCopy = usesCopy(routine) && routine.changes !== "apply";
  const can = abilities(permissions);
  if (can.command && (permissions.otherCommands === "allow" || (!inCopy && (isInside(folder, source) || isInside(source, folder))))) return true;
  if (!can.change) return false;
  const rules = new FilePolicy({ permissions, folder: realPath(folder), forbidden: [data], locked: [] });
  const real = realPath(source);
  // A rule can also be about only a part of it.
  const parts = permissions.files.filter((f) => !isName(f.path)).map((f) => realPath(path.resolve(folder, f.path))).filter((at) => isInside(at, real));
  return [path.join(real, "src", "main.ts"), ...parts].some((at) => !(inCopy && isInside(at, folder)) && rules.checkReal(at, "change").action === "allow");
}

export class PullLine {
  readonly #d: LineDeps;
  #open = false;
  #closed = false;
  /** The one whose turn it is, until its tests have begun. */
  #turnOf: PullToTake | null = null;
  /** Commits that the user is being asked about. */
  readonly #asking = new Set<string>();
  /** After something that passes by itself, and why. */
  #retry: { pull: PullToTake; at: number; why: string } | null = null;
  #timer?: NodeJS.Timeout;

  constructor(deps: LineDeps) {
    this.#d = deps;
  }

  get #all(): Entry[] {
    return JSON.parse(this.#d.db.setting(LINE) || "[]");
  }

  #save(all: Entry[]): void {
    this.#d.db.setSetting(LINE, JSON.stringify(all));
  }

  #has = (entry: Entry) => this.#all.some((e) => isSame(e.pull, entry.pull));
  #remove = (entry: Entry) => this.#save(this.#all.filter((e) => !isSame(e.pull, entry.pull)));

  /** Starts taking turns. Only once the saved tokens have been read, or the first one would be turned away without one. */
  open(): void {
    if (this.#closed || this.#open) return;
    this.#open = true;
    this.#timer = setInterval(() => this.look(), 30_000).unref();
    this.#goOn();
  }

  close(): void {
    this.#closed = true;
    clearInterval(this.#timer);
  }

  /** Lets runs start that waited for a pull request, and looks whose turn it is. */
  #goOn(): void {
    if (!this.#closed) this.#d.runner.goOn();
  }

  /** What the next one in line waits for, or null if it's its turn. */
  #blocker(now = Date.now()): Blocker | null {
    const { db, updater } = this.#d;
    const [first] = this.#all;
    if (updater.busy) return { why: "an update of Nightshift is being tested or installed", asleep: false };
    let asleep: Blocker | null = null;
    for (const run of db.activeRuns()) {
      const fixes = run.trigger === "update";
      if (!fixes && !(this.#hasBegun(run) && this.#writes(run, true))) continue;
      const why = fixes ? `${run.routineName} fixes a failed update first` : `${run.routineName} is at work and may change the source`;
      if (run.status !== "queued" || !run.notBefore || run.notBefore <= now) return { why, asleep: false };
      asleep ??= { why, asleep: true };
    }
    if (updater.fixComing) return { why: "a failed update is fixed first", asleep: false };
    if (asleep) return asleep;
    if (first && this.#retry && isSame(this.#retry.pull, first.pull) && this.#retry.at > now) return { why: this.#retry.why, asleep: true };
    return null;
  }

  /** One that was cut off halfway may have left something half written, so it counts while it waits to go on. */
  #hasBegun = (run: Run) => run.status !== "queued" || run.carryOn;

  #writes(run: Run, unclear: boolean): boolean {
    const { routines, updater, data } = this.#d;
    const loaded = routines.load(run.routineId);
    if (!loaded?.ok || !updater.source) return unclear;
    return maySource(loaded.routine, routines.workingFolder(loaded.routine), updater.source, data);
  }

  /**
   * Why a queued run has to wait for a pull request, or null if it may start. What the pull request waits for itself
   * never waits for it. You're there in a conversation, so that goes on, and the pull request waits until it's done.
   */
  holdsBack(run: Run): string | null {
    const [first] = this.#all;
    const taking = this.#d.updater.taking;
    const pull = taking ?? first?.pull;
    if (!pull || run.thread || run.trigger === "update" || this.#hasBegun(run) || !this.#writes(run, false)) return null;
    // The routine that's to fix a failed update can't begin with that before this run of it is over.
    if (!taking && (this.#d.updater.fixComing === run.routineId || this.#blocker()?.asleep)) return null;
    return `waits until pull request #${pull.number} is taken in, because it may change the source too`;
  }

  /** The ones that wait, in order, and why. */
  list(): PullInLine[] {
    const all = this.#all;
    if (!all.length) return [];
    const blocker = this.#blocker();
    return all.map(({ pull, at }, i) => {
      const turn = this.#turnOf && isSame(this.#turnOf, pull);
      const state = turn ? "It's being checked and merged with the source." : i ? `Waits for #${all[i - 1].pull.number}, which goes first.` : blocker ? `Waits: ${blocker.why}.` : "It's about to start.";
      return { repo: pull.repo, number: pull.number, title: pull.title, author: pull.author, sha: pull.sha, since: at, state };
    });
  }

  /** The user doesn't want it after all. */
  takeOut(number: unknown, sha: unknown): void {
    const { db, routines, updater } = this.#d;
    const entry = this.#all.find((e) => e.pull.number === number && e.pull.sha === sha);
    if (!entry) throw new ValidationError([updater.taking?.number === number ? "It's being tested already, so it can't be taken out any more." : "That pull request isn't waiting any more."]);
    this.#remove(entry);
    if (routines.load(entry.by.routineId)) db.addReply(entry.by.routineId, "the pull request you asked to take in", `(From Nightshift itself) The user took ${named(entry.pull)}, commit ${entry.pull.sha}, out of the line, so it wasn't taken in. Don't ask for it again unless the user wants it.`);
    this.#goOn();
  }

  /** After its tests were cut off, by a restart or because main moved on. False if its yes doesn't count any more. */
  putBack({ asked, cutOff = 0, ...pull }: PullToTake & FromLine, by: Asked): boolean {
    if (asked === undefined || cutOff + 1 >= CUT_OFF) return false;
    const entry: Entry = { pull, by, at: asked, cutOff: cutOff + 1 };
    this.#save([entry, ...this.#all.filter((e) => !isSame(e.pull, pull))]);
    return true;
  }

  /** What a run of a routine gets to do with pull requests. */
  hands(by: Asked): TakesIn {
    const { updater } = this.#d;
    const key = (number: number, sha: string) => `${number}@${sha}`;
    return {
      origin: () => updater.origin,
      may: (repo) => updater.mayTakeIn(repo),
      checkLevel: (main) => updater.checkLevel(main),
      taken: () => updater.takenIn,
      waiting: () => this.list(),
      known: (number, sha) => {
        const waiting = this.list().find((e) => e.number === number && e.sha === sha);
        if (waiting) return `The user said yes to this commit already, so they weren't asked again. ${waiting.state} It gets in by itself, so don't wait for it.`;
        const { taking } = updater;
        if (taking?.number === number && taking.sha === sha) return "This commit is being tested already, so the user wasn't asked again. It's installed by itself if the tests pass.";
        return this.#asking.has(key(number, sha)) ? "The user is being asked about this commit already, for another run. Nothing was started twice." : null;
      },
      asks: (number, sha) => {
        this.#asking.add(key(number, sha));
        return () => void this.#asking.delete(key(number, sha));
      },
      start: (pull, token, tell) => this.#add({ pull, by, at: Date.now(), cutOff: 0 }, token, tell),
    };
  }

  /** Puts it at the end, or starts it if it's its turn at once. A newer commit of the same pull request takes the place of the older one. */
  async #add(entry: Entry, token: string, tell: Tell): Promise<string> {
    const { db, updater } = this.#d;
    const all = this.#all;
    const older = all.findIndex((e) => sameRepo(e.pull.repo, entry.pull.repo) && e.pull.number === entry.pull.number);
    if (older < 0) all.push(entry);
    else all[older] = entry;
    this.#save(all);
    if (!this.#turnOf && isSame(all[0].pull, entry.pull) && !this.#blocker()) {
      try {
        return await this.#turn(entry, () => this.#begin(entry, entry.pull, token, tell));
      } catch (e) {
        if (!(e instanceof NotLevel) || !this.#has(entry)) throw e; // main moved on while the user was asked, so it waits
      }
    }
    const { state } = this.list().find((e) => e.number === entry.pull.number)!;
    db.addEvent(entry.by.runId, "note", `Put ${named(entry.pull)} in line for the source`, `${entry.pull.sha}\n\n${state}`);
    this.#goOn();
    return `The user said yes, and it's in line now. ${state} ${updater.busy ? "" : "If that's this run, finish as usual. "}When its turn comes, Nightshift checks it again, merges it with the source, tests it and installs it by itself. Your next run is told how it went. Don't wait for it, don't ask again, and don't merge the pull request on GitHub.`;
  }

  /** Takes the next one in, if it's its turn. Called whenever something changes. */
  look = (): void => {
    if (!this.#open || this.#closed || this.#turnOf) return;
    const [first] = this.#all;
    if (!first) return;
    const blocker = this.#blocker();
    if (!blocker) void this.#turn(first, () => this.#again(first)).catch(() => {}); // the inbox says what went wrong
    else if (Date.now() - first.at > LONGEST) this.#drop(first, `It didn't get its turn within ${DAYS} days: ${blocker.why}.`);
  };

  async #turn(entry: Entry, go: () => Promise<string>): Promise<string> {
    this.#turnOf = entry.pull;
    this.#retry = null;
    try {
      return await go();
    } catch (e) {
      const { message } = e as Error;
      if (this.#closed || !this.#has(entry)) throw e; // it's still there after a restart, or the user took it out
      const passes = e instanceof NotLevel ? "the source folder isn't level with main on GitHub, so it's tried again every 10 minutes"
        : e instanceof GitHubError && (e.status === 0 || e.status === 429 || e.status >= 500) ? "GitHub couldn't be reached, so it's tried again in a few minutes" : null;
      if (passes) this.#retry = { pull: entry.pull, at: Date.now() + RETRY, why: passes };
      else this.#drop(entry, message);
      throw e;
    } finally {
      this.#turnOf = null;
      this.#goOn();
    }
  }

  /** It waited, so everything is checked again, as it is now. The yes is only for what it was about. */
  async #again(entry: Entry): Promise<string> {
    const { db, routines, updater, githubToken } = this.#d;
    const { pull, by } = entry;
    const access = githubManagementAccess(db, routines, by.routineId, pull.repo, githubToken);
    const takeIn: TakesIn = { ...this.hands(by), start: (now, token, tell) => this.#begin(entry, now, token, tell) };
    return String(await manageGitHubRepo(pull.repo, access, "take_in_pull", { number: pull.number, sha: pull.sha }, undefined, undefined, { posts: new GitHubPosts(db), standing: () => updater.standing, takeIn, agreed: pull }));
  }

  /** Merges it and starts its tests. From then on it's an update like any other. */
  async #begin(entry: Entry, pull: PullToTake, token: string, tell: Tell): Promise<string> {
    const { db, updater, runner } = this.#d;
    const { by } = entry;
    const wanted = () => {
      if (!this.#has(entry)) throw new ValidationError(["The user took it out of the line, so nothing was taken in."]);
      updater.mayTakeIn(pull.repo);
    };
    wanted();
    let started: Awaited<ReturnType<Updater["takeIn"]>>;
    try {
      started = await updater.takeIn({ ...pull, asked: entry.at, cutOff: entry.cutOff }, token, by, wanted);
    } catch (e) {
      if (!(e instanceof PullConflict)) throw e;
      throw new ValidationError([`${e.message} ${await tell(e)}`.trim()]);
    }
    this.#remove(entry);
    const { id, version, files } = started;
    const list = files.map((f) => `- \`${f}\``).join("\n");
    const run = db.run(by.runId);
    db.addInbox(run, "update", `${run?.routineName ?? "Nightshift"} is taking in ${named(pull)}, as Nightshift ${version}`, `${pull.title}\n\nYou said yes to commit ${pull.sha}. It fits the source as it is now, and is being tested with it. The source only changes if the tests pass. It changes ${files.length} file${files.length === 1 ? "" : "s"}:\n\n${list}`, { about: id, answer: "allowed" });
    if (run) db.addEvent(run.id, "note", `Merged ${named(pull)} with the source, to be tested as Nightshift ${version}`, `${pull.sha}\n\n${list}`);
    runner.emit("change");
    return `It fits the source, and is being tested as version ${version}. If the tests pass, it's written to the source and installed when no routine is running. That can't be before this run is over, so finish as usual. Your next run is told how it went. Nothing goes onto the main branch before that, and don't merge the pull request on GitHub.`;
  }

  /** It can't go on, so it doesn't hold up anything else. */
  #drop(entry: Entry, why: string): void {
    const { db, routines } = this.#d;
    const { pull, by } = entry;
    this.#remove(entry);
    const text = `You said yes to commit ${pull.sha}. ${why}\n\nIt doesn't wait any more, and nothing of it is in the source. Another try needs a new yes.`;
    db.addInbox(db.run(by.runId), "problem", `${capital(named(pull))} wasn't taken in`, `${pull.title}\n\n${text}`);
    if (routines.load(by.routineId)) db.addReply(by.routineId, "the pull request you asked to take in", `(From Nightshift itself) ${capital(named(pull))} wasn't taken in. ${text.replace("You said yes", "The user said yes")}`);
    this.#goOn();
  }
}

type Tell = (conflict: PullConflict) => Promise<string>;
