// Starting and queueing ideas from the board, and their order. The runner and the database are real, and the model is the test.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { startApp } from "./app.ts";
import { exe as browser } from "./browser-site.ts";
import { permissions, tempDir, tempPaths, until } from "./helpers.ts";
import { openPage } from "./page.ts";
import { type AgentEvents, ClaudeTrouble, killTree } from "../src/claude.ts";
import { deleteIdea, ideaTools, rankIdea, saveIdea, setIdea } from "../src/ideas.ts";
import { Runner, type RunnerDeps } from "../src/runner.ts";
import { markBlocked } from "../src/settings.ts";
import { startCause } from "../src/start.ts";
import { Db } from "../src/store/db.ts";
import { Routines } from "../src/store/routines.ts";
import type { RunTools } from "../src/tools.ts";
import type { Updater } from "../src/updates.ts";

function fixture(t: TestContext) {
  const paths = tempPaths();
  const routines = new Routines(paths);
  const attempts: { events: AgentEvents; tools: RunTools; prompt: string; finished: PromiseWithResolvers<string> }[] = [];
  const open = () => {
    const db = new Db(paths.db);
    const deps: RunnerDeps = {
      paths, db, routines,
      account: {} as RunnerDeps["account"],
      url: () => "http://localhost",
      runGemini: ({ prompt }, events, tools) => {
        const finished = Promise.withResolvers<string>();
        attempts.push({ events, tools, prompt, finished });
        return { finished: finished.promise, async stop() { finished.reject(new Error("Stopped.")); } };
      },
    };
    db.setSetting("runsAtOnce", "5");
    return { db, runner: new Runner(deps) };
  };
  let now = open();
  const close = async () => {
    await now.runner.shutdown();
    now.db.close();
  };
  t.after(close);
  const make = (name: string, more: object = {}) => routines.create({ name, provider: "gemini", changes: "direct", notify: "never", permissions: permissions(), connections: ["ideas"], ...more }, "Do what you're told.").id;
  const ask = make("Asker");
  now.db.setSetting("askRoutine", ask);
  for (const key of ["askControl", "askIdeas"]) now.db.setSetting(key, "given");
  return {
    ask, make, routines, attempts, paths,
    get db() { return now.db; },
    get runner() { return now.runner; },
    add: (title: string, routineId: string | null = null, more: object = {}) => saveIdea(now.db, routines, null, { title, about: `About ${title}`, routineId, ...more }),
    idea: (id: number) => now.db.idea(id)!,
    work: (id: number) => now.runner.ideaWork(now.db.idea(id)!),
    order: () => now.db.ideas().filter((i) => i.status === "open").map((i) => i.title).join(""),
    runs: (routineId: string) => now.db.runsOf(routineId, 50),
    /** Ends the run that began last, or one before it. */
    end: async (at = attempts.length - 1) => {
      const over = () => now.db.runsEndedSince(0).length;
      const before = over();
      attempts[at].finished.resolve("Done");
      await until("the run to end", () => over() > before);
      await settle();
    },
    use: (name: string, args: object = {}, at = attempts.length - 1) => attempts[at].tools.connected.find((tool) => tool.name === name)!.run(args) as string,
    restart: async () => {
      await close();
      now = open();
      now.runner.start();
      await settle();
    },
  };
}
const settle = async () => {
  for (let i = 0; i < 10; i++) await setImmediate();
};

test("an idea starts when its routine is free, with its words and rating as they are then, and only once", async (t) => {
  const f = fixture(t);
  const id = f.add("Mow the lawn", null, { rating: { level: "small", why: "One lawn" } });
  assert.deepEqual(f.work(id), { worker: { id: f.ask, name: "Asker" }, can: "start", why: null, place: null, run: null });
  const run = f.runner.startIdea(id, true)!;
  assert.deepEqual([run.routineId, run.trigger, f.idea(id).startedRun, f.idea(id).queuedAt], [f.ask, "manual", run.id, null]);
  assert.equal(JSON.parse(run.rating!).level, "small");
  assert.equal(JSON.parse(run.rating!).idea, id);
  // A double click, and another page that still shows both buttons.
  assert.equal(f.runner.startIdea(id, true)!.id, run.id);
  assert.equal(f.runner.startIdea(id, false)!.id, run.id);
  await settle();
  assert.equal(f.runs(f.ask).length, 1);
  assert.match(f.attempts[0].prompt, /# The idea to work on[\s\S]*mcp__nightshift__claim_idea[\s\S]*Idea 1: Mow the lawn[\s\S]*About Mow the lawn/);
  assert.doesNotMatch(f.attempts[0].prompt, /Parts of it may have been written by other people/);
  assert.deepEqual([f.work(id).can, f.work(id).run!.status, f.work(id).run!.wait], [null, "running", null]);

  f.use("claim_idea", { idea: id });
  assert.equal(f.idea(id).status, "taken");
  f.use("finish_idea", { idea: id, result: "Short now" });
  await f.end();
  assert.deepEqual([f.idea(id).status, f.runs(f.ask).length], ["done", 1]);
  assert.throws(() => f.runner.startIdea(id, true), /is done already/);
});

test("queued ideas start one at a time once their routine is free, in the order of the board", async (t) => {
  const f = fixture(t);
  const other = f.make("Other");
  const [a, b, c, d] = [f.add("A"), f.add("B"), f.add("C"), f.add("D", other)];
  f.runner.queue(f.ask, "manual");
  await settle();
  assert.deepEqual([f.work(a).can, f.work(a).why], ["queue", "Asker is busy with another run."]);
  // The page may still have shown Start, and then it's queued all the same.
  assert.equal(f.runner.startIdea(a, true), null);
  assert.equal(f.runner.startIdea(c, false), null);
  assert.equal(f.runner.startIdea(c, false), null, "twice is once");
  rankIdea(f.db, c, "top");
  assert.deepEqual([f.work(c).place, f.work(a).place, f.work(b).place], [1, 2, null]);
  assert.ok(f.runner.startIdea(d, false), "another routine doesn't wait for this one");
  await settle();
  assert.equal(f.runs(f.ask).length, 1);

  // What you change meanwhile counts.
  saveIdea(f.db, f.routines, c, { title: "C, but better", about: "New words", routineId: null });
  await f.end(0);
  assert.match(f.attempts.at(-1)!.prompt, /the user queued an idea from their board/);
  assert.match(f.attempts.at(-1)!.prompt, /C, but better[\s\S]*New words/);
  assert.deepEqual([f.runs(f.ask).length, f.runs(f.ask)[0].trigger, f.idea(a).queuedAt !== null], [2, "idea", true]);
  await f.end();
  assert.equal(f.runs(f.ask).length, 3);
  assert.match(f.attempts.at(-1)!.prompt, /Idea 1: A/);

  // C's run ended without doing it. It says so and doesn't start again by itself.
  assert.deepEqual([f.idea(c).status, f.idea(c).queuedAt, f.work(c).run!.status, f.work(c).can], ["open", null, "succeeded", "queue"]);
  await f.end();
  f.runner.retry();
  await settle();
  assert.equal(f.runs(f.ask).length, 3);
  assert.equal(f.work(c).can, "start");
});

test("what's dropped, taken or taken out isn't started, and a suggestion can't be", async (t) => {
  const f = fixture(t);
  const taker = f.make("Taker");
  const [dropped, out, taken, gone] = [f.add("Dropped"), f.add("Out"), f.add("Taken"), f.add("Gone")];
  f.runner.queue(f.ask, "manual");
  f.runner.queue(taker, "manual");
  await settle();
  for (const id of [dropped, out, taken, gone]) f.runner.startIdea(id, false);
  setIdea(f.db, dropped, "dropped");
  setIdea(f.db, dropped, "open");
  assert.equal(f.idea(dropped).queuedAt, null, "opening it again doesn't queue it");
  assert.equal(f.runner.unqueueIdea(out), true);
  assert.equal(f.runner.unqueueIdea(out), false);
  assert.match(f.use("list_ideas"), /Taken[^\n]*\(queued by the user/);
  f.use("claim_idea", { idea: taken });
  deleteIdea(f.db, gone);
  f.use("add_idea", { title: "Suggested", description: "x" });
  const suggested = f.db.ideas().find((i) => i.title === "Suggested")!.id;
  assert.throws(() => f.runner.startIdea(suggested, false), /still waits for the user's approval/);
  assert.throws(() => f.runner.startIdea(taken, false), /Taker has this idea/);
  await f.end(0);
  assert.equal(f.runs(f.ask).length, 1);

  // Nor is one that a routine has started a run for, and nobody takes one that you've started a run for.
  const rated = f.add("Rated");
  const theirs = f.db.addRun({ routineId: taker, routineName: "Taker", trigger: "agent", model: "x", rating: JSON.stringify({ level: "large", why: "x", by: "x", idea: rated }) });
  assert.equal(f.runner.startIdea(rated, true)!.id, theirs.id);
  f.db.updateRun(theirs.id, { status: "succeeded", endedAt: Date.now() });
  f.runner.startIdea(rated, true);
  await settle();
  assert.match(f.use("list_ideas", {}, 1), /Rated[^\n]*\(the user started a run for it/);
  assert.throws(() => f.use("claim_idea", { idea: rated }, 1), /The user started another run/);
  assert.match(f.use("claim_idea", { idea: rated }, 2), /It's yours/);
});

test("the queue survives a restart, and waits while everything is paused or an update is installed", async (t) => {
  const f = fixture(t);
  const id = f.add("Patient");
  f.runner.setPaused(true);
  assert.deepEqual([f.work(id).can, f.work(id).why], ["queue", "Everything is paused."]);
  assert.equal(f.runner.startIdea(id, false), null);
  await f.restart();
  assert.deepEqual([f.runs(f.ask).length, f.work(id).place, f.work(id).why], [0, 1, "Everything is paused."]);

  f.runner.hold();
  f.runner.setPaused(false);
  await settle();
  assert.deepEqual([f.runs(f.ask).length, f.work(id).why], [0, "An update of Nightshift is being installed."]);

  // Queued ideas would otherwise keep an update waiting forever.
  const updating = { busy: true };
  f.runner.updater = updating as unknown as Updater;
  f.runner.release();
  f.runner.retry();
  await settle();
  assert.deepEqual([f.runs(f.ask).length, f.work(id).why], [0, "An update of Nightshift is being tested and installed."]);
  // An agent's start doesn't slip in before it.
  assert.equal(f.runner.queue(f.ask, "agent", { cause: startCause("x", "Me first") }), null);
  updating.busy = false;
  f.runner.retry();
  await settle();
  assert.deepEqual([f.runs(f.ask).length, f.attempts.length, f.work(id).run!.status], [1, 1, "running"]);

  // One that had begun when the app closed isn't started again.
  await f.restart();
  assert.deepEqual([f.runs(f.ask).length, f.work(id).run!.status, f.work(id).can], [1, "interrupted", "start"]);
});

test("a run that's queued already goes before an idea, and an idea's run waits for room in your plan", async (t) => {
  const f = fixture(t);
  const id = f.add("Polite");
  const first = f.runner.queue(f.ask, "agent", { cause: startCause("x", "Later"), notBefore: Date.now() + 3_600_000 })!;
  f.runner.startIdea(id, false);
  assert.match(f.work(id).why!, /^Asker is busy with another run, which waits for the 5-hour limit/);
  assert.equal(f.db.run(first.id)!.status, "queued");
  await f.runner.stop(first.id);
  markBlocked(f.db, "gemini", Date.now() + 3_600_000);
  f.runner.retry();
  await settle();
  const { run } = f.work(id);
  assert.match(run!.wait!.reason, /waits for Gemini's usage limit/);
  assert.equal(f.attempts.length, 0);
  await f.runner.stop(run!.id);
  assert.deepEqual([f.work(id).run!.status, f.work(id).can], ["stopped", "start"]);
  // Start tries all the same, like Run now.
  f.runner.startIdea(id, true);
  await settle();
  assert.equal(f.attempts.length, 1);
  f.attempts[0].finished.reject(new ClaudeTrouble("offline", "No answer"));
  await settle();
  assert.equal(f.work(id).run!.status, "failed");
});

test("an idea stays queued while its routine can't do it, and the board says why", async (t) => {
  const f = fixture(t);
  const worker = f.make("Worker");
  const id = f.add("Stuck", worker);
  f.routines.change(worker, { enabled: false });
  assert.equal(f.work(id).can, "queue");
  assert.equal(f.runner.startIdea(id, true), null);
  const stuck = async (why: RegExp) => {
    f.runner.retry();
    await settle();
    assert.match(f.work(id).why!, why);
    assert.deepEqual([f.runs(worker).length, f.work(id).place], [0, 1]);
    assert.notEqual(f.idea(id).queuedAt, null);
  };
  await stuck(/^Worker is turned off\.$/);
  // An agent may still start it meanwhile. What can't start doesn't block anything.
  f.routines.change(worker, { enabled: true, approved: false });
  await stuck(/^Worker waits for your approval\.$/);
  f.routines.change(worker, { approved: true, connections: [] });
  await stuck(/^Worker doesn't see this board/);
  f.db.pause(worker, "It failed 3 times.");
  f.routines.change(worker, { connections: ["ideas"] });
  await stuck(/^Worker is paused after failures/);
  f.runner.remove(worker);
  f.runner.retry();
  assert.match(f.work(id).why!, /is gone\. Pick another one under Edit/);
  assert.deepEqual([f.work(id).worker, f.idea(id).queuedAt !== null], [{ id: null, name: "a routine that's gone" }, true]);
  saveIdea(f.db, f.routines, id, { title: "Free", about: "", routineId: null });
  f.runner.retry();
  await settle();
  assert.equal(f.work(id).run!.status, "running");

  const blind = f.make("Blind", { connections: [] });
  const unseen = f.add("Unseen", blind);
  assert.equal(f.work(unseen).can, null);
  for (const now of [true, false]) assert.throws(() => f.runner.startIdea(unseen, now), /Blind doesn't see this board/);
  assert.equal(f.idea(unseen).queuedAt, null);
  assert.ok(f.runner.queue(blind, "agent", { cause: startCause("x", "Go") }));
});

test("open ideas keep your order", (t) => {
  const f = fixture(t);
  const [a, b, c] = ["A", "B", "C"].map((title) => f.add(title));
  assert.equal(f.order(), "ABC");
  rankIdea(f.db, c, "up");
  assert.equal(f.order(), "ACB");
  rankIdea(f.db, a, "down");
  assert.equal(f.order(), "CAB");
  rankIdea(f.db, b, "top");
  rankIdea(f.db, b, "up");
  assert.equal(f.order(), "BCA");
  rankIdea(f.db, a, "down");
  assert.equal(f.order(), "BCA");

  saveIdea(f.db, f.routines, a, { title: "A", about: "Changed", rating: { level: "small" } });
  assert.equal(f.order(), "BCA", "a change doesn't move it");
  f.db.addIdea({ title: "S", about: "", routineId: null, status: "suggested", byRun: null, byName: "x", rating: null });
  f.add("D");
  const s = f.db.ideas().find((i) => i.title === "S")!.id;
  assert.throws(() => rankIdea(f.db, s, "up"), /only open ones/);
  assert.throws(() => rankIdea(f.db, a, "sideways"), /up, down or to the top/);
  setIdea(f.db, s, "open");
  assert.equal(f.order(), "BCADS", "what you approve goes to the end");

  // One that's given back has its place again, also if another went to the top meanwhile.
  f.db.changeIdea(b, "open", { status: "taken", takenBy: "x" });
  rankIdea(f.db, a, "top");
  f.db.changeIdea(b, "taken", { status: "open" });
  assert.equal(f.order(), "ABCDS");
  deleteIdea(f.db, c);
  rankIdea(f.db, b, "down");
  assert.equal(f.order(), "ADBS");
  setIdea(f.db, a, "done");
  setIdea(f.db, a, "open");
  assert.equal(f.order(), "DBSA", "one that you open again goes to the end");
  const run = f.db.addRun({ routineId: f.ask, routineName: "Asker", trigger: "manual", model: "x" });
  const list = ideaTools({ ideas: { db: f.db, routines: f.routines, run, changed() {} } }).find((tool) => tool.name === "list_ideas")!.run({}) as string;
  assert.match(list, /Open\. The user wants these done, in this order:\n- \d+: D[\s\S]*: B[\s\S]*: S\n- \d+: A/);
});

test("ideas in an older database keep the order they showed", async (t) => {
  const f = fixture(t);
  const ids = ["A", "B", "C"].map((title) => f.add(title));
  const old = new DatabaseSync(f.paths.db);
  for (const column of ["rank", "queuedAt", "startedRun"]) old.exec(`ALTER TABLE ideas DROP COLUMN ${column}`);
  for (const [i, at] of [[0, 2], [1, 3], [2, 1]]) old.exec(`UPDATE ideas SET changedAt = ${at} WHERE id = ${ids[i]}`);
  old.close();
  await f.restart();
  assert.equal(f.order(), "BAC");
  f.add("D");
  await f.restart();
  assert.equal(f.order(), "BACD");
});

test("ending a program doesn't depend on taskkill", { skip: process.platform !== "win32" && "needs Windows" }, async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { windowsHide: true, stdio: "ignore" });
  await once(child, "spawn");
  const { PATH } = process.env;
  const gone = once(child, "exit");
  process.env.PATH = "";
  try {
    killTree(child);
  } finally {
    process.env.PATH = PATH;
  }
  await gone;
});

test("the board's buttons start, queue and move ideas", { skip: !browser && "needs Chrome or Edge", timeout: 120_000 }, async (t) => {
  const app = await startApp(path.join(tempDir(), "data"));
  t.after(() => void app.child.kill());
  const { id: worker } = await app.api("POST", "/routines", { name: "Worker", instructions: "x", permissions: permissions(), notify: "never", connections: ["ideas"] });
  for (const title of ["First", "Second", "Third"]) await app.api("POST", "/ideas", { title, about: "", routineId: worker });
  await app.api("PUT", "/paused", { paused: true });
  const page = await openPage(t, `${app.url}/?token=${app.cookie.split("=")[1]}&page=/ideas`);
  const titles = () => page.look(`[...document.querySelectorAll("section .card .title")].map((e) => e.textContent).join()`);
  const press = (title: string, words: string) => page.look(`(() => { const card = [...document.querySelectorAll("section .card")].find((c) => c.querySelector(".title").textContent === ${JSON.stringify(title)}); const b = [...card.querySelectorAll("button")].find((b) => [b.textContent, b.title].includes(${JSON.stringify(words)})); b.focus(); b.click(); return card.textContent; })()`);
  const shows = (title: string) => page.look(`[...document.querySelectorAll("section .card")].find((c) => c.querySelector(".title").textContent === ${JSON.stringify(title)}).textContent`);
  await until("the ideas", async () => (await titles()) === "First,Second,Third");
  assert.match(await shows("First"), /Goes to Worker\. Everything is paused\./);

  await press("Third", "Move up");
  await until("the new order", async () => (await titles()) === "First,Third,Second");
  await until("the focus to come along", async () => (await page.look("document.activeElement.ariaLabel")) === "Move up: Third");
  await press("Second", "Queue");
  await until("it to be queued", async () => /Queued for Worker, next in line\. Everything is paused\./.test(await shows("Second")));
  await press("Third", "Queue");
  await until("both to be queued", async () => /next in line/.test(await shows("Third")) && /number 2 in line/.test(await shows("Second")));
  await press("Third", "Take out of the queue");
  await until("it to be out", async () => /Goes to Worker/.test(await shows("Third")) && /next in line/.test(await shows("Second")));
  await press("Second", "To the top");
  await until("it to be on top", async () => (await titles()) === "Second,First,Third");

  for (const width of [1_280, 390]) {
    await page.size(width, 900);
    assert.ok((await page.look("document.documentElement.scrollWidth - innerWidth")) <= 0, `nothing sticks out at ${width}`);  }

  // Claude can't be reached here, so the run can't do anything. It's one run, and the card says what came of it.
  await press("Second", "Take out of the queue");
  await until("it to be out before the pause ends", async () => /Goes to Worker/.test(await shows("Second")));
  await app.api("PUT", "/paused", { paused: false });
  await until("Start to be there", async () => /Start/.test(await shows("Second")));
  await press("Second", "Start");
  await until("its run to end", async () => /Its last run ended without finishing it \(failed\)/.test(await shows("Second")), 90_000);
  assert.equal((await app.api("GET", `/routines/${worker}`)).runs.length, 1);

  // Default routine for unassigned ideas + bulk assign API preserve order/ratings and validate missing routines.
  const other = (await app.api("POST", "/routines", { name: "Builder", instructions: "Build.", folder: "sandbox", connections: ["ideas"] })).id;
  assert.equal((await app.api("GET", "/ideas")).defaultRoutine, null);
  await assert.rejects(app.api("PUT", "/ideas/default-routine", { routineId: "missing" }), /doesn't exist/);
  assert.equal((await app.api("PUT", "/ideas/default-routine", { routineId: other })).defaultRoutine, other);
  const unassigned = (await app.api("POST", "/ideas", { title: "Unassigned", about: "Goes to default", routineId: null })).id;
  let board = await app.api("GET", "/ideas");
  assert.equal(board.defaultRoutine, other);
  assert.equal(board.ideas.find((i: any) => i.id === unassigned).work.worker.id, other);
  const a = (await app.api("POST", "/ideas", { title: "Bulk A", about: "A", routineId: null, rating: { level: "small", why: "Line 1\nLine 2" } })).id;
  const b = (await app.api("POST", "/ideas", { title: "Bulk B", about: "B", routineId: null })).id;
  await assert.rejects(app.api("POST", "/ideas/assign", { ids: [], routineId: other }), /at least one/);
  await assert.rejects(app.api("POST", "/ideas/assign", { ids: [a], routineId: "missing" }), /doesn't exist/);
  assert.equal((await app.api("POST", "/ideas/assign", { ids: [a, b], routineId: worker })).count, 2);
  board = await app.api("GET", "/ideas");
  assert.deepEqual(board.ideas.filter((i: any) => [a, b].includes(i.id)).map((i: any) => i.routineId), [worker, worker]);
  assert.equal(JSON.parse(board.ideas.find((i: any) => i.id === a).rating).why, "Line 1\nLine 2");
  for (const routineId of [5, true, {}]) await assert.rejects(app.api("POST", "/ideas/assign", { ids: [a], routineId }), /must be text/);
  const closed = (await app.api("POST", "/ideas", { title: "Closed", about: "", routineId: other })).id;
  await app.api("POST", `/ideas/${closed}/status`, { status: "done" });
  await assert.rejects(app.api("POST", "/ideas/assign", { ids: [a, closed], routineId: other }), /isn't open any more/);
  board = await app.api("GET", "/ideas");
  assert.deepEqual([a, closed].map((id) => board.ideas.find((i: any) => i.id === id).routineId), [worker, other], "it's all of them or none");

  // The same from the page. What a filter hides doesn't stay ticked.
  const click = (words: string) => page.look(`[...document.querySelectorAll("button")].find((b) => b.textContent === ${JSON.stringify(words)}).click()`);
  const tick = (id: number) => page.look(`document.querySelector('[aria-label="Select idea ${id}"]').click()`);
  const enter = (label: string, value: string, event: string) => page.look(`(() => { const e = document.querySelector('[aria-label="${label}"]'); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event("${event}", { bubbles: true })); })()`);
  const selected = (n: number) => until(`${n} selected`, () => page.look(`[...document.querySelectorAll("span")].some((e) => e.textContent === "${n} selected")`));
  await until("the new ideas", async () => /Bulk B/.test(await titles()));
  await click("Bulk assign");
  await selected(0);
  await tick(a);
  await selected(1);
  await enter("Find an idea", "Bulk B", "input");
  await selected(0);
  await tick(b);
  await selected(1);
  await enter("Assign selected ideas to", other, "change");
  await click("Assign");
  await until("only the visible one to move", async () => (await app.api("GET", "/ideas")).ideas.find((i: any) => i.id === b).routineId === other);
  assert.equal((await app.api("GET", "/ideas")).ideas.find((i: any) => i.id === a).routineId, worker);
  // Resetting default falls back to Ask Claude cleanly.
  assert.equal((await app.api("PUT", "/ideas/default-routine", { routineId: null })).defaultRoutine, null);
});
