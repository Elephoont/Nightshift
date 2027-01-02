// Who Automatic chooses, and why: by the kind of work and by how much of each limit is left.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { describe, test, type TestContext } from "node:test";
import { AgyAccount, agyCliKey } from "../src/agy.ts";
import { type AgentEvents, ClaudeTrouble } from "../src/claude.ts";
import { CodexAccount, isOutage, runCodex } from "../src/codex.ts";
import { agyApproval, codexApproval } from "../src/probe.ts";
import { AGY_REPORT_FRESH, agyStanding, goToOther, pickProvider, routeProvider, type Standing, taskOf } from "../src/providers.ts";
import { Runner, type RunnerDeps } from "../src/runner.ts";
import { markBlocked, savePlan } from "../src/settings.ts";
import { startTime } from "../src/start.ts";
import { Db } from "../src/store/db.ts";
import { Routines } from "../src/store/routines.ts";
import type { Provider, Routine, Run } from "../src/types.ts";
import { EDIT, permissions, tempDir, tempPaths, until } from "./helpers.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const used = (...shares: number[]): Standing => ({ ready: true, plan: { blockedUntil: null, windows: shares.map((u, i) => ({ name: i ? "seven_day" : "five_hour", used: u, resetsAt: 1 })) } });
const unknown: Standing = { ready: true, plan: null };
const full: Standing = { ready: true, plan: { blockedUntil: 9, windows: [] } };
const off: Standing = { ready: false, plan: null };

const task = (change: Partial<Routine> = {}) => taskOf({ model: null, permissions: permissions(), connections: [], createRoutines: "refuse", updates: "refuse", starts: [], ...change });
const reading = task();
const files = task({ permissions: permissions(EDIT) });
const managing = task({ connections: ["control"] });

test("below 80% used, Claude goes first, however much the others have left", () => {
  const route = (claude: Standing, work = reading, codex = used(0), antigravity = used(0.03)) => routeProvider("auto", { claude, codex, antigravity }, work);
  for (const work of [reading, files, managing, task({ model: "opus" })]) {
    for (const claude of [used(0), used(0.79), used(0.79, 0.5), used(0.5, 0.79)]) assert.equal(route(claude, work).provider, "claude", JSON.stringify([claude.plan, work.about]));
  }
  for (const claude of [used(0.8), used(0.1, 0.8), used(0.81)]) assert.equal(route(claude).provider, "codex", JSON.stringify(claude.plan));
  assert.equal(route(used(0.8), reading, used(0.92), used(0.8)).provider, "claude", "from there on, room and fit decide, and it can still win");
  for (const claude of [unknown, full, off]) assert.equal(route(claude).provider, "codex", "not if its room is unknown, or it can't work");
  assert.equal(route(used(0.5), task({ model: "gpt-9" })).provider, "codex", "a model of another maker");
  assert.equal(route(used(0.5), task({ model: "gemini-4" })).provider, "antigravity");

  assert.equal(route(used(0.35)).note, "Runs on Claude, chosen automatically: it goes first while less than 80% of its tightest limit is used. Room left: Claude 65%, Codex 100%, Antigravity 97%");
  assert.match(route(used(0.796)).note!, /^Runs on Claude, .*less than 80%.*Claude just over 20%, /, "rounding doesn't contradict the reason");
  for (const claude of [used(0.8), used(0.804)]) assert.match(route(claude).note!, /^Runs on Codex, .*: nobody is known to have more room, which counts now that Claude has used 80% or more of a limit\. Room left: Claude 20%, /);
  assert.doesNotMatch(route(used(0.5), task({ model: "gpt-9" })).note!, /80%/);

  const now = { claude: used(0.3), codex: used(0), antigravity: used(0) };
  assert.equal(goToOther("codex", "limit", { ...now, codex: full }, files)?.to, "claude");
  for (const why of ["limit", "signin"] as const) assert.equal(goToOther("claude", why, now, files)?.to, "codex", "a run that it turned away doesn't go back to it");
});

test("from 80% used, Claude goes first if there's little between them, and the others take over before it runs out", () => {
  const pick = (claude: Standing, codex: Standing, antigravity: Standing = off, work = reading) => pickProvider("auto", { claude, codex, antigravity, gemini: unknown }, work);
  assert.equal(pick(used(0.85), used(0.75)), "claude", "10 points is comparable");
  assert.equal(pick(used(0.83), used(0.73)), "claude", "also where that isn't exactly 0.1 to a computer");
  assert.equal(pick(used(0.85), used(0.74)), "codex");
  assert.equal(pick(used(0.95), used(0.4)), "codex");
  assert.equal(pick(used(0.1, 0.95), used(0.4)), "codex", "the tightest limit counts");
  assert.equal(pick(used(0.95), off, used(0.2)), "antigravity");
  assert.equal(pick(used(0.95), off, used(0.2), files), "antigravity");
  assert.equal(pick(used(0.95), used(0.2), used(0.15)), "codex");
  assert.equal(pick(used(0.95), used(0.92)), "codex", "with everyone nearly out, the most room counts");
  assert.equal(pick(used(0.95), used(0.95)), "claude");
  assert.equal(pick(used(0.95), off), "claude", "the paid API doesn't spare anyone's plan");
});

test("the kind of work counts, and comes from the settings only", () => {
  const pick = (work: typeof reading, claude: Standing, codex: Standing, antigravity: Standing) => pickProvider("auto", { claude, codex, antigravity }, work);
  assert.deepEqual([reading, files, managing].map((work) => pick(work, used(0.8), used(0.85), used(0.65))), ["antigravity", "claude", "claude"]);
  assert.equal(pick(managing, used(0.8), used(0.65), off), "claude");
  assert.equal(pick(managing, used(0.95), used(0), off), "codex", "it still spares Claude");
  for (const change of [{ createRoutines: "ask" }, { updates: "allow" }, { starts: ["other"] }] as Partial<Routine>[]) assert.deepEqual(task(change), managing);
  assert.equal(pick(task({ model: "gpt-9" }), used(0.3), used(0.45), used(0.3)), "codex");
  assert.equal(pick(task({ model: "gemini-4" }), used(0.3), used(0.3), used(0.4)), "antigravity");
  assert.equal(pick(task({ model: "opus" }), used(0.8), used(0.65), used(0.65)), "claude");
  assert.equal(pick(task({ model: "opus" }), used(0.95), used(0.05), off), "codex");
});

test("room that isn't known is never taken for all of it", () => {
  const pick = (claude: Standing, codex: Standing, antigravity: Standing = off, work = reading) => routeProvider("auto", { claude, codex, antigravity }, work);
  assert.equal(pick(used(0.8), unknown, unknown).provider, "claude");
  assert.equal(pick(unknown, used(0.8)).provider, "codex");
  const spared = pick(used(0.95), off, { ready: true, plan: null, unknown: "its report is too old" });
  assert.equal(spared.provider, "antigravity");
  assert.match(spared.note!, /^Runs on Antigravity, chosen automatically: its room is unknown.*Claude 5%, Antigravity unknown$/);
  assert.match(spared.detail!, /Antigravity: room unknown, because its report is too old/);
  assert.doesNotMatch(spared.note! + spared.detail!, /100%/);
  assert.equal(pick(unknown, unknown, unknown).provider, "claude");
  assert.equal(pick(used(0.95), unknown, unknown, files).provider, "codex");
});

test("a choice says who and why, with everyone's room and fit, and your own choice has nothing to explain", () => {
  const now = { claude: used(0.8), codex: used(0.1, 0.85), antigravity: used(0.65), gemini: off };
  const { provider, note, detail } = routeProvider("auto", now, files);
  assert.equal(provider, "claude");
  assert.equal(note, "Runs on Claude, chosen automatically: it suits this work better, which counts now that Claude has used 80% or more of a limit. Room left: Claude 20%, Codex 15%, Antigravity 35%");
  assert.match(routeProvider("auto", { ...now, claude: used(0.85) }, reading).note!, /^Runs on Antigravity, .+: nobody is known to have more room, which/);
  assert.match(routeProvider("auto", { claude: used(0.85), codex: used(0.8) }, reading).note!, /^Runs on Claude, .+: there's little between them/);
  assert.match(detail!, /^Changing files or running commands\.\nClaude: 20% left of its 5-hour limit; suits it\nCodex: 15% left of its weekly limit; suits it\nAntigravity: 35% left of its 5-hour limit; counts as 20% less, because .+\nGemini API: off for Automatic$/);
  assert.match(routeProvider("auto", { ...now, claude: full, codex: off }, files).note!, /nobody else can work right now\. Room left: Claude used up, Antigravity 35%$/);
  assert.match(routeProvider("auto", { claude: full, codex: off, gemini: unknown }).note!, /^Runs on Gemini, chosen automatically: nobody else can work right now, and you allowed the paid API/);
  for (const pin of ["claude", "codex", "gemini", "antigravity"] as const) assert.deepEqual(routeProvider(pin, { claude: full, codex: full }), { provider: pin, note: null, detail: null });
  assert.deepEqual(goToOther("claude", "limit", { claude: full, codex: used(0.3), antigravity: used(0) }, managing), { to: "antigravity", until: null });
  assert.deepEqual(goToOther("claude", "limit", { claude: full, codex: used(0.3), antigravity: used(0) }, files), { to: "codex", until: null });
});

test("Antigravity's report counts if it's clear and recent, and only for the model that would run", () => {
  const now = Date.now();
  const read = (report: string | null, model: string | null = "gemini-3.1-pro-high", at: number | null = now) => agyStanding(report, at, model, now);
  const shares = (s: ReturnType<typeof read>) => s.plan?.windows.map((w) => [w.name, Math.round(w.used * 100), w.resetsAt && (w.resetsAt - now) / MINUTE]);
  assert.deepEqual(shares(read("Gemini models   5-hour limit   80% left   Resets in 2h")), [["five_hour", 20, 120]]);
  assert.deepEqual(shares(read("Gemini models   5-hour limit   80% left   Resets in 2h", null)), [["five_hour", 20, 120]]);
  assert.deepEqual(shares(read("Weekly limit: 35% used, resets in 1 day 2h 5m\n5-hour limit: 90% remaining")), [["seven_day", 35, 1_565], ["five_hour", 10, null]], "no reset is made up");
  assert.deepEqual(shares(read("5-hour 80% left, resets in 1h, weekly 10% left, resets in 2d")), [["five_hour", 20, 60], ["seven_day", 90, 2_880]]);

  const perModel = "Gemini 3.1 Pro (High)\n  5-hour limit  70% left\n  Resets in 3h\nGemini 3.1 Pro (Low)\n  5-hour limit  2% left\nClaude and GPT models  0% left  Resets in 4h\nGemini models  weekly limit  60% left";
  assert.deepEqual(shares(read(perModel)), [["five_hour", 30, 180], ["seven_day", 40, null]]);
  assert.deepEqual(shares(read(perModel, null)), [["seven_day", 40, null]], "only what goes for every model, if it isn't known which one runs");
  assert.match(read("Claude models  5-hour limit  80% left").unknown!, /says nothing about gemini-3\.1-pro-high/);
  assert.deepEqual(shares(read("Pro plan  5-hour limit  50% left")), [["five_hour", 50, null]]);

  const both = "5-hour limit 0% left Resets in 2h\nWeekly limit 100% used Resets in 3d";
  assert.equal(read(both).plan!.blockedUntil, now + 72 * HOUR, "the last of its full limits is what it waits for");
  const open = read("5-hour limit 0% left Resets in 2h\nWeekly limit 0% left");
  assert.equal(open.plan!.blockedUntil, null);
  assert.equal(pickProvider("auto", { claude: used(0.95), codex: off, antigravity: { ready: true, ...open } }), "claude");

  for (const [report, at] of [[null, now], [" \n", now], ["5-hour limit 80% left", null], ["5-hour limit 80% left", now + HOUR], ["5-hour limit 80% left", now - AGY_REPORT_FRESH - 1], ["See your dashboard", now], ["5-hour limit 180% left", now], ["5-hour limit 0% left Resets in 1m", now - 2 * MINUTE]] as const) {
    const answer = read(report, null, at);
    assert.ok(answer.plan === null && answer.unknown, JSON.stringify([report, at, answer]));
  }
});

test("the table that Antigravity 1.6.7 really gives can be read", () => {
  const now = Date.parse("2027-01-01T22:55:00Z");
  const read = (report: string, model: string | null = null) => agyStanding(report, now, model, now);
  const table = "Gemini Models\tWeekly Limit Remaining\t97%\t2027-01-08T05:43:38Z\nGemini Models\tFive Hour Limit Remaining\t90%\t2027-01-02T01:38:02Z";
  for (const model of [null, "gemini-3.1-pro-high"]) {
    const { plan, unknown } = read(table, model);
    assert.equal(unknown, undefined);
    assert.deepEqual(plan!.windows.map((w) => [w.name, Math.round(w.used * 100), w.resetsAt]), [["seven_day", 3, Date.parse("2027-01-08T05:43:38Z")], ["five_hour", 10, Date.parse("2027-01-02T01:38:02Z")]]);
    assert.equal(plan!.blockedUntil, null);
  }
  assert.equal(read(table.replace("90%", "0%")).plan!.blockedUntil, Date.parse("2027-01-02T01:38:02Z"));
  assert.match(read(table.replaceAll("Gemini", "Claude")).unknown!, /says nothing about/);
  const shares = (report: string) => read(report).plan!.windows.map((w) => [w.name, Math.round(w.used * 100)]);
  assert.deepEqual(shares("Weekly limit used: 35%"), [["seven_day", 35]]);
  assert.deepEqual(shares("5-hour 80% left 35% used weekly"), [["five_hour", 20], ["limit", 35]], "a word between two numbers belongs to the first");
});

test("a report that can't be read is in the log's details, so its real wording can be seen", () => {
  const now = Date.now();
  const detail = (report: string) => routeProvider("auto", { claude: used(0.5), codex: off, antigravity: { ready: true, ...agyStanding(report, now, null, now) } }).detail!;
  assert.match(detail("\n  Quota: plenty\n  Ask again later  \n"), /because its report couldn't be read;[\s\S]*\n\nWhat Antigravity said about its limits:\nQuota: plenty\n  Ask again later$/);
  assert.match(detail("5-hour limit 180% left"), /limits:\n5-hour limit 180% left$/);
  const long = detail("x".repeat(600));
  assert.ok(long.endsWith(`\n${"x".repeat(500)}`));
  for (const fine of ["5-hour limit 80% left\nWeekly limit 90% left", ""]) assert.doesNotMatch(detail(fine), /What Antigravity said/);
});

test("a report with only one of the two limits says which one it lacks, and shows how it starts", () => {
  const now = Date.parse("2027-01-01T22:55:00Z");
  const weekly = "Gemini Models\tWeekly Limit Remaining\t97%\t2027-01-08T05:43:38Z";
  const fiveHour = "Gemini Models\tFive Hour Limit Remaining\t90%\t2027-01-02T01:38:02Z";
  const look = (report: string) => {
    const standing = agyStanding(report, now, null, now);
    return { standing, detail: routeProvider("auto", { claude: used(0.5), codex: off, antigravity: { ready: true, ...standing } }).detail! };
  };
  for (const report of [weekly, `${weekly}\n${fiveHour.replace("90%", "-")}`, `${fiveHour.replace("90%", "-")}\n${weekly}`, `${weekly}\n${fiveHour.replace("Gemini", "Claude")}`]) {
    const { standing, detail } = look(report);
    assert.deepEqual([standing.lacks, standing.plan!.windows.map((w) => [w.name, Math.round(w.used * 100), w.resetsAt])], ["5-hour limit", [["seven_day", 3, Date.parse("2027-01-08T05:43:38Z")]]], report);
    assert.match(detail, /Antigravity: 97% left of its weekly limit, but its report doesn't say how much of its 5-hour limit is left; suits it/);
    assert.ok(detail.endsWith(`\nWhat Antigravity said about its limits:\n${report}`), detail);
  }
  assert.match(look(fiveHour).detail, /90% left of its 5-hour limit, but its report doesn't say how much of its weekly limit is left/);
  const both = look(`${weekly}\n${fiveHour}`);
  assert.deepEqual([both.standing.lacks, both.standing.report], [undefined, undefined]);
  assert.equal(look(`${weekly}\n${fiveHour.replace("01-02T01:38:02Z", "01-01T20:00:00Z")}`).standing.lacks, undefined, "one that has started again was there");
});

/** A runner where Claude and Codex count as signed in, but whose programs aren't there, so a run that goes to them ends at once. */
function fixture(t: TestContext, { codexReady = false, agy = false } = {}) {
  const exists = fs.existsSync;
  const gone = ["claude.exe", "claude", "codex.exe", "codex"];
  t.mock.method(fs, "existsSync", (file: Parameters<typeof exists>[0]) => (typeof file === "string" && (gone.includes(path.basename(file).toLowerCase()) || file === process.env.NIGHTSHIFT_CLAUDE || file === process.env.NIGHTSHIFT_CODEX) ? false : exists(file)));
  const before = process.env.NIGHTSHIFT_AGY;
  process.env.NIGHTSHIFT_AGY = process.execPath;
  const paths = tempPaths();
  fs.mkdirSync(path.join(paths.antigravity, ".gemini"), { recursive: true });
  fs.writeFileSync(path.join(paths.antigravity, ".gemini", "mock-signed-in"), "");
  const db = new Db(paths.db);
  const routines = new Routines(paths);
  const codex = new CodexAccount(paths.codex, () => {}, () => {});
  const codexState = { ...codex.state, signedIn: codexReady };
  t.mock.getter(codex, "state", () => codexState);
  const fresh = t.mock.method(codex, "fresh", async () => {});
  const antigravity = new AgyAccount(paths.antigravity, () => {}, [path.join(import.meta.dirname, "mock-agy.mjs")]);
  const agyState = { ...antigravity.state, signedIn: agy as boolean | null, usage: "5-hour limit 80% left Resets in 2h" as string | null, usageCheckedAt: Date.now() as number | null };
  t.mock.getter(antigravity, "state", () => agyState);
  const look = t.mock.method(antigravity, "look", async () => agyState);
  const account = { state: { missing: false, signedIn: true }, refused() {}, worked() {} };
  const paid: string[] = [];
  const runner = new Runner({
    paths, db, routines, codex, antigravity, account: account as unknown as RunnerDeps["account"], url: () => "http://127.0.0.1:9", geminiKey: () => "mock-key",
    runGemini: ({ prompt }) => (paid.push(prompt), { finished: Promise.resolve("Paid"), async stop() {} }),
  });
  for (const check of ["checkedAgy", "checkedAgySubagents"]) db.setSetting(check, agyApproval(process.execPath));
  t.after(async () => {
    await runner.shutdown();
    db.close();
    if (before === undefined) delete process.env.NIGHTSHIFT_AGY;
    else process.env.NIGHTSHIFT_AGY = before;
  });
  const plan = (provider: Provider, share: number, reset = 2 * HOUR) => savePlan(db, { at: Date.now(), status: "allowed", type: null, resetsAt: null, windows: [{ name: "five_hour", used: share, resetsAt: Date.now() + reset }] }, provider);
  const create = (provider: Routine["provider"] = "auto", more: object = {}) => routines.create({ name: `Routine ${Math.random()}`, provider, permissions: permissions(), notify: "never", ...more }, "Say hi").id;
  const ended = async (run: Run | null) => {
    const done = await until("the run to end", () => (db.run(run!.id)!.endedAt ? db.run(run!.id)! : null));
    const notes = db.events(done.id).filter((e) => e.text.startsWith("Runs on "));
    assert.ok(notes.length <= 1, "the choice is logged once");
    return { ...done, note: notes[0]?.text ?? null, detail: notes[0]?.detail ?? null };
  };
  return { paths, db, runner, routines, account, codexState, fresh, agyState, look, paid, plan, create, ended };
}

describe("Automatic in real runs", { skip: process.platform !== "win32" && "needs Windows", timeout: 120_000 }, () => {
  test("at 95%, Claude is spared for signed-in Antigravity or Codex, and the log says why, also for Claude", async (t) => {
    const f = fixture(t, { agy: true });
    f.plan("claude", 0.95);
    const agy = await f.ended(f.runner.queue(f.create(), "schedule"));
    assert.deepEqual([agy.status, agy.provider], ["succeeded", "antigravity"], agy.error ?? "");
    assert.equal(agy.note, "Runs on Antigravity, chosen automatically: nobody is known to have more room, which counts now that Claude has used 80% or more of a limit. Room left: Claude 5%, Antigravity 80%");
    assert.match(agy.detail!, /Claude: 5% left of its 5-hour limit; suits it\nCodex: can't be used right now\nAntigravity: 80% left/);

    f.plan("claude", 0.15);
    const claude = await f.ended(f.runner.queue(f.create(), "manual"));
    assert.equal(claude.provider, "claude");
    assert.match(claude.note!, /^Runs on Claude, chosen automatically: .+ Room left: Claude 85%, Antigravity 80%$/);
  });

  test("at 79%, Claude goes before others with far more room, and at 80% it doesn't", async (t) => {
    const f = fixture(t, { codexReady: true, agy: true });
    f.plan("claude", 0.79);
    f.plan("codex", 0.01);
    const first = await f.ended(f.runner.queue(f.create(), "schedule"));
    assert.deepEqual([first.provider, first.note], ["claude", "Runs on Claude, chosen automatically: it goes first while less than 80% of its tightest limit is used. Room left: Claude 21%, Codex 99%, Antigravity 80%"]);
    f.plan("claude", 0.8);
    assert.equal((await f.ended(f.runner.queue(f.create(), "schedule"))).provider, "codex");
  });

  test("Antigravity's limits count for who may start a routine, and an agent can see them", async (t) => {
    const f = fixture(t, { agy: true });
    const of = (id: string) => ((r) => (assert.ok(r?.ok), r.routine))(f.routines.load(id));
    const pinned = of(f.create("antigravity"));
    f.plan("claude", 0.3);
    Object.assign(f.agyState, { usage: "5-hour limit 15% left Resets in 2h\nWeekly limit 60% left" });
    const start = (routine = pinned, wait = false) => startTime(f.runner.planFor(routine), wait);
    assert.throws(() => start(), /85% of the user's 5-hour limit/);
    assert.ok(Math.abs(start(pinned, true)! - Date.now() - 2 * HOUR) < 2 * MINUTE);
    assert.equal(start(of(f.create())), null, "Claude would do this one");
    const text = await f.runner.limitsText(pinned);
    assert.match(text, /^Claude:\n- 5-hour limit: 30% used[\s\S]*\n\nAntigravity:\n- 5-hour limit: 85% used, starts again .+\n- Weekly limit: 40% used, and it isn't known when it starts again\n[\s\S]*with Antigravity\./);

    f.agyState.usage = "5-hour limit 15% left";
    for (const wait of [false, true]) assert.throws(() => start(pinned, wait), /85%.*It isn't known when it starts again/);
    assert.match(await f.runner.limitsText(pinned), /\nIts report doesn't say how much of its weekly limit is left\.$/);
    f.agyState.usage = "Weekly limit 5% left";
    assert.throws(() => start(), /95% of the user's weekly limit.*It isn't known when/);
    f.agyState.usage = "See your dashboard";
    assert.equal(start(), null, "what isn't known stops nothing");
    assert.match(await f.runner.limitsText(pinned), /\n\nAntigravity:\nUnknown, because its report couldn't be read\.$/);
    markBlocked(f.db, "antigravity", Date.now() + HOUR);
    assert.match(await f.runner.limitsText(pinned), /\n\nAntigravity:\n- Used up: it can't be used until /);
    f.agyState.signedIn = null;
    assert.match(await f.runner.limitsText(pinned), /\n\nAntigravity:\nUnknown, because it couldn't say whether it's signed in\.$/);
    f.agyState.signedIn = false;
    assert.doesNotMatch(await f.runner.limitsText(pinned), /Antigravity|Claude:/);
  });

  test("what you see of Antigravity's limits is what Automatic goes by, and looking at it asks nothing", (t) => {
    const f = fixture(t, { agy: true });
    Object.assign(f.agyState, { usage: "5-hour limit 15% left Resets in 2h\nWeekly limit 60% left" });
    const routine = f.routines.load(f.create("antigravity"));
    assert.ok(routine?.ok);
    assert.deepEqual(f.runner.agyLimits()!.windows, f.runner.planFor(routine.routine)!.windows);
    f.agyState.usage = "See your dashboard";
    assert.match(f.runner.agyLimits()!.note!, /because its report couldn't be read\.$/);
    const until = Date.now() + HOUR;
    markBlocked(f.db, "antigravity", until);
    const { at, ...found } = f.runner.agyLimits()!;
    assert.deepEqual([found, at !== null], [{ windows: [], blockedUntil: until, old: false, note: null }, true], "a run found that out");
    f.agyState.signedIn = null;
    assert.match(f.runner.agyLimits()!.note!, /couldn't say whether it's signed in/);
    f.agyState.signedIn = false;
    assert.equal(f.runner.agyLimits(), null);
    assert.equal(f.look.mock.callCount(), 0);
  });

  test("the same for Codex", async (t) => {
    const f = fixture(t, { codexReady: true });
    f.plan("claude", 0.95);
    f.plan("codex", 0.5);
    const run = await f.ended(f.runner.queue(f.create(), "manual"));
    assert.equal(run.provider, "codex");
    assert.match(run.note!, /Room left: Claude 5%, Codex 50%$/);
  });

  test("logs a note when cliTools is on but Automatic picks another provider", async (t) => {
    const f = fixture(t, { agy: true });
    f.plan("claude", 0.95);
    const run = await f.ended(f.runner.queue(f.create("auto", { cliTools: true }), "schedule"));
    assert.deepEqual([run.status, run.provider], ["succeeded", "antigravity"], run.error ?? "");
    const notes = f.db.events(run.id).map((e) => e.text).join("\n");
    assert.match(notes, /Antigravity's own web search stays off in this run, because .* don't allow every website/);
  });

  test("an old report is asked for again at most once, and what stays unknown is called that", async (t) => {
    const f = fixture(t, { agy: true });
    Object.assign(f.agyState, { usageCheckedAt: Date.now() - HOUR });
    f.plan("claude", 0.5);
    assert.equal((await f.ended(f.runner.queue(f.create(), "manual"))).provider, "claude", "room that's known goes first");
    f.plan("claude", 0.95);
    const run = await f.ended(f.runner.queue(f.create(), "manual"));
    assert.deepEqual([run.provider, f.look.mock.callCount()], ["antigravity", 1]);
    assert.match(run.note!, /Antigravity unknown$/);
    assert.match(run.detail!, /because its report is too old/);
  });

  /** Lets time go by for the runner, without waiting. */
  function clock(t: TestContext) {
    const real = Date.now.bind(Date);
    let ahead = 0;
    t.mock.method(Date, "now", () => real() + ahead);
    return (ms: number) => void (ahead += ms);
  }
  const unsure = { signedIn: null, usage: null, usageCheckedAt: null };
  const works = () => ({ signedIn: true, usage: "5-hour limit 80% left Resets in 2h", usageCheckedAt: Date.now() });

  test("one look that takes too long doesn't keep Antigravity out until a restart", async (t) => {
    const f = fixture(t, { agy: true });
    const pass = clock(t);
    f.plan("claude", 0.95);
    f.agyState.usageCheckedAt = Date.now() - HOUR;
    f.look.mock.mockImplementation(async () => Object.assign(f.agyState, unsure));
    assert.equal((await f.ended(f.runner.queue(f.create(), "manual"))).provider, "claude");
    assert.equal(f.look.mock.callCount(), 1);

    f.look.mock.mockImplementation(async () => Object.assign(f.agyState, works()));
    assert.equal((await f.ended(f.runner.queue(f.create(), "manual"))).provider, "claude");
    assert.equal(f.look.mock.callCount(), 1, "not at every start");
    pass(2 * MINUTE + 1_000);
    const run = await f.ended(f.runner.queue(f.create(), "manual"));
    assert.deepEqual([run.provider, run.status, f.look.mock.callCount()], ["antigravity", "succeeded", 2]);
  });

  test("a run waits for Antigravity's report only if that can change who does it", async (t) => {
    const f = fixture(t, { agy: true });
    const pass = clock(t);
    f.agyState.usageCheckedAt = Date.now() - HOUR;
    const hanging = Promise.withResolvers<typeof f.agyState>();
    f.look.mock.mockImplementation(() => hanging.promise);
    const waits = async (run: Run | null) => {
      await new Promise((r) => setTimeout(r, 500));
      return !f.db.run(run!.id)!.endedAt;
    };
    f.plan("claude", 0.5);
    const first = await f.ended(f.runner.queue(f.create(), "manual"));
    assert.deepEqual([first.provider, f.look.mock.callCount()], ["claude", 1], "it was asked, for later runs");

    pass(HOUR);
    f.plan("claude", 0.5);
    const google = f.runner.queue(f.create("auto", { model: "gemini-4" }), "manual");
    assert.ok(await waits(google), "a model of another maker");
    pass(HOUR);
    f.plan("claude", 0.85);
    const spared = f.runner.queue(f.create(), "manual");
    assert.ok(await waits(spared), "Claude has used 80% or more");
    assert.equal(f.look.mock.callCount(), 3);
    hanging.resolve(Object.assign(f.agyState, works()));
    for (const run of [google, spared]) assert.equal((await f.ended(run)).provider, "antigravity");
  });

  test("a run that waits for a limit has Antigravity asked again too", async (t) => {
    const f = fixture(t);
    Object.assign(f.agyState, unsure);
    f.look.mock.mockImplementation(async () => Object.assign(f.agyState, works()));
    markBlocked(f.db, "claude", Date.now() + HOUR);
    const run = f.runner.queue(f.create(), "schedule")!;
    assert.deepEqual([run.status, run.quotaWait], ["queued", "claude"]);
    f.runner.retry();
    assert.equal(f.look.mock.callCount(), 1);
    await new Promise<void>((resolve) => setImmediate(resolve));
    f.runner.retry();
    assert.deepEqual([(await f.ended(run)).provider, f.look.mock.callCount()], ["antigravity", 1]);
  });

  test("Antigravity isn't asked again if it's missing, unsafe, signed out or was never used here", async (t) => {
    const f = fixture(t);
    const pass = clock(t);
    const start = async () => {
      pass(HOUR);
      f.plan("claude", 0.5);
      await f.ended(f.runner.queue(f.create(), "manual"));
      return f.look.mock.callCount();
    };
    assert.equal(await start(), 0, "its sign-in was refused");
    Object.assign(f.agyState, unsure, { missing: true });
    assert.equal(await start(), 0);
    f.agyState.missing = false;
    f.db.setSetting("unsafeAgy", agyCliKey(process.execPath));
    assert.equal(await start(), 0, "a copy that isn't safe isn't even started");
    f.db.setSetting("unsafeAgy", "");
    fs.rmSync(f.paths.antigravity, { recursive: true });
    assert.equal(await start(), 0, "never used here");
    fs.mkdirSync(f.paths.antigravity);
    assert.equal(await start(), 1);
  });

  test("a reply doesn't wait for Antigravity if someone else has the conversation", async (t) => {
    const f = fixture(t, { codexReady: true, agy: true });
    f.agyState.usageCheckedAt = Date.now() - HOUR;
    f.plan("claude", 0.5);
    f.plan("codex", 0.5);
    const reply = (provider: Provider) => {
      const earlier = f.db.addRun({ routineId: f.create(), routineName: "Talk", trigger: "manual", model: "default" });
      f.db.updateRun(earlier.id, { provider, sessionId: "11111111-1111-4111-8111-111111111111", status: "succeeded", startedAt: 1, endedAt: 2 });
      return f.ended(f.runner.reply(earlier.id, "Go on"));
    };
    // A look that doesn't end by itself. If a reply asks for one, this fails at once instead of waiting for it.
    const hanging = Promise.withResolvers<typeof f.agyState>();
    const asked = Promise.withResolvers<never>();
    f.look.mock.mockImplementation(() => (asked.reject(new Error("It waits for Antigravity")), hanging.promise));
    try {
      for (const provider of ["claude", "codex"] as const) assert.equal((await Promise.race([reply(provider), asked.promise])).note, `Runs on ${provider === "claude" ? "Claude" : "Codex"}, chosen automatically: it has the conversation so far`);
    } finally {
      hanging.resolve(f.agyState);
    }
    assert.equal(f.look.mock.callCount(), 0);

    // If Codex turns out to be signed out, everyone counts again, so then it's asked.
    f.look.mock.mockImplementation(async () => Object.assign(f.agyState, works()));
    f.fresh.mock.mockImplementation(async () => void (f.codexState.signedIn = false));
    assert.match((await reply("codex")).note!, /Room left: Claude 50%, Antigravity 80%$/);
    assert.equal(f.look.mock.callCount(), 1);
  });

  test("a full report parks the run until the last of its limits is over", async (t) => {
    const f = fixture(t, { agy: true });
    const at = Date.now();
    Object.assign(f.agyState, { usage: "5-hour limit 0% left Resets in 2h\nWeekly limit 0% left Resets in 3d", usageCheckedAt: at });
    f.account.state.missing = true;
    const run = f.runner.queue(f.create(), "schedule")!;
    assert.deepEqual([run.status, run.quotaWait, run.notBefore], ["queued", "antigravity", at + 72 * HOUR]);
    f.agyState.usage = "5-hour limit 60% left\nWeekly limit 60% left";
    f.runner.retry();
    assert.equal((await f.ended(run)).provider, "antigravity");
  });

  test("your own choice, a conversation and plan left over keep their rules", async (t) => {
    const f = fixture(t, { codexReady: true, agy: true });
    f.plan("claude", 0.95);
    f.plan("codex", 0.1);
    const pinned = await f.ended(f.runner.queue(f.create("claude"), "manual"));
    assert.deepEqual([pinned.provider, pinned.note], ["claude", null]);

    const id = f.create();
    const earlier = f.db.addRun({ routineId: id, routineName: "Talk", trigger: "manual", model: "default" });
    f.db.updateRun(earlier.id, { provider: "claude", sessionId: "11111111-1111-4111-8111-111111111111", status: "succeeded", startedAt: 1, endedAt: 2 });
    const reply = await f.ended(f.runner.reply(earlier.id, "Go on"));
    assert.deepEqual([reply.provider, reply.note], ["claude", "Runs on Claude, chosen automatically: it has the conversation so far"]);

    const halfway = f.db.addRun({ routineId: id, routineName: "Halfway", trigger: "manual", model: "default" });
    f.db.updateRun(halfway.id, { provider: "claude", carryOn: true });
    f.runner.setPaused(false);
    assert.equal((await f.ended(halfway)).provider, "claude");

    // With both about to go unused, whoever has more left does it, however little that is.
    const spare = f.routines.load(id)!;
    assert.ok(spare.ok);
    f.plan("claude", 0.5, HOUR / 2);
    f.plan("codex", 0.45, HOUR / 2);
    assert.equal(f.runner.spareProvider(spare.routine), "codex");
    const leftover = await f.ended(f.runner.queue(id, "spare"));
    assert.deepEqual([leftover.provider, leftover.note], ["codex", "Runs on Codex, chosen automatically: part of its plan would go unused"]);
    f.plan("codex", 0.5, HOUR / 2);
    assert.equal(f.runner.spareProvider(spare.routine), "claude");
    assert.equal(f.look.mock.callCount(), 0);
  });

  test("the paid API needs your yes, and doesn't spare a plan that still works", async (t) => {
    const f = fixture(t);
    f.db.setSetting("geminiModel", "gemini-test");
    f.db.setSetting("geminiAuto", "yes");
    f.plan("claude", 0.95);
    assert.equal((await f.ended(f.runner.queue(f.create(), "manual"))).provider, "claude");
    markBlocked(f.db, "claude", Date.now() + HOUR);
    f.db.setSetting("geminiAuto", "no");
    const parked = f.runner.queue(f.create(), "schedule")!;
    assert.equal(parked.quotaWait, "claude");
    f.runner.retry();
    assert.deepEqual([f.db.run(parked.id)!.status, f.paid.length], ["queued", 0]);
    await f.runner.stop(parked.id);
    f.db.setSetting("geminiAuto", "yes");
    const run = await f.ended(f.runner.queue(f.create(), "manual"));
    assert.deepEqual([run.provider, f.paid.length], ["gemini", 1]);
    assert.match(run.note!, /you allowed the paid API for that/);
  });
});

test("only words that are known to mean an outage count as one", () => {
  for (const text of ["workspace routing discovery timed out", "error sending request for url (https://chatgpt.com/x)", "503 Service Unavailable"]) assert.ok(isOutage(text), text);
  for (const text of ["timed out", "unknown model", "invalid config: connection refused", "401 Unauthorized: error sending request for url (https://x)", "usage limit reached, 503 Service Unavailable", "Your sign-in timed out", ""]) assert.ok(!isOutage(text), text);
});

describe("Codex can't be reached before it begins", { timeout: 60_000 }, () => {
  /** Has every start of Codex run this pretend one, which turns down the request named in "at" with "message". */
  function pretendCodex(t: TestContext, at: string, message: string) {
    const script = path.join(tempDir(), "codex.mjs");
    fs.writeFileSync(script, `
      import readline from "node:readline";
      const [at, message] = process.argv.slice(2);
      const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
      const answers = { initialize: {}, "account/read": { account: { type: "apiKey" } }, "thread/start": { thread: { id: "one" } }, "turn/start": { turn: { id: "t" } } };
      readline.createInterface({ input: process.stdin }).on("line", (line) => {
        const { id, method } = JSON.parse(line);
        if (id === undefined) return;
        if (at === "begun" && method === "turn/start") send({ method: "turn/started", params: { turn: { id: "t" } } });
        send(method === at || (at === "begun" && method === "turn/start") ? { id, error: { message } } : { id, result: answers[method] });
      });
    `);
    const spawn = childProcess.spawn;
    t.mock.method(childProcess, "spawn", ((exe: string, args: string[], options: object) => (args.includes("app-server") ? spawn(process.execPath, [script, at, message], options) : spawn(exe, args, options))) as typeof spawn);
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });
  }
  const OUT = "workspace routing discovery timed out";

  for (const [at, message, offline] of [["thread/start", OUT, true], ["turn/start", OUT, true], ["begun", OUT, false], ["thread/start", "unknown model", false]] as const) {
    test(`${at}: ${message}`, async (t) => {
      pretendCodex(t, at, message);
      const home = tempDir();
      const events = { started() {}, model() {}, reached() {}, used() {}, plan() {}, note() {}, said() {}, toolFinished() {}, approve: async () => ({ allowed: false, reason: "" }) } as AgentEvents;
      const run = runCodex({ exe: process.execPath, codexHome: path.join(home, "codex-home"), cwd: home, home, model: null, prompt: "Hi", resume: null, can: { change: false, command: false, site: false }, mcp: { url: "http://127.0.0.1:9", token: "x" } }, events);
      await assert.rejects(run.finished, (e: unknown) => e instanceof Error && e.message === message && (e instanceof ClaudeTrouble && e.kind === "offline") === offline);
    });
  }

  test("a run that started by itself tries again, and one of yours and the fix of an update don't wait", async (t) => {
    pretendCodex(t, "turn/start", OUT);
    const before = process.env.NIGHTSHIFT_CODEX;
    process.env.NIGHTSHIFT_CODEX = process.execPath;
    const paths = tempPaths();
    const db = new Db(paths.db);
    const routines = new Routines(paths);
    const runner = new Runner({ paths, db, routines, account: { refused() {}, worked() {} } as unknown as RunnerDeps["account"], url: () => "http://127.0.0.1:9" });
    try {
      for (const check of ["checkedCodex", "checkedCodexSubagents"]) db.setSetting(check, codexApproval(process.execPath));
      const start = (trigger: "schedule" | "manual" | "update") => runner.queue(routines.create({ name: trigger, provider: "codex", permissions: permissions(), notify: "never" }, "Say hi").id, trigger)!.id;
      const waiting = start("schedule");
      await until("it to wait", () => db.run(waiting)!.notBefore);
      const run = db.run(waiting)!;
      assert.deepEqual([run.status, run.tries, run.carryOn, run.error], ["queued", 1, false, OUT]);
      assert.ok(Math.abs(run.notBefore! - Date.now() - 2 * MINUTE) < 30_000);
      for (const trigger of ["manual", "update"] as const) {
        const id = start(trigger);
        await until("it to end", () => db.run(id)!.endedAt);
        assert.deepEqual([db.run(id)!.status, db.run(id)!.tries, db.run(id)!.unreached], ["failed", 0, true], trigger);
      }
    } finally {
      await runner.shutdown();
      db.close();
      if (before === undefined) delete process.env.NIGHTSHIFT_CODEX;
      else process.env.NIGHTSHIFT_CODEX = before;
    }
  });
});

test("provider priority order breaks ties and sets fallback while keeping difficulty and 80% rules", () => {
  const now = { claude: used(0.85), codex: used(0.85), antigravity: used(0.85), gemini: unknown };
  assert.equal(pickProvider("auto", now, reading, ["claude", "codex", "antigravity", "gemini"]), "claude");
  assert.equal(pickProvider("auto", now, reading, ["antigravity", "codex", "claude", "gemini"]), "antigravity");
  assert.equal(pickProvider("auto", now, reading, ["codex", "antigravity", "claude", "gemini"]), "codex");
  // Below 80% rule still picks Claude first.
  assert.equal(pickProvider("auto", { claude: used(0.3), codex: used(0), antigravity: used(0) }, reading, ["codex", "antigravity", "claude", "gemini"]), "claude");
  // Fallback when room is unknown follows the chosen order.
  assert.equal(pickProvider("auto", { claude: unknown, codex: unknown, antigravity: unknown }, reading, ["codex", "antigravity", "claude", "gemini"]), "codex");
  // Sign-in refusal fallback follows order when everyone else is blocked.
  const allBlocked = { claude: full, codex: { ...full, plan: { blockedUntil: 20, windows: [] } }, antigravity: { ...full, plan: { blockedUntil: 30, windows: [] } } };
  assert.equal(goToOther("claude", "signin", allBlocked, reading, ["antigravity", "codex", "claude", "gemini"])?.to, "antigravity");
  assert.equal(goToOther("claude", "signin", allBlocked, reading, ["codex", "antigravity", "claude", "gemini"])?.to, "codex");
});

test("a new install starts without limits to carry over, and Claude's later ones stay its own", async () => {
  const { providerLimits, saveProviderLimits, splitLimits } = await import("../src/settings.ts");
  const db = new Db(tempPaths().db);
  try {
    splitLimits(db);
    saveProviderLimits(db, "claude", { runsAtOnce: 1, dailyTokens: 500_000 });
    splitLimits(db);
    assert.deepEqual(providerLimits(db, "gemini"), { runsAtOnce: 2, dailyTokens: 0 });
  } finally {
    db.close();
  }
});

test("per-provider limits store and read independently while migrating Claude settings", async () => {
  const { claudeSettings, parseProviderLimits, providerLimits, saveProviderLimits, splitLimits } = await import("../src/settings.ts");
  const { Reader } = await import("../src/store/validate.ts");
  const { providerSettings, parseProviderSettings } = await import("../src/providers.ts");
  const paths = tempPaths();
  const db = new Db(paths.db);
  try {
    db.setSetting("claude", JSON.stringify({ model: "opus", runsAtOnce: 3, dailyTokens: 250_000 }));
    assert.deepEqual(providerLimits(db, "claude"), { runsAtOnce: 3, dailyTokens: 250_000 });
    saveProviderLimits(db, "gemini", { runsAtOnce: 1, dailyTokens: 50_000 });
    splitLimits(db);
    for (const provider of ["codex", "antigravity"] as const) assert.deepEqual(providerLimits(db, provider), { runsAtOnce: 3, dailyTokens: 250_000 }, "the limits for all routines carry over");
    assert.deepEqual(providerLimits(db, "gemini"), { runsAtOnce: 1, dailyTokens: 50_000 }, "but not over its own");
    saveProviderLimits(db, "codex", parseProviderLimits(new Reader({ runsAtOnce: 4, dailyTokens: 100_000 })));
    saveProviderLimits(db, "claude", { runsAtOnce: 1, dailyTokens: 500_000 });
    assert.deepEqual(providerLimits(db, "codex"), { runsAtOnce: 4, dailyTokens: 100_000 });
    assert.deepEqual(claudeSettings(db), { model: "opus", runsAtOnce: 1, dailyTokens: 500_000 });
    splitLimits(db);
    assert.deepEqual(providerLimits(db, "antigravity"), { runsAtOnce: 3, dailyTokens: 250_000 }, "only once");
    const now = Date.now();
    const r1 = db.addRun({ routineId: "a", routineName: "A", trigger: "manual", model: "x" });
    const r2 = db.addRun({ routineId: "b", routineName: "B", trigger: "manual", model: "y" });
    db.updateRun(r1.id, { provider: "claude", startedAt: now, tokensIn: 100, tokensOut: 20 });
    db.updateRun(r2.id, { provider: "codex", startedAt: now, tokensIn: 500, tokensOut: 50 });
    assert.equal(db.tokensToday("claude"), 120);
    assert.equal(db.tokensToday("codex"), 550);
    assert.equal(db.tokensToday(), 670);
    assert.deepEqual(providerSettings(db).order, ["claude", "codex", "antigravity", "gemini"]);
    assert.deepEqual(parseProviderSettings(new Reader({ provider: "auto", codexModel: null, order: ["codex", "claude", "antigravity", "gemini"] })).order, ["codex", "claude", "antigravity", "gemini"]);
    assert.throws(() => parseProviderSettings(new Reader({ provider: "auto", order: ["codex", "claude"] })), /all four providers/);
    assert.ok(!("order" in parseProviderSettings(new Reader({ provider: "auto" }))), "so the saved one stays");
  } finally {
    db.close();
  }
});
