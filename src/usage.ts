// How many tokens your routines used, and how many they'll probably use by the end of the week or month.
//
// What's still to come is an estimate: a routine's usual tokens per run, times the runs its schedule has
// left. Runs you start by hand, or that files set off, are assumed to go on at the pace of the last weeks.
// Routines that start after another one follow it.
import { Cron } from "croner";
import type { Db, Spent } from "./store/db.ts";
import type { LoadedRoutine } from "./store/routines.ts";
import type { Routine, Trigger } from "./types.ts";

const DAY = 86_400_000;
/** How far back to look for a routine's habits. */
const LOOK_BACK = 28 * DAY;
/** Fewer days than this say little about a pace, so one busy first day isn't taken for every day. */
const LEAST_DAYS = 7;
/** How many of its last runs tell what one usually takes. */
const RUNS = 10;
/** What starts runs without a plan, so only their pace says something. */
const BY_HAND: Trigger[] = ["manual", "discord", "chat", "update", "agent", "idea"];
const LOOSE: Trigger[] = [...BY_HAND, "files", "spare", "pc", "github", "web"];

export const PERIODS = ["week", "month", "next-week", "next-month"] as const;
export type Period = (typeof PERIODS)[number];

export interface Amount {
  used: number;
  /** Still to come in this period. */
  expected: number;
}

export interface RoutineUsage extends Amount {
  id: string;
  name: string;
  /** Deleted routines still count for what they used. */
  exists: boolean;
  runs: number;
  /** What one run usually takes, or null if it hasn't run yet. */
  perRun: number | null;
}

export interface UsageReport extends Amount {
  period: Period;
  start: number;
  end: number;
  /** Used in the whole period before this one, and when that began. */
  previous: number;
  before: number;
  days: { at: number; used: number; expected: number }[];
  routines: RoutineUsage[];
  /** What "used" is made of. */
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  /** Your limit per day, if one of the coming days will probably go over it. */
  overLimit: number | null;
  /** Will start by themselves, but never ran, so nothing is known about them. */
  unknown: string[];
  /** When the first run was, because a short history makes for a rough estimate. */
  since: number | null;
}

export function bounds(period: Period, now: number): { before: number; start: number; end: number } {
  const d = new Date(now);
  const at = period.endsWith("week")
    ? (n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7) + 7 * n).getTime()
    : (n: number) => new Date(d.getFullYear(), d.getMonth() + n, 1).getTime();
  const n = period.startsWith("next") ? 1 : 0;
  return { before: at(n - 1), start: at(n), end: at(n + 1) };
}

/** Midnights from start up to end. Not simply 24 hours apart, because clocks change. */
function daysBetween(start: number, end: number): number[] {
  const days: number[] = [];
  for (let d = new Date(start); d.getTime() < end; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) days.push(d.getTime());
  return days;
}

/** Counting a schedule that runs every minute takes a while, and a whole day never changes. */
const wholeDays = new Map<string, number>();
function countStarts(schedule: string, from: number, to: number, wholeDay: boolean): number {
  const key = `${schedule}|${from}`;
  const known = wholeDay ? wholeDays.get(key) : undefined;
  if (known !== undefined) return known;
  const cron = new Cron(schedule);
  let n = 0;
  // From just before, so that a start at midnight sharp counts.
  for (let next = cron.nextRun(new Date(wholeDay ? from - 1_000 : from)); next && next.getTime() < to; next = cron.nextRun(next)) n++;
  if (wholeDays.size > 5_000) wholeDays.clear();
  if (wholeDay) wholeDays.set(key, n);
  return n;
}

/** Whether something other than the time or another routine can start it. */
const isLoose = (r: Routine) => r.enabled && !!(r.watch || r.spare || r.pc || r.github || r.web);

const mean = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
const total = (r: Pick<Spent, "tokensIn" | "tokensOut">) => r.tokensIn + r.tokensOut;

export function usageReport({ db, routines, dailyTokens, period, now }: { db: Db; routines: LoadedRoutine[]; dailyTokens: number; period: Period; now: number }): UsageReport {
  const { before, start, end } = bounds(period, now);
  const days = daysBetween(start, end);
  const today = days.findLastIndex((d) => d <= now); // -1 if it hasn't begun
  const dayOf = (at: number) => days.findLastIndex((d) => d <= at);

  const all = db.spentSince(Math.min(before, now - LOOK_BACK)).filter((r) => r.at <= now);
  const live = new Map<string, Routine>(routines.flatMap((r) => (r.ok ? [[r.routine.id, r.routine] as const] : [])));
  const counted = [...live.values()];

  // What one run usually takes, from its newest runs.
  const perRun = new Map<string, number | null>();
  for (const id of new Set([...live.keys(), ...all.map((r) => r.routineId)])) {
    perRun.set(id, mean(db.runsOf(id, RUNS * 3).filter((r) => r.endedAt && r.trigger !== "reply" && total(r)).slice(0, RUNS).map(total)));
  }

  const endOf = (i: number) => days[i + 1] ?? end;
  /** How much of each day is still to come. */
  const left = days.map((d, i) => (i < today ? 0 : i > today ? 1 : (endOf(i) - now) / (endOf(i) - d)));
  /** Per day, going by the last weeks. */
  const pace = (r: Routine, of: (run: Spent) => number, triggers: Trigger[]) => {
    const known = Math.max(LEAST_DAYS, Math.min(LOOK_BACK, now - (db.firstRun(r.id) ?? now)) / DAY);
    return all.reduce((n, x) => n + (x.routineId === r.id && x.at > now - LOOK_BACK && triggers.includes(x.trigger) ? of(x) : 0), 0) / known;
  };

  /** How often it will probably start on each day. */
  const starts = new Map<string, number[]>();
  const startsOf = (r: Routine, before: string[] = []): number[] => {
    const known = starts.get(r.id);
    if (known) return known;
    if (!r.approved || db.pauseOf(r.id) || before.includes(r.id)) return days.map(() => 0);
    const loose = pace(r, () => 1, isLoose(r) ? LOOSE : BY_HAND);
    const first = r.enabled && r.after ? live.get(r.after) : undefined;
    const chained = first && startsOf(first, [...before, r.id]);
    const list = days.map((d, i) => {
      if (i < today) return 0;
      const planned = r.enabled && r.schedule ? countStarts(r.schedule, i === today ? now : d, endOf(i), i !== today) : 0;
      return planned + loose * left[i] + (chained?.[i] ?? 0);
    });
    starts.set(r.id, list);
    return list;
  };

  /** Tokens still to come per day, by routine. */
  const coming = new Map<string, number[]>();
  for (const r of counted) {
    const each = perRun.get(r.id) ?? 0;
    const replies = pace(r, total, ["reply"]);
    coming.set(r.id, startsOf(r).map((n, i) => Math.round(n * each + replies * left[i])));
  }

  const inPeriod = all.filter((r) => r.at >= start);
  const amount = (runs: Spent[], who: Routine[]): Amount => ({
    used: runs.reduce((n, r) => n + total(r), 0),
    expected: who.reduce((n, r) => n + coming.get(r.id)!.reduce((a, b) => a + b, 0), 0),
  });

  const ids = new Set([...inPeriod.map((r) => r.routineId), ...counted.map((r) => r.id)]);
  const byRoutine = [...ids].map((id): RoutineUsage => {
    const runs = inPeriod.filter((r) => r.routineId === id);
    const now = live.get(id);
    const usual = perRun.get(id) ?? null;
    return { id, name: now?.name ?? runs[0].routineName, exists: routines.some((r) => (r.ok ? r.routine.id : r.id) === id), runs: runs.length, perRun: usual === null ? null : Math.round(usual), ...amount(runs, counted.filter((r) => r.id === id)) };
  });

  const sum = (key: "tokensIn" | "tokensOut" | "tokensCached") => inPeriod.reduce((n, r) => n + r[key], 0);
  const perDay = days.map((at, i) => ({ at, used: inPeriod.filter((r) => dayOf(r.at) === i).reduce((n, r) => n + total(r), 0), expected: counted.reduce((n, r) => n + coming.get(r.id)![i], 0) }));
  const most = (a: Amount, b: Amount) => b.used + b.expected - (a.used + a.expected);
  return {
    period, start, end, before,
    ...amount(inPeriod, counted),
    previous: all.filter((r) => r.at >= before && r.at < start).reduce((n, r) => n + total(r), 0),
    days: perDay,
    routines: byRoutine.sort((a, b) => most(a, b) || a.name.localeCompare(b.name)),
    tokensIn: sum("tokensIn"), tokensOut: sum("tokensOut"), tokensCached: sum("tokensCached"),
    overLimit: dailyTokens && perDay.some((d, i) => i >= today && d.used + d.expected > dailyTokens) ? dailyTokens : null,
    unknown: counted.filter((r) => perRun.get(r.id) == null && (startsOf(r).some(Boolean) || (isLoose(r) && r.approved))).map((r) => r.name),
    since: db.firstRun(),
  };
}
