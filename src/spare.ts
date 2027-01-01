// Whether part of your plan is about to go to waste, for routines that only run on what's left over.
import type { Plan } from "./types.ts";

const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;
/** Always left for you, in case you start working yourself. */
export const FULL = { five_hour: 0.8, seven_day: 0.9 };
/** How long before a limit starts again what's left of it counts as left over. */
const LAST = { five_hour: HOUR, seven_day: 24 * HOUR };

export const windowOf = (plan: Pick<Plan, "windows"> | null, name: keyof typeof FULL, now: number) => plan?.windows.find((w) => w.name === name && w.resetsAt > now) ?? null;

/** Whether a limit is nearly used up. A run on leftovers stops then. */
export const tight = (plan: Pick<Plan, "windows"> | null, now = Date.now()): boolean =>
  (Object.keys(FULL) as (keyof typeof FULL)[]).some((name) => (windowOf(plan, name, now)?.used ?? 0) >= FULL[name]);

/** Why there's plan to spare right now, or null if there isn't or nobody knows. */
export function spareNow(plan: Pick<Plan, "windows"> | null, now = Date.now()): string | null {
  if (tight(plan, now)) return null;
  const five = windowOf(plan, "five_hour", now);
  const week = windowOf(plan, "seven_day", now);
  const says = (name: string, w: { used: number; resetsAt: number }) => `Your ${name} limit starts again at ${new Date(w.resetsAt).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })} and ${Math.round((1 - w.used) * 100)}% of it was left`;
  if (week && week.resetsAt - now <= LAST.seven_day) return says("weekly", week);
  // The 5-hour limit is part of the weekly one, so it's only spare if the week isn't running ahead.
  const ahead = week && week.used > 1 - (week.resetsAt - now) / WEEK;
  if (five && !ahead && five.resetsAt - now <= LAST.five_hour) return says("5-hour", five);
  return null;
}
