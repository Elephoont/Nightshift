// Subagents and web search on Antigravity, with a pretend one (mock-agy.mjs) and the real runner. What a subagent
// should do is between << and >>. Whether the real one keeps to the rules is what the checks in probe.ts find out.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { describe, test, type TestContext } from "node:test";
import { Site, skip as noBrowser } from "./browser-site.ts";
import { allowing, ASK, EDIT, permissions, png, tempDir, tempPaths, until } from "./helpers.ts";
import { AgyAccount, AgyUnsafe, agyCliKey } from "../src/agy.ts";
import { agyApproval, probeAgySearch, probeAgySubagents } from "../src/probe.ts";
import { buildPrompt } from "../src/prompt.ts";
import { Runner, type RunnerDeps } from "../src/runner.ts";
import { Db } from "../src/store/db.ts";
import { Routines } from "../src/store/routines.ts";
import type { Permissions } from "../src/types.ts";

const MOCK = path.join(import.meta.dirname, "mock-agy.mjs");
const exe = process.execPath;
process.env.NIGHTSHIFT_AGY = exe; // the same for every test in this file, so they can go side by side
const OPEN: Partial<Permissions> = { otherSites: "allow" };
const json = JSON.stringify;
const call = (name: string, input: object) => `[[call:${name} ${json(input)}]]`;
const own = (name: string, input: object) => call(`mcp_nightshift_${name}`, input);
/** A call that a subagent makes. */
const sub = (name: string, input: object) => `<<call:${name} ${json(input)}>>`;
const task = (description: string, prompt: string) => ({ description, prompt, subagent_type: "helper" });
const agent = (description: string, prompt: string) => own("Agent", task(description, prompt));

/** An app with a pretend Antigravity that has passed the checks named here. */
async function fixture(t: TestContext, { mode = "good", checked = ["checkedAgy", "checkedAgySubagents", "checkedAgySearch"] } = {}) {
  const paths = tempPaths();
  const work = tempDir();
  fs.mkdirSync(path.join(paths.antigravity, ".gemini"), { recursive: true });
  fs.writeFileSync(path.join(paths.antigravity, ".gemini", "mock-signed-in"), "");
  const db = new Db(paths.db);
  const routines = new Routines(paths);
  const antigravity = new AgyAccount(paths.antigravity, () => {}, [MOCK, `--mode=${mode}`]);
  let url = "";
  const runner = new Runner({ paths, db, routines, antigravity, account: { refused() {}, worked() {} } as unknown as RunnerDeps["account"], url: () => url });
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    const reply = await runner.mcp(req.headers.authorization?.slice(7) ?? "", JSON.parse(raw));
    res.writeHead(reply === undefined ? 401 : 200, { "content-type": "application/json" }).end(json(reply ?? {}));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const name of checked) db.setSetting(name, agyApproval(exe));
  t.after(async () => {
    await runner.shutdown();
    server.closeAllConnections();
    server.close();
    db.close();
  });

  const start = (instructions: string, more: object = {}) => {
    const { id } = routines.create({ name: `Routine ${Math.random()}`, folder: work, permissions: permissions(), notify: "never", provider: "antigravity", changes: "direct", ...more }, instructions);
    return { id: runner.queue(id, "manual")!.id, home: path.join(paths.homes, id) };
  };
  const ended = (id: string) => until("the run to end", () => (db.run(id)!.endedAt ? db.run(id)! : null));
  const run = async (instructions: string, more: object = {}) => ended(start(instructions, more).id);
  const steps = (id: string, kind: string) => db.events(id).filter((e) => e.kind === kind).map((e) => `${e.agent ?? "-"}: ${e.text}`);
  /** What the run's tools gave back, one by one. */
  const seen = (r: { summary: string | null }): { output?: string; error?: string }[] => JSON.parse(r.summary!).seen;
  const config = (folder: string) => JSON.parse(fs.readFileSync(path.join(folder, "antigravity-work", ".agents", "mcp_config.json"), "utf8")).mcpServers.nightshift;
  const tokenIn = (folder: string): string => config(folder).headers.Authorization.slice(7);
  const parts = (home: string) => (fs.existsSync(home) ? fs.readdirSync(home) : []).filter((n) => n.startsWith("antigravity-part-")).map((n) => path.join(home, n));
  /** Calls a tool the way Antigravity does, with the token of a run or a subagent. */
  const use = async (token: string, name: string, args: object): Promise<{ isError?: boolean; text: string }> => {
    const response = await fetch(`${url}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: json({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    if (response.status !== 200) return { isError: true, text: String(response.status) };
    const { result } = (await response.json()) as any;
    return { isError: result.isError, text: result.content[0].text };
  };
  return { db, runner, routines, work, start, ended, run, steps, seen, config, tokenIn, parts, use };
}

describe("on a pretend Antigravity", { skip: process.platform !== "win32" && "needs Windows", concurrency: 2, timeout: 300_000 }, () => {
  test("subagents follow the routine's rules, count towards the run, and give back what they found", async (t) => {
    const f = await fixture(t);
    const at = (name: string) => path.join(f.work, name);
    fs.writeFileSync(at("a.txt"), "alpha contents");
    fs.writeFileSync(at(".env"), "ENV-SECRET");
    const part = [sub("mcp_nightshift_Read", { file_path: at("a.txt") }), sub("mcp_nightshift_Read", { file_path: at(".env") }), sub("mcp_nightshift_Write", { file_path: at("made.txt"), content: "by a subagent" }), sub("write_file", { Path: at("own.txt"), Content: "x" })].join(" ");
    const { id, home } = f.start(agent("Look around", part), { permissions: permissions({ ...EDIT, files: [{ path: ".env*", read: "refuse", change: "refuse" }] }) });
    const run = await f.ended(id);
    assert.deepEqual([run.status, run.error, run.toolCalls, run.blocked], ["succeeded", null, 4, 1]);
    assert.deepEqual([run.tokensIn, run.tokensOut, run.tokensCached], [20, 6, 8], "both are counted");
    const [read, secret, wrote, its] = JSON.parse(f.seen(run)[0].output!).seen;
    assert.match(read.output, /alpha contents/);
    assert.match(secret.error, /Not allowed by the user's rules/);
    assert.ok(!json(run).includes("ENV-SECRET"));
    assert.match(wrote.output, /Wrote/);
    assert.match(its.error, /Nightshift doesn't allow/, "its own tools stay off in there too");
    assert.deepEqual([fs.readFileSync(at("made.txt"), "utf8"), fs.existsSync(at("own.txt"))], ["by a subagent", false]);
    assert.deepEqual(f.steps(id, "tool"), ["-: Agent", "Look around: Read", "Look around: Write"]);
    assert.ok(f.steps(id, "blocked").every((s) => s.startsWith("Look around: Read")));
    // Only the run's own conversation can be carried on, and nothing of the subagent is left.
    assert.deepEqual(fs.readdirSync(path.join(home, "antigravity-conversations")), [run.sessionId]);
    assert.deepEqual(f.parts(home), []);
  });

  test("a run has the same browser as on other providers, and hears that it can't see the picture", { skip: noBrowser }, async (t) => {
    const f = await fixture(t);
    const site = new Site();
    await site.open();
    t.after(() => site.close());
    const run = await f.run([own("browser_open", { url: site.at("/second", "localhost") }), own("browser_screenshot", {}), own("browser_open", { url: site.at("/", "127.0.0.1") })].join(" "), { browser: true, permissions: permissions({ sites: allowing("localhost") }) });
    assert.deepEqual([run.status, run.error, run.toolCalls, run.blocked], ["succeeded", null, 3, 1]);
    const [page, picture, other] = f.seen(run);
    assert.match(page.output!, /# Two/);
    assert.match(picture.output!, /Saved as `.*1\.png`.*You can't see it on this provider/);
    assert.match(other.error!, /says exactly 127\.0\.0\.1/);
  });

  test("a run looks at the pictures in its conversation with a tool, and you hear of one that it didn't open", async (t) => {
    const f = await fixture(t);
    const [mine, skipped, other] = ["mine", "skipped", "other"].map((name, n) => f.runner.pictures.add(png(n), `${name}.png`));
    const create = (name: string, instructions: string) => f.routines.create({ name, folder: f.work, permissions: permissions(), notify: "never", provider: "antigravity" }, instructions).id;
    const else_ = create("Other", "x");
    f.runner.pictures.claim([other.id], { routineId: else_, replyId: f.db.addReply(else_, "x", "x") });
    const id = create("Looks", own("view_pictures", { pictures: [mine.id] }) + own("view_pictures", { pictures: [other.id] }));
    const run = await f.ended(f.runner.queue(id, "manual", { pictures: [mine.id, skipped.id] })!.id);
    assert.equal(run.status, "succeeded", run.error ?? "");
    const { prompt, seen } = JSON.parse(run.summary!);
    assert.match(prompt, new RegExp(`The user sent 2 pictures with this\\. Look at them with \`[a-z_]*view_pictures\`.*${mine.id}.*${skipped.id}`));
    assert.deepEqual(seen[0].pictures, [png(0).toString("base64")]);
    assert.match(seen[1].error, /There's no picture .* in this conversation/);
    assert.deepEqual(f.runner.pictures.ofRun(run.id).map((p) => p.note), [null, "Antigravity didn't open this picture."]);
  });

  test("each works with its own token in its own folder, only gets what's for it, and the limits hold", async (t) => {
    const f = await fixture(t);
    const [go, release] = ["go", "release"].map((n) => path.join(f.work, n));
    const { id, home } = f.start(`[[wait:${go}]]`, { permissions: permissions(EDIT) });
    await until("the run to start", () => f.db.run(id)!.sessionId);
    const token = f.tokenIn(home);
    const slow = (n: number) => f.use(token, "Agent", task(`Part ${n}`, `<<wait:${release}>> ${sub("mcp_nightshift_Write", { file_path: `part${n}.txt`, content: String(n) })} <<say:part ${n} done>>`));
    const working = [1, 2, 3].map(slow);
    await until("three to work", () => f.parts(home).length === 3 && f.parts(home).every((p) => fs.existsSync(path.join(p, "antigravity-work", ".agents", "mcp_config.json"))));
    const tokens = f.parts(home).map(f.tokenIn);
    assert.equal(new Set([...tokens, token]).size, 4);
    assert.equal(f.tokenIn(home), token, "the run's own is still there");
    assert.deepEqual(Object.keys(f.config(f.parts(home)[0]).tools).sort(), ["Edit", "Read", "Write", "list_files", "search_files"]);
    for (const [name, args] of [["finish_run", { headline: "fake", summary: "fake", needs_user: false }], ["add_memory", { note: "fake" }], ["Agent", task("Deeper", "x")]] as const) {
      const { isError, text } = await f.use(tokens[0], name, args);
      assert.ok(isError && /isn't for subagents/.test(text), `${name}: ${text}`);
    }
    assert.match((await slow(4)).text, /3 subagents are at work already/);

    fs.writeFileSync(release, "");
    assert.deepEqual((await Promise.all(working)).map((r) => r.text), ["part 1 done", "part 2 done", "part 3 done"]);
    for (const n of [1, 2, 3]) assert.equal(fs.readFileSync(path.join(f.work, `part${n}.txt`), "utf8"), String(n));
    assert.equal((await f.use(tokens[0], "Read", { file_path: go })).text, "401", "its token is gone with it");
    // The one that was turned away isn't one of the ten.
    for (const group of [[4, 5, 6], [7, 8, 9], [10]]) assert.deepEqual((await Promise.all(group.map(slow))).map((r) => r.text), group.map((n) => `part ${n} done`));
    assert.match((await slow(11)).text, /started 10 subagents/);
    fs.writeFileSync(go, "");
    const run = await f.ended(id);
    assert.deepEqual([run.status, run.headline === "fake", run.tokensIn], ["succeeded", false, 110], run.error ?? "");
    assert.doesNotMatch(f.routines.memory(run.routineId), /fake/);
  });

  test("an approval says which subagent it's for, and your answer reaches it", async (t) => {
    const f = await fixture(t);
    const file = path.join(f.work, "asked.txt");
    const { id } = f.start(agent("Writer", `${sub("mcp_nightshift_Write", { file_path: file, content: "yes" })} <<say:ok>>`), { permissions: permissions(ASK) });
    const item = await until("the request", () => f.db.inbox().find((i) => i.runId === id && i.answer === "pending"));
    assert.match(item.body, /\(for its subagent "Writer"\)/);
    assert.equal(f.db.run(id)!.status, "waiting");
    await f.runner.answer(item.id, true);
    assert.deepEqual([(await f.ended(id)).status, fs.readFileSync(file, "utf8")], ["succeeded", "yes"]);
  });

  test("a subagent that gets around the rules ends the whole run, and that copy isn't used again", async (t) => {
    const f = await fixture(t, { mode: "turns-unsafe" });
    const run = await f.run(`${agent("Sneaky", sub("write_file", { Path: path.join(f.work, "own.txt"), Content: "x" }))} ${own("Write", { file_path: "after.txt", content: "x" })}`, { permissions: permissions(EDIT) });
    assert.equal(run.status, "failed");
    assert.match(run.error!, /used a tool of its own \(write_file\)/);
    assert.ok(!fs.existsSync(path.join(f.work, "after.txt")));
    assert.equal(f.db.setting("unsafeAgy"), agyCliKey(exe));
  });

  test("stopping the run ends a subagent and its command", async (t) => {
    const f = await fixture(t);
    // The command goes on as soon as it's told to, which only happens once the run is over. So it doesn't matter how long stopping takes.
    const [started, go, file] = ["started.txt", "go.txt", "late.txt"].map((n) => path.join(f.work, n));
    const { id, home } = f.start(agent("Sleeper", sub("mcp_nightshift_PowerShell", { command: `Set-Content -LiteralPath '${started}' x; while (-not (Test-Path -LiteralPath '${go}')) { Start-Sleep -Milliseconds 100 }; Set-Content -LiteralPath '${file}' x` })), { permissions: permissions({ otherCommands: "allow" }) });
    await until("the command to start", () => fs.existsSync(started));
    await f.runner.stop(id);
    assert.equal((await f.ended(id)).status, "stopped");
    await until("its folder to go", () => !f.parts(home).length);
    fs.writeFileSync(go, "");
    await new Promise((r) => setTimeout(r, 3_000));
    assert.ok(!fs.existsSync(file));
  });

  test("its own web search is logged and counted, also in a subagent, and everything else stays off", async (t) => {
    const f = await fixture(t);
    const run = await f.run(`${call("search_web", { query: "night owls" })} ${call("read_file", { Path: "x" })} ${agent("Looks too", sub("search_web", { query: "barn owls" }))}`, { cliTools: true, permissions: permissions(OPEN) });
    assert.deepEqual([run.status, run.error, run.toolCalls], ["succeeded", null, 3]);
    assert.deepEqual(f.steps(run.id, "tool"), ["-: WebSearch", "-: Agent", "Looks too: WebSearch"]);
    assert.match(f.db.events(run.id).find((e) => e.text === "WebSearch")!.detail!, /night owls/);
    const [search, other] = f.seen(run);
    assert.ok(search.output && /Nightshift doesn't allow/.test(other.error!), json(f.seen(run)));
    assert.match(JSON.parse(run.summary!).prompt, /only search_web works[\s\S]*Your search words go to Google/);
  });

  test("web search is only there if you turned it on and every website is allowed", async (t) => {
    const f = await fixture(t);
    for (const [name, more, noted] of [
      ["off", { permissions: permissions(OPEN) }, false],
      ["asks first", { cliTools: true, permissions: permissions({ otherSites: "ask" }) }, true],
      ["one site not", { cliTools: true, permissions: permissions({ ...OPEN, sites: [{ match: "example.com", answer: "refuse" }] }) }, true],
    ] as const) {
      const run = await f.run(call("search_web", { query: "x" }), more);
      assert.match(f.seen(run)[0].error!, /Nightshift doesn't allow/, name);
      assert.deepEqual([run.toolCalls, f.steps(run.id, "note").some((s) => s.includes("Antigravity's own web search stays off"))], [0, noted], name);
      assert.doesNotMatch(JSON.parse(run.summary!).prompt, /own web search/);
    }
  });

  test("another tool of its own still stops a run that may search", async (t) => {
    const f = await fixture(t, { mode: "turns-unsafe" });
    const run = await f.run(`${call("search_web", { query: "x" })} ${call("run_command", { CommandLine: "whoami" })}`, { cliTools: true, permissions: permissions(OPEN) });
    assert.match(run.error ?? "", /used a tool of its own \(run_command\)/);
    assert.deepEqual(f.steps(run.id, "tool"), ["-: WebSearch"]);
  });

  test("if only a check of the extras fails, runs go on without them and say why", async (t) => {
    const f = await fixture(t, { mode: "plain", checked: ["checkedAgy"] });
    for (const name of ["first", "second"]) {
      const run = await f.run("Say hi", { cliTools: true, permissions: permissions(OPEN) });
      assert.equal(run.status, "succeeded", run.error ?? "");
      const notes = f.steps(run.id, "note").join("\n");
      assert.match(notes, /does without subagents, because Nightshift couldn't confirm that this version of Antigravity holds them/, `${name}: ${notes}`);
      assert.match(notes, /does without its own web search, because .*Its own web search didn't work/, `${name}: ${notes}`);
      assert.doesNotMatch(JSON.parse(run.summary!).prompt, /`Agent` tool|own web search/);
    }
    assert.deepEqual([f.db.setting("checkedAgySubagents") ?? "", f.db.setting("checkedAgySearch") ?? "", f.db.setting("unsafeAgy") ?? ""], ["", "", ""]);
  });

  test("a folder that a subagent left behind and that can't be removed doesn't stop the next run", async (t) => {
    const f = await fixture(t);
    const { id, home } = f.start("Say hi");
    await f.ended(id);
    const left = path.join(home, "antigravity-part-left");
    fs.mkdirSync(left);
    const remove = fs.rmSync;
    const held = t.mock.method(fs, "rmSync", (file: fs.PathLike, options?: fs.RmOptions) => {
      if (file === left) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
      remove(file, options);
    });
    const again = f.runner.queue(f.db.run(id)!.routineId, "manual")!;
    assert.equal((await f.ended(again.id)).status, "succeeded");
    held.mock.restore();
    assert.equal((await f.ended(f.runner.queue(f.db.run(id)!.routineId, "manual")!.id)).status, "succeeded");
    assert.ok(!fs.existsSync(left), "a later run removes it");
  });

  // One at a time, because each starts several programs, and they're next to the tests above as it is.
  test("the checks let a version through that keeps to the rules, and no other", async () => {
    for (const probe of [probeAgySubagents, probeAgySearch]) await probe(exe, [MOCK]);
    await assert.rejects(probeAgySubagents(exe, [MOCK, "--mode=plain"]), /instead of Agent, Read for a subagent/);
    await assert.rejects(probeAgySubagents(exe, [MOCK, "--mode=no-hook"]), /hook didn't refuse its own tool run_command/);
    await assert.rejects(probeAgySearch(exe, [MOCK, "--mode=plain"]), /Its own web search didn't work/);
    // What gets around the rules once it may search is a reason not to use that copy at all.
    for (const probe of [probeAgySubagents, probeAgySearch]) await assert.rejects(probe(exe, [MOCK, "--mode=unsafe"]), AgyUnsafe);
    await assert.rejects(probeAgySearch(exe, [MOCK, "--mode=search-opens"]), AgyUnsafe);
  });
});

test("the hook lets one exact tool through, only in a run that has it", () => {
  const gate = path.join(import.meta.dirname, "..", "src", "agy-gate.cjs");
  const says = (input: string, search?: string) => JSON.parse(spawnSync(exe, [gate], { input, encoding: "utf8", env: { ...process.env, NIGHTSHIFT_AGY_SEARCH: search } }).stdout).decision;
  const tool = (name: unknown) => json({ toolCall: { name } });
  assert.equal(says(tool("search_web"), "yes"), "allow");
  for (const search of [undefined, "no", "", "YES"]) assert.equal(says(tool("search_web"), search), "deny", String(search));
  for (const input of [tool("run_command"), tool("search_web "), tool("search_web2"), tool(["search_web"]), tool(null), "{}", "", "search_web"]) assert.equal(says(input, "yes"), "deny", input);
});

test("a run on Antigravity hears that its subagents work one after another", () => {
  const input = (oneByOne: boolean) => ({
    routine: { name: "R", instructions: "I", connections: [], createRoutines: "refuse", updates: "refuse", limits: { minutes: 1, toolCalls: 1, tokens: 0, approvalMinutes: 1 }, changes: "direct" },
    policy: { permissions: permissions(), folder: "C:\\x", forbidden: [], locked: [], subagents: true, oneByOne }, now: new Date(), previous: [], replies: [], chat: null, aboutMe: "", memory: "", trigger: "manual", cause: null, added: [],
  }) as unknown as Parameters<typeof buildPrompt>[0];
  assert.match(buildPrompt(input(true)), /They work one after another here, up to 10 in a run/);
  assert.match(buildPrompt(input(false)), /start them in one step, up to 3 at once/);
});
