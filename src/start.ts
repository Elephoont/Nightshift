// Routines that start other routines. You choose which ones each may start. Two routines may start each
// other in turn, so what keeps them from going on forever is here: your plan, and a number per day.
import { FULL, windowOf } from "./spare.ts";
import type { Db } from "./store/db.ts";
import { ValidationError } from "./store/validate.ts";
import type { Plan, Run, Trigger, Wait } from "./types.ts";

/** How often a day other routines may start the same one. */
export const MAX_STARTS = 6;
export const DEVELOPMENT_HANDOFF_SETTING = "developmentHandoffUnlimited";

/** The user's opt-in applies only to this authorized start_routine handoff. */
export function developmentHandoff(db: Pick<Db, "setting">) {
  return {
    from: "nightshift-review-and-next-steps",
    to: "daily-nightshift-improvement-run",
    unlimited: db.setting(DEVELOPMENT_HANDOFF_SETTING) === "yes",
  };
}
const DAY = 86_400_000;
/** Limits don't always start again to the second. */
const MARGIN = 60_000;

type Windows = Pick<Plan, "windows"> | null;

const NAMES: Record<string, string> = { five_hour: "5-hour limit", seven_day: "Weekly limit" };
const clock = (at: number) => new Date(at).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" });

/** When a run may start that a routine asks for: null for now, or a time. Throws if it shouldn't at all. */
export function startTime(plan: Windows, wait: boolean, now = Date.now()): number | null {
  const [five, week] = [windowOf(plan, "five_hour", now), windowOf(plan, "seven_day", now)];
  if (week && week.used >= FULL.seven_day) throw new ValidationError([`${Math.round(week.used * 100)}% of the user's weekly limit is used up, and the rest is for them. It starts again ${clock(week.resetsAt)}. Leave it at that and say so in your report.`]);
  if (wait) return five ? five.resetsAt + MARGIN : null;
  if (five && five.used >= FULL.five_hour) throw new ValidationError([`${Math.round(five.used * 100)}% of the user's 5-hour limit is used up, and the rest is for them. Set wait_for_limit to true to have it start when the limit starts again, ${clock(five.resetsAt)}.`]);
  return null;
}

/** You started these yourself, so you're the one who wants what they do. */
export const YOURS: Trigger[] = ["manual", "reply", "discord", "chat"];

/**
 * The starts that count for that limit. One that you had Claude do for you, in a conversation or through a Claude
 * app, doesn't. Those of the run that's asking now always do, so a single run can't go on starting another.
 */
export function byRoutines<T extends Pick<Run, "trigger" | "cause">>(runs: T[], triggerOf: (runId: string) => Trigger | undefined, asking = ""): T[] {
  return runs.filter((r) => {
    if (r.trigger !== "agent") return false;
    const { runId } = readCause(r.cause ?? "");
    if (!runId) return r.cause === null; // a Claude app leaves it empty
    const by = triggerOf(runId);
    return runId === asking || !by || !YOURS.includes(by);
  });
}

/** Throws if other routines have started this one often enough. */
export function checkStarts(runs: Pick<Run, "trigger" | "createdAt">[], now = Date.now()): void {
  const n = runs.filter((r) => r.trigger === "agent" && r.createdAt > now - DAY).length;
  if (n >= MAX_STARTS) throw new ValidationError([`Routines have started that one ${n} times in the last 24 hours, which is the limit. Only the user or its own schedule can start it now.`]);
}

/** For the agent that decides whether to go on. */
export function planText(plan: (Windows & Pick<Plan, "at">) | null, now = Date.now(), provider: "Claude" | "Codex" = "Claude"): string {
  const known = (plan?.windows ?? []).filter((w) => w.resetsAt > now);
  if (!plan || !known.length) return `Nothing is known about the user's limits right now. ${provider} only mentions them now and then.`;
  const lines = known.map((w) => `- ${NAMES[w.name] ?? w.name}: ${Math.round(w.used * 100)}% used, starts again ${clock(w.resetsAt)}`);
  return [...lines, "", `As of ${clock(plan.at)}. It covers everything the user does with ${provider}. Routines can't start others from ${FULL.five_hour * 100}% of the 5-hour limit or ${FULL.seven_day * 100}% of the weekly one.`].join("\n");
}

/** Why a run waits and until when, for an agent. */
export const waitText = ({ reason, until }: Wait): string => (until ? `${reason}, until ${clock(until)} at the earliest` : reason);

/** Such a run remembers which run started it, and the note that one left. */
export const startCause = (runId: string, note: string): string => `${runId}\n${note.trim()}`;
export function readCause(cause: string): { runId: string; note: string } {
  const [runId, ...note] = cause.split("\n");
  return { runId, note: note.join("\n") };
}
