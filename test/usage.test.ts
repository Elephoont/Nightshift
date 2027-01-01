// Counting tokens, and the estimate of what's still to come.
import assert from "node:assert/strict";
import path from "node:path";
import { after, test } from "node:test";
import { Db } from "../src/store/db.ts";
import { type LoadedRoutine, parseRoutine } from "../src/store/routines.ts";
import { tips } from "../src/tips.ts";
import type { Trigger } from "../src/types.ts";
import { bounds, usageReport } from "../src/usage.ts";
import { permissions, tempDir } from "./helpers.ts";

const folder = tempDir();
const db = new Db(path.join(folder, "t.db"));
after(() => db.close());
const NOW = new Date(2026, 2, 11, 12).getTime(); // a Wednesday at noon
const day = (n: number, hour = 9) => new Date(2026, 2, n, hour).getTime();
const routine = (id: string, change: object = {}): LoadedRoutine => ({ ok: true, routine: parseRoutine(id, { name: id, permissions: permissions(), ...change }, "Do it.", folder) });
const ran = (id: string, at: number, tokens: number, { trigger = "schedule" as Trigger } = {}) => {
  const run = db.addRun({ routineId: id, routineName: id, trigger, model: "m" });
  db.updateRun(run.id, { status: "succeeded", startedAt: at, endedAt: at + 1, tokensIn: tokens - 10, tokensOut: 10, tokensCached: 5 });
};

test("knows where weeks and months begin", () => {
  assert.deepEqual(bounds("week", NOW), { before: day(2, 0), start: day(9, 0), end: day(16, 0) });
  assert.deepEqual(bounds("week", day(15, 23)).start, day(9, 0), "Sunday still belongs to it");
  assert.deepEqual(bounds("month", NOW), { before: new Date(2026, 1, 1).getTime(), start: day(1, 0), end: new Date(2026, 3, 1).getTime() });
});

test("adds up what was used and what's still to come", () => {
  const routines = [
    routine("daily", { schedule: "0 9 * * *" }), // 4 more this week, Thursday to Sunday
    routine("next", { after: "daily" }),
    routine("byhand"),
    routine("off", { schedule: "0 9 * * *", enabled: false }),
    routine("new", { schedule: "0 14 * * 3" }),
    { ok: false, id: "broken", problems: ["x"] } as LoadedRoutine,
  ];
  ran("daily", day(5), 900); // last week
  for (const d of [9, 10, 11]) ran("daily", day(d), 1_100);
  ran("next", day(11, 10), 500, { trigger: "after" });
  ran("byhand", day(10), 7_000, { trigger: "manual" }); // one in a week: a seventh of 7000 a day
  ran("off", day(9), 300);
  ran("gone", day(9), 50);
  const report = (change: object = {}) => usageReport({ db, routines, dailyTokens: 5_000, period: "week" as const, now: NOW, ...change });

  const week = report();
  const by = Object.fromEntries(week.routines.map((r) => [r.id, [r.runs, r.perRun, r.used, r.expected]]));
  assert.deepEqual(by, { daily: [3, 1_050, 3_300, 4_200], next: [1, 500, 500, 2_000], byhand: [1, 7_000, 7_000, 4_500], off: [1, 300, 300, 0], new: [0, null, 0, 0], gone: [1, 50, 50, 0] });
  assert.deepEqual(week.routines.map((r) => r.id).slice(0, 2), ["byhand", "daily"], "the biggest come first");
  assert.equal(week.routines.find((r) => r.id === "gone")!.exists, false);
  assert.deepEqual([week.used, week.expected, week.previous, week.unknown, week.since], [11_150, 10_700, 900, ["new"], day(5)]);
  assert.deepEqual(week.days.map((d) => [d.used, d.expected]), [[1_450, 0], [8_100, 0], [1_600, 500], [0, 2_550], [0, 2_550], [0, 2_550], [0, 2_550]]);
  assert.deepEqual([week.tokensIn, week.tokensOut, week.tokensCached], [11_080, 70, 35]);
  // Each day still to come takes 2,550.
  assert.deepEqual([week.overLimit, report({ dailyTokens: 2_000 }).overLimit, report({ dailyTokens: 0 }).overLimit], [null, 2_000, null]);

  const month = report({ period: "month" });
  assert.deepEqual([month.days.length, month.used, month.routines.find((r) => r.id === "daily")!.expected], [31, 12_050, 20 * 1_050]);

  const next = report({ period: "next-week" });
  assert.deepEqual([next.start, next.before, next.used, next.previous, next.expected], [day(16, 0), day(9, 0), 0, 11_150, 7 * (1_050 + 500 + 1_000)]);
  assert.deepEqual([bounds("next-month", new Date(2026, 11, 29).getTime())], [{ before: new Date(2026, 11, 1).getTime(), start: new Date(2027, 0, 1).getTime(), end: new Date(2027, 1, 1).getTime() }]);

  db.pause("daily", "It failed too often.");
  assert.deepEqual(report().routines.filter((r) => ["daily", "next"].includes(r.id)).map((r) => r.expected), [0, 0], "nor what follows it");
  db.unpause("daily");
});

test("follows what files set off", () => {
  const routines = [routine("files", { watch: { folder: null, files: "*.md", gapMinutes: 5 } }), routine("then", { after: "files" }), routine("loop-a", { after: "loop-b" }), routine("loop-b", { after: "loop-a" })];
  for (let i = 0; i < 7; i++) ran("files", day(10, 8 + i), 100, { trigger: "files" });
  ran("then", day(10, 20), 40, { trigger: "after" });
  ran("files", day(10, 21), 700, { trigger: "reply" });
  const expected = () => usageReport({ db, routines, dailyTokens: 0, period: "week", now: NOW });
  // Four and a half days, one start a day. The replies come on top, at a seventh of 700 a day.
  assert.deepEqual(expected().routines.filter((r) => r.expected).map((r) => [r.id, r.expected, r.used]), [["files", 900, 1_400], ["then", 180, 40]]);
});

test("tips: points out limits, many questions and reports that never change", () => {
  const add = (id: string, change: object, asks = 0) => {
    const run = db.addRun({ routineId: id, routineName: id, trigger: "schedule", model: "m" });
    db.updateRun(run.id, { status: "succeeded", startedAt: NOW, endedAt: NOW, tokensIn: 990, tokensOut: 10, ...change });
    for (let i = 0; i < asks; i++) db.addEvent(run.id, "asked", "Asked you about PowerShell: Command isn't on your list: x");
  };
  add("tip-cut", { status: "limit" });
  add("tip-cut", {});
  add("tip-day", { status: "limit", tokensIn: 0, tokensOut: 0 }); // the day's tokens were used up before it began
  add("tip-asks", {}, 3);
  add("tip-few", {}, 2);
  for (let i = 0; i < 5; i++) {
    add("tip-same", { headline: "Nothing new" });
    add("tip-hand", { headline: "Nothing new" });
    add("tip-needed", { headline: "Nothing new", needsUser: i === 2 });
  }
  const daily = { schedule: "0 9 * * *" };
  const list = tips([routine("tip-cut"), routine("tip-day"), routine("tip-asks"), routine("tip-few"), routine("tip-same", daily), routine("tip-hand"), routine("tip-needed", daily), routine("tip-never", daily), { ok: false, id: "broken", problems: ["x"] }], db);
  assert.deepEqual(list.map((t) => t.id), ["tip-cut", "tip-asks", "tip-same"]);
  assert.match(list[0].text, /^1 of its last 2 runs hit a limit/);
  assert.match(list[1].text, /3 times in its last run, most often about PowerShell/);
  assert.match(list[2].text, /^Its last 5 runs all reported the same: "Nothing new"\. Each took about 1,000 tokens/);
});

test("a schedule that runs every minute doesn't hold everything up", () => {
  const routines = [routine("minute", { schedule: "* * * * *" })];
  ran("minute", day(10), 10);
  const month = () => {
    const start = performance.now();
    const report = usageReport({ db, routines, dailyTokens: 0, period: "month", now: NOW });
    return { report, took: performance.now() - start };
  };
  const first = month();
  assert.equal(first.report.routines.find((r) => r.id === "minute")!.expected, (20.5 * 1_440 - 1) * 10);
  // Only the rest of today is counted again, which is a fortieth of the work. Compared with the first time
  // and not with a fixed time, because all test files run at once and the PC can be busy.
  const again = Math.min(...[1, 2, 3].map(() => month().took));
  assert.ok(again < first.took / 4, `whole days are remembered: ${Math.round(first.took)} ms, then ${Math.round(again)} ms`);
});
