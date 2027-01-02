// Runs that can't go on because of your plan, an outage or the sign-in: which ones wait, and how they carry on.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { claude, skip } from "./app.ts";
import { decide, type MockApi, startMockApi } from "./mock-api.ts";
import { ASK, EDIT, permissions, tempDir, tempPaths, until } from "./helpers.ts";
import { isWrappingUp, runningLow, timeCounts } from "../src/budget.ts";
import { type AgentEvents, runClaude } from "../src/claude.ts";
import { Runner, type RunnerDeps } from "../src/runner.ts";
import { Db } from "../src/store/db.ts";
import { Routines } from "../src/store/routines.ts";
import type { Run, Trigger } from "../src/types.ts";

const paths = tempPaths();
const db = new Db(paths.db);
const routines = new Routines(paths);
let looked = 0;
const deps: RunnerDeps = { paths, db, routines, account: { refused: () => looked++, worked: () => {} } as any, url: () => gateway };
const runner = new Runner(deps);
let gateway = "";
let api: MockApi;
let server: import("node:http").Server;

// These runs use the real program inside this test, so point it away from your own sign-in first.
Object.assign(process.env, { CLAUDE_CONFIG_DIR: tempDir(), ...(claude && { NIGHTSHIFT_CLAUDE: claude.exe }) });

before(async () => {
  api = await startMockApi();
  process.env.NIGHTSHIFT_TEST_API = api.url;
  const http = await import("node:http");
  // The part of the app's server that a run's agent talks to.
  server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    if (req.method !== "POST") return void res.writeHead(405).end();
    const reply = await runner.mcp(req.headers.authorization?.replace("Bearer ", "") ?? "", JSON.parse(raw));
    if (!reply) return void res.writeHead(reply === null ? 202 : 401).end();
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  gateway = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
});
after(async () => {
  await runner.shutdown();
  server?.closeAllConnections();
  server?.close();
  await api?.close();
  db.close();
});
beforeEach(() => {
  process.env.NIGHTSHIFT_TEST_API = api.url;
  api.trouble = null;
  db.setSetting("plan", "null");
});

const folder = tempDir();
fs.writeFileSync(path.join(folder, "a.txt"), "alpha contents");
const reads = `[[tool:Read ${JSON.stringify({ file_path: path.join(folder, "a.txt") })}]]`;
const make = (name: string, script: string, more: object = {}) => routines.create({ name, folder, permissions: permissions(), notify: "always", schedule: "0 0 1 1 *", ...more }, script).id;
const settled = (id: string) => until("the run to settle", () => { const r = db.run(id)!; return r.endedAt || (r.status === "queued" && r.notBefore) ? r : null; });
const start = async (id: string, trigger: Trigger = "schedule") => settled(runner.queue(id, trigger)!.id);
/** Lets the time until its next try pass. */
const later = async (r: Run) => {
  db.updateRun(r.id, { notBefore: Date.now() - 1 });
  runner.retry();
  return settled(r.id);
};
const inbox = (id: string) => db.inbox().filter((i) => i.routineId === id).reverse();
const wait = (r: Run) => Math.round((r.notBefore! - Date.now()) / 60_000);
const asked = (name: string) => api.requests.filter((r) => r.userText.includes(`Routine: ${name}`));
const options = { skip, timeout: 300_000 };

test("cut off halfway by your plan's limit, it carries on in the same conversation", options, async () => {
  api.trouble = "limit";
  api.resetsAt = Math.round(Date.now() / 1000) * 1000 + 90 * 60_000;
  const id = make("Halfway", `[[trouble:1]] ${reads} [[say:all done]]`);
  const cut = await start(id, "manual");
  assert.deepEqual([cut.status, cut.carryOn, cut.tries, cut.notBefore, cut.toolCalls, inbox(id).length], ["queued", true, 0, api.resetsAt, 1, 0], JSON.stringify([cut, db.events(cut.id)]));

  // Others that start by themselves don't even try. One you start yourself does.
  const count = api.requests.length;
  const other = await start(make("Other", "[[say:hi]]"));
  assert.deepEqual([other.status, other.notBefore, api.requests.length], ["queued", api.resetsAt, count]);

  api.trouble = null;
  db.setSetting("plan", "null");
  const done = await later(cut);
  assert.deepEqual([done.id, done.status, done.summary, done.toolCalls, done.sessionId, done.error], [cut.id, "succeeded", "all done", 1, cut.sessionId, null], JSON.stringify(db.events(cut.id)));
  assert.ok(asked("Halfway").at(-1)!.lastText.includes("Carry on where you left off"));
  assert.deepEqual([done.tokensIn, done.tokensOut], [200, 20], "from before and after");
  assert.deepEqual(inbox(id).map((i) => i.kind), ["report"]);
});

test("cut off while a subagent works, the run carries on and still counts what that used", options, async () => {
  api.trouble = "limit";
  api.resetsAt = Math.round(Date.now() / 1000) * 1000 + 90 * 60_000;
  const task = { description: "Reader", prompt: `${reads.replace("[[", "<<").replace("]]", ">>")} <<trouble:1>> <<say:never>>`, subagent_type: "helper" };
  const id = make("Delegating", `[[trouble:1]] [[tool:Agent ${JSON.stringify(task)}]] [[say:went on]]`);
  const cut = await start(id, "manual");
  assert.deepEqual([cut.status, cut.carryOn, cut.notBefore, cut.toolCalls, cut.tokensIn], ["queued", true, api.resetsAt, 2, 200], JSON.stringify([cut, db.events(cut.id)]));
  api.trouble = null;
  db.setSetting("plan", "null");
  const done = await later(cut);
  assert.deepEqual([done.status, done.summary, done.toolCalls, done.tokensIn], ["succeeded", "went on", 2, 300], JSON.stringify(db.events(cut.id)));
});

test("the time goes on while anyone works, and stands still while everyone waits for you", () => {
  const counts = (ownWaits: number, subagents: number, waitingSubagents: number) => timeCounts({ ownWaits, subagents, waitingSubagents });
  assert.deepEqual([counts(0, 0, 0), counts(1, 0, 0)], [true, false], "without subagents");
  assert.deepEqual([counts(0, 2, 0), counts(0, 2, 1), counts(0, 2, 2), counts(0, 1, 1)], [true, true, false, false]);
  assert.deepEqual([counts(1, 2, 0), counts(1, 2, 1)], [false, false], "a question of the run itself stops it, as without subagents");
});

for (const [name, second, counts] of [["another subagent works", "<<delay:60000>>", true], ["the other one waits too", null, false]] as const) {
  test(`one subagent waits for you and ${name}: the time ${counts ? "counts" : "doesn't count"}`, options, async (t) => {
    const write = (file: string) => `<<tool:Write ${JSON.stringify({ file_path: path.join(folder, file), content: "x" })}>>`;
    const agent = (description: string, prompt: string) => `[[tool:Agent ${JSON.stringify({ description, prompt: `MARK-${description} ${prompt} <<say:ok>>`, subagent_type: "helper" })}]]`;
    const id = make(`Clock ${counts}`, `[[together:2]] ${agent(`ONE-${counts}`, write("one.txt"))} ${agent(`TWO-${counts}`, second ?? write("two.txt"))} [[say:ok]]`, { permissions: permissions(ASK), limits: { minutes: 60 } });
    const run = runner.queue(id, "manual")!;
    const pending = () => db.inbox().filter((i) => i.runId === run.id && i.answer === "pending").length;
    const busy = () => api.requests.some((r) => !r.userText.includes("Routine: ") && r.userText.includes(`MARK-TWO-${counts}`));
    await until("both to be where they should be", () => pending() === (counts ? 1 : 2) && busy());
    const real = Date.now.bind(Date);
    t.mock.method(Date, "now", () => real() + 2 * 3_600_000);
    try {
      // The time is looked at every second.
      await new Promise((r) => setTimeout(r, 2_500));
      if (counts) assert.match((await until("the run to end", () => (db.run(run.id)!.endedAt ? db.run(run.id) : null), 20_000)).error!, /limit of 60 minutes/);
      else assert.deepEqual([db.run(run.id)!.status, pending()], ["waiting", 2]);
    } finally {
      await runner.stop(run.id);
    }
    assert.equal(db.run(run.id)!.status, counts ? "limit" : "stopped");
  });
}

test("a subagent that the CLI turns down by itself wasn't at work, so it doesn't count as one that's done", options, async (t) => {
  t.after(() => void delete deps.runClaude);
  const finished: Parameters<AgentEvents["toolFinished"]>[] = [];
  deps.runClaude = (request, events) => runClaude(request, { ...events, toolFinished: (...all) => (finished.push(all), events.toolFinished(...all)) });
  const real = await start(make("Turned down", `[[tool:Agent ${JSON.stringify({ description: "No prompt", subagent_type: "helper" })}]] [[say:ok]]`), "manual");
  assert.deepEqual([real.status, finished.map(([tool, ok, , by, asked]) => [tool, ok, by, asked])], ["succeeded", [["Agent", false, undefined, false]]], JSON.stringify(db.events(real.id)));

  const launched = Promise.withResolvers<AgentEvents>();
  const over = Promise.withResolvers<string>();
  deps.runClaude = (_, events) => (launched.resolve(events), { finished: over.promise, stop: async () => over.resolve("") });
  const run = runner.queue(make("Counting", "x"), "manual")!;
  const events = await launched.promise;
  const begin = () => events.approve({ tool: "Agent", input: { description: "d", prompt: "p", subagent_type: "helper" } });
  const turnedDown = () => events.toolFinished("Agent", false, "InputValidationError", undefined, false);
  turnedDown();
  assert.ok((await begin()).allowed);
  turnedDown();
  assert.deepEqual([(await begin()).allowed, (await begin()).allowed], [true, true]);
  turnedDown();
  assert.match((await begin()).reason, /3 subagents are at work already/);
  for (let started = 3; started < 10; started++) {
    events.toolFinished("Agent", true, "done");
    assert.ok((await begin()).allowed, `number ${started + 1}`);
  }
  events.toolFinished("Agent", true, "done");
  assert.match((await begin()).reason, /has started 10 subagents/);
  over.resolve("done");
  assert.equal((await settled(run.id)).status, "succeeded");
});

test("if the CLI is updated during its check, that run does without subagents and says so", options, async (t) => {
  db.setSetting("checkedSubagents", "");
  const read = fs.readFileSync;
  deps.checkSubagents = async () => {
    // What a version is known by includes this file, so this looks like another one.
    t.mock.method(fs, "readFileSync", ((file: any, ...more: any[]) => (String(file).endsWith(path.join("src", "probe.ts")) ? "changed" : (read as any)(file, ...more))) as typeof read);
  };
  try {
    const run = await start(make("Updated", "[[say:alone]]"), "manual");
    assert.equal(run.status, "succeeded", run.error!);
    assert.ok(db.events(run.id).some((e) => /does without subagents, because the Claude CLI was updated while/.test(e.text)), JSON.stringify(db.events(run.id)));
    assert.ok(!asked("Updated")[0].tools.some((tool) => tool.name === "Agent"));
    assert.equal(db.setting("checkedSubagents"), "", "the next run checks it");
  } finally {
    delete deps.checkSubagents;
  }
});

test("a version of the CLI whose subagents don't pass their check runs without them", options, async () => {
  let checks = 0;
  db.setSetting("checkedSubagents", "");
  deps.checkSubagents = async () => {
    checks++;
    throw new Error("Pretend trouble.");
  };
  for (const name of ["Alone", "Alone again"]) {
    const run = await start(make(name, `[[tool:Agent ${JSON.stringify({ description: "d", prompt: "NEVER-STARTED", subagent_type: "helper" })}]] [[say:by myself]]`), "manual");
    assert.deepEqual([run.status, run.summary], ["succeeded", "by myself"], JSON.stringify(db.events(run.id)));
    assert.ok(!asked(name)[0].tools.some((t) => t.name === "Agent") && !asked(name)[0].userText.includes("to subagents with the"));
    assert.equal(db.events(run.id).filter((e) => e.text.includes("does without subagents") && e.text.includes("Pretend trouble.")).length, 1, `${name}: every run says why`);
  }
  assert.ok(!api.requests.some((r) => r.userText.includes("NEVER-STARTED") && !r.userText.includes("Routine: ")));
  assert.deepEqual([checks, db.setting("checkedSubagents")], [1, ""], "it isn't checked again for every run");
});

test("running low: tells tokens, calls and minutes apart, and leaves room to wrap up", () => {
  const limits = { minutes: 60, toolCalls: 450, tokens: 2_000_000, approvalMinutes: 60 };
  const low = (used: object, change: object = {}) => runningLow({ ...limits, ...change }, { worked: 0, toolCalls: 0, tokens: 0, biggestStep: 0, workers: 1, ...used });
  assert.equal(low({}), null);
  assert.equal(low({ tokens: 1_500_000, biggestStep: 10_000 }), null);
  assert.match(low({ tokens: 1_600_000, biggestStep: 10_000 })!, /1,600,000 of your 2,000,000 tokens/);
  assert.match(low({ tokens: 1_300_000, biggestStep: 90_000 })!, /tokens/, "earlier if each step takes a lot");
  assert.equal(low({ tokens: 900_000, biggestStep: 900_000 }), null, "but never in the first half");
  const busy = { tokens: 1_400_000, biggestStep: 25_000 };
  assert.equal(low(busy), null);
  assert.match(low({ ...busy, workers: 4 })!, /tokens/, "earlier while three subagents use them too");
  assert.equal(low({ tokens: 900_000, biggestStep: 900_000, workers: 4 }), null, "also then never in the first half");
  assert.equal(low({ tokens: 9_000_000 }, { tokens: 0 }), null, "0 is no limit");
  assert.match(low({ toolCalls: 405 })!, /405 of your 450 tool calls/);
  assert.equal(low({ toolCalls: 404 }), null);
  assert.equal(low({ toolCalls: 3 }, { toolCalls: 4 }), null, "too few to spend one on a notice");
  assert.match(low({ worked: 51 * 60_000 })!, /51 of your 60 minutes/);
  assert.deepEqual([isWrappingUp("nightshift__finish_run"), isWrappingUp("nightshift__search_files"), isWrappingUp("Edit")], [true, false, false]);
});

test("nearly at its limit, a run is told once and can still finish", options, async () => {
  const id = make("Thrifty", `${Array(8).fill(reads).join(" ")} [[say:wrapped up]]`, { limits: { tokens: 1_200 } });
  const r = await start(id);
  const log = JSON.stringify(db.events(r.id));
  assert.deepEqual([r.status, r.summary, r.toolCalls, r.blocked], ["succeeded", "wrapped up", 7, 0], log);
  assert.equal(db.events(r.id).filter((e) => e.text.startsWith("Told it to wrap up")).length, 1, log);
  assert.ok(asked("Thrifty").some((q) => q.lastText.includes("This call wasn't refused")));
  assert.ok(asked("Thrifty")[0].userText.includes("You also have 1,200 tokens"));
});

test("a run whose conversation is gone says so instead of doing everything twice", options, async () => {
  api.trouble = "limit";
  api.resetsAt = Date.now() + 3_600_000;
  const cut = await start(make("Forgotten", `[[trouble:1]] ${reads} [[say:done]]`));
  assert.equal(cut.carryOn, true);
  api.trouble = null;
  db.setSetting("plan", "null");
  db.updateRun(cut.id, { sessionId: "00000000-0000-4000-8000-000000000000" });
  const r = await later(cut);
  assert.equal(r.status, "failed");
  assert.match(r.error!, /conversation is gone/);
});

test("offline: waits longer each time, then says so once", options, async () => {
  process.env.NIGHTSHIFT_TEST_API = "http://127.0.0.1:9";
  const id = make("Patient", "[[say:hi]]");
  let r = await start(id);
  const waits: number[] = [];
  while (!r.endedAt) {
    assert.deepEqual([r.status, r.startedAt, r.carryOn, inbox(id).length], ["queued", null, false, 0], "nothing to tell you yet");
    waits.push(wait(r));
    r = await later(r);
  }
  assert.deepEqual([waits, r.status, r.unreached], [[2, 5, 15, 30], "failed", true]);
  assert.match(r.error!, /It tried 5 times\.$/);
  assert.deepEqual(inbox(id).map((i) => i.title), ["Patient failed"]);
  assert.match(inbox(id)[0].body, /you won't get this message for every run/);
  const byHand = await start(make("By hand", "[[say:hi]]"), "manual");
  assert.deepEqual([byHand.status, byHand.unreached], ["failed", true], "you're there, so you hear it at once");
});

test("overloaded: carries on once Claude is back, and starts what comes next", options, async () => {
  api.trouble = "overloaded";
  const id = make("Lucky", "[[trouble:0]] [[say:All good]]");
  const next = make("Next", "[[say:me too]]", { schedule: null, after: id });
  const first = await start(id);
  assert.deepEqual([first.status, first.tries, first.carryOn, wait(first)], ["queued", 1, false, 2], first.error!);
  api.trouble = null;
  const done = await later(first);
  assert.deepEqual([done.id, done.status, done.summary, done.error], [first.id, "succeeded", "All good", null]);
  await until("what comes after it", () => db.runsOf(next, 1)[0]?.endedAt);
});

test("signed out: says so once, doesn't wait, and doesn't pause the routine", options, async () => {
  api.trouble = "signin";
  const id = make("Locked out", "[[trouble:0]] [[say:hi]]");
  const before = looked;
  for (let i = 0; i < 3; i++) {
    const r = await start(id);
    assert.deepEqual([r.status, r.unreached], ["failed", true]);
    assert.match(r.error!, /isn't signed in, or its sign-in has run out\. Sign in under Settings/);
  }
  assert.deepEqual([db.pauseOf(id), inbox(id).length, looked - before], [null, 1, 3]);
});

test("you can skip the wait, turn it off or stop it", options, async () => {
  api.trouble = "overloaded";
  const id = make("Moved", "[[trouble:0]] [[say:ok]]");
  const waiting = await start(id);
  assert.equal(runner.queue(id, "schedule"), null, "its next start doesn't add a second one");
  api.trouble = null;
  assert.equal(runner.queue(id, "manual")!.id, waiting.id);
  const done = await settled(waiting.id);
  assert.deepEqual([done.status, done.trigger], ["succeeded", "schedule"]);

  api.trouble = "overloaded";
  const off = make("Off", "[[trouble:0]] [[say:ok]]");
  const r = await start(off);
  routines.change(off, { enabled: false });
  const stopped = await later(r);
  assert.equal(stopped.status, "stopped");
  assert.match(stopped.error!, /turned off/);

  const other = await start(make("Stopped", "[[trouble:0]] [[say:ok]]"));
  await runner.stop(other.id);
  assert.equal(db.run(other.id)!.status, "stopped");
});

/** A run that writes these files and is then cut off, so it waits to carry on. */
async function cutOff(name: string, changes: "direct" | "ask", files: string[]): Promise<{ run: Run; root: string; read: (file: string) => string | null }> {
  api.trouble = "limit";
  api.resetsAt = Date.now() + 3_600_000;
  const root = tempDir();
  const writes = files.map((file) => `[[tool:Write ${JSON.stringify({ file_path: file, content: "its\n" })}]]`).join(" ");
  const run = await start(make(name, `[[trouble:${files.length}]] ${writes} [[say:done]]`, { folder: root, changes, permissions: permissions(EDIT) }));
  assert.deepEqual([run.status, run.carryOn, run.toolCalls, run.blocked], ["queued", true, files.length, 0], JSON.stringify(db.events(run.id)));
  api.trouble = null;
  db.setSetting("plan", "null");
  return { run, root, read: (file) => (fs.existsSync(path.join(root, file)) ? fs.readFileSync(path.join(root, file), "utf8") : null) };
}

for (const how of ["stopped", "turned off"]) {
  const end = async (run: Run) => {
    if (how === "stopped") await Promise.all([runner.stop(run.id), runner.stop(run.id)]);
    else {
      routines.change(run.routineId, { enabled: false });
      db.updateRun(run.id, { notBefore: Date.now() - 1 });
      runner.retry();
      runner.retry();
    }
    const ended = await until("the run to end", () => (db.run(run.id)!.endedAt ? db.run(run.id) : null));
    assert.deepEqual([ended.status, runner.working], ["stopped", false], JSON.stringify(ended));
    return ended;
  };

  test(`${how} while it waits to carry on: its direct edits can be undone`, options, async () => {
    const { run, root, read } = await cutOff(`Direct ${how}`, "direct", ["made.txt", "yours.txt"]);
    assert.deepEqual(runner.editsOf(run.id), [], "it isn't over");
    fs.writeFileSync(path.join(root, "yours.txt"), "yours, a bit longer\n");
    await end(run);
    assert.deepEqual(runner.editsOf(run.id).map((e) => [path.basename(e.path), e.state]), [["made.txt", "ready"], ["yours.txt", "changed"]]);
    runner.undoEdits(run.id, path.join(root, "made.txt"), false);
    assert.deepEqual([read("made.txt"), read("yours.txt")], [null, "yours, a bit longer\n"]);
  });

  test(`${how} while it waits to carry on: you can still apply what's in its copy`, options, async () => {
    const { run, read } = await cutOff(`Copy ${how}`, "ask", ["made.txt"]);
    assert.equal(read("made.txt"), null);
    const ended = await end(run);
    assert.equal(ended.changes, "pending");
    assert.deepEqual(inbox(run.routineId).map((i) => [i.kind, i.answer]), [["changes", "pending"]], "asked once");
    await runner.tidy();
    await runner.decideChanges(run.id, true);
    assert.equal(read("made.txt"), "its\n");
  });
}

/** Stops a run while its copy can't be read. Returns what makes it readable again. */
async function stopUnreadable(run: Run): Promise<() => void> {
  const index = path.join(paths.copies, `${run.copy}.json`);
  const good = fs.readFileSync(index);
  fs.writeFileSync(index, "not readable now");
  await runner.stop(run.id);
  const ended = db.run(run.id)!;
  assert.deepEqual([ended.status, ended.changes], ["stopped", null]);
  assert.match(ended.error!, /Couldn't find out what it changed: .* keeps its copy for 30 days and looks again/);
  return () => fs.writeFileSync(index, good);
}

test("a copy that can't be read when its run ends isn't thrown away, and is offered later", options, async () => {
  const { run, read } = await cutOff("Unreadable", "ask", ["made.txt"]);
  const repair = await stopUnreadable(run);
  await runner.tidy();
  assert.deepEqual([db.run(run.id)!.changes, fs.existsSync(path.join(paths.copies, run.copy!))], [null, true]);
  repair();
  await runner.tidy();
  assert.equal(db.run(run.id)!.changes, "pending");
  assert.deepEqual(inbox(run.routineId).filter((i) => i.kind === "changes").map((i) => i.answer), ["pending"]);
  await runner.tidy();
  await runner.decideChanges(run.id, true);
  assert.equal(read("made.txt"), "its\n");
  await runner.tidy();
  assert.equal(fs.existsSync(path.join(paths.copies, run.copy!)), false);
});

test("the pretend Claude hears a reply that comes along with a tool's result, but not what a file says", () => {
  const reply = "# The user has replied\n\n[[tool:Write {}]] [[say:second]]";
  const cut = (last: unknown[]) => [
    { role: "user", content: "[[trouble:1]] [[tool:Read {}]] [[say:first]]" },
    { role: "assistant", content: [{ type: "tool_use", id: "1", name: "Read", input: {} }] },
    { role: "user", content: last },
  ];
  const result = (content: unknown) => ({ type: "tool_result", tool_use_id: "1", content });
  const write = { tool: "Write", input: "{}" };
  for (const last of [[result("ok"), { type: "text", text: reply }], [result(`ok\n\n${reply}`)], [result([{ type: "text", text: "ok" }, { type: "text", text: reply }])]]) {
    const { step, trouble } = decide(cut(last));
    assert.deepEqual([step, trouble], [write, false], JSON.stringify(last));
  }
  const { step, trouble } = decide(cut([result("a file with [[say:third]] in it")]));
  assert.deepEqual([step, trouble], [{ text: "first" }, true]);
});

test("a reply goes on in a copy that couldn't be read before", options, async () => {
  const { run, read } = await cutOff("Read later", "ask", ["made.txt"]);
  (await stopUnreadable(run))();
  const reply = await settled(runner.reply(run.id, `[[tool:Write {"file_path":"two.txt","content":"more\\n"}]] [[say:second]]`).id);
  assert.deepEqual([reply.status, reply.changes, reply.summary, reply.toolCalls, reply.blocked], ["succeeded", "pending", "second", 1, 0], JSON.stringify(db.events(reply.id)));
  await runner.decideChanges(reply.id, true);
  assert.deepEqual([read("made.txt"), read("two.txt"), db.setting("unseen")], ["its\n", "more\n", "[]"]);
});

test("deciding about a run's changes doesn't delete what a reply left in the same copy and couldn't be read", options, async () => {
  const { run, read } = await cutOff("Reply unreadable", "ask", ["made.txt"]);
  await runner.stop(run.id);
  assert.equal(db.run(run.id)!.changes, "pending");
  api.trouble = "limit";
  const reply = await settled(runner.reply(run.id, `[[trouble:1]] [[tool:Write {"file_path":"two.txt","content":"more\\n"}]] [[say:second]]`).id);
  assert.deepEqual([reply.status, reply.carryOn, reply.copy], ["queued", true, run.copy], JSON.stringify(db.events(reply.id)));
  const repair = await stopUnreadable(reply);
  await assert.rejects(runner.decideChanges(run.id, false), /couldn't be read yet/);
  assert.deepEqual([db.run(run.id)!.changes, fs.existsSync(path.join(paths.copies, run.copy!))], ["pending", true]);
  repair();
  await assert.rejects(runner.decideChanges(run.id, false), /decide about all of them together/);
  assert.deepEqual([db.run(run.id)!.changes, db.run(reply.id)!.changes], ["replaced", "pending"]);
  await runner.decideChanges(reply.id, true);
  assert.deepEqual([read("made.txt"), read("two.txt")], ["its\n", "more\n"]);
});

test("what you change while a run waits isn't taken for the run's",options, async () => {
  const { run, root, read } = await cutOff("Interrupted", "direct", ["made.txt", "yours.txt"]);
  fs.writeFileSync(path.join(root, "yours.txt"), "yours, a bit longer\n");
  const done = await later(run);
  assert.equal(done.status, "succeeded", JSON.stringify(db.events(run.id)));
  assert.deepEqual(runner.editsOf(run.id).map((e) => [path.basename(e.path), e.state]), [["made.txt", "ready"], ["yours.txt", "changed"]]);
  assert.throws(() => runner.undoEdits(run.id, null, false), /changed after this run/);
  assert.equal(read("yours.txt"), "yours, a bit longer\n");
});

test("its routine deleted while it waits: you can still apply what's in its copy", options, async () => {
  const { run, read } = await cutOff("Deleted", "ask", ["made.txt"]);
  routines.delete(run.routineId);
  const ended = await later(run).then(() => until("the run to end", () => (db.run(run.id)!.endedAt ? db.run(run.id) : null)));
  assert.deepEqual([ended.status, ended.changes], ["failed", "pending"], ended.error!);
  await runner.decideChanges(run.id, true);
  assert.equal(read("made.txt"), "its\n");
});
