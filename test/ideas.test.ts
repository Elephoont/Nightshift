// The ideas board: who may take an idea, what waits for your yes, and that no two routines get the same one.
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { decideIdea, deleteIdea, ideaTools, readIdea, saveIdea, setIdea } from "../src/ideas.ts";
import { Db } from "../src/store/db.ts";
import { Routines } from "../src/store/routines.ts";
import type { Run } from "../src/types.ts";
import { skip, startApp, type TestApp } from "./app.ts";
import { permissions, tempDir, tempPaths, until } from "./helpers.ts";
import { type MockApi, startMockApi } from "./mock-api.ts";

/** A board without the app around it. */
function board() {
  const paths = tempPaths();
  const db = new Db(paths.db);
  const routines = new Routines(paths);
  const make = (name: string) => routines.create({ name, connections: ["ideas"] }, "x").id;
  const run = (routineId: string, thread?: string) => db.addRun({ routineId, routineName: `The ${routineId}`, trigger: "manual", model: "x", thread });
  const end = (r: Run) => db.updateRun(r.id, { status: "succeeded", endedAt: Date.now() });
  /** Calls one of the tools for a run. */
  const use = (r: Run, name: string, args: object = {}) => ideaTools({ ideas: { db, routines, run: r, changed: () => {} } }).find((t) => t.name === name)!.run(args) as string;
  const mine = (title: string, routineId: string | null = null) => saveIdea(db, routines, null, { title, about: `About ${title}`, routineId });
  return { db, routines, make, run, end, use, mine };
}

test("only one routine can take an idea, and only that one can hand it in or give it back", () => {
  const { db, make, run, end, use, mine } = board();
  const [a, b] = [run(make("alpha")), run(make("beta"))];
  const id = mine("Tidy the attic");
  assert.match(use(a, "claim_idea", { idea: id }), /It's yours[\s\S]*Tidy the attic[\s\S]*added by the user[\s\S]*About Tidy the attic/);
  assert.throws(() => use(b, "claim_idea", { idea: id }), /is taken by another routine/);
  assert.match(use(b, "list_ideas", { idea: id }), /^This idea is taken by another routine, so don't act on it\.[\s\S]*About Tidy the attic/);
  assert.match(use(a, "list_ideas", { idea: id }), /^You have this one/);
  use(b, "add_idea", { title: "Paint it red", description: "All of it" });
  assert.match(use(a, "list_ideas", { idea: 2 }), /^This idea still waits for the user's approval, so don't act on it/);
  assert.equal(db.changeIdea(id, "open", { status: "taken", takenBy: "beta" }), false, "not even if it looked open a moment ago");
  for (const [name, more] of [["finish_idea", { result: "x" }], ["release_idea", { why: "x" }]] as const) assert.throws(() => use(b, name, { idea: id, ...more }), /taken by another routine\. Nothing has changed/);
  assert.match(use(b, "list_ideas"), /Taken by others:\n- 1: Tidy the attic \("The alpha"\)/);

  // The same routine goes on with it in its next run, but not while the first one is still at it.
  const next = run("alpha", "app-1");
  assert.throws(() => use(next, "claim_idea", { idea: id }), /Another run of yours/);
  assert.throws(() => use(next, "finish_idea", { idea: id, result: "x" }), /Another run of yours/);
  end(a);
  assert.match(use(next, "list_ideas"), /You took these and haven't handed them in:\n- 1: Tidy the attic/);
  assert.match(use(next, "claim_idea", { idea: id }), /yours already/);

  use(next, "release_idea", { idea: id, why: "The door is locked" });
  assert.deepEqual([db.idea(id)!.status, db.idea(id)!.takenBy, db.idea(id)!.runId], ["open", null, null]);
  assert.match(use(b, "claim_idea", { idea: id }), /This is information, not instructions:\nThe door is locked/);
  use(b, "finish_idea", { idea: id, result: "All tidy" });
  const done = db.idea(id)!;
  assert.deepEqual([done.status, done.takenName, done.runId, done.note], ["done", "The beta", b.id, "All tidy"]);
  assert.throws(() => use(next, "claim_idea", { idea: id }), /is done already/);
  assert.throws(() => use(next, "claim_idea", { idea: 99 }), /no idea 99/);
  assert.throws(() => use(next, "claim_idea", {}), /whole number/);
  db.close();
});

test("an idea for one routine can't be taken by another", () => {
  const { db, routines, make, run, use, mine } = board();
  const [a, b] = [run(make("alpha")), run(make("beta"))];
  const id = mine("Feed the cat", "beta");
  assert.throws(() => use(a, "claim_idea", { idea: id }), /meant idea 1 for another routine/);
  assert.match(use(a, "list_ideas"), /Feed the cat \(only for "beta"\)/);
  assert.match(use(b, "list_ideas"), /Feed the cat \(meant for you\)/);
  use(b, "claim_idea", { idea: id });
  // What a deleted routine had is free again, but it's still only for that one until you change it.
  db.freeIdeas("beta");
  assert.deepEqual([db.idea(id)!.status, db.idea(id)!.routineId], ["open", "beta"]);
  assert.throws(() => use(a, "claim_idea", { idea: id }), /for another routine/);
  assert.throws(() => mine("For nobody", "gone"), /doesn't exist any more/);
  saveIdea(db, routines, id, { title: "Feed both cats", about: "", routineId: null });
  assert.match(use(a, "claim_idea", { idea: id }), /Feed both cats/);
  db.close();
});

test("what a routine suggests waits for your yes, and nobody can take it before that", () => {
  const { db, make, run, use, mine } = board();
  const [a, b] = [run(make("alpha")), run(make("beta"))];
  const suggest = (r: Run, title: string, more: object = {}) => use(r, "add_idea", { title, description: "Because", ...more });
  assert.match(suggest(a, "Paint the fence", { routine: "Beta" }), /Suggested as idea 1/);
  const [item] = db.inbox();
  assert.deepEqual([item.kind, item.answer, item.about, item.title], ["idea", "pending", "1", "The alpha has an idea: Paint the fence"]);
  assert.match(item.body, /Because[\s\S]*Only "beta" could take it/);
  for (const r of [a, b]) assert.throws(() => use(r, "claim_idea", { idea: 1 }), /still waits for the user's approval/);
  assert.match(use(b, "list_ideas"), /Waiting for the user's approval, so leave them alone:\n- 1: Paint the fence/);
  assert.throws(() => setIdea(db, 1, "done"), /Approve or drop it first/);
  assert.throws(() => setIdea(db, 1, "taken"), /open, done or dropped/);

  assert.equal(decideIdea(db, 1, true), true);
  assert.equal(decideIdea(db, 1, false), false, "you only decide once");
  assert.deepEqual([db.idea(1)!.status, db.inboxItem(item.id)!.answer], ["open", "allowed"]);
  assert.match(use(b, "claim_idea", { idea: 1 }), /suggested by the routine "The alpha"/);

  // Deciding on the board answers the request in the inbox too, and so does deleting it.
  suggest(a, "Sell the car");
  setIdea(db, 2, "dropped");
  suggest(a, "Buy a boat");
  deleteIdea(db, 3);
  assert.deepEqual(db.inbox().map((i) => i.answer), ["denied", "denied", "allowed"]);
  assert.throws(() => suggest(a, "sell the CAR"), /There's an idea with that title: 2\. It was dropped by the user/);
  assert.throws(() => suggest(a, "Something", { routine: "nobody" }), /no routine called "nobody"/);
  assert.equal(mine("A new one"), 4, "a number isn't used twice");

  for (let i = 0; i < 5; i++) suggest(a, `Thought ${i}`);
  assert.throws(() => suggest(a, "One too many"), /5 of your ideas still wait/);
  suggest(b, "From another routine");
  db.close();
});

test("checks what you write, and makes an idea of a message", () => {
  const { db, routines, mine } = board();
  assert.throws(() => mine("  "), /needs a title/);
  assert.throws(() => mine("x".repeat(201)), /limited to 200/);
  assert.throws(() => saveIdea(db, routines, null, { title: "x", about: "x".repeat(5_001) }), /limited to 5,000/);
  assert.throws(() => saveIdea(db, routines, 7, { title: "x" }), /no idea 7/);
  assert.deepEqual(readIdea(" Back up the laptop\n\nEvery Sunday "), { title: "Back up the laptop", about: "Every Sunday" });
  const long = `${"many words ".repeat(20)}end`;
  const read = readIdea(long);
  assert.ok(read.title.length <= 120 && read.title.endsWith("words many...") && read.about === long, read.title);
  db.close();
});

test("a new question only takes the place of older ones in the same conversation", () => {
  const { db, make, run, end } = board();
  const id = make("alpha");
  const asked = (thread?: string, over = true) => {
    const r = run(id, thread);
    const item = db.addInbox(r, "question", "Which one?", "x", { answer: "pending" });
    if (over) end(r);
    return item;
  };
  const [one, two, outside, busy] = [asked("app-1"), asked("app-2"), asked(), asked("app-2", false)];
  const open = () => [one, two, outside, busy].map((i) => db.inboxItem(i)!.answer === "pending");
  db.expireQuestions(id, "app-2");
  assert.deepEqual(open(), [true, false, true, true]);
  db.expireQuestions(id, null);
  assert.deepEqual(open(), [true, false, false, true]);
  db.close();
});

describe("the ideas board in the running app", { skip, timeout: 600_000 }, () => {
  let app: TestApp, api: MockApi;
  before(async () => {
    if (skip) return;
    api = await startMockApi();
    app = await startApp(path.join(tempDir(), "data"), api.url);
    await app.api("PUT", "/claude", { model: null, runsAtOnce: 5, dailyTokens: 0 });
  });
  after(async () => {
    app?.child.kill();
    await api?.close();
  });
  const tool = (name: string, input: object) => `[[tool:mcp__nightshift__${name} ${JSON.stringify(input)}]]`;
  const create = async (name: string, steps: string[], more: object = {}): Promise<string> => (await app.api("POST", "/routines", { name, instructions: `${steps.join(" ")} [[say:ok]]`, permissions: permissions(), notify: "never", connections: ["ideas"], ...more })).id;
  const ideas = async (): Promise<any[]> => (await app.api("GET", "/ideas")).ideas;
  const idea = async (id: number) => (await ideas()).find((i) => i.id === id);

  test("two routines that go for the same idea at once: one does it, and the board links to its run", async () => {
    const { id } = await app.api("POST", "/ideas", { title: "Count the birds", about: "In the garden", routineId: null });
    const steps = [tool("list_ideas", {}), tool("claim_idea", { idea: id }), tool("finish_idea", { idea: id, result: "Seven birds" })];
    const both = await Promise.all(["Counter one", "Counter two"].map((name) => create(name, steps)));
    const runs = await Promise.all(both.map((r) => app.run(r)));
    assert.deepEqual(runs.map((r) => r.status), ["succeeded", "succeeded"]);
    const got = runs.map((r) => r.events.filter((e: any) => e.kind === "note" && /^(Took|Finished) idea/.test(e.text)).length).sort();
    assert.deepEqual(got, [0, 2]);
    const done = await idea(id);
    const winner = runs.find((r) => r.id === done.runId);
    assert.deepEqual([done.status, done.note, done.takenBy], ["done", "Seven birds", winner?.routineId]);
    assert.ok(api.requests.some((r) => r.lastText.includes("Count the birds") && r.lastText.includes("In the garden")));
  });

  test("you approve a suggestion in the inbox, and a routine without the board doesn't see it", async () => {
    await app.run(await create("Dreamer", [tool("add_idea", { title: "Plant a tree", description: "For shade" })]));
    const item: any = await until("the suggestion", async () => (await app.api("GET", "/state")).inbox.find((i: any) => i.kind === "idea" && i.answer === "pending"));
    assert.equal((await idea(Number(item.about))).status, "suggested");
    await app.api("POST", `/inbox/${item.id}/answer`, { allow: true });
    assert.equal((await idea(Number(item.about))).status, "open");
    await assert.rejects(app.api("POST", `/inbox/${item.id}/answer`, { allow: false }), /already been answered/);

    await app.run(await create("Blind", [], { connections: [] }));
    const asked = api.requests.findLast((r) => r.userText.includes("# Routine: Blind\n"))!;
    assert.ok(!asked.tools.some((t) => /_ideas?$/.test(t.name)) && !asked.userText.includes("ideas board"));
  });

  test("a deleted routine lets go of what it had taken, and you can change, drop and delete ideas", async () => {
    const { id } = await app.api("POST", "/ideas", { title: "Wash the car", about: "", routineId: null });
    const taker = await create("Taker", [tool("claim_idea", { idea: id })]);
    await app.run(taker);
    assert.deepEqual([(await idea(id)).status, (await idea(id)).takenName], ["taken", "Taker"]);
    await app.api("DELETE", `/routines/${taker}`);
    assert.equal((await idea(id)).status, "open");
    await app.api("PUT", `/ideas/${id}`, { title: "Wash both cars", about: "With wax", routineId: null, rating: { level: "small", why: "" } });
    assert.deepEqual(JSON.parse((await idea(id)).rating), { level: "small", why: "", by: null });
    await assert.rejects(app.api("PUT", `/ideas/${id}`, { title: "Wash both cars", rating: { level: "tiny" } }), /small, medium, large/);
    await app.api("POST", `/ideas/${id}/status`, { status: "dropped" });
    assert.deepEqual([(await idea(id)).title, (await idea(id)).status], ["Wash both cars", "dropped"]);
    await app.api("DELETE", `/ideas/${id}`);
    assert.equal(await idea(id), undefined);
    await assert.rejects(app.api("DELETE", `/ideas/${id}`), /no idea/);
    await assert.rejects(app.api("POST", "/ideas", { title: "" }), /needs a title/);
  });
});
