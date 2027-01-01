// What happens when the power goes out: the app is killed mid-run and started again on the same data.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { skip, startApp, type TestApp } from "./app.ts";
import { allowing, EDIT, permissions, tempDir, until } from "./helpers.ts";
import { startMockApi } from "./mock-api.ts";

const kill = (app: TestApp) =>
  new Promise<void>((resolve) => {
    if (app.child.exitCode !== null || app.child.signalCode !== null) return resolve();
    app.child.once("exit", () => resolve());
    app.child.kill("SIGKILL");
  });

test("a hard kill loses nothing: schedules, memory, replies and queued runs carry on", { skip, timeout: 300_000 }, async () => {
  const api = await startMockApi();
  const data = path.join(tempDir(), "data");
  let app = await startApp(data, api.url);
  try {
    await app.api("PUT", "/claude", { model: null, runsAtOnce: 1, dailyTokens: 0 });
    const make = async (name: string, instructions: string, more: object = {}) => (await app.api("POST", "/routines", { name, instructions, notify: "always", permissions: permissions({ commands: allowing("Start-Sleep *") }), ...more })).id;

    // Yearly schedules, so only the clock changes below can trigger them.
    const yearly = { schedule: "0 0 1 1 *" };
    const caughtUp = await make("Catches up", '[[tool:mcp__nightshift__add_memory {"note":"seen once"}]] [[say:one]]', yearly);
    const skipped = await make("Skips", "[[say:no]]", { ...yearly, ifMissed: "skip" });
    await app.run(caughtUp);
    await app.api("POST", `/routines/${caughtUp}/reply`, { text: "kept reply", about: "one" });
    await app.run(await make("Proposer", '[[tool:mcp__nightshift__create_routine {"name":"Proposed","instructions":"x","why":"y"}]] [[say:ok]]', { createRoutines: "ask" }));
    const project = tempDir();
    fs.writeFileSync(path.join(project, "a.txt"), "a");
    const sleeper = await make("Sleeper", '[[tool:Write {"file_path":"half.txt","content":"half"}]] [[tool:PowerShell {"command":"Start-Sleep 50"}]] [[say:late]]', { folder: project, changes: "ask", permissions: permissions({ ...EDIT, commands: allowing("Start-Sleep *") }) });
    const queued = await make("Queued", "[[say:my turn]]");
    const { id: sleeping } = await app.api("POST", `/routines/${sleeper}/run`);
    const { id: waiting } = await app.api("POST", `/routines/${queued}/run`);
    await until("the command to start", async () => (await app.api("GET", `/runs/${sleeping}`)).toolCalls > 1);
    assert.equal((await app.api("GET", `/runs/${waiting}`)).status, "queued");
    await kill(app);

    // Pretend the PC was off for more than a year.
    const db = new DatabaseSync(path.join(data, "nightshift.db"));
    assert.equal(db.prepare("UPDATE schedules SET checkedAt = checkedAt - ?").run(400 * 86_400_000).changes, 2);
    db.close();
    app = await startApp(data, api.url);

    const cut = await app.api("GET", `/runs/${sleeping}`);
    assert.equal(cut.status, "interrupted");
    assert.equal((await app.ended(waiting)).summary, "my turn");
    const late = await until("the missed run", async () => (await app.api("GET", `/routines/${caughtUp}`)).runs.find((r: any) => r.trigger === "missed" && r.endedAt));
    assert.equal(late.status, "succeeded");
    const prompt = api.requests.findLast((r) => r.userText.includes("Routine: Catches up"))!.userText;
    for (const part of ["seen once", "kept reply", "running late"]) assert.ok(prompt.includes(part), part);
    const detail = await app.api("GET", `/routines/${caughtUp}`);
    assert.equal(detail.runs.length, 2, "one catch-up run, however many were missed");
    assert.equal((await app.api("GET", `/routines/${skipped}`)).runs.length, 0);
    const { inbox } = await app.api("GET", "/state");
    assert.ok(inbox.some((i: any) => i.title === "Sleeper was cut off"));
    const left = await until("what it left", async () => (await app.api("GET", "/state")).inbox.find((i: any) => i.title === "Sleeper left changes to 1 file"));
    await app.api("POST", `/inbox/${left.id}/answer`, { allow: true });
    assert.equal(fs.readFileSync(path.join(project, "half.txt"), "utf8"), "half");
    // Unlike a run's permission request, a suggested routine can still be answered.
    const suggested = inbox.find((i: any) => i.kind === "proposal");
    assert.equal(suggested.answer, "pending");
    await app.api("POST", `/inbox/${suggested.id}/answer`, { allow: true });
    assert.equal((await app.api("GET", `/routines/${suggested.about}`)).approved, true);
  } finally {
    await kill(app);
    await api.close();
  }
});
