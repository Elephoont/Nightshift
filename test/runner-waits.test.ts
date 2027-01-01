import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { ClaudeTrouble, type AgentEvents } from "../src/claude.ts";
import { Runner, type RunnerDeps } from "../src/runner.ts";
import { Db } from "../src/store/db.ts";
import { Routines } from "../src/store/routines.ts";
import type { RunTools } from "../src/tools.ts";
import { permissions, tempPaths } from "./helpers.ts";

async function fixture(t: TestContext) {
  const paths = tempPaths();
  const db = new Db(paths.db);
  const routines = new Routines(paths);
  const finished = Promise.withResolvers<string>();
  const launched = Promise.withResolvers<{ events: AgentEvents; tools: RunTools }>();
  const deps: RunnerDeps = {
    paths, db, routines,
    account: {} as RunnerDeps["account"],
    url: () => "http://localhost",
    runGemini: (_request, events, tools) => {
      launched.resolve({ events, tools });
      return { finished: finished.promise, async stop() { finished.resolve(""); } };
    },
  };
  const runner = new Runner(deps);
  t.after(async () => {
    await runner.shutdown();
    db.close();
  });
  const { id: routineId } = routines.create({
    name: "Pending waits", provider: "gemini", changes: "direct", notify: "always",
    permissions: permissions({ otherCommands: "ask" }),
  }, "Test pending waits.");
  const runId = runner.queue(routineId, "manual")!.id;
  const { events, tools } = await launched.promise;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const askApproval = () => events.approve({ tool: "PowerShell", input: { command: "Get-Date" } });
  const approval = () => db.pendingApprovals(runId)[0]!;
  const complete = async () => {
    tools.finish({ headline: "Done", summary: "Saved the report.", needsUser: false });
    finished.resolve("Last words");
    await setImmediate();
    return db.run(runId)!;
  };
  return { db, deps, runner, routineId, runId, tools, finished, askApproval, approval, complete };
}

test("a finished run expires its open approval and rejects a late yes", async (t) => {
  const f = await fixture(t);
  const decision = f.askApproval();
  const { id } = f.approval();
  assert.equal(f.db.run(f.runId)!.status, "waiting");
  const done = await f.complete();
  assert.equal(done.status, "succeeded");
  assert.equal(done.summary, "Saved the report.");
  assert.ok(done.endedAt);
  assert.equal(await f.runner.answer(id, true), false);
  assert.equal(f.db.inboxItem(id)!.answer, "expired");
  assert.equal((await decision).allowed, false);
  assert.deepEqual(f.db.run(f.runId), done);
});

test("the original approval deadline cannot revive a finished run or interrupt it at restart", async (t) => {
  const f = await fixture(t);
  const decision = f.askApproval();
  assert.ok(f.approval());
  const done = await f.complete();
  t.mock.timers.tick(60 * 60_000);
  assert.equal((await decision).allowed, false);
  const restarted = new Runner(f.deps);
  t.mock.method(restarted, "tidy", async () => {});
  restarted.start();
  assert.equal(done.status, "succeeded");
  assert.deepEqual(f.db.run(f.runId), done);
  assert.ok(!f.db.inbox().some((item) => item.runId === f.runId && item.kind === "problem"));
  restarted.hold();
  assert.equal(restarted.queue(f.routineId, "manual")?.status, "queued");
});

test("an open question stays answerable and queues a continuation", async (t) => {
  const f = await fixture(t);
  const answer = f.tools.ask!([{
    question: "Choose a color", multiple: false,
    options: [{ label: "Blue", description: null }, { label: "Green", description: null }],
  }]);
  const item = f.db.inbox().find((entry) => entry.kind === "question")!;
  const done = await f.complete();
  assert.equal(f.db.inboxItem(item.id)!.answer, "pending");
  f.runner.hold();
  assert.equal(f.runner.respond(item.id, [{ chosen: ["Blue"] }]), "carried on");
  assert.equal(await answer, "The run is ending.");
  const continuation = f.db.continuationOf(f.runId);
  assert.equal(continuation?.status, "queued");
  assert.match(continuation?.reply ?? "", /Answer: Blue/);
  assert.equal(f.db.run(f.runId)!.status, "succeeded");
  assert.equal(f.db.run(f.runId)!.endedAt, done.endedAt);
});

test("the user can still approve a tool while the agent is working", async (t) => {
  const f = await fixture(t);
  const decision = f.askApproval();
  const { id } = f.approval();
  assert.equal(await f.runner.answer(id, true), true);
  assert.equal((await decision).allowed, true);
  assert.equal(f.db.run(f.runId)!.status, "running");
  assert.equal((await f.complete()).status, "succeeded");
});

test("a retry remains queued when its previous attempt had an open approval", async (t) => {
  const f = await fixture(t);
  const decision = f.askApproval();
  const { id } = f.approval();
  f.finished.reject(new ClaudeTrouble("limit", "Test quota limit", Date.now() + 60_000));
  await setImmediate();
  t.mock.timers.tick(60 * 60_000);
  assert.equal((await decision).allowed, false);
  assert.equal(f.db.inboxItem(id)!.answer, "expired");
  assert.equal(f.db.run(f.runId)!.status, "queued");
});
