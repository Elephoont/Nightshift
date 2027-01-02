// Ideas that need others first: nobody takes one early, the queue passes it by, and only you say what it needs.
// The runner and the database are real, and the model is the test.
import assert from "node:assert/strict";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { startApp } from "./app.ts";
import { exe as browser } from "./browser-site.ts";
import { permissions, tempDir, tempPaths, until } from "./helpers.ts";
import { openPage } from "./page.ts";
import { deleteIdea, saveIdea, setIdea, waitsFor } from "../src/ideas.ts";
import { decide, ownTool } from "../src/policy.ts";
import { Runner, type RunnerDeps } from "../src/runner.ts";
import { Db } from "../src/store/db.ts";
import { Routines } from "../src/store/routines.ts";
import type { RunTools } from "../src/tools.ts";

const settle = async () => {
  for (let i = 0; i < 10; i++) await setImmediate();
};

function fixture(t: TestContext) {
  const paths = tempPaths();
  const routines = new Routines(paths);
  const db = new Db(paths.db);
  const attempts: { tools: RunTools; finished: PromiseWithResolvers<string> }[] = [];
  const runner = new Runner({
    paths, db, routines,
    account: {} as RunnerDeps["account"],
    url: () => "http://localhost",
    runGemini: (_, __, tools) => {
      const finished = Promise.withResolvers<string>();
      attempts.push({ tools, finished });
      return { finished: finished.promise, async stop() { finished.reject(new Error("Stopped.")); } };
    },
  });
  db.setSetting("runsAtOnce", "9");
  t.after(async () => {
    await runner.shutdown();
    db.close();
  });
  const make = (name: string, more: object = {}) => routines.create({ name, provider: "gemini", changes: "direct", notify: "never", permissions: permissions(), connections: ["ideas"], ...more }, "Do what you're told.").id;
  const ask = make("Asker", { connections: ["ideas", "control"] });
  db.setSetting("askRoutine", ask);
  for (const key of ["askControl", "askIdeas"]) db.setSetting(key, "given");
  const during = async (begin: () => { id: string } | null) => {
    const at = attempts.length;
    const run = begin();
    assert.ok(run, "the run is queued");
    await until("the run to begin", () => attempts.length > at);
    return {
      id: run.id,
      use: (name: string, args: object = {}) => [...attempts[at].tools.connected].find((tool) => tool.name === name)!.run(args) as string,
      end: async () => {
        attempts[at].finished.resolve("Done");
        await until("the run to end", () => db.run(run.id)!.endedAt !== null);
        await settle();
      },
    };
  };
  const words = (id: number) => ((i) => ({ title: i.title, about: i.about, routineId: i.routineId }))(db.idea(id)!);
  return {
    ask, make, db, routines, runner, during, attempts, paths,
    add: (title: string, routineId: string | null = null, needs?: number[]) => saveIdea(db, routines, null, { title, about: "", routineId, needs }),
    need: (id: number, needs: unknown) => saveIdea(db, routines, id, { ...words(id), needs }),
    idea: (id: number) => db.idea(id)!,
    work: (id: number) => runner.ideaWork(db.idea(id)!),
    runs: (routineId: string) => db.runsOf(routineId, 50).filter((r) => !r.thread),
    talk: () => during(() => runner.chat(ask, "app-1", "6 needs 5")),
  };
}

test("an idea that needs another one waits in the queue, holds nobody up, and starts once that one is done", async (t) => {
  const f = fixture(t);
  const worker = f.make("Worker");
  const first = f.add("First");
  const later = f.add("Later", worker, [first]);
  const free = f.add("Free", worker);
  assert.deepEqual([f.work(later).can, f.work(later).why], ["queue", "It needs idea 1 done first."]);
  assert.equal(f.runner.startIdea(later, true), null, "Start only queues it");
  f.runner.retry();
  await settle();
  assert.deepEqual([f.runs(worker).length, f.work(later).place, f.idea(later).queuedAt !== null], [0, null, true]);

  // It's on top of the board, and the next one goes past it. So does what an agent starts the routine for.
  const other = await f.during(() => f.runner.startIdea(free, false));
  assert.equal(f.db.run(other.id)!.routineId, worker);
  await other.end();
  const agents = await f.during(() => f.runner.queue(worker, "agent", { cause: "x" }));
  await agents.end();
  assert.equal(f.runs(worker).length, 2);

  // A run that ends without finishing it doesn't count, and neither does one that gives it back.
  const taker = await f.during(() => f.runner.startIdea(first, true));
  taker.use("claim_idea", { idea: first });
  f.runner.retry();
  await settle();
  assert.equal(f.runs(worker).length, 2);
  taker.use("finish_idea", { idea: first, result: "Done" });
  await taker.end();
  assert.deepEqual([f.runs(worker).length, f.runs(worker)[0].trigger, f.runs(worker)[0].id], [3, "idea", f.idea(later).startedRun]);
});

test("no routine can take it early, whoever asks, and the list says why", async (t) => {
  const f = fixture(t);
  const worker = f.make("Worker");
  const starter = f.make("Starter", { starts: [worker] });
  const [a, b] = [f.add("A"), f.add("B")];
  const c = f.add("C", null, [b, a]);
  const run = await f.during(() => f.runner.queue(worker, "manual"));
  assert.throws(() => run.use("claim_idea", { idea: c }), /Idea 3 can't be taken yet\. It needs ideas 2 and 1 done first\.$/);
  assert.match(run.use("list_ideas"), /- 3: C \(can't be done yet, because it needs 2 and 1 first\)/);
  assert.match(run.use("list_ideas", { idea: c }), /^It can't be done yet\. It needs ideas 2 and 1 done first\.[\s\S]*- 2 \(open\): B\n- 1 \(open\): A$/);
  setIdea(f.db, a, "done");
  assert.match(run.use("list_ideas"), /C \(can't be done yet, because it needs 2 first\)/);
  run.use("claim_idea", { idea: b });
  await run.end();

  const asks = await f.during(() => f.runner.queue(starter, "manual"));
  const start = () => f.attempts.at(-1)!.tools.start!("Worker", "Do C", false, { idea: c, difficulty: null, why: null });
  assert.throws(start, /Nothing can be started for idea 3 yet\. It needs idea 2 done first\./);
  setIdea(f.db, b, "done");
  assert.equal(waitsFor(f.db, f.idea(c)), null);
  assert.match(asks.use("claim_idea", { idea: c }), /It's yours/);
  // Once it has it, opening the other one again doesn't take it away.
  setIdea(f.db, b, "open");
  assert.match(asks.use("claim_idea", { idea: c }), /yours already/);
});

test("one that's dropped keeps it waiting and says so, and one that's deleted doesn't count any more", (t) => {
  const f = fixture(t);
  const [a, b] = [f.add("A"), f.add("B")];
  const c = f.add("C", null, [a, b]);
  setIdea(f.db, a, "dropped");
  assert.equal(waitsFor(f.db, f.idea(c)), "It needs ideas 1 and 2 done first. Idea 1 was dropped, so open it again or change what this one needs.");
  setIdea(f.db, b, "dropped");
  assert.match(waitsFor(f.db, f.idea(c))!, /Ideas 1 and 2 were dropped, so open them again/);
  const changed = f.idea(c).changedAt;
  deleteIdea(f.db, a);
  assert.deepEqual([f.idea(c).needs, f.idea(c).changedAt], [`[${b}]`, changed]);
  deleteIdea(f.db, b);
  assert.deepEqual([f.idea(c).needs, waitsFor(f.db, f.idea(c))], [null, null]);
});

test("ideas can't wait for each other, and a wrong number changes nothing", (t) => {
  const f = fixture(t);
  const [a, b, c] = [f.add("A"), f.add("B"), f.add("C")];
  f.need(b, [a]);
  f.need(c, [b, b]);
  assert.equal(f.idea(c).needs, `[${b}]`);
  for (const [needs, why] of [[[a], /can't need itself/], [[b], /Idea 2 needs idea 1 already/], [[c], /Idea 3 needs idea 1 already, itself or through another one/], [[99], /no idea 99/], [["2"], /list of idea numbers/], ["2", /list of idea numbers/], [[1.5], /list of idea numbers/]] as const) {
    assert.throws(() => f.need(a, needs), why);
    assert.equal(f.idea(a).needs, null);
  }
  for (let i = 0; i < 11; i++) f.add(`More ${i}`);
  assert.throws(() => f.need(a, f.db.ideas().filter((i) => i.title.startsWith("More")).map((i) => i.id)), /at most 10/);
  f.need(c, undefined);
  assert.equal(f.idea(c).needs, `[${b}]`, "left out, it stays");
  f.need(c, []);
  assert.equal(f.idea(c).needs, null);
});

test("in a conversation an agent sets what an idea needs, and other runs can only suggest it with a new one", async (t) => {
  const f = fixture(t);
  const [a, b] = [f.add("A"), f.add("B")];
  const chat = await f.talk();
  assert.match(chat.use("set_idea_needs", { idea: b, needs: [a] }), /Idea 2 needs these done first:\n- 1 \(open\): A\nUntil then no routine can take it/);
  const note = f.db.events(chat.id).findLast((e) => e.kind === "note")!;
  assert.deepEqual([note.text, note.detail], ["Changed what idea 2 needs first for you: B", "Before: none\nNow: 1"]);
  assert.match(chat.use("set_idea_needs", { idea: b, needs: [a] }), /Nothing has changed/);
  assert.match(chat.use("start_idea", { idea: b }), /queued, because it can't start right now\. It has no place in line yet for "Asker"\. What it waits for: It needs idea 1 done first\./);
  for (const needs of [undefined, null, "1"]) assert.throws(() => chat.use("set_idea_needs", { idea: b, needs }), /list of idea numbers/);
  assert.throws(() => chat.use("set_idea_needs", { idea: a, needs: [b] }), /wait for each other/);

  const alone = await f.during(() => f.runner.queue(f.make("Alone", { connections: ["ideas", "control"] }), "manual"));
  assert.throws(() => alone.use("set_idea_needs", { idea: b, needs: [] }), /only do this for them in a conversation/);
  assert.equal(f.idea(b).needs, `[${a}]`);
  alone.use("add_idea", { title: "S", description: "x", needs: [b] });
  const item = f.db.inbox().find((i) => i.kind === "idea")!;
  assert.match(item.body, /It would need these done first:\n- 2 \(open\): B/);
  assert.throws(() => alone.use("add_idea", { title: "S2", description: "x", needs: [99] }), /no idea 99/);
  const ctx = { permissions: permissions(), folder: tempDir(), forbidden: [], locked: [] };
  assert.equal(decide({ tool: ownTool("set_idea_needs"), input: {} }, ctx, true).action, "refuse", "it isn't for subagents");

  assert.match(chat.use("set_idea_needs", { idea: b, needs: [] }), /doesn't need any other idea now/);
  setIdea(f.db, a, "done");
  assert.throws(() => chat.use("set_idea_needs", { idea: a, needs: [] }), /is done already/);
});

test("a board from an older version has no needs, and keeps working", (t) => {
  const f = fixture(t);
  const id = f.add("A");
  const old = new DatabaseSync(f.paths.db);
  old.exec("ALTER TABLE ideas DROP COLUMN needs");
  old.close();
  const again = new Db(f.paths.db);
  assert.deepEqual([again.idea(id)!.needs, waitsFor(again, again.idea(id)!)], [null, null]);
  again.close();
});

test("the board's form sets what an idea needs, and the cards show it", { skip: !browser && "needs Chrome or Edge", timeout: 120_000 }, async (t) => {
  const app = await startApp(path.join(tempDir(), "data"));
  t.after(() => void app.child.kill());
  for (const title of ["First", "Second"]) await app.api("POST", "/ideas", { title, about: "" });
  const page = await openPage(t, `${app.url}/?token=${app.cookie.split("=")[1]}&page=/ideas`);
  const card = (title: string) => `[...document.querySelectorAll("section .card")].find((c) => c.querySelector(".title")?.textContent === ${JSON.stringify(title)})`;
  const shows = (title: string) => page.look(`${card(title)}?.textContent ?? ""`);
  const press = (where: string, words: string) => page.look(`[...${where}.querySelectorAll("button")].find((b) => b.textContent === ${JSON.stringify(words)}).click()`);
  await until("the ideas", async () => /Idea 2\./.test(await shows("Second")));
  const pick = `[...document.querySelectorAll("form label")].find((l) => l.textContent.startsWith("Needs these ideas first")).querySelector("select")`;
  const edit = async () => {
    await press(card("Second"), "Edit");
    await until("the form", () => page.look(`!!document.querySelector("form")`));
  };
  await edit();
  assert.equal(await page.look(`[...${pick}.options].map((o) => o.textContent).join("|")`), "Add an idea|1, First", "not itself");
  await page.look(`(() => { const s = ${pick}; s.value = "1"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await until("it to be listed", () => page.look(`!!document.querySelector("form ul.needs li")`));
  await press("document.querySelector('form')", "Save");
  await until("the card to say it", async () => /Needs first:1, First \(open\)[\s\S]*It needs idea 1 done first\./.test(await shows("Second")));
  assert.match(await shows("First"), /Idea 2 needs this one first\./);
  for (const width of [1_280, 390]) {
    await page.size(width, 900);
    assert.ok((await page.look("document.documentElement.scrollWidth - innerWidth")) <= 0, `nothing sticks out at ${width}`);
  }
  await edit();
  await press("document.querySelector('form')", "Remove");
  await press("document.querySelector('form')", "Save");
  await until("it to be gone", async () => /Idea 2\./.test(await shows("Second")) && !/needs/i.test(await shows("Second")));
  assert.equal((await app.api("GET", "/ideas")).ideas.find((i: any) => i.title === "Second").needs, null);
});
