// How hard a task is for an agent: who may say so, what Automatic does with it, and that it goes up after a run that didn't manage.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, test, type TestContext } from "node:test";
import { AgyAccount } from "../src/agy.ts";
import { checkRating, guess, inFull, inShort, levelOf, raise, readRating } from "../src/difficulty.ts";
import { ideaTools, raiseIdea, saveIdea } from "../src/ideas.ts";
import { agyApproval } from "../src/probe.ts";
import { buildPrompt } from "../src/prompt.ts";
import { goToOther, routeProvider, type Standing, suitsAntigravity, taskOf } from "../src/providers.ts";
import { Runner, type RunnerDeps } from "../src/runner.ts";
import { savePlan } from "../src/settings.ts";
import { Db } from "../src/store/db.ts";
import { Routines } from "../src/store/routines.ts";
import type { Difficulty, Rating, Routine, Run } from "../src/types.ts";
import { EDIT, permissions, tempDir, tempPaths, until } from "./helpers.ts";

const used = (...shares: number[]): Standing => ({ ready: true, plan: { blockedUntil: null, windows: shares.map((u, i) => ({ name: i ? "seven_day" : "five_hour", used: u, resetsAt: 1 })) } });
const unknown: Standing = { ready: true, plan: null };
const full: Standing = { ready: true, plan: { blockedUntil: 9, windows: [] } };
const off: Standing = { ready: false, plan: null };
const rated = (level: Difficulty, by: string | null = "Planner", why = "One file."): Rating => ({ level, why, by });
const settings = (change: Partial<Routine> = {}) => ({ model: null, permissions: permissions(), connections: [], createRoutines: "refuse" as const, updates: "refuse" as const, starts: [], ...change });
const KINDS = [settings(), settings({ permissions: permissions(EDIT) }), settings({ connections: ["control"] })];

test("a small task goes to Antigravity first, below and above 80%, if it's known to have clearly enough room", () => {
  const route = (claude: Standing, antigravity: Standing, kind = KINDS[0], codex = used(0)) => routeProvider("auto", { claude, codex, antigravity, gemini: unknown }, taskOf(kind, rated("small"))).provider;
  for (const kind of KINDS) for (const share of [0, 0.5, 0.79, 0.8, 0.95]) assert.equal(route(used(share), used(0.1, 0.6), kind), "antigravity", `${share} ${taskOf(kind).about}`);
  assert.equal(route(used(0.5), used(0.69)), "antigravity");
  for (const agy of [used(0.7), used(0.1, 0.9), unknown, full, off, { ...used(0.1), lacks: "weekly limit" }]) assert.equal(route(used(0.5), agy), "claude", JSON.stringify(agy));
  assert.equal(route(full, off, KINDS[0], off), "gemini", "the paid API only comes in where it did before");
  assert.equal(route(full, used(0.95), KINDS[0], off), "antigravity");
});

test("a large task never goes to Antigravity while Claude or Codex can work", () => {
  const route = (claude: Standing, codex: Standing, kind = KINDS[0], rating: Rating | null = rated("large")) => routeProvider("auto", { claude, codex, antigravity: used(0), gemini: unknown }, taskOf(kind, rating)).provider;
  for (const kind of KINDS) {
    assert.equal(route(used(0.5), used(0), kind), "claude");
    assert.equal(route(used(0.95), off, kind), "claude");
    assert.equal(route(full, used(0.97), kind), "codex");
    assert.equal(route(full, off, kind), "antigravity", "better than not at all");
  }
  assert.equal(route(used(0.95), off, KINDS[0], null), "antigravity", "without the rating it would");
  assert.deepEqual(goToOther("claude", "limit", { claude: full, codex: used(0.9), antigravity: used(0) }, taskOf(KINDS[0], rated("large"))), { to: "codex", until: null });
  assert.deepEqual(goToOther("antigravity", "limit", { claude: used(0.5), codex: off, antigravity: used(0) }, taskOf(KINDS[0], rated("small"))), { to: "claude", until: null });
});

test("medium changes nothing, and neither does any rating if you chose the provider or the model", () => {
  const all = [used(0), used(0.5), used(0.8), used(0.95), unknown, full, off];
  const own = ["opus", "gpt-9", "gemini-4"].map((model) => settings({ model }));
  for (const claude of all) for (const codex of all) for (const antigravity of all) {
    const now = { claude, codex, antigravity, gemini: unknown };
    for (const kind of KINDS) assert.equal(routeProvider("auto", now, taskOf(kind, rated("medium"))).provider, routeProvider("auto", now, taskOf(kind)).provider);
    for (const kind of own) for (const level of ["small", "large"] as const) assert.equal(routeProvider("auto", now, taskOf(kind, rated(level))).provider, routeProvider("auto", now, taskOf(kind)).provider, `${kind.model} ${level}`);
  }
  for (const pin of ["claude", "codex", "gemini", "antigravity"] as const) assert.deepEqual(routeProvider(pin, { claude: full, codex: full }, taskOf(KINDS[0], rated("small"))), { provider: pin, note: null, detail: null });
  assert.equal(suitsAntigravity(taskOf(own[0], rated("small"))), false);
});

test("the note says what it was rated, by whom, and what that changed", () => {
  const note = (rating: Rating, claude = used(0.5), antigravity = used(0.1), kind = KINDS[0]) => routeProvider("auto", { claude, codex: off, antigravity }, taskOf(kind, rating)).note!;
  assert.equal(note(rated("small")), 'Runs on Antigravity, chosen automatically: it goes first with a small task while it has more than 30% left. Rated small by "Planner". Without that, it would be Claude. Room left: Claude 50%, Antigravity 90%');
  assert.match(note(rated("small", null), used(0.5), used(0.9)), /^Runs on Claude, .*\. Rated small by you, but Antigravity isn't known to have more than 30% left\. Room left/);
  assert.match(note(rated("small"), used(0.5), off), /Rated small by "Planner", but Antigravity can't work right now\./);
  assert.match(note(rated("large", "Nightshift"), used(0.95)), /^Runs on Claude, .*: only Antigravity could work too, and it doesn't get large tasks then\. Rated large by Nightshift's own guess\. Without that, it would be Antigravity\./);
  assert.match(note(rated("medium")), /Rated medium by "Planner", which made no difference\./);
  assert.match(note(rated("small"), used(0.5), used(0), settings({ model: "opus" })), /Rated small by "Planner", which doesn't count because the routine has its own model\./);
  const raised = raise(rated("small", null, "Just words"), { level: "medium", why: "It failed.", by: "Nightshift" })!;
  const { note: short, detail } = routeProvider("auto", { claude: used(0.5), codex: off, antigravity: used(0) }, taskOf(KINDS[0], raised));
  assert.match(short!, /^Runs on Claude, .*Rated small by you, but counts as medium now, which made no difference\./);
  assert.match(detail!, /\nRated small by you, but counts as medium now\. Why: Just words\. Why it counts as harder: It failed\.\n/);
});

test("ratings are checked, only go up by themselves, and a guess is never small", () => {
  assert.deepEqual(checkRating("small", "  one\n file ", "Planner"), { level: "small", why: "one\nfile", by: "Planner" });
  assert.deepEqual(checkRating("medium", "First line\r\n  Second   line  \n\n\nThird line", null), { level: "medium", why: "First line\nSecond line\n\nThird line", by: null });
  assert.deepEqual(checkRating("large", undefined, null), { level: "large", why: "", by: null }, "you don't have to explain yourself");
  for (const level of ["tiny", "", null, undefined, 1, ["small"], "Small"]) assert.throws(() => checkRating(level, "x", null), /can be small, medium, large/, String(level));
  for (const why of ["", " ", null, undefined]) assert.throws(() => checkRating("small", why, "Planner"), /Say in a sentence why/);
  assert.throws(() => checkRating("small", 7, null), /must be text/);
  assert.throws(() => checkRating("small", "x".repeat(301), null), /limited to 300/);

  const to = (level: Difficulty) => ({ level, why: "It failed.", by: "Nightshift" });
  const medium = raise(rated("small"), to("medium"))!;
  assert.deepEqual([medium.level, levelOf(medium), raise(medium, to("medium")), raise(medium, to("small")), levelOf(raise(medium, to("large"))!)], ["small", "medium", null, null, "large"]);
  assert.equal(raise(rated("large"), to("medium")), null);
  assert.equal(inShort(rated("small"), "the user"), 'small by "Planner"');
  assert.equal(inFull(rated("small", null, ""), "the user"), "small by the user");
  assert.equal(inFull(rated("small", null, "One file.\n\nClear steps."), "the user"), "small by the user. Why: One file. Clear steps.", "line breaks would split a note");

  assert.equal(guess("Fix the typo in the title of the page"), null);
  assert.equal(guess("Small, one line, easy, trivial"), null, "words alone don't make it small");
  assert.equal(guess("Show the permissions in the list")!.level, "medium");
  assert.equal(guess("Rewrite the queue, and mind the race condition")!.level, "large");
});

/** A board without the app around it. */
function board() {
  const paths = tempPaths();
  const db = new Db(paths.db);
  const routines = new Routines(paths);
  const run = db.addRun({ routineId: routines.create({ name: "Planner", connections: ["ideas"] }, "x").id, routineName: "Planner", trigger: "manual", model: "x" });
  const use = (name: string, args: object = {}) => ideaTools({ ideas: { db, routines, run, changed: () => {} } }).find((t) => t.name === name)!.run(args) as string;
  const save = (id: number | null, more: object = {}) => saveIdea(db, routines, id, { title: "Fix the gate", about: "It squeaks", ...more });
  return { paths, db, routines, run, use, save, rating: (id: number) => readRating(db.idea(id)!.rating) };
}

test("you rate, change and clear an idea, and an agent can't overrule you", () => {
  const { db, use, save, rating } = board();
  const id = save(null, { rating: { level: "small", why: "One hinge" } });
  assert.deepEqual(rating(id), { level: "small", why: "One hinge", by: null });
  const again = { idea: id, difficulty: "large", difficulty_why: "Rust" };
  assert.throws(() => use("rate_idea", again), /The user rated idea 1 themselves, as small, and that stays/);
  save(id, { about: "It squeaks a lot" });
  assert.equal(rating(id)!.level, "small", "changing the words leaves it alone");
  save(id, { rating: { level: "medium", why: "" } });
  assert.deepEqual(rating(id), { level: "medium", why: "", by: null });
  for (const bad of ["small", {}, { level: "huge" }, { level: "small", why: 3 }]) assert.throws(() => save(id, { rating: bad }), /difficulty/);
  save(id, { rating: null });
  assert.equal(rating(id), null);

  assert.match(use("rate_idea", again), /now rated large by "Planner"/);
  assert.deepEqual([rating(id)!.by, db.idea(id)!.title, db.idea(id)!.about], ["Planner", "Fix the gate", "It squeaks"], "its words stay");
  for (const bad of [{ difficulty: "tiny" }, { difficulty: "small", difficulty_why: "" }, {}]) assert.throws(() => use("rate_idea", { ...again, difficulty: undefined, ...bad }), /can be small|Say in a sentence/);
  save(id, { rating: { level: "small" } });
  assert.equal(rating(id)!.by, null, "yours takes its place");
  db.changeIdea(id, "open", { status: "done" });
  assert.throws(() => use("rate_idea", again), /is done already/);
  db.close();
});

test("the board shows agents every rating and who gave it", () => {
  const { db, use, save, rating } = board();
  save(null, { rating: { level: "large", why: "Old wood" } });
  save(null, { title: "Paint the shed" });
  use("add_idea", { title: "Oil the lock", description: "It sticks", difficulty: "small", difficulty_why: "One drop." });
  assert.throws(() => use("add_idea", { title: "Another", description: "x", difficulty_why: "No level" }), /can be small/);
  assert.throws(() => use("add_idea", { title: "Another", description: "x", difficulty: "small" }), /Say in a sentence/);
  const list = use("list_ideas");
  assert.match(list, /1: Fix the gate \[large by the user\]/);
  assert.match(list, /2: Paint the shed\n/);
  assert.match(list, /3: Oil the lock \[small by "Planner"\]/);
  assert.match(db.inbox()[0].body, /It rates this as small for an agent: One drop\./);
  assert.match(use("list_ideas", { idea: 1 }), /Difficulty: large by the user\. Why: Old wood/);
  assert.match(use("list_ideas", { idea: 2 }), /Nobody has rated its difficulty/);

  // What a run found out stays, whatever an agent says next. Only you can put it back.
  raiseIdea(db, 3, { level: "medium", why: "It failed.", by: "Nightshift" });
  assert.match(use("rate_idea", { idea: 3, difficulty: "small", difficulty_why: "Surely." }), /small by "Planner", but counts as medium now/);
  save(3, { title: "Oil the lock", rating: { level: "small" } });
  assert.equal(levelOf(rating(3)!), "small");
  raiseIdea(db, 2, { level: "medium", why: "It failed.", by: "Nightshift" });
  assert.equal(levelOf(rating(2)!), "medium");
  raiseIdea(db, 99, { level: "medium", why: "It failed.", by: "Nightshift" }); // deleted meanwhile
  db.close();
});

test("an older database gets the new columns and keeps what's in it", () => {
  const { paths, db, run, save } = board();
  save(null);
  db.close();
  const old = new DatabaseSync(paths.db);
  for (const table of ["ideas", "runs"]) old.exec(`ALTER TABLE ${table} DROP COLUMN rating`);
  old.close();
  const now = new Db(paths.db);
  assert.deepEqual([now.idea(1)!.title, now.idea(1)!.rating, now.run(run.id)!.rating], ["Fix the gate", null, null]);
  now.close();
});

test("an agent hears how its task was rated, and only that it may raise it if it may", () => {
  const prompt = (difficulty: Parameters<typeof buildPrompt>[0]["difficulty"]) => buildPrompt({
    routine: { name: "R", instructions: "I", connections: [], createRoutines: "refuse", updates: "refuse", limits: { minutes: 1, toolCalls: 1, tokens: 0, approvalMinutes: 1 }, changes: "direct" },
    policy: { permissions: permissions(), folder: "C:\\x", forbidden: [], locked: [] }, now: new Date(), previous: [], replies: [], aboutMe: "", memory: "", trigger: "agent", cause: null, added: [], difficulty,
  } as unknown as Parameters<typeof buildPrompt>[0]);
  assert.match(prompt({ text: 'small by "Planner". Why: One file', idea: 3, canRaise: true }), /task, idea 3 on the user's board, is rated small by "Planner"\. Why: One file\. If it turns out harder than that, say so with `mcp__nightshift__raise_difficulty`/);
  assert.match(prompt({ text: "small by the user", canRaise: false }), /This run's task is rated small by the user\.\n/);
  assert.doesNotMatch(prompt(null), /rated|raise_difficulty/);
});

const MOCK = path.join(import.meta.dirname, "mock-agy.mjs");

/** The real runner with a pretend Antigravity that has room, and a Claude that has more but whose program isn't there, so a run that goes to it ends at once. */
async function fixture(t: TestContext) {
  const exists = fs.existsSync;
  t.mock.method(fs, "existsSync", (file: fs.PathLike) => (typeof file === "string" && (/^(claude|codex)(\.exe)?$/i.test(path.basename(file)) || file === process.env.NIGHTSHIFT_CLAUDE || file === process.env.NIGHTSHIFT_CODEX) ? false : exists(file)));
  const before = process.env.NIGHTSHIFT_AGY;
  process.env.NIGHTSHIFT_AGY = process.execPath;
  const paths = tempPaths();
  fs.mkdirSync(path.join(paths.antigravity, ".gemini"), { recursive: true });
  fs.writeFileSync(path.join(paths.antigravity, ".gemini", "mock-signed-in"), "");
  const routines = new Routines(paths);
  const antigravity = new AgyAccount(paths.antigravity, () => {}, [MOCK]);
  const state = { ...antigravity.state, signedIn: true, usage: "5-hour limit 80% left Resets in 2h\nWeekly limit 90% left Resets in 3d", usageCheckedAt: Date.now() };
  t.mock.getter(antigravity, "state", () => state);
  const look = t.mock.method(antigravity, "look", async () => state);
  let url = "";
  const open = () => {
    const db = new Db(paths.db);
    const runner = new Runner({ paths, db, routines, antigravity, account: { state: { missing: false, signedIn: true }, refused() {}, worked() {} } as unknown as RunnerDeps["account"], url: () => url });
    return { db, runner };
  };
  let now = open();
  for (const check of ["checkedAgy", "checkedAgySubagents"]) now.db.setSetting(check, agyApproval(process.execPath));
  savePlan(now.db, { at: Date.now(), status: "allowed", type: null, resetsAt: null, windows: [{ name: "five_hour", used: 0.05, resetsAt: Date.now() + 3_600_000 }] }, "claude");
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    const reply = await now.runner.mcp(req.headers.authorization?.slice(7) ?? "", JSON.parse(raw));
    res.writeHead(reply === undefined ? 401 : 200, { "content-type": "application/json" }).end(JSON.stringify(reply ?? {}));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const close = async () => {
    await now.runner.shutdown();
    now.db.close();
  };
  t.after(async () => {
    await close();
    server.closeAllConnections();
    server.close();
    if (before === undefined) delete process.env.NIGHTSHIFT_AGY;
    else process.env.NIGHTSHIFT_AGY = before;
  });
  const create = (name: string, instructions = "Say hi", more: object = {}) => routines.create({ name, provider: "auto", permissions: permissions(), notify: "never", ...more }, instructions).id;
  const ended = async (run: Run | null) => {
    const done = await until("the run to end", () => (now.db.run(run!.id)!.endedAt ? now.db.run(run!.id)! : null));
    return { ...done, note: now.db.events(done.id).find((e) => e.text.startsWith("Runs on "))?.text ?? "" };
  };
  /** Closes the app and opens it again. */
  const restart = async () => {
    await close();
    now = open();
    now.runner.start();
  };
  return { homes: paths.homes, state, look, routines, create, ended, restart, get db() { return now.db; }, get runner() { return now.runner; } };
}

describe("in real runs", { skip: process.platform !== "win32" && "needs Windows", timeout: 300_000 }, () => {
  const small = JSON.stringify(rated("small"));
  // What's too much for a run that may only make one call.
  const TWICE = "[[call:mcp_nightshift_list_files {}]] [[call:mcp_nightshift_list_files {}]]";
  const ONE = { limits: { toolCalls: 1 } };

  test("an agent that starts a routine rates the work, and what fails once isn't small any more", async (t) => {
    const f = await fixture(t);
    const harder = (why: string) => `[[call:mcp_nightshift_raise_difficulty ${JSON.stringify({ difficulty: "medium", why })}]]`;
    const targets = { Fine: f.create("Fine"), Tight: f.create("Tight", TWICE, ONE), Board: f.create("Board", TWICE, ONE), Honest: f.create("Honest", `${harder("Two more files.")} ${harder("Again.")}`) };
    const go = path.join(tempDir(), "go");
    const starter = f.runner.queue(f.create("Starter", `[[wait:${go}]]`, { provider: "antigravity", starts: Object.values(targets) }), "manual")!;
    await until("the one that starts them", () => f.db.run(starter.id)!.sessionId);
    const config = path.join(f.homes, starter.routineId, "antigravity-work", ".agents", "mcp_config.json");
    const { serverUrl, headers } = JSON.parse(fs.readFileSync(config, "utf8")).mcpServers.nightshift;
    /** Calls start_routine as its agent would. */
    const start = async (name: keyof typeof targets, more: object) => {
      const response = await fetch(serverUrl, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "start_routine", arguments: { name, note: "Fix the title", ...more } } }) });
      const { result } = (await response.json()) as any;
      return { text: result.content[0].text as string, run: result.isError ? null : f.db.runsOf(targets[name], 1)[0] };
    };
    const SMALL = { difficulty: "small", difficulty_why: "One file." };

    for (const [bad, why] of [[{ difficulty: "tiny", difficulty_why: "x" }, /can be small/], [{ difficulty: "small" }, /Say in a sentence why/], [{ idea: 9 }, /no idea 9/], [{ idea: 0 }, /whole number/]] as const) assert.match((await start("Fine", bad)).text, why);
    assert.equal(f.db.runsOf(targets.Fine, 1).length, 0, "nothing was started with a bad value");

    const plain = await f.ended((await start("Fine", {})).run);
    assert.deepEqual([plain.provider, plain.rating], ["claude", null], "without a rating it's as it was");
    const first = await start("Fine", SMALL);
    assert.match(first.text, /Its difficulty: small by "Starter"/);
    assert.deepEqual(f.db.events(starter.id).filter((e) => e.text.startsWith("Difficulty for ")).map((e) => e.text), ['Difficulty for "Fine": small by "Starter"'], "only the start with a rating says so");
    const fine = await f.ended(first.run);
    assert.deepEqual([fine.status, fine.provider], ["succeeded", "antigravity"], fine.error ?? "");
    assert.match(fine.note, /Rated small by "Starter"\. Without that, it would be Claude/);

    const tight = await f.ended((await start("Tight", SMALL)).run);
    assert.deepEqual([tight.status, tight.provider, levelOf(readRating(tight.rating)!)], ["limit", "antigravity", "medium"]);
    const second = await f.ended((await start("Tight", SMALL)).run);
    assert.equal(second.provider, "claude");
    assert.match(second.note, /Rated small by "Starter", but counts as medium now/);
    assert.equal((await f.ended((await start("Tight", SMALL)).run)).provider, "claude", "until one has succeeded");

    // Yours counts, whatever the agent says. A run that didn't manage still makes the next one medium, and the board says so.
    const idea = saveIdea(f.db, f.routines, null, { title: "Fix the title", about: "", rating: { level: "small" } });
    const board = await f.ended((await start("Board", { idea, difficulty: "large", difficulty_why: "I think so." })).run);
    assert.deepEqual([board.status, board.provider], ["limit", "antigravity"]);
    assert.match(board.note, /Rated small by you\./);
    const now = readRating(f.db.idea(idea)!.rating)!;
    assert.deepEqual([now.level, now.by, levelOf(now), now.raised!.why], ["small", null, "medium", "A run that was rated small hit a limit."]);
    const next = await f.ended((await start("Board", { idea })).run);
    assert.deepEqual([next.provider, readRating(next.rating)!.idea], ["claude", idea]);

    const honest = await f.ended((await start("Honest", SMALL)).run);
    assert.deepEqual([honest.status, honest.provider], ["succeeded", "antigravity"], "it goes on where it is");
    const [saved, twice] = JSON.parse(honest.summary!).seen;
    assert.match(saved.output, /From the next try on it counts as medium/);
    assert.match(twice.error, /counts as medium already/);
    assert.equal((await f.ended((await start("Honest", SMALL)).run)).provider, "claude");
    fs.writeFileSync(go, "");
    await f.ended(starter);
  });

  test("a rating lasts through a wait and a restart", async (t) => {
    const f = await fixture(t);
    const run = f.runner.queue(f.create("Later"), "agent", { rating: small, notBefore: Date.now() + 3_600_000 })!;
    await f.restart();
    assert.deepEqual([f.db.run(run.id)!.status, f.db.run(run.id)!.rating], ["queued", small]);
    f.runner.wake(run.routineId);
    const done = await f.ended(run);
    assert.deepEqual([done.status, done.provider], ["succeeded", "antigravity"], done.error ?? "");
  });

  test("a small task waits for a new report from Antigravity, also if Claude would go first", async (t) => {
    const f = await fixture(t);
    f.state.usageCheckedAt = Date.now() - 3_600_000;
    const hanging = Promise.withResolvers<typeof f.state>();
    f.look.mock.mockImplementation(() => hanging.promise);
    const run = f.runner.queue(f.create("Patient"), "agent", { rating: small })!;
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual([f.db.run(run.id)!.endedAt, f.look.mock.callCount()], [null, 1]);
    hanging.resolve(Object.assign(f.state, { usageCheckedAt: Date.now() }));
    assert.equal((await f.ended(run)).provider, "antigravity");
  });

  test("a run that its provider let down says nothing about its task", async (t) => {
    const f = await fixture(t);
    const run = await f.ended(f.runner.queue(f.create("Unlucky", "Say hi", { provider: "claude" }), "agent", { rating: small }));
    assert.deepEqual([run.status, run.rating], ["failed", small], "it never began");
  });
});
