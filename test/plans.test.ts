// What you see of the limits of your plans: in the app's data, in the answer to "limits" and in the overview on Discord.
import assert from "node:assert/strict";
import { test } from "node:test";
import { boardText, limitsText, waitLine } from "../src/board.ts";
import { AGY_REPORT_FRESH, agyShown, NAMES, type ShownLimits } from "../src/providers.ts";
import { markBlocked, savePlan } from "../src/settings.ts";
import { Db } from "../src/store/db.ts";
import type { ActiveRun, Provider } from "../src/types.ts";
import { tempPaths } from "./helpers.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const AT = (ms: number) => `<t:${Math.round(ms / 1_000)}:R>`;

const shares = (s: ShownLimits) => s.windows.map((w) => [w.name, Math.round(w.used * 100), w.resetsAt]);

test("Antigravity's report becomes limits to look at, and what it doesn't say is never made up", () => {
  const now = Date.now();
  const both = "5-hour limit 80% left Resets in 2h\nWeekly limit 90% left Resets in 3d";
  const shown = (report: string | null, age = 0) => agyShown(report, now - age, null, now);
  assert.deepEqual(shown(both), { windows: [{ name: "five_hour", used: 1 - 0.8, resetsAt: now + 2 * HOUR }, { name: "seven_day", used: 1 - 0.9, resetsAt: now + 72 * HOUR }], blockedUntil: null, at: now, old: false, note: null });

  const one = shown("Weekly limit 90% left Resets in 3d");
  assert.deepEqual([shares(one), one.note], [[["seven_day", 10, now + 72 * HOUR]], "Its report doesn't say how much of its 5-hour limit is left."]);
  assert.deepEqual(shares(shown("5-hour limit 80% left\nWeekly limit 90% left")), [["five_hour", 20, null], ["seven_day", 10, null]]);

  const full = shown("5-hour limit 0% left Resets in 2h\nWeekly limit 90% left Resets in 3d");
  assert.deepEqual([shares(full)[0], full.blockedUntil], [["five_hour", 100, now + 2 * HOUR], now + 2 * HOUR]);

  for (const [report, note] of [["See your dashboard", /because its report couldn't be read\.$/], [null, /because it gave no report\.$/], ["Claude models 5-hour limit 80% left", /says nothing about its default model\.$/]] as const) {
    const unknown = shown(report);
    assert.deepEqual([unknown.windows, unknown.blockedUntil], [[], null]);
    assert.match(unknown.note!, note);
  }
});

test("an old report still shows what it said, as far as that can still be true", () => {
  const now = Date.now();
  const shown = (report: string, age: number) => agyShown(report, now - age, null, now);
  const old = shown("5-hour limit 80% left Resets in 2h\nWeekly limit 90% left Resets in 3d", HOUR);
  assert.deepEqual([shares(old), old.old, old.at, old.note], [[["five_hour", 20, now + HOUR], ["seven_day", 10, now + 71 * HOUR]], true, now - HOUR, null]);
  for (const report of ["5-hour limit 80% left Resets in 2h\nWeekly limit 90% left Resets in 3d", "5-hour limit 80% left\nWeekly limit 90% left Resets in 3d"]) {
    const later = shown(report, 3 * HOUR);
    assert.deepEqual([later.windows.map((w) => w.name), later.note], [["seven_day"], "How much of its 5-hour limit is used isn't known any more."]);
  }
  const nothing = shown("5-hour limit 80% left\nWeekly limit 90% left", AGY_REPORT_FRESH + 1);
  assert.deepEqual([nothing.windows, nothing.note], [[], "Its limits aren't known right now, because its report is too old."]);
});

/** Claude and Codex with both limits. */
function known(db: Db, now: number): void {
  for (const provider of ["claude", "codex"] as const) savePlan(db, { at: now, status: "allowed", type: null, resetsAt: null, windows: [{ name: "five_hour", used: 0.25, resetsAt: now + HOUR }, { name: "seven_day", used: 0.5, resetsAt: now + 48 * HOUR }] }, provider);
}

test("limits and the overview name the provider on each line, for all three", (t) => {
  const db = new Db(tempPaths().db);
  t.after(() => db.close());
  const now = Date.now();
  const board = (agy: ShownLimits | null) => boardText(db, [], false, [], agy);
  assert.match(limitsText(db, null), /^Nobody has said lately/);
  assert.doesNotMatch(board(null), /Your plans/);

  known(db, now);
  const agy = agyShown("5-hour limit 80% left Resets in 2h\nWeekly limit 90% left", now, null, now);
  for (const text of [limitsText(db, agy), board(agy)]) {
    for (const who of ["Claude", "Codex", "Antigravity"]) for (const limit of ["5-hour limit", "Weekly limit"]) assert.equal(text.split(`${who}, ${limit}`).length, 2, `${who}, ${limit}: ${text}`);
    assert.ok(text.includes(`20% used, starts again ${AT(now + 2 * HOUR)}`) && text.includes("10% used, no reset time known"), text);
    assert.doesNotMatch(text, / 0% used|NaN|null|undefined/);
  }
  assert.match(limitsText(db, agy), /for everything you do with Codex\.[\s\S]*\nChecked <t:\d+:R>\.$/);

  const unread = agyShown("See your dashboard", now, null, now);
  assert.match(limitsText(db, unread), /\*\*Antigravity\*\*: Its limits aren't known right now, because its report couldn't be read\./);
  assert.match(board(unread), /\nAntigravity: Its limits aren't known right now, because its report couldn't be read\.$/);
  const old = agyShown("5-hour limit 80% left Resets in 2h\nWeekly limit 90% left Resets in 3d", now - HOUR, null, now);
  assert.match(limitsText(db, old), /Checked <t:\d+:R>, so more may be used by now\.$/);
  assert.ok(board(old).includes(`Antigravity, 5-hour limit: 20% used, starts again ${AT(now + HOUR)}, as of ${AT(now - HOUR)}`));
  for (const text of [limitsText(db, null), board(null)]) assert.doesNotMatch(text, /Antigravity/, "not if it isn't used here");

  const blocked = { windows: [], blockedUntil: now + HOUR, at: now, old: false, note: null };
  assert.ok(limitsText(db, blocked).includes(`**Antigravity** is used up until ${AT(now + HOUR)}.`));
  assert.ok(board(blocked).endsWith(`Antigravity: used up until ${AT(now + HOUR)}`));
  markBlocked(db, "claude", now + HOUR);
  assert.ok(limitsText(db, null).includes(`**Claude** is used up until ${AT(now + HOUR)}.`));
});

test("the overview fits in one message, with six limits and the longest names, and every limit stays on it", (t) => {
  const db = new Db(tempPaths().db);
  t.after(() => db.close());
  const now = Date.now();
  known(db, now);
  const long = (n: number) => `${n} ${"A very long name ".repeat(12)}`;
  const providers = Object.keys(NAMES) as Provider[];
  const active: ActiveRun[] = Array.from({ length: 9 }, (_, n) => {
    const run = db.addRun({ routineId: `r${n}`, routineName: long(n), trigger: "manual", model: "x" });
    db.updateRun(run.id, { status: "running", startedAt: now, provider: providers[n % 4] });
    return { run: db.run(run.id)!, wait: n % 2 ? { reason: "waits to try again, because Antigravity couldn't be reached (try 5 of 5 is next)", until: now + HOUR } : null };
  });
  for (let n = 0; n < 6; n++) {
    const run = db.addRun({ routineId: "done", routineName: long(n), trigger: "manual", model: "x" });
    db.updateRun(run.id, { status: "failed", endedAt: now + n, error: long(n) });
    db.addInbox(run, "approval", long(n), "x", { answer: "pending" });
  }
  const agy = agyShown("5-hour limit 80% left Resets in 9h\nWeekly limit 90% left Resets in 3d", now - HOUR, null, now);
  const text = boardText(db, [], true, active, { ...agy, note: "Its limits aren't known right now, because its report says nothing about gemini-with-a-very-long-name-that-goes-on." });
  assert.ok(text.length <= 2_000, String(text.length));
  assert.equal(text.match(/^[▰▱]{10} /gm)?.length, 6);
  assert.ok(text.includes(waitLine(active[1].wait!)), "why a run waits isn't cut");
  for (const title of ["Now", "Waiting for you", "Latest", "Your plans"]) assert.ok(text.includes(`**${title}**`), title);
});

test("the overview has room for two limits of a plan, and the one that's used most is always one of them", (t) => {
  const db = new Db(tempPaths().db);
  t.after(() => db.close());
  const now = Date.now();
  const limits = { five_hour: 0.2, seven_day: 0.4, [`a model with ${"a long name ".repeat(20)}`]: 0.9, other: 0.1 };
  const [five, week, model, other] = Object.entries(limits).map(([name, used]) => ({ name, used, resetsAt: now + HOUR }));
  for (const [windows, shown] of [[[five, week, model], [20, 90]], [[model, five, week], [90, 20]], [[five, model, week, other], [20, 90]], [[other, week, five, model], [10, 90]], [[week, five, other], [40, 20]], [[five, week], [20, 40]], [[model], [90]]] as const) {
    const text = boardText(db, [], false, [], { windows: [...windows], blockedUntil: null, at: now, old: false, note: null });
    assert.deepEqual([...text.matchAll(/^[▰▱]{10} Antigravity, .*: (\d+)% used/gm)].map((m) => Number(m[1])), shown);
    assert.ok(text.length <= 1_950 && !/a long name a long name a long name a long name a long name /.test(text), text);
  }
});

test("the overview says who does a run, and nothing for an old one without a provider", (t) => {
  const db = new Db(tempPaths().db);
  t.after(() => db.close());
  for (const provider of [...(Object.keys(NAMES) as Provider[]), null]) {
    const run = db.addRun({ routineId: "r", routineName: "Backup", trigger: "manual", model: "x" });
    db.updateRun(run.id, { status: "running", startedAt: Date.now(), provider });
    assert.match(boardText(db, [], false, [{ run: db.run(run.id)!, wait: null }]), provider ? new RegExp(`- \\*\\*Backup\\*\\*: on ${NAMES[provider]}, started <t`) : /- \*\*Backup\*\*: started <t/);
  }
});
