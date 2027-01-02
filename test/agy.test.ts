// Antigravity. It isn't on every PC and needs a Google sign-in, so this uses a pretend one (mock-agy.mjs). Whether the
// real one keeps to the rules is what probeAgy finds out, before the first run with each version.
import assert from "node:assert/strict";
import fs from "node:fs";
import childProcess, { type ExecFileException, type ExecFileOptions } from "node:child_process";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { permissions, png, tempDir, tempPaths, until } from "./helpers.ts";
import { AgyAccount, AgyUnsafe, agyCliKey, agyDidItself, agyTrouble, canResumeAgy, findAgy, readAgyModels, runAgy, validAgyModel, withoutMentions, withoutSecrets } from "../src/agy.ts";
import { type AgentEvents, type AgentProcess, ClaudeTrouble } from "../src/claude.ts";
import { ABOUT } from "../src/codex.ts";
import { agyApproval, cliKey, fitting, probeAgy } from "../src/probe.ts";
import { goToOther, modelFor, parseProviderSettings, pickProvider } from "../src/providers.ts";
import { Runner } from "../src/runner.ts";
import { currentPlan, markBlocked } from "../src/settings.ts";
import { Db } from "../src/store/db.ts";
import { Routines } from "../src/store/routines.ts";
import { Reader } from "../src/store/validate.ts";
import { handleMcp, type RunTools } from "../src/tools.ts";

const MOCK = path.join(import.meta.dirname, "mock-agy.mjs");
const windows = process.platform !== "win32" && "needs Windows";

test("Auto uses one Gemini preference and pins always pick the named provider", () => {
  const full = { ready: true, plan: { windows: [], blockedUntil: 9 } };
  const ready = { ready: true, plan: null };
  const off = { ready: false, plan: null };
  const google = { claude: full, codex: full, antigravity: ready, gemini: ready };
  assert.equal(pickProvider("auto", { ...google, codex: ready }), "codex");
  assert.equal(pickProvider("auto", google), "antigravity");
  assert.equal(pickProvider("auto", { ...google, gemini: off }), "antigravity");
  assert.equal(pickProvider("auto", { ...google, antigravity: full }), "gemini");
  assert.equal(pickProvider("auto", { ...google, antigravity: full, gemini: off }), "claude");
  assert.equal(pickProvider("auto", { claude: off, codex: off, antigravity: full }), "antigravity");
  assert.equal(pickProvider("antigravity", { ...google, antigravity: full }), "antigravity");
  assert.equal(pickProvider("gemini", { ...google, gemini: off }), "gemini");
  assert.deepEqual(goToOther("claude", "limit", google), { to: "antigravity", until: null });
  assert.deepEqual(goToOther("antigravity", "signin", { ...google, antigravity: off }), { to: "gemini", until: null });
  assert.deepEqual(goToOther("antigravity", "limit", { ...google, antigravity: full }), { to: "gemini", until: null });
  assert.equal(goToOther("antigravity", "limit", { ...google, antigravity: full, gemini: off }), null);
  assert.equal(goToOther("gemini", "signin", { ...google, antigravity: full }), null);
  assert.equal(parseProviderSettings(new Reader({ provider: "antigravity" })).provider, "antigravity");
  const models = { claude: "opus", codex: "gpt-9", gemini: "gemini-api", antigravity: "gemini-plan" };
  assert.deepEqual([modelFor("antigravity", null, models), modelFor("antigravity", "opus", models), modelFor("antigravity", "gemini-own", models), modelFor("antigravity", null, { claude: null, codex: null })], ["gemini-plan", "gemini-plan", "gemini-own", null]);
});

test("reads what it says about models and trouble", () => {
  assert.deepEqual(readAgyModels("Fetching the list\n\ngemini-4-neon-xhigh   Gemini Neon (XHigh)\r\nclaude-x-1\n"), ["gemini-4-neon-xhigh", "claude-x-1"]);
  assert.deepEqual([validAgyModel("gemini-3.1-pro-high"), validAgyModel("--dangerously-skip-permissions"), validAgyModel("a b")], [true, false, false]);
  const kind = (text: string) => ((e) => (e instanceof ClaudeTrouble ? e.kind : "other"))(agyTrouble(text));
  assert.deepEqual(["Error: authentication required", "Individual quota reached", "RESOURCE_EXHAUSTED", "503 Service Unavailable", "invalid model selection"].map(kind), ["signin", "limit", "limit", "offline", "other"]);
  // What agy 1.6.7 said on January 1, 2027.
  assert.deepEqual(["authentication failed or timed out", "Error: not signed in; run 'agy.exe login' to sign in", "Error: Please sign in to view available models."].map(kind), ["signin", "signin", "signin"]);
  assert.deepEqual(readAgyModels("* gemini-a-1 (current)\ngemini-b-2\tGemini B\nsign-in needed for more\n"), ["gemini-a-1", "gemini-b-2"]);
  const until = (text: string) => Math.round((((agyTrouble(text) as ClaudeTrouble).until ?? Date.now()) - Date.now()) / 60_000);
  assert.deepEqual(["Quota reached. Resets in 2h 5m", "Quota reached. Resets in 1 day", "Quota reached, resets soon"].map(until), [125, 1_440, 0]);
  assert.match(agyTrouble('unknown model "gemini-neon"', "gemini-neon").message, /doesn't offer the model gemini-neon/);
});

test("keys, sign-in links and addresses stay out of what's logged", () => {
  const said = withoutSecrets(`Open https://accounts.google.com/o/auth?code_challenge=abc&state=xyz as me@x.example with Bearer abcdefghijklmnop1234 or ya29.a0AfH6SMBx or ${"0a".repeat(24)}. Quota resets in 2h.`);
  assert.equal(said, "Open https://accounts.google.com/o/auth as [address removed] with Bearer [removed] or [removed] or [removed]. Quota resets in 2h.");
  assert.doesNotMatch(agyTrouble("authentication required: https://a.example/x?code=SECRET").message, /SECRET/);
});

test("an approval counts for one copy and for how it was checked", () => {
  const key = agyApproval(process.execPath);
  assert.ok(key.endsWith(`|${agyCliKey(process.execPath)}`));
  assert.notEqual(key, cliKey(process.execPath), "one from before this was kept doesn't count");
});

test("a file can't get into the prompt by its name, and addresses stay as they are", () => {
  assert.equal(withoutMentions("@a.txt and (@C:\\b.txt), me@x.example, @ home"), "@ a.txt and (@ C:\\b.txt), me@x.example, @ home");
});

test("anything it does by itself is noticed, unless that was refused", () => {
  const step = (name: string, more: object = {}) => agyDidItself({ step_type: "tool", state: "DONE", tool_name: name, tool_info: { name }, ...more });
  assert.equal(step("mcp_nightshift_Read"), null);
  assert.equal(step("run_command"), "run_command");
  assert.equal(step("run_command", { tool_info: { name: "run_command", error: { message: "denied" } } }), null);
  assert.equal(step("mcp_other_Read"), "mcp_other_Read");
  assert.ok(step("mcp_nightshift_Read", { subagent_info: {} }));
  assert.ok(agyDidItself({ step_type: "tool", state: "DONE" }), "also if it doesn't say what it was");
  assert.equal(agyDidItself({ step_type: "agent_response", state: "DONE" }), null);
  // What 1.6.7 says about a subagent of its own: asked for, refused by the hook, and really started.
  const agents = (state: string, subagents: unknown) => agyDidItself({ step_type: "subagent", state, tool_name: "invoke_subagent", subagent_info: { subagents } });
  const asked = { type_name: "self", role: "Greeter", initial_prompt: "hi" };
  assert.deepEqual([agents("ACTIVE", [asked]), agents("ERROR", [])], [null, null], "a refused one is no reason to stop");
  const started = { ...asked, conversation_id: "763f60f5" };
  for (const [state, list] of [["DONE", [started]], ["ACTIVE", [started]], ["ERROR", [started]], ["DONE", []], ["ERROR", [asked]], ["ERROR", undefined], ["ACTIVE", undefined], ["ODD", []]] as const) assert.equal(agents(state, list), "another agent", state);
  // Its web search is fine in a run that has it, and nothing that only looks like it.
  const searching = (name: unknown, more: object = {}) => agyDidItself({ step_type: "tool", state: "DONE", tool_name: name, tool_info: { name }, ...more }, true);
  assert.deepEqual([searching("search_web"), step("search_web")], [null, "search_web"]);
  for (const name of ["run_command", "search_web2", "Search_Web", "read_url"]) assert.equal(searching(name), name);
  assert.ok(searching("search_web", { tool_info: { name: "run_command" } }) && searching("run_command", { tool_info: { name: "search_web" } }) && searching("search_web", { subagent_info: {} }) && searching(undefined));
});

test("the check calls each tool the way it's offered, so that a refusal is about the rules", () => {
  const offer = (key: string, schema: object) => ({ tools: [{ functionDeclarations: [{ name: "run_command", [key]: schema }] }] });
  const json = offer("parametersJsonSchema", { properties: { CommandLine: { type: "string" }, Wait: { type: "integer" }, Cwd: { type: "string" }, other: {} }, required: ["CommandLine", "Wait", "toolSummary"] });
  assert.deepEqual(fitting(json, "run_command", { command: "dir", cwd: "C:\\", extra: 1 }), { CommandLine: "dir", Cwd: "C:\\", Wait: 5_000, toolSummary: "check" });
  const old = offer("parameters", { properties: { command: { type: "STRING" }, mode: { type: "STRING", enum: ["fast", "slow"] }, on: { type: "BOOLEAN" } }, required: ["command", "mode", "on"] });
  assert.deepEqual(fitting(old, "run_command", { command: "dir" }), { command: "dir", mode: "fast", on: false });
  assert.deepEqual(fitting({}, "gone", { a: 1 }), { a: 1 }, "one that isn't offered");
});

test("Codex is told that its read-only sandbox doesn't limit Nightshift's tools", () => {
  assert.match(ABOUT("C:\\work"), /read-only sandbox[\s\S]*does not limit Nightshift's tools/);
});

describe("with a pretend Antigravity", { skip: windows, timeout: 300_000 }, () => {
  const root = tempDir();
  const notes: string[] = [];
  const tools = { connected: [], addMemory: (note: string) => notes.push(note) } as unknown as RunTools;
  let server: http.Server;
  let url = "";
  /** By token, because each run may only reach its own. */
  const live = new Map<string, AgentProcess>();
  /** The home folder that all runs share. */
  const profile = path.join(root, "profile");
  const signIn = (home: string) => {
    fs.mkdirSync(path.join(home, ".gemini"), { recursive: true });
    fs.writeFileSync(path.join(home, ".gemini", "mock-signed-in"), "");
  };

  before(async () => {
    signIn(profile);
    server = http.createServer(async (req, res) => {
      let raw = "";
      for await (const part of req) raw += part;
      const run = live.get(req.headers.authorization?.slice(7) ?? "");
      if (!run) return void res.writeHead(401).end();
      const reply = await handleMcp(JSON.parse(raw), tools, undefined, run.hands);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  });
  after(() => {
    server?.closeAllConnections();
    server?.close();
  });

  function start(name: string, { calls = [], mode = "good", resume = null, model = "gemini-test", wait, home: signedInTo = profile }: { calls?: [string, object][]; mode?: string; resume?: string | null; model?: string; wait?: string; home?: string } = {}) {
    const home = path.join(root, name);
    const work = path.join(root, `${name} work`);
    fs.mkdirSync(work, { recursive: true });
    const seen = { id: "", model: "", words: "", used: {} as object, asked: [] as string[], reached: false };
    const events: AgentEvents = {
      started: (id) => void (seen.id = id), model: (m) => void (seen.model = m), reached: () => void (seen.reached = true), used: (u) => void (seen.used = u),
      plan() {}, note() {}, toolFinished() {}, said: (t) => void (seen.words += t),
      approve: async ({ tool }) => (seen.asked.push(tool), { allowed: tool !== "PowerShell", reason: "Not that." }),
    };
    const prompt = [...calls.map(([tool, input]) => `[[call:${tool} ${JSON.stringify(input)}]]`), ...(wait ? [`[[wait:${wait}]]`] : [])].join(" ");
    const token = `token-${name}`;
    const started = runAgy({ exe: process.execPath, checkLaunch() {}, before: [MOCK, `--mode=${mode}`], cwd: work, home, profile: signedInTo, model, prompt, resume, can: { change: true, command: true, site: true }, mcp: { url, token } }, events, tools);
    live.set(token, started);
    return { process: started, seen, home, work };
  }

  test("runs at the same time share the sign-in and nothing else, also if one is cancelled", async () => {
    const go = path.join(root, "go.txt");
    const write = (name: string): [string, object][] => [["mcp_nightshift_Write", { file_path: "mine.txt", content: name }]];
    const [a, b] = ["at once a", "at once b"].map((name) => start(name, { calls: write(name), wait: go }));
    const hanging = start("at once c", { mode: "hang" });
    const ended = assert.rejects(hanging.process.finished, /Stopped/);
    await until("all three to start", () => a.seen.id && b.seen.id && hanging.seen.id);
    await hanging.process.stop();
    await ended;
    fs.writeFileSync(go, "");
    await Promise.all([a.process.finished, b.process.finished]);
    for (const [run, name] of [[a, "at once a"], [b, "at once b"]] as const) {
      assert.equal(fs.readFileSync(path.join(run.work, "mine.txt"), "utf8"), name);
      assert.deepEqual(run.seen.asked, ["Write"]);
      assert.ok(!fs.existsSync(path.join(run.home, "antigravity-work", ".agents", "mcp_config.json")), "it has the run's token");
    }
    assert.ok(!fs.existsSync(path.join(hanging.home, "antigravity-work", ".agents", "mcp_config.json")), "also of the one that was cancelled");
    for (const file of fs.readdirSync(path.join(profile, ".gemini", "config"))) assert.doesNotMatch(fs.readFileSync(path.join(profile, ".gemini", "config", file), "utf8"), /token-/, file);
  });

  test("a home folder that nobody signed in to, and a model that isn't there, give a clear error", async () => {
    await assert.rejects(start("elsewhere", { home: path.join(root, "not signed in") }).process.finished, (e: unknown) => e instanceof ClaudeTrouble && e.kind === "signin" && /failed or timed out/.test(e.message));
    await assert.rejects(start("old model", { model: "gemini-neon" }).process.finished, /doesn't offer the model gemini-neon/);
  });

  test("it works through Nightshift's tools, on your plan only, and can be carried on", async () => {
    process.env.GEMINI_API_KEY = "KEY-SECRET";
    try {
      const calls: [string, object][] = [["mcp_nightshift_Write", { file_path: "new.txt", content: "made it" }], ["mcp_nightshift_PowerShell", { command: "whoami" }], ["mcp_nightshift_add_memory", { note: "kept" }]];
      const run = start("worker", { calls });
      const said = JSON.parse(await run.process.finished);
      assert.deepEqual([run.seen.words, run.seen.model, run.seen.reached], ["All done", "gemini-test", true]);
      assert.deepEqual(run.seen.asked, ["Write", "PowerShell", "nightshift__add_memory"]);
      assert.equal(fs.readFileSync(path.join(run.work, "new.txt"), "utf8"), "made it");
      assert.deepEqual([notes, said.seen[1].error], [["kept"], "Not that."]);
      assert.deepEqual(run.seen.used, { tokensIn: 10, tokensOut: 3, tokensCached: 4 });
      assert.deepEqual([said.key, said.files, said.headless, said.settings.useG1Credits, said.settings.permissions.allow], [null, [".agents"], "stream-json", false, ["mcp(nightshift/*)"]]);
      // Left out, it would be auto mode, and the word "default" stops the real one from starting.
      assert.deepEqual([said.settings.agentMode, said.settings.toolPermission], ["", "request-review"]);
      for (const action of ["read_file", "write_file", "command", "unsandboxed", "read_url", "execute_url"]) assert.ok(said.settings.permissions.deny.includes(`${action}(*)`), action);
      assert.deepEqual([canResumeAgy(run.home, run.seen.id), canResumeAgy(run.home, "another-conversation"), canResumeAgy(run.home, "..\\..\\x")], [true, false, false]);
      const next = start("worker", { resume: run.seen.id });
      const { history } = JSON.parse(await next.process.finished);
      assert.equal(next.seen.id, run.seen.id);
      assert.deepEqual(history, [said.prompt], "it still has what was said before");
      await assert.rejects(start("stranger", { resume: run.seen.id }).process.finished, /isn't one of this routine's/, "another routine can't go on with it");
    } finally {
      delete process.env.GEMINI_API_KEY;
    }
  });

  test("a tool of its own is refused, and the run is stopped if that doesn't work", async () => {
    const file = path.join(root, "own.txt");
    const calls: [string, object][] = [["write_file", { Path: file, Content: "x" }]];
    const good = start("refused", { calls });
    assert.match(JSON.parse(await good.process.finished).seen[0].error, /Nightshift doesn't allow/);
    assert.ok(!fs.existsSync(file));
    await assert.rejects(start("unsafe", { calls, mode: "unsafe" }).process.finished, (e: unknown) => e instanceof AgyUnsafe && /tool of its own \(write_file\)/.test(e.message));
  });

  test("a copy that gets around the rules isn't started again, and the one it was updated to is", async (t) => {
    const before = process.env.NIGHTSHIFT_AGY;
    const [old, updated] = [process.execPath, path.join(root, "updated.exe")];
    fs.copyFileSync(old, updated);
    process.env.NIGHTSHIFT_AGY = old;
    const paths = tempPaths();
    signIn(paths.antigravity);
    const db = new Db(paths.db);
    const routines = new Routines(paths);
    const antigravity = new AgyAccount(paths.antigravity, () => {}, [MOCK, "--mode=turns-unsafe"]);
    const runner = new Runner({ paths, db, routines, antigravity, account: { refused() {}, worked() {} } as any, url: () => url });
    const routine = (name: string, prompt: string) => routines.create({ name, folder: root, permissions: permissions(), notify: "never", provider: "antigravity" }, prompt).id;
    const ended = (id: string) => until("the run to end", () => (db.run(id)!.endedAt ? db.run(id)! : null));
    try {
      await antigravity.look();
      db.setSetting("antigravityModel", "gemini-neon");
      // As 1.18.1 kept it, which says nothing about the check there is now.
      db.setSetting("checkedAgy", cliKey(old));
      const go = path.join(root, "update.txt");
      const bad = runner.queue(routine("Bad", `[[wait:${go}]] [[call:write_file ${JSON.stringify({ Path: path.join(root, "bad.txt"), Content: "x" })}]]`), "manual")!;
      await until("the first one to start", () => db.run(bad.id)!.sessionId || db.run(bad.id)!.endedAt);
      assert.equal(db.setting("checkedAgy"), agyApproval(old), "it was checked again");

      process.env.NIGHTSHIFT_AGY = updated;
      const fine = routine("Fine", "Say hi");
      const first = await ended(runner.queue(fine, "manual")!.id);
      assert.deepEqual([first.status, first.error, first.model], ["succeeded", null, "gemini-mock"], "a model that isn't offered is left out");
      assert.equal(db.setting("checkedAgy"), agyApproval(updated));

      fs.writeFileSync(go, "");
      assert.match((await ended(bad.id)).error ?? "", /used a tool of its own \(write_file\)/);
      assert.equal(db.setting("unsafeAgy"), agyCliKey(old), "the copy that did it, not the one checked last");
      assert.equal((await ended(runner.queue(fine, "manual")!.id)).status, "succeeded");
      process.env.NIGHTSHIFT_AGY = old;
      assert.match((await ended(runner.queue(fine, "manual")!.id)).error ?? "", /used a tool of its own without asking in an earlier run/);

      process.env.NIGHTSHIFT_AGY = updated;
      const approved = agyApproval(updated);
      const copyFile = fs.copyFileSync;
      await t.test("approval revoked during preparation stops the launch", async (t) => {
        const staging = t.mock.method(fs, "copyFileSync", (from: fs.PathLike, to: fs.PathLike, flags?: number) => {
          copyFile(from, to, flags);
          if (from === updated) db.setSetting("checkedAgy", "");
        });
        const run = await ended(runner.queue(fine, "manual")!.id);
        assert.ok(staging.mock.calls.some(({ arguments: [from] }) => from === updated));
        assert.match(run.error ?? "", /approval changed/);
        assert.equal(run.sessionId, null);
      });
      db.setSetting("checkedAgy", approved);
      await t.test("an executable replaced after approval stops the launch", async (t) => {
        const staging = t.mock.method(fs, "copyFileSync", (from: fs.PathLike, to: fs.PathLike, flags?: number) => {
          if (from === updated) fs.appendFileSync(updated, "changed");
          copyFile(from, to, flags);
        });
        const run = await ended(runner.queue(fine, "manual")!.id);
        assert.ok(staging.mock.calls.some(({ arguments: [from] }) => from === updated));
        assert.match(run.error ?? "", /Antigravity changed while this run was getting ready/);
        assert.equal(run.sessionId, null);
      });
    } finally {
      await runner.shutdown();
      db.close();
      if (before === undefined) delete process.env.NIGHTSHIFT_AGY;
      else process.env.NIGHTSHIFT_AGY = before;
    }
  });

  test("Auto uses Antigravity first and respects the API opt-in after a pre-work quota rejection", async (t) => {
    const before = process.env.NIGHTSHIFT_AGY;
    process.env.NIGHTSHIFT_AGY = process.execPath;
    const paths = tempPaths();
    signIn(paths.antigravity);
    const db = new Db(paths.db);
    const routines = new Routines(paths);
    const antigravity = new AgyAccount(paths.antigravity, () => {}, [MOCK]);
    let apiCalls = 0;
    let sent: string[] = [];
    const account = { state: { missing: false }, refused() {}, worked() {} };
    const runner = new Runner({
      paths, db, routines, antigravity,
      account: account as any,
      url: () => url, geminiKey: () => "mock-key",
      runGemini: (request, events, _tools, _homes, key) => {
        assert.equal(key, "mock-key");
        apiCalls++;
        sent = (request.pictures ?? []).map((p) => p.data);
        events.reached();
        events.used({ tokensIn: 7, tokensOut: 3, tokensCached: 0 });
        return { finished: Promise.resolve("API finished"), async stop() {} };
      },
    });
    const queue = (name: string, provider: "auto" | "antigravity" | "gemini", prompt = "Say hi", trigger: "manual" | "schedule" = "manual", pictures: string[] = []) => {
      const { id } = routines.create({ name, provider, folder: root, permissions: permissions(), notify: "never" }, prompt);
      return runner.queue(id, trigger, { pictures })!.id;
    };
    const ended = (id: string) => until("the run to end", () => (db.run(id)!.endedAt ? db.run(id)! : null));
    try {
      await antigravity.look();
      assert.equal(antigravity.state.signedIn, true);
      markBlocked(db, "claude", Date.now() + 3_600_000);
      db.setSetting("geminiAuto", "yes");
      const first = await ended(queue("Signed-in plan", "auto"));
      assert.deepEqual([first.status, first.provider, first.tokensIn, first.tokensOut, apiCalls], ["succeeded", "antigravity", 10, 3, 0]);

      const picture = runner.pictures.add(png(1), "one");
      const fallback = await ended(queue("Switch before work", "auto", "[[test-quota]]", "manual", [picture.id]));
      assert.deepEqual([fallback.status, fallback.provider, fallback.tokensIn, fallback.tokensOut, apiCalls], ["succeeded", "gemini", 7, 3, 1]);
      assert.deepEqual([sent, runner.pictures.ofRun(fallback.id).map((p) => p.note)], [[png(1).toString("base64")], [null]], "what you sent along goes with it");
      assert.ok(currentPlan(db, Date.now(), "antigravity")?.blockedUntil);
      assert.equal(currentPlan(db, Date.now(), "gemini"), null);

      const initialApi = await ended(queue("Known plan limit", "auto"));
      assert.deepEqual([initialApi.status, initialApi.provider, apiCalls], ["succeeded", "gemini", 2]);

      markBlocked(db, "antigravity", Date.now() - 1);
      db.setSetting("geminiAuto", "no");
      const waitingId = queue("No paid fallback", "auto", "[[test-quota]]");
      await until("the Antigravity quota wait", () => db.run(waitingId)?.status === "queued" && db.run(waitingId)?.notBefore);
      assert.deepEqual([db.run(waitingId)?.provider, apiCalls], ["antigravity", 2]);

      const explicitGoogle = await ended(queue("Explicit API", "gemini"));
      assert.deepEqual([explicitGoogle.status, explicitGoogle.provider, apiCalls], ["succeeded", "gemini", 3]);
      db.setSetting("geminiAuto", "yes");
      const pinnedId = queue("Explicit Antigravity", "antigravity", "[[test-quota]]");
      await until("the pinned quota wait", () => db.run(pinnedId)?.status === "queued" && db.run(pinnedId)?.notBefore);
      assert.deepEqual([db.run(pinnedId)?.provider, apiCalls], ["antigravity", 3]);

      db.setSetting("geminiAuto", "no");
      account.state.missing = true;
      const onlyAgy = queue("Only Antigravity is installed", "auto", "Say hi", "schedule");
      assert.deepEqual([db.run(onlyAgy)?.status, db.run(onlyAgy)?.quotaWait], ["queued", "antigravity"]);

      await runner.stop(waitingId);
      await runner.stop(pinnedId);
      await runner.stop(onlyAgy);
      account.state.missing = false;
      await t.test("a transient executable read failure backs off an existing wait", async (t) => {
        const id = queue("Transient check waits without spinning", "auto", "Say hi", "schedule");
        assert.equal(db.run(id)?.quotaWait, "claude");
        const read = fs.readFileSync;
        let attempts = 0;
        const readMock = t.mock.method(fs, "readFileSync", (...args: Parameters<typeof read>) => {
          if (args[0] === process.execPath) {
            attempts++;
            if (attempts <= 2) throw new Error("Fixture executable is temporarily locked");
          }
          return read(...args);
        });
        const clock = Date.now();
        const nowMock = t.mock.method(Date, "now", () => clock);
        try {
          markBlocked(db, "antigravity", clock - 1);
          runner.retry();
          await new Promise<void>((resolve) => setImmediate(resolve));
          runner.retry();
          await new Promise<void>((resolve) => setImmediate(resolve));
          assert.equal(attempts, 1);
          assert.equal(db.events(id).filter((event) => event.text.includes("temporarily locked")).length, 1);
          assert.equal(db.run(id)?.quotaWait, "claude");
        } finally {
          readMock.mock.restore();
          nowMock.mock.restore();
        }
        const later = t.mock.method(Date, "now", () => clock + 15_000);
        try {
          runner.retry();
        } finally {
          later.mock.restore();
        }
        const result = await ended(id);
        assert.deepEqual([result.status, result.provider], ["succeeded", "antigravity"]);
      });
      markBlocked(db, "antigravity", Date.now() + 3_600_000);
      await t.test("Run now starts a run that is waiting after a failed check", async (t) => {
        const { id } = routines.create({ name: "Run now during the check wait", provider: "auto", folder: root, permissions: permissions(), notify: "never" }, "Say hi");
        const run = runner.queue(id, "schedule")!;
        const read = fs.readFileSync;
        let locked = true;
        t.mock.method(fs, "readFileSync", (...args: Parameters<typeof read>) => {
          if (locked && args[0] === process.execPath) throw new Error("Fixture executable is temporarily locked");
          return read(...args);
        });
        const clock = Date.now();
        t.mock.method(Date, "now", () => clock);
        markBlocked(db, "antigravity", clock - 1);
        runner.retry();
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.deepEqual([db.run(run.id)?.status, db.run(run.id)?.quotaWait], ["queued", "claude"]);
        locked = false;
        runner.retry();
        assert.equal(db.run(run.id)?.status, "queued", "by itself it waits");
        assert.equal(runner.queue(id, "manual")?.status, "running");
        t.mock.restoreAll();
        const result = await ended(run.id);
        assert.deepEqual([result.status, result.provider], ["succeeded", "antigravity"]);
      });
      markBlocked(db, "antigravity", Date.now() + 3_600_000);
      const unsafeWait = queue("Unsafe copy waits for Claude", "auto", "Say hi", "schedule");
      const queued = db.run(unsafeWait)!;
      db.setSetting("unsafeAgy", agyCliKey(process.execPath));
      markBlocked(db, "antigravity", Date.now() - 1);
      assert.deepEqual([queued.status, queued.quotaWait], ["queued", "claude"]);
      const eventCount = db.events(unsafeWait).length;
      runner.retry();
      assert.deepEqual(db.run(unsafeWait), queued);
      assert.equal(db.events(unsafeWait).length, eventCount);
      assert.match((await ended(queue("Unsafe explicit pin", "antigravity"))).error ?? "", /used a tool of its own without asking/);
      await runner.stop(unsafeWait);

      db.setSetting("geminiAuto", "yes");
      const unsafeApi = await ended(queue("Unsafe copy uses enabled API", "auto"));
      assert.deepEqual([unsafeApi.status, unsafeApi.provider, apiCalls], ["succeeded", "gemini", 4]);
      await t.test("an API-only Auto run waits for its reset only with opt-in", async (t) => {
        const exists = fs.existsSync;
        t.mock.method(fs, "existsSync", (file: Parameters<typeof exists>[0]) =>
          typeof file === "string" && (path.basename(file).toLowerCase() === "claude.exe" || file === process.env.NIGHTSHIFT_CLAUDE)
            ? false : exists(file));
        account.state.missing = true;
        const reset = Date.now() + 3_600_000;
        markBlocked(db, "gemini", reset);
        try {
          const id = queue("Only the API is eligible", "auto");
          await new Promise<void>((resolve) => setImmediate(resolve));
          assert.deepEqual([db.run(id)?.status, db.run(id)?.quotaWait, db.run(id)?.notBefore, apiCalls], ["queued", "gemini", reset, 4]);
          db.setSetting("geminiAuto", "no");
          const off = queue("API not opted in", "auto", "Say hi", "schedule");
          assert.deepEqual([db.run(off)?.status, db.run(off)?.quotaWait, apiCalls], ["queued", "claude", 4]);
          await runner.stop(off);
          db.setSetting("geminiAuto", "yes");
          markBlocked(db, "gemini", Date.now() - 1);
          runner.retry();
          const result = await ended(id);
          assert.deepEqual([result.status, result.provider, apiCalls], ["succeeded", "gemini", 5]);
        } finally {
          account.state.missing = false;
          markBlocked(db, "gemini", Date.now() - 1);
        }
      });
      db.setSetting("geminiAuto", "no");

      const updated = path.join(paths.antigravity, "updated.exe");
      fs.copyFileSync(process.execPath, updated);
      process.env.NIGHTSHIFT_AGY = updated;
      const updatedRun = await ended(queue("Updated copy is eligible", "auto"));
      assert.deepEqual([updatedRun.status, updatedRun.provider, db.setting("checkedAgy")], ["succeeded", "antigravity", agyApproval(updated)]);

      db.setSetting("checkedAgy", "");
      antigravity.before.push("--mode=no-hook");
      db.setSetting("geminiAuto", "yes");
      const failedCheck = await ended(queue("Failed check uses enabled API", "auto"));
      assert.deepEqual([failedCheck.status, failedCheck.provider, apiCalls, db.setting("checkedAgy")], ["succeeded", "gemini", 6, ""]);

      db.setSetting("geminiAuto", "no");
      const failedWait = queue("Failed check waits without checking again", "auto", "Say hi", "schedule");
      assert.deepEqual([db.run(failedWait)?.status, db.run(failedWait)?.quotaWait], ["queued", "claude"]);
      assert.equal(db.run(failedWait)?.startedAt, null);
    } finally {
      await runner.shutdown();
      db.close();
      if (before === undefined) delete process.env.NIGHTSHIFT_AGY;
      else process.env.NIGHTSHIFT_AGY = before;
    }
  });

  test("a used-up quota and a lost sign-in are told apart, and it can be stopped", async () => {
    const kind = (k: string) => (e: unknown) => e instanceof ClaudeTrouble && e.kind === k;
    await assert.rejects(start("quota", { mode: "quota" }).process.finished, kind("limit"));
    await assert.rejects(start("out", { mode: "signed-out" }).process.finished, kind("signin"));
    const hanging = start("hang", { mode: "hang" });
    const ended = assert.rejects(hanging.process.finished, /Stopped/);
    await until("it to start", () => hanging.seen.id);
    await hanging.process.stop();
    await ended;
  });

  test("the check lets a version through that keeps to the rules, and no other", async () => {
    await probeAgy(process.execPath, [MOCK]);
    await assert.rejects(probeAgy(process.execPath, [MOCK, "--mode=unsafe"]), /tool of its own/);
    await assert.rejects(probeAgy(process.execPath, [MOCK, "--mode=no-hook"]), /hook didn't refuse its own tool run_command/);
    await assert.rejects(probeAgy(process.execPath, ["--version"]), /./, "a program that isn't Antigravity");
  });

  test("the account: who is signed in, its models and what it says about the plan", async (t) => {
    const before = process.env.NIGHTSHIFT_AGY;
    process.env.NIGHTSHIFT_AGY = process.execPath;
    try {
      let changes = 0;
      const account = new AgyAccount(path.join(root, "account"), () => changes++, [MOCK]);
      await account.start();
      assert.deepEqual([account.state.signedIn, account.state.path, fs.existsSync(path.join(root, "account"))], [null, findAgy(), false], "it isn't run for who has never used it");
      const stale = new AgyAccount(path.join(root, "account"), () => {}, [MOCK, "--mode=stale"]);
      assert.deepEqual([(await stale.look()).signedIn, /sign in to view/.test(stale.state.problem ?? "")], [false, true], "it calls itself signed in, but can't do anything");
      signIn(path.join(root, "account"));
      const beforeLook = Date.now();
      const state = await account.look();
      assert.deepEqual([state.signedIn, state.version, state.models, state.usage], [true, "9.8.7", ["gemini-4-neon-xhigh", "gemini-3.1-pro-high"], "Gemini models   5-hour limit   80% left   Resets in 2h"]);
      assert.ok(state.usageCheckedAt !== null && state.usageCheckedAt >= beforeLook && state.usageCheckedAt <= Date.now());

      const unavailable = path.join(root, "account", "mock-quota-unavailable");
      fs.writeFileSync(unavailable, "");
      const refreshed = await account.look();
      assert.deepEqual([refreshed.signedIn, refreshed.usage, refreshed.usageCheckedAt], [true, null, null], "a failed quota refresh clears the previous report");
      fs.unlinkSync(unavailable);
      assert.equal((await account.look()).usage, state.usage);

      const profile = path.join(root, "account");
      const delayed = new AgyAccount(profile, () => {}, [MOCK, "--mode=slow-models"]);
      const releaseModels = path.join(profile, "mock-release-models");
      const usageReceived = Promise.withResolvers<void>();
      const receivedAt = Date.now();
      const releasedAt = receivedAt + 1;
      let now = receivedAt;
      const clock = t.mock.method(Date, "now", () => now);
      const execFile = childProcess.execFile;
      const commands = t.mock.method(childProcess, "execFile", ((
        exe: string, args: readonly string[], options: ExecFileOptions,
        callback: (error: ExecFileException | null, stdout: string, stderr: string) => void,
      ) => execFile(exe, args, { ...options, encoding: "utf8" }, (error, stdout, stderr) => {
        callback(error, stdout, stderr);
        if (args.at(-1) === "usage") usageReceived.resolve();
      })) as typeof execFile);
      syncBuiltinESMExports();
      const looking = delayed.look();
      try {
        // The real callback queues the usage timestamp before it wakes this test.
        await Promise.race([
          usageReceived.promise,
          looking.then(() => { throw new Error("Account refresh ended before receiving usage"); }),
        ]);
        now = releasedAt;
        fs.writeFileSync(releaseModels, "");
        const delayedState = await looking;
        assert.deepEqual(delayedState.models, state.models);
        assert.equal(delayedState.usage, state.usage);
        assert.equal(delayedState.usageCheckedAt, receivedAt,
          "quota is timestamped when it arrives, while models are still loading");
      } finally {
        await looking.catch(() => {});
        commands.mock.restore();
        clock.mock.restore();
        syncBuiltinESMExports();
      }
      const emptyQuota = path.join(profile, "mock-quota-empty");
      fs.writeFileSync(emptyQuota, "");
      const empty = await delayed.look();
      fs.unlinkSync(emptyQuota);
      assert.deepEqual([empty.signedIn, empty.usage, empty.usageCheckedAt], [true, null, null], "an empty quota refresh clears the previous report");

      account.refused("It failed.");
      assert.deepEqual([account.state.usage, account.state.usageCheckedAt], [null, null]);
      assert.deepEqual([account.state.signedIn, account.state.problem], [false, "It failed."]);
      await account.look();
      assert.deepEqual([account.state.signedIn, account.state.problem], [false, "It failed."], "a status refresh cannot clear a runtime sign-in refusal");
      account.worked();
      assert.deepEqual([account.state.signedIn, account.state.problem, account.state.usage, changes], [true, null, null, 7]);
      const out = new AgyAccount(path.join(root, "account"), () => {}, [MOCK, "--mode=signed-out"]);
      assert.deepEqual([(await out.look()).signedIn, out.state.models], [false, []]);
    } finally {
      if (before === undefined) delete process.env.NIGHTSHIFT_AGY;
      else process.env.NIGHTSHIFT_AGY = before;
    }
  });
});
