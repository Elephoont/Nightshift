import { Cron } from "croner";
import { sendBrief } from "./brief.ts";
import type { Runner } from "./runner.ts";
import type { Db } from "./store/db.ts";
import type { Routines } from "./store/routines.ts";
import type { Friends } from "./friends.ts";
import type { GitHub } from "./github.ts";
import { PcEvents } from "./pc.ts";
import type { Remotes } from "./remotes.ts";
import type { Servers } from "./servers.ts";
import { providerSettings } from "./providers.ts";
import { currentPlan } from "./settings.ts";
import { spareNow } from "./spare.ts";
import type { PcTrigger, Routine } from "./types.ts";
import { type Watched, Watcher } from "./watch.ts";

const TICK = 15_000;
/** Later than this, a run counts as missed (the PC was asleep or off). */
export const GRACE = 2 * 60_000;
const DAY = 86_400_000;
/** How long the step-by-step log of a run and read messages are kept. */
const KEEP_DAYS = 90;

/** Whether a routine is due, given when we last looked. Pure, so it can be tested with any clock. */
export function due(schedule: string, checkedAt: number, now: number): "no" | "on-time" | "missed" {
  const cron = new Cron(schedule);
  const passed = (since: number) => {
    const next = cron.nextRun(new Date(since));
    return next !== null && next.getTime() <= now;
  };
  if (!passed(checkedAt)) return "no";
  return passed(Math.max(checkedAt, now - GRACE)) ? "on-time" : "missed";
}

export function nextRun(routine: Routine): number | null {
  return routine.enabled && routine.approved && routine.schedule ? (new Cron(routine.schedule).nextRun()?.getTime() ?? null) : null;
}

export class Scheduler {
  readonly #db: Db;
  readonly #routines: Routines;
  readonly #runner: Runner;
  readonly #watcher: Watcher;
  readonly #github: GitHub | null;
  readonly #friends: Friends | null;
  readonly #servers: Servers | null;
  readonly #remotes: Remotes | null;
  readonly pc: PcEvents;
  readonly #presence: () => boolean;
  /** Folders that can't be watched right now, by routine, and why. */
  unwatched = new Map<string, string>();
  #timer: NodeJS.Timeout | undefined;

  /** "presence" says whether something has to know if you're at this PC. */
  constructor(db: Db, routines: Routines, runner: Runner, more: { github?: GitHub; friends?: Friends; servers?: Servers; remotes?: Remotes; presence?: () => boolean } = {}) {
    this.#db = db;
    this.#routines = routines;
    this.#runner = runner;
    this.#github = more.github ?? null;
    this.#friends = more.friends ?? null;
    this.#servers = more.servers ?? null;
    this.#remotes = more.remotes ?? null;
    this.#presence = more.presence ?? (() => false);
    const test = process.env.NIGHTSHIFT_TEST_PC;
    this.pc = new PcEvents((id, what, t) => this.#onPc(id, what, t), test ? [process.execPath, test] : undefined);
    this.#watcher = new Watcher((id) => runner.isBusy(id));
  }

  start(): void {
    this.tick();
    this.#timer = setInterval(() => this.tick(), TICK);
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#watcher.close();
    this.pc.close();
  }

  tick(now = Date.now()): void {
    const routines = this.#routines.all().flatMap((r) => (r.ok ? [r.routine] : []));
    const watched = new Map<string, Watched>();
    for (const r of routines) if (r.watch && r.enabled && r.approved) watched.set(r.id, { folder: r.watch.folder ?? this.#routines.workingFolder(r), files: r.watch.files });
    this.unwatched = this.#watcher.sync(watched);
    this.pc.sync(new Map(routines.flatMap((r) => (r.pc && r.enabled && r.approved ? [[r.id, r.pc] as const] : []))), this.#presence());
    for (const routine of routines) {
      if (routine.github) this.#checkGitHub(routine, now);
      try {
        this.#check(routine, now);
        if (watched.has(routine.id)) this.#checkFiles(routine, now);
      } catch (e) {
        console.error(`Couldn't check whether "${routine.name}" is due:`, e);
      }
    }
    this.#runner.retry(now);
    this.#checkSpare(routines, now);
    void this.#friends?.look(now);
    this.#remotes?.look(now);
    this.#servers?.look(now);
    try {
      if (sendBrief(this.#db, () => this.#routines.all(), now)) this.#runner.emit("change");
    } catch (e) {
      console.error("Couldn't put the brief together:", e);
    }
    if (now - Number(this.#db.setting("cleaned") ?? 0) > DAY) {
      this.#db.setSetting("cleaned", String(now));
      this.#db.cleanUp(now - KEEP_DAYS * DAY);
      void this.#runner.tidy();
    }
  }

  /** What happens during a pause is dropped, as with everything else that starts a routine. */
  #resting = ({ id, enabled, approved }: Routine) => !enabled || !approved || this.#runner.paused || !!this.#db.pauseOf(id);

  #onPc(id: string, what: string, t: PcTrigger): void {
    const loaded = this.#routines.load(id);
    if (!loaded?.ok || this.#resting(loaded.routine) || Date.now() - this.#db.lastStart(id, "pc") < t.gapMinutes * 60_000) return;
    this.#runner.queue(id, "pc", { cause: what });
  }

  #checkGitHub(routine: Routine, now: number): void {
    if (!this.#github) return;
    if (this.#resting(routine)) return this.#github.forget(routine.id);
    void this.#github.check(routine.id, routine.github!, now, (what) => !!this.#runner.queue(routine.id, "github", { cause: what }));
  }

  /** One at a time, and only while nothing else is going on. */
  #checkSpare(routines: Routine[], now: number): void {
    if (this.#db.activeRuns().length) return;
    const candidates = routines
      // Neither of Google's says how much is left.
      .filter((r) => r.spare && !["gemini", "antigravity"].includes(r.provider ?? providerSettings(this.#db).provider) && !this.#resting(r))
      .map((r) => ({ r, last: Number(this.#db.setting(`spare:${r.id}`) ?? 0) }))
      .filter(({ r, last }) => now - last >= r.spare!.gapHours * 3_600_000)
      .sort((a, b) => a.last - b.last);
    for (const ready of candidates) {
      const choice = ready.r.provider ?? providerSettings(this.#db).provider;
      const provider = choice === "auto" ? this.#runner.spareProvider(ready.r, now) : choice;
      const why = spareNow(currentPlan(this.#db, now, provider), now);
      if (!why) continue;
      this.#runner.queue(ready.r.id, "spare", { cause: `${why}.` });
      return;
    }
  }

  #checkFiles({ id, watch }: Routine, now: number): void {
    if (!this.#watcher.ready(id, now)) return;
    // As with times, what changes during a pause is dropped.
    if (this.#runner.paused || this.#db.pauseOf(id)) return void this.#watcher.take(id);
    if (now - this.#db.lastStart(id, "files") < watch!.gapMinutes * 60_000 || this.#runner.isBusy(id)) return;
    this.#runner.queue(id, "files", { cause: this.#watcher.take(id).join("\n") });
  }

  #check(routine: Routine, now: number): void {
    const { id, schedule } = routine;
    if (!routine.enabled || !routine.approved || !schedule) return this.#db.clearSchedule(id);

    const seen = this.#db.schedule(id);
    // New, edited or re-enabled: count from now, so nothing fires for times before the change.
    if (!seen || seen.schedule !== schedule || seen.checkedAt > now) return this.#db.setSchedule(id, schedule, now);

    const state = due(schedule, seen.checkedAt, now);
    if (state === "no") return;
    this.#db.setSchedule(id, schedule, now);
    // Times that pass during a pause are dropped, so resuming doesn't start everything at once.
    if (this.#runner.paused || this.#db.pauseOf(id)) return;
    if (state === "on-time") this.#runner.queue(id, "schedule");
    else if (routine.ifMissed === "run-once") this.#runner.queue(id, "missed");
  }
}
