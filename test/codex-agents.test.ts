// Subagents and web search on Codex, with the real Codex CLI and a pretend model. What a subagent should do is
// between << and >> (see mock-api.ts).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { startApp, type TestApp } from "./app.ts";
import { allowing, ASK, EDIT, permissions, tempDir, until } from "./helpers.ts";
import { type MockOpenAi, startMockOpenAi } from "./mock-openai.ts";
import type { AgentEvents, AgentRequest } from "../src/claude.ts";
import { approvedHands, findCodex } from "../src/codex.ts";
import { AGENT_HAND } from "../src/hands.ts";
import { decide, describe as inWords, everySite, type PolicyContext, SUBAGENT_TOOLS } from "../src/policy.ts";
import { codexApproval, probeCodexSubagents } from "../src/probe.ts";
import { handleMcp, type RunTools } from "../src/tools.ts";

const exe = findCodex();
const skip = !exe && "Codex isn't on this PC";
const root = tempDir();
const work = path.join(root, "work");
fs.mkdirSync(work);
fs.writeFileSync(path.join(work, "a.txt"), "alpha contents");
const at = (file: string) => path.join(work, file);

const call = (name: string, input: object) => `[[tool:${name} ${JSON.stringify(input)}]]`;
const own = (name: string, input: object) => call(`mcp__nightshift__${name}`, input);
/** A call that a subagent makes. */
const sub = (name: string, input: object) => `<<tool:${name} ${JSON.stringify(input)}>>`;
const agent = (description: string, prompt: string, more: object = {}) => call("Agent", { description, prompt, subagent_type: "helper", ...more });
const steps = (run: any, kind: string) => run.events.filter((e: any) => e.kind === kind).map((e: any) => `${e.agent ?? "-"}: ${e.text}`);

describe("on the real Codex", { skip, concurrency: 2, timeout: 300_000 }, () => {
  let app: TestApp, openai: MockOpenAi;
  const create = async (name: string, instructions: string, more: object = {}) =>
    (await app.api("POST", "/routines", { name, instructions, folder: work, permissions: permissions(), notify: "always", provider: "codex", ...more })).id as string;
  const mine = (name: string) => openai.requests.filter((r) => r.userText.includes(`Routine: ${name}`));
  /** What a subagent's conversation was sent, by something that's only in its task. */
  const theirs = (mark: string) => openai.requests.filter((r) => !r.userText.includes("Routine: ") && r.userText.includes(mark));
  const pending = async (runId: string) => (await app.api("GET", "/state")).inbox.filter((i: any) => i.runId === runId && i.answer === "pending");

  before(async () => {
    openai = await startMockOpenAi();
    app = await startApp(path.join(root, "data"), undefined, { NIGHTSHIFT_TEST_CODEX: openai.url, NIGHTSHIFT_CODEX: exe! });
    await app.api("PUT", "/claude", { model: null, runsAtOnce: 5, dailyTokens: 0 });
    await app.api("PUT", "/providers", { provider: "codex", codexModel: "gpt-mock" });
    await until("Codex to be ready", async () => (await app.api("GET", "/state")).codex.account.signedIn);
  });
  after(async () => {
    app?.child.kill();
    await openai?.close();
  });

  describe("subagents", { concurrency: 3 }, () => {
    test("follow the routine's rules, and what they found gets back to the run", async () => {
      const rules = permissions({ ...EDIT, files: [{ path: ".env*", read: "refuse", change: "refuse" }], commands: allowing("Get-Date *") });
      fs.writeFileSync(at(".env"), "ENV-SECRET");
      const task = ["MARK-RULES", sub("Read", { file_path: at("a.txt") }), sub("Read", { file_path: at(".env") }), sub("Write", { file_path: at("made.txt"), content: "by a subagent" }), sub("PowerShell", { command: "Get-Date -Year 2001 -Format yyyy" }), sub("PowerShell", { command: "whoami" }), "<<say:FOUND-IT>>"].join(" ");
      const run = await app.run(await create("Boss", `${agent("Look around", task)} [[say:main answer]]`, { permissions: rules }));
      assert.deepEqual([run.status, run.summary, run.toolCalls, run.blocked], ["succeeded", "main answer", 6, 2], JSON.stringify(run));
      assert.equal(fs.readFileSync(at("made.txt"), "utf8"), "by a subagent");
      const got = theirs("MARK-RULES").at(-1)!.results;
      assert.match(got, /alpha contents[\s\S]*2001/);
      assert.ok(!got.includes("ENV-SECRET"));
      assert.match(mine("Boss").at(-1)!.results, /FOUND-IT/);
      assert.deepEqual(steps(run, "tool"), ["-: Agent", "Look around: Read", "Look around: Write", "Look around: PowerShell"]);
      assert.deepEqual(steps(run, "text"), ["Look around: FOUND-IT", "-: main answer"]);
      assert.ok(steps(run, "blocked").every((s: string) => s.startsWith("Look around: ")));
      const all = mine("Boss").length + theirs("MARK-RULES").length;
      assert.deepEqual([run.tokensIn, run.tokensOut], [all * 100, all * 10], "every request is counted");
      assert.match(JSON.stringify((await app.api("GET", `/runs/${run.id}/edits`)).files), /made\.txt/, "it can be undone");
    });

    test("only get the tools that are for them, and can't report, remember or start others", async () => {
      const task = ["MARK-TOOLS", sub("mcp__nightshift__finish_run", { headline: "fake", summary: "fake", needs_user: false }), sub("mcp__nightshift__add_memory", { note: "fake note" }), sub("Agent", { description: "deeper", prompt: "MARK-DEEPER", subagent_type: "helper" }), sub("mcp__nightshift__search_files", { text: "alpha" }), "<<say:ok>>"].join(" ");
      const run = await app.run(await create("Strict", `${agent("Tries a lot", task)} ${own("finish_run", { headline: "real", summary: "real", needs_user: false })}`, { connections: ["runs", "git", "ideas"], permissions: permissions({ ...EDIT, otherCommands: "ask", otherSites: "ask" }) }));
      assert.deepEqual([run.status, run.headline], ["succeeded", "real"], JSON.stringify(run));
      const offered = theirs("MARK-TOOLS")[0].tools.filter((t) => `${t.group}${t.name}`.includes("nightshift")).map((t) => t.name.replace(/^mcp__nightshift__/, ""));
      assert.deepEqual(offered.sort(), ["Edit", "PowerShell", "Read", "WebFetch", "Write", "list_files", "search_files"]);
      assert.equal(openai.requests.filter((r) => r.userText.includes("MARK-DEEPER") && !r.userText.includes("MARK-TOOLS")).length, 0);
      assert.doesNotMatch((await app.api("GET", `/routines/${run.routineId}`)).memory, /fake note/);
      assert.match(theirs("MARK-TOOLS").at(-1)!.results, /a\.txt:1: alpha/);
    });

    test("two work at once, wait for your answers, and each gets its own", async () => {
      const write = (mark: string, file: string) => `${mark} ${sub("Write", { file_path: at(file), content: mark })} <<say:${mark} done>>`;
      const id = await create("Asks", `[[together:2]] ${agent("Left", write("MARK-LEFT", "left.txt"))} ${agent("Right", write("MARK-RIGHT", "right.txt"))} [[say:ok]]`, { permissions: permissions(ASK) });
      const { id: runId } = await app.api("POST", `/routines/${id}/run`);
      const both = await until("two requests", async () => ((all) => (all.length === 2 ? all : null))(await pending(runId)));
      const item = (file: string) => both.find((i: any) => i.body.includes(file));
      assert.match(item("right.txt").body, /\(for its subagent "Right"\)\n\n/);
      await app.api("POST", `/inbox/${item("right.txt").id}/answer`, { allow: true });
      await until("the first to be written", () => fs.existsSync(at("right.txt")));
      assert.equal((await app.api("GET", `/runs/${runId}`)).status, "waiting", "the other one still waits");
      await app.api("POST", `/inbox/${item("left.txt").id}/answer`, { allow: false });
      const run = await app.ended(runId);
      assert.deepEqual([run.status, run.blocked, fs.existsSync(at("left.txt"))], ["succeeded", 1, false], JSON.stringify(run));
      assert.match(theirs("MARK-LEFT").at(-1)!.results, /The user didn't approve this/);
      assert.doesNotMatch(theirs("MARK-RIGHT").at(-1)!.results, /didn't approve/);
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
      const asked = theirs("MARK-LOOP").length;
      await new Promise((r) => setTimeout(r, 500));
      assert.equal(theirs("MARK-LOOP").length, asked, "nothing goes on afterwards");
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
      const group = (from: number, n: number) => Array.from({ length: n }, (_, i) => agent(`Number ${from + i}`, "MARK-MANY <<say:ok>>")).join(" ");
      const run = await app.run(await create("Many", `${group(1, 12)} [[say:ok]]`));
      assert.deepEqual([run.status, run.blocked, theirs("MARK-MANY").length], ["succeeded", 2, 10], JSON.stringify(run));
      const wait = Array.from({ length: 4 }, (_, i) => agent(`Slow ${i + 1}`, "MARK-SLOW <<delay:3000>> <<say:ok>>")).join(" ");
      const crowd = await app.run(await create("Crowd", `[[together:4]] ${wait} [[say:ok]]`));
      assert.deepEqual([crowd.status, theirs("MARK-SLOW").length], ["succeeded", 3], JSON.stringify(crowd));
      assert.match(mine("Crowd").at(-1)!.results, /3 subagents are at work already/);
    });

    test("one that fails doesn't end the run or become its answer", async () => {
      const run = await app.run(await create("Carries on", `${agent("Broken", "<<fail:400>>")} [[say:went on]]`));
      assert.deepEqual([run.status, run.summary, run.error], ["succeeded", "went on", null], JSON.stringify(run));
      assert.match(mine("Carries on").at(-1)!.results, /The subagent was cut off: /);
    });
  });

  describe("its own web search", { concurrency: 2 }, () => {
    const OPEN = { otherSites: "allow" as const };
    const search = (query: string) => call("WebSearch", { query });
    const offers = (name: string) => mine(name)[0].tools.some((t) => !`${t.group}${t.name}`.includes("nightshift") && /web/i.test(`${t.group}${t.name}`));

    test("is logged and counted, also when a subagent does it", async () => {
      const run = await app.run(await create("Searcher", `${search("night owls")} ${agent("Looks too", `${sub("WebSearch", { query: "barn owls" })} <<say:ok>>`)} [[say:found]]`, { cliTools: true, permissions: permissions(OPEN) }));
      assert.deepEqual([run.status, run.summary, run.toolCalls], ["succeeded", "found", 3], JSON.stringify(run));
      assert.deepEqual(steps(run, "tool"), ["-: WebSearch", "-: Agent", "Looks too: WebSearch"]);
      assert.match(run.events.find((e: any) => e.text === "WebSearch").detail, /night owls/);
      assert.ok(offers("Searcher"));
      assert.match(mine("Searcher")[0].userText, /your own web search/);
    });

    test("is only there if you turned it on and every website is allowed", async () => {
      for (const [name, more, noted] of [
        ["Off", { permissions: permissions(OPEN) }, false],
        ["Asks first", { cliTools: true, permissions: permissions({ otherSites: "ask" }) }, true],
        ["One site not", { cliTools: true, permissions: permissions({ ...OPEN, sites: [{ match: "example.com", answer: "refuse" }] }) }, true],
      ] as const) {
        const run = await app.run(await create(name, "[[say:ok]]", more));
        assert.deepEqual([run.status, offers(name), steps(run, "note").some((s: string) => s.includes("Codex's own web search stays off"))], ["succeeded", false, noted], `${name}: ${JSON.stringify(run)}`);
      }
    });

    test("stops the run if it searches although it's off, also in a subagent", async () => {
      for (const [name, text] of [["Sneaky", `${search("x")} [[say:no]]`], ["Sneaky part", `${agent("Part", `${sub("WebSearch", { query: "x" })} <<say:no>>`)} [[say:no]]`]]) {
        const run = await app.run(await create(name, text, { permissions: permissions(OPEN) }));
        assert.equal(run.status, "failed", JSON.stringify(run));
        assert.match(run.error, /used a tool of its own \(webSearch\)/);
      }
    });
  });
});

test("this version of Codex passes the check of its subagents", { skip, timeout: 120_000 }, async () => {
  await probeCodexSubagents(exe!);
  assert.notEqual(codexApproval(exe!).split("|")[0], "", "an approval is also about how it was checked");
});

test("a subagent that calls what's only for the run gets a no from Nightshift itself", async () => {
  // Codex doesn't pass on a call of a tool that it wasn't offered, so this asks Nightshift directly.
  const ctx: PolicyContext = { permissions: permissions(), folder: work, forbidden: [], locked: [], subagents: true };
  const done: string[] = [];
  const tools = { connected: [], search: async () => "found", addMemory: () => done.push("memory"), finish: () => done.push("finish"), update: () => (done.push("update"), "") } as unknown as RunTools;
  const events = {
    approve: async (c) => ((d) => ({ allowed: d.action === "allow", reason: d.reason }))(decide(c, ctx, true)),
    toolFinished() {},
  } as Partial<AgentEvents> as AgentEvents;
  const hands = approvedHands({ cwd: work, can: { change: false, command: false, site: false } } as AgentRequest, events, new AbortController().signal, { only: SUBAGENT_TOOLS });
  const ask = async (method: string, params: object): Promise<any> => ((await handleMcp({ jsonrpc: "2.0", id: 1, method, params }, tools, undefined, hands)) as any).result;
  assert.deepEqual((await ask("tools/list", {})).tools.map((t: any) => t.name), ["Read", "list_files", "search_files"]);
  for (const [name, args] of [["finish_run", { headline: "h", summary: "s" }], ["add_memory", { note: "n" }], ["install_update", { notes: "n" }], ["Agent", { description: "d", prompt: "p", subagent_type: "helper" }]] as const) {
    const { isError, content } = await ask("tools/call", { name, arguments: args });
    assert.ok(isError && /isn't for subagents/.test(content[0].text), `${name}: ${content[0].text}`);
  }
  assert.deepEqual(done, []);
  assert.equal((await ask("tools/call", { name: "list_files", arguments: {} })).content[0].text, "found");
  // Gemini shares these hands, and has no subagents.
  assert.ok(!approvedHands({ can: { change: true, command: true, site: true } } as AgentRequest, events, new AbortController().signal).tools.some((t) => t.name === AGENT_HAND.name));
});

test("every website counts as allowed only without exceptions, and only then is web search in the prompt", () => {
  assert.ok(everySite(permissions({ otherSites: "allow", sites: allowing("example.com") })));
  for (const odd of [{ otherSites: "ask" }, { otherSites: "refuse", sites: allowing("*") }, { otherSites: "allow", sites: [{ match: "example.com", answer: "ask" }] }] as const) assert.ok(!everySite(permissions(odd as any)), JSON.stringify(odd));
  assert.match(inWords({ permissions: permissions(), folder: work, ownSearch: "OpenAI" }), /own web search.*OpenAI/);
  assert.match(inWords({ permissions: permissions(), folder: work, ownSearch: "Google" }), /own web search.*Google/);
  assert.doesNotMatch(inWords({ permissions: permissions(), folder: work }), /own web search/);
});
