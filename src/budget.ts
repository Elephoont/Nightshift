// Tells a run that it's nearly at one of its limits, while it can still save its work and report.
import type { Limits } from "./types.ts";

export interface Budget {
  /** Milliseconds it has worked, without waiting for you. */
  worked: number;
  toolCalls: number;
  tokens: number;
  /** The most tokens one step took. Later steps take at least about as many, because each reads the whole conversation again. */
  biggestStep: number;
  /** How many are using tokens: the run itself, and each subagent that's at work now. */
  workers: number;
}

/** Enough to finish an edit, save to memory and report. */
const STEPS_TO_WRAP_UP = 8;
/** With fewer calls than this, a notice would only get in the way. */
const FEWEST_CALLS = 20;
const FEWEST_MINUTES = 5;

const number = (n: number) => Math.round(n).toLocaleString("en-US");

/** What it's running short of, in words, or null if there's enough of everything. */
export function runningLow(limits: Limits, used: Budget): string | null {
  const tokensLeft = limits.tokens - used.tokens;
  // Each of them has to wrap up, and they all take from the same tokens. Never before half of those are used.
  const reserve = Math.max(limits.tokens * 0.2, Math.min(limits.tokens * 0.5, used.biggestStep * STEPS_TO_WRAP_UP * used.workers));
  if (limits.tokens && tokensLeft <= reserve) return `${number(used.tokens)} of your ${number(limits.tokens)} tokens are used, and one step takes up to ${number(used.biggestStep)}`;

  const callsLeft = limits.toolCalls - used.toolCalls;
  if (limits.toolCalls >= FEWEST_CALLS && callsLeft <= Math.max(5, limits.toolCalls * 0.1)) return `${number(used.toolCalls)} of your ${number(limits.toolCalls)} tool calls are used`;

  const minutes = used.worked / 60_000;
  if (limits.minutes >= FEWEST_MINUTES && limits.minutes - minutes <= Math.max(2, limits.minutes * 0.15)) return `${number(minutes)} of your ${number(limits.minutes)} minutes are used`;
  return null;
}

/**
 * Whether the run's time goes on. It stands still while nobody works: if the run itself waits for you, or every
 * subagent at work does. Without subagents, "ownWaits" is all there is.
 */
export function timeCounts(now: { ownWaits: number; subagents: number; waitingSubagents: number }): boolean {
  return now.ownWaits === 0 && (now.waitingSubagents === 0 || now.subagents > now.waitingSubagents);
}

/** These are how a run wraps up, so they're never held back. */
const WRAPPING_UP = ["finish_run", "add_memory", "replace_memory", "install_update", "plan_limits", "start_routine"].map((name) => `nightshift__${name}`);
export const isWrappingUp = (tool: string): boolean => WRAPPING_UP.includes(tool);

/** The same for a subagent, which can't report or save anything itself. */
export const wrapUpSubagent = (low: string): string =>
  `This call wasn't refused. Nightshift held it back once to tell you that the run you work for is nearly at a limit: ${low}. At the limit everything is cut off at once, and what you found is lost. So finish only what would otherwise be left broken, and then end with what you have and what's still to do. If you need this call for that, make it again, and your usual rules apply. You won't get this notice again.`;

export const wrapUp = (low: string): string =>
  `This call wasn't refused. Nightshift held it back once to tell you that you're nearly at a limit: ${low}. At the limit you're cut off at once, without a report. So finish only what would otherwise be left broken, save what the next run needs with add_memory, say what's still to do, and call finish_run. If you need this call for that, make it again, and your usual rules apply. You won't get this notice again.`;
