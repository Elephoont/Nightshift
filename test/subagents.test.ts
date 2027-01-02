// Subagents, with the real Claude CLI and a pretend model. What a subagent should do is between << and >> (see mock-api.ts).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { claude, skip, startApp, type TestApp } from "./app.ts";
import { allowing, ASK, EDIT, permissions, tempDir, tempPaths, until } from "./helpers.ts";
import { type MockApi, startMockApi } from "./mock-api.ts";
import { Db } from "../src/store/db.ts";
import { fullRunLog, runLog } from "../src/history.ts";
import { decide, type PolicyContext } from "../src/policy.ts";
import { claudeApproval, probe, probeSubagents } from "../src/probe.ts";
import { buildPrompt, buildSubagent } from "../src/prompt.ts";

const root = tempDir();
const work = path.join(root, "work");
fs.mkdirSync(work);
fs.writeFileSync(path.join(work, "a.txt"), "alpha contents");
const at = (file: string) => path.join(work, file);

let app: TestApp, api: MockApi;
const call = (name: string, input: object) => `[[tool:${name} ${JSON.stringify(input)}]]`;
const own = (name: string, input: object) => call(`mcp__nightshift__${name}`, input);
/** A call that a subagent makes. */
const sub = (name: string, input: object) => `<<tool:${name} ${JSON.stringify(input)}>>`;
const agent = (description: string, prompt: string, more: object = {}) => call("Agent", { description, prompt, subagent_type: "helper", ...more });
const create = async (name: string, instructions: string, more: object = {}) =>
  (await app.api("POST", "/routines", { name, instructions, folder: work, permissions: permissions(), notify: "always", ...more })).id as string;
const mine = (name: string) => api.requests.filter((r) => r.userText.includes(`Routine: ${name}`));
/** What a subagent's conversation was sent, by something that's only in its task. */
const theirs = (mark: string) => api.requests.filter((r) => !r.userText.includes("Routine: ") && r.userText.includes(mark));
const steps = (run: any, kind: string) => run.events.filter((e: any) => e.kind === kind).map((e: any) => `${e.agent ?? "-"}: ${e.text}`);
const pending = async (runId: string) => (await app.api("GET", "/state")).inbox.filter((i: any) => i.runId === runId && i.answer === "pending");

before(async () => {
  if (skip) return;
  api = await startMockApi();
  app = await startApp(path.join(root, "data"), api.url);
  await app.api("PUT", "/claude", { model: "big-model", runsAtOnce: 5, dailyTokens: 0 });
});
after(async () => {
  app?.child.kill();
  await api?.close();
});

describe("subagents of the Claude CLI", { skip, concurrency: 3, timeout: 300_000 }, () => {
  test("follow the routine's rules, and what they found gets back to the run", async () => {
    const rules = permissions({ ...EDIT, files: [{ path: ".env*", read: "refuse", change: "refuse" }], commands: allowing("Get-Date *") });
    fs.writeFileSync(at(".env"), "ENV-SECRET");
    const task = ["MARK-RULES", sub("Read", { file_path: at("a.txt") }), sub("Read", { file_path: at(".env") }), sub("Write", { file_path: at("made.txt"), content: "by a subagent" }), sub("PowerShell", { command: "Get-Date -Year 2001 -Format yyyy" }), sub("PowerShell", { command: "whoami" }), sub("WebFetch", { url: "https://example.org", prompt: "p" }), "<<say:FOUND-IT>>"].join(" ");
    const run = await app.run(await create("Boss", `${agent("Look around", task)} [[say:main answer]]`, { permissions: rules }));
    assert.deepEqual([run.status, run.summary, run.toolCalls, run.blocked], ["succeeded", "main answer", 6, 2], JSON.stringify(run));
    assert.equal(fs.readFileSync(at("made.txt"), "utf8"), "by a subagent");
    const got = theirs("MARK-RULES").map((r) => r.lastText).join("\n");
    assert.match(got, /alpha contents[\s\S]*2001/);
    assert.ok(!got.includes("ENV-SECRET"));
    assert.match(mine("Boss").at(-1)!.lastText, /FOUND-IT/);
    assert.deepEqual(steps(run, "tool"), ["-: Agent", "Look around: Read", "Look around: Write", "Look around: PowerShell"]);
    assert.deepEqual(steps(run, "text"), ["Look around: FOUND-IT", "-: main answer"]);
    assert.ok(steps(run, "blocked").every((s: string) => s.startsWith("Look around: ")));
    const all = mine("Boss").length + theirs("MARK-RULES").length;
    assert.deepEqual([run.tokensIn, run.tokensOut], [all * 100, all * 10], "every request is counted");
    assert.match(JSON.stringify((await app.api("GET", `/runs/${run.id}/edits`)).files), /made\.txt/, "it can be undone");
  });

  test("only get the tools that are for them, and can't start others", async () => {
    const task = ["MARK-TOOLS", sub("mcp__nightshift__finish_run", { headline: "fake", summary: "fake", needs_user: false }), sub("mcp__nightshift__add_memory", { note: "fake" }), sub("Agent", { description: "deeper", prompt: "MARK-DEEPER", subagent_type: "helper" }), sub("mcp__nightshift__search_files", { text: "alpha" }), "<<say:ok>>"].join(" ");
    const run = await app.run(await create("Strict", `${agent("Tries a lot", task)} ${own("finish_run", { headline: "real", summary: "real", needs_user: false })}`, { connections: ["runs", "git", "ideas"], permissions: permissions({ ...EDIT, otherCommands: "ask", otherSites: "ask" }) }));
    assert.deepEqual([run.status, run.headline], ["succeeded", "real"], JSON.stringify(run));
    assert.deepEqual(theirs("MARK-TOOLS")[0].tools.map((t) => t.name).sort(), ["Edit", "PowerShell", "Read", "WebFetch", "Write", "mcp__nightshift__list_files", "mcp__nightshift__search_files"]);
    assert.equal(theirs("MARK-DEEPER").filter((r) => !r.userText.includes("MARK-TOOLS")).length, 0);
    assert.ok(!steps(run, "memory").length);
    assert.match(theirs("MARK-TOOLS").at(-1)!.lastText, /a\.txt:1: alpha/);
  });

  test("other kinds and options are refused", async () => {
    const run = await app.run(await create("Options", [agent("One", "MARK-NO", { isolation: "worktree" }), agent("Two", "MARK-NO", { model: "haiku" }), agent("Three", "MARK-NO", { subagent_type: "Explore" }), "[[say:ok]]"].join(" "), { permissions: permissions(ASK) }));
    assert.deepEqual([run.status, run.blocked, theirs("MARK-NO").length], ["succeeded", 3, 0], JSON.stringify(run));
    assert.match(mine("Options").map((r) => r.lastText).join("\n"), /no other options[\s\S]*The only subagent_type here is helper/);
  });

  test("two wait for your answers at once, and each gets its own", async () => {
    const write = (mark: string, file: string) => `${mark} ${sub("Write", { file_path: at(file), content: mark })} <<say:${mark} done>>`;
    const id = await create("Asks", `[[together:2]] ${agent("Left", write("MARK-LEFT", "left.txt"))} ${agent("Right", write("MARK-RIGHT", "right.txt"))} [[say:ok]]`, { permissions: permissions(ASK) });
    const { id: runId } = await app.api("POST", `/routines/${id}/run`);
    const both = await until("two requests", async () => ((all) => (all.length === 2 ? all : null))(await pending(runId)));
    const item = (file: string) => both.find((i: any) => i.body.includes(file));
    assert.match(item("right.txt").body, /\(for its subagent "Right"\)\n\n/);
    // The one that asked last gets its answer first.
    const [first, last] = both[0].id > both[1].id ? both : [both[1], both[0]];
    const yes = first === item("right.txt") ? "right" : "left";
    const no = yes === "right" ? "left" : "right";
    await app.api("POST", `/inbox/${first.id}/answer`, { allow: true });
    await until("the first to be written", () => fs.existsSync(at(`${yes}.txt`)));
    assert.equal((await app.api("GET", `/runs/${runId}`)).status, "waiting", "the other one still waits");
    await app.api("POST", `/inbox/${last.id}/answer`, { allow: false });
    const run = await app.ended(runId);
    assert.deepEqual([run.status, run.blocked, fs.existsSync(at(`${no}.txt`))], ["succeeded", 1, false], JSON.stringify(run));
    assert.match(theirs(`MARK-${no.toUpperCase()}`).at(-1)!.lastText, /The user didn't approve this/);
    assert.doesNotMatch(theirs(`MARK-${yes.toUpperCase()}`).at(-1)!.lastText, /didn't approve/);
  });

  test("count in a conversation that's carried on, and not double", async () => {
    const first = await app.run(await create("Again", `${agent("Before", "<<say:one>>")} [[say:first]]`));
    assert.equal(first.tokensIn, 300, JSON.stringify(first));
    const next = await app.ended((await app.api("POST", `/runs/${first.id}/reply`, { text: `${agent("After", `MARK-AFTER ${sub("Read", { file_path: at("a.txt") })} <<say:two>>`)} [[say:second]]` })).id);
    assert.deepEqual([next.status, next.summary, next.tokensIn, next.tokensOut, next.toolCalls], ["succeeded", "second", 400, 40, 2], JSON.stringify(next));
  });

  test("a limit ends them too", async () => {
    const loop = `MARK-LOOP <<loop:Read {"file_path":${JSON.stringify(at("a.txt"))},"limit":#}>>`;
    const calls = await app.run(await create("Calls", agent("Endless", loop), { limits: { toolCalls: 4 } }));
    assert.deepEqual([calls.status, calls.toolCalls], ["limit", 4], JSON.stringify(calls));
    const tokens = await app.run(await create("Tokens", agent("Endless", loop), { limits: { tokens: 1_000 } }));
    assert.equal(tokens.status, "limit", JSON.stringify(tokens));
    assert.ok(tokens.tokensIn + tokens.tokensOut < 2_000);
    const asked = theirs("MARK-LOOP").length;
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(theirs("MARK-LOOP").length, asked, "nothing goes on afterwards");
  });

  test("both the subagent and the run hear that a limit is near", async () => {
    const reads = Array.from({ length: 17 }, (_, i) => sub("Read", { file_path: at("a.txt"), limit: i + 1 })).join(" ");
    const run = await app.run(await create("Nearly", `${agent("Busy", `MARK-BUSY ${reads} <<say:as far as I got>>`)} ${call("Read", { file_path: at("a.txt") })} [[say:ok]]`, { limits: { toolCalls: 20 } }));
    assert.equal(run.status, "succeeded", JSON.stringify(run));
    assert.deepEqual(steps(run, "note").filter((s: string) => s.includes("wrap up")).map((s: string) => s.split(":")[0]), ["Busy", "-"]);
    assert.ok(theirs("MARK-BUSY").some((r) => r.lastText.includes("the run you work for is nearly at a limit")));
    assert.match(mine("Nearly").at(-1)!.lastText, /call finish_run/);
  });

  test("stopping the run ends a subagent's command", async () => {
    // The command goes on as soon as it's told to, which only happens once the run is over. So it doesn't matter how long stopping takes.
    const [started, go, file] = ["started.txt", "go.txt", "late.txt"].map(at);
    const id = await create("Halted", agent("Sleeper", `MARK-SLEEP ${sub("PowerShell", { command: `Set-Content -LiteralPath '${started}' x; while (-not (Test-Path -LiteralPath '${go}')) { Start-Sleep -Milliseconds 100 }; Set-Content -LiteralPath '${file}' x` })} <<say:late>>`), { permissions: permissions({ otherCommands: "allow" }) });
    const { id: runId } = await app.api("POST", `/routines/${id}/run`);
    await until("the command to start", () => fs.existsSync(started));
    await app.api("POST", `/runs/${runId}/stop`);
    assert.equal((await app.ended(runId)).status, "stopped");
    fs.writeFileSync(go, "");
    await new Promise((r) => setTimeout(r, 3_000));
    assert.ok(!fs.existsSync(file));
    assert.equal(theirs("MARK-SLEEP").length, 1);
  });

  test("a run starts at most ten, and three work at once", async () => {
    const many = Array.from({ length: 12 }, (_, i) => agent(`Number ${i + 1}`, "MARK-MANY <<say:ok>>")).join(" ");
    const run = await app.run(await create("Many", `${many} [[say:ok]]`));
    assert.deepEqual([run.status, run.blocked, theirs("MARK-MANY").length], ["succeeded", 2, 10], JSON.stringify(run));
    const wait = Array.from({ length: 4 }, (_, i) => agent(`Slow ${i + 1}`, "MARK-SLOW <<delay:1500>> <<say:ok>>")).join(" ");
    const crowd = await app.run(await create("Crowd", `[[together:4]] ${wait} [[say:ok]]`));
    assert.deepEqual([crowd.status, theirs("MARK-SLOW").length], ["succeeded", 3], JSON.stringify(crowd));
  });

  test("a subagent that fails doesn't end the run or become its answer", async () => {
    const run = await app.run(await create("Carries on", `${agent("Broken", "<<fail:400>>")} [[say:went on]]`));
    assert.deepEqual([run.status, run.summary, run.error], ["succeeded", "went on", null], JSON.stringify(run));
  });

  test("what they change in a copy waits for your decision like the rest", async () => {
    const folder = path.join(root, "project");
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, "b.txt"), "old");
    const run = await app.run(await create("Copied", `${agent("Writer", `${sub("Write", { file_path: "c.txt", content: "new" })} <<say:ok>>`)} [[say:ok]]`, { folder, changes: "ask", permissions: permissions(EDIT) }));
    assert.deepEqual([run.status, run.changes, fs.existsSync(path.join(folder, "c.txt"))], ["succeeded", "pending", false], JSON.stringify(run));
  });
});

test("this version of the CLI passes both checks", { skip, timeout: 130_000 }, async () => {
  await Promise.all([probe(claude!.exe), probeSubagents(claude!.exe)]);
  assert.notEqual(claudeApproval(claude!.exe).split("|")[0], "", "an approval is also about how it was checked");
});

const ctx = (more: Partial<PolicyContext> = {}): PolicyContext => ({ permissions: permissions({ elsewhere: { read: "allow", change: "allow" }, otherCommands: "allow" }), folder: work, forbidden: [], locked: [], ...more });

test("a subagent can only be started where that's allowed, and in the one way that's known", () => {
  const input = { description: "d", prompt: "p", subagent_type: "helper" };
  const is = (action: string, given: unknown, c = ctx({ subagents: true }), by = false) => assert.equal(decide({ tool: "Agent", input: given }, c, by).action, action, JSON.stringify(given));
  is("allow", input);
  is("refuse", input, ctx());
  is("refuse", input, ctx({ subagents: true }), true);
  for (const odd of [null, {}, [], { ...input, subagent_type: "Explore" }, { description: "d", prompt: "p" }, { ...input, run_in_background: true }, { ...input, isolation: "remote" }, { ...input, model: "haiku" }, { ...input, prompt: 5 }]) is("refuse", odd);
  for (const tool of ["finish_run", "add_memory", "replace_memory", "ask_user", "message_user", "start_routine", "install_update", "create_routine", "run_routine", "git_log", "approve"]) {
    assert.equal(decide({ tool: `nightshift__${tool}`, input: {} }, ctx({ subagents: true }), true).action, "refuse", tool);
  }
  for (const tool of ["list_files", "search_files"]) assert.equal(decide({ tool: `nightshift__${tool}`, input: {} }, ctx({ subagents: true }), true).action, "allow");
  assert.equal(decide({ tool: "Read", input: { file_path: at("a.txt") } }, ctx({ subagents: true }), true).action, "allow");
});

test("only a run that has them is told about subagents", () => {
  const routine: any = { name: "R", instructions: "Do it", limits: { minutes: 30, toolCalls: 100, tokens: 0, approvalMinutes: 60 }, connections: [], createRoutines: "refuse", updates: "refuse", changes: "direct" };
  const prompt = (policy: PolicyContext) => buildPrompt({ routine, policy, aboutMe: "", memory: "", previous: [], replies: [], trigger: "manual", cause: null, now: new Date() });
  assert.match(prompt(ctx({ subagents: true })), /`helper` as `subagent_type`[\s\S]*up to 3 at once and 10 in a run/);
  assert.doesNotMatch(prompt(ctx()), /subagent/i);
  const told = buildSubagent(ctx({ original: "C:\\original" }));
  assert.ok(told.includes(work) && told.includes("C:\\original"));
  assert.doesNotMatch(told, /finish_run|add_memory|ask_user/);
  assert.doesNotMatch(told, /`Grep`|`Glob`|`WebSearch`/);
  const native = buildSubagent(ctx({ cliTools: true, permissions: permissions({ otherSites: "allow" }) }));
  assert.match(native, /`Grep`, `Glob` and `WebSearch`/);
  assert.match(buildSubagent(ctx({ cliTools: true, permissions: permissions() })), /WebSearch.*refuse every site/);
});

test("the log says who did what, and the overview for other routines leaves out the names", () => {
  const db = new Db(path.join(tempPaths().data, "..", "subagents.db"));
  try {
    const run = db.addRun({ routineId: "r", routineName: "R", trigger: "manual", model: "m" });
    db.addEvent(run.id, "tool", "Read", "{}", "Secret plans");
    db.addEvent(run.id, "tool", "Write", "{}");
    assert.deepEqual(db.events(run.id).map((e) => e.agent), ["Secret plans", null]);
    assert.match(fullRunLog(db, run.id, 1), /tool by the subagent "Secret plans": Read/);
    assert.match(runLog(db, run.id), /tool by a subagent: Read\n.* tool: Write/);
    assert.doesNotMatch(runLog(db, run.id), /Secret plans/);
  } finally {
    db.close();
  }
});
