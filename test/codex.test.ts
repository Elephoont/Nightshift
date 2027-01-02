// Codex next to Claude: who does a run, and that the rules hold just as well with the real Codex and a pretend model.
import assert from "node:assert/strict";
import { serve } from "@hono/node-server";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { skip as noClaude, startApp, type TestApp } from "./app.ts";
import { ASK, EDIT, permissions, tempDir, tempPaths, until } from "./helpers.ts";
import { type MockApi, startMockApi } from "./mock-api.ts";
import { type MockOpenAi, startMockOpenAi } from "./mock-openai.ts";
import { ClaudeTrouble } from "../src/claude.ts";
import { CodexAccount, codexTrouble, findCodex, ranByItself, readCodexPlan } from "../src/codex.ts";
import { handTools, isPrivate, pageText, useHand } from "../src/hands.ts";
import { codexApproval, probeCodex } from "../src/probe.ts";
import { Runner, type RunnerDeps } from "../src/runner.ts";
import { Scheduler } from "../src/scheduler.ts";
import { createServer, type ServerDeps } from "../src/server.ts";
import { goToOther, modelFor, parseProviderSettings, pickProvider, Refusal, type Standing } from "../src/providers.ts";
import { currentPlan, markBlocked, savePlan } from "../src/settings.ts";
import { Db } from "../src/store/db.ts";
import { Routines } from "../src/store/routines.ts";
import { Reader } from "../src/store/validate.ts";

const hour = 3_600_000;

test("automatic picks whoever has more of its tightest limit left once Claude has used 80%", () => {
  const at = (...used: number[]): Standing => ({ ready: true, plan: { blockedUntil: null, windows: used.map((u, i) => ({ name: `w${i}`, used: u, resetsAt: 1 })) } });
  const full: Standing = { ready: true, plan: { blockedUntil: 1, windows: [] } };
  const out = (s: Standing): Standing => ({ ...s, ready: false });
  for (const [claude, codex, wanted] of [
    [at(0.85), at(0.2), "codex"], [at(0.5), at(0.2), "claude"], [at(0.2), at(0.5), "claude"],
    [at(0.1, 0.9), at(0.5, 0.5), "codex"], // the weekly limit is what counts here
    [at(0.3), at(0.3), "claude"], [at(0.9), { ready: true, plan: null }, "codex"],
    [full, at(0.99), "codex"], [at(0.99), full, "claude"],
    [at(0.9), out(at(0)), "claude"], [out(at(0)), at(0.9), "codex"], [out(at(0)), out(at(0)), "claude"],
  ] as const) assert.equal(pickProvider("auto", { claude, codex }), wanted, JSON.stringify([claude, codex]));
  assert.equal(pickProvider("codex", { claude: at(0), codex: out(full) }), "codex", "your own choice always counts");
});

test("a run that was turned away goes to the other one if that helps, and never back and forth", () => {
  const ok: Standing = { ready: true, plan: null };
  const full: Standing = { ready: true, plan: { blockedUntil: 9, windows: [] } };
  const out: Standing = { ready: false, plan: null };
  assert.deepEqual(goToOther("claude", "limit", { claude: full, codex: ok }), { to: "codex", until: null });
  assert.equal(goToOther("claude", "limit", { claude: full, codex: full }), null, "it waits for its own");
  assert.equal(goToOther("claude", "limit", { claude: full, codex: out }), null);
  assert.deepEqual(goToOther("codex", "signin", { claude: ok, codex: out }), { to: "claude", until: null });
  assert.deepEqual(goToOther("codex", "signin", { claude: full, codex: out }), { to: "claude", until: 9 }, "it waits for the other's limit");
  for (const from of ["claude", "codex"] as const) assert.equal(goToOther(from, "signin", { claude: out, codex: out }), null, "both refused");
});

test("a refused sign-in counts until it changes, works or is old", () => {
  const file = path.join(tempDir(), "auth.json");
  const refusal = new Refusal(file);
  const now = Date.now();
  assert.deepEqual([refusal.counts(), refusal.clear()], [false, false]);
  refusal.set(now);
  assert.deepEqual([refusal.counts(now), refusal.counts(now + hour), refusal.counts(now + 7 * hour)], [true, true, false]);
  refusal.set(now);
  assert.deepEqual([refusal.clear(), refusal.counts(now)], [true, false]);
  refusal.set(now);
  fs.writeFileSync(file, "{}"); // signed in for the first time
  assert.equal(refusal.counts(now), false);
  refusal.set(now);
  fs.utimesSync(file, new Date(now + hour), new Date(now + hour)); // signed in again
  assert.equal(refusal.counts(now), false);
});

test("if Codex couldn't say whether it's signed in, it's asked again after a while", async () => {
  const before = process.env.NIGHTSHIFT_CODEX;
  process.env.NIGHTSHIFT_CODEX = process.execPath; // a program that ends at once, because it isn't Codex
  try {
    const home = path.join(tempDir(), "codex");
    let looks = 0;
    const account = new CodexAccount(home, () => looks++, () => {});
    await account.fresh();
    assert.equal(looks, 0, "not for who has never used it here");
    fs.mkdirSync(home);
    await account.fresh();
    assert.deepEqual([looks, account.state.signedIn], [1, null]);
    await account.fresh();
    assert.equal(looks, 1, "not for every run");
    const retryAt = Date.now() + 5 * 60_000;
    await Promise.all([account.fresh(retryAt), account.fresh(retryAt), account.fresh(retryAt)]);
    assert.deepEqual([looks, account.state.signedIn], [2, null], "concurrent requests share one failed look");
    await account.fresh();
    assert.equal(looks, 2, "another failure starts a new cooldown");
    account.close();
  } finally {
    if (before === undefined) delete process.env.NIGHTSHIFT_CODEX;
    else process.env.NIGHTSHIFT_CODEX = before;
  }
});

test("a model only counts with the provider that has it", () => {
  const defaults = { claude: "opus", codex: "gpt-9" };
  assert.deepEqual([modelFor("claude", null, defaults), modelFor("codex", null, defaults)], ["opus", "gpt-9"]);
  assert.deepEqual([modelFor("claude", "haiku", defaults), modelFor("codex", "haiku", defaults)], ["haiku", "gpt-9"]);
  assert.deepEqual([modelFor("claude", "gpt-8", defaults), modelFor("codex", "gpt-8", defaults)], ["opus", "gpt-8"]);
  assert.deepEqual(parseProviderSettings(new Reader({ provider: "auto", codexModel: "" })), { provider: "auto", codexModel: null });
  assert.throws(() => parseProviderSettings(new Reader({ provider: "unknown" })), /provider/);
  assert.throws(() => parseProviderSettings(new Reader({ provider: "codex", codexModel: "opus" })), /codexModel/);
});

test("limits are kept apart, and a full one of Codex's blocks only Codex", () => {
  const db = new Db(tempPaths().db);
  const now = Date.now();
  const reset = Math.round(now / 1000) + 7_200;
  const plan = readCodexPlan({ primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: reset }, secondary: { usedPercent: 100, windowDurationMins: 10_080, resetsAt: reset } }, now)!;
  assert.deepEqual(plan.windows, [{ name: "five_hour", used: 0.4, resetsAt: reset * 1000 }, { name: "seven_day", used: 1, resetsAt: reset * 1000 }]);
  savePlan(db, plan, "codex");
  assert.deepEqual([currentPlan(db), currentPlan(db, now, "codex")!.blockedUntil], [null, reset * 1000]);
  markBlocked(db, "claude", now + hour);
  assert.equal(currentPlan(db, now)!.blockedUntil, now + hour);
  assert.equal(readCodexPlan({ primary: null }), null);
  assert.equal(readCodexPlan(undefined), null);
  db.close();
});

test("tells a limit, a lost sign-in and an outage apart", () => {
  const kind = (info: unknown) => ((e) => (e instanceof ClaudeTrouble ? [e.kind, e.until] : e.message))(codexTrouble({ message: "why", codexErrorInfo: info }, 5));
  assert.deepEqual(kind("usageLimitExceeded"), ["limit", 5]);
  assert.equal(kind("unauthorized")[0], "signin");
  assert.equal(kind({ httpConnectionFailed: { httpStatusCode: 401 } })[0], "signin");
  assert.equal(kind("serverOverloaded")[0], "offline");
  assert.equal(kind({ responseStreamDisconnected: { httpStatusCode: null } })[0], "offline");
  assert.equal(kind("badRequest"), "why");
  assert.equal(kind(null), "why");
});

test("anything Codex does by itself is noticed", () => {
  assert.equal(ranByItself({ type: "agentMessage" }, true), null);
  assert.equal(ranByItself({ type: "mcpToolCall", server: "nightshift", tool: "Read" }, false), null);
  assert.equal(ranByItself({ type: "fileChange", status: "failed" }, true), null);
  for (const item of [{ type: "commandExecution" }, { type: "webSearch" }, { type: "mcpToolCall", server: "other", tool: "x" }, { type: "fileChange", status: "completed" }, { type: "somethingNew" }, undefined]) assert.ok(ranByItself(item, true), JSON.stringify(item));
});

test("the provider is only in routine.yaml if you chose one, so an older version can still read it", () => {
  const paths = tempPaths();
  const routines = new Routines(paths);
  const { id } = routines.create({ name: "Plain", permissions: permissions() }, "x");
  const saved = () => fs.readFileSync(path.join(paths.routines, id, "routine.yaml"), "utf8");
  const now = () => ((l) => (l?.ok ? l.routine.provider : "broken"))(routines.load(id));
  assert.deepEqual([now(), /provider/.test(saved())], [null, false]);
  routines.change(id, { provider: "auto" });
  assert.deepEqual([now(), /provider: auto/.test(saved())], ["auto", true]);
  routines.change(id, { provider: null });
  assert.deepEqual([now(), /provider/.test(saved())], [null, false]);
  assert.throws(() => routines.change(id, { provider: "other" as any }), /provider/);
});

describe("Nightshift's own tools for files, commands and pages", () => {
  const folder = tempDir();
  const use = (name: string, args: object, signal = new AbortController().signal) => useHand(name, args, { folder, signal });
  const file = (name: string, content?: string) => (content === undefined ? fs.readFileSync(path.join(folder, name), "utf8") : (fs.writeFileSync(path.join(folder, name), content), name));

  test("are only there if the rules could allow them", () => {
    const names = (can: object) => handTools({ change: false, command: false, site: false, ...can }).map((t) => t.name);
    assert.deepEqual([names({}), names({ change: true }), names({ command: true, site: true })], [["Read"], ["Read", "Edit", "Write"], ["Read", "PowerShell", "WebFetch"]]);
  });

  test("read, edit and write", async () => {
    file("a.txt", "one\r\ntwo\r\nthree\r\n");
    assert.equal(await use("Read", { file_path: "a.txt" }), "1\tone\n2\ttwo\n3\tthree\n");
    assert.match(await use("Read", { file_path: "a.txt", offset: 2, limit: 1 }), /^2\ttwo\n\n\[Lines 2 to 2 of 3/);
    await use("Edit", { file_path: "a.txt", old_string: "one\ntwo", new_string: "$& 1\n2" });
    assert.equal(file("a.txt"), "$& 1\r\n2\r\nthree\r\n", "keeps the line endings, and $ is just a character");
    file("b.txt", "x x");
    await assert.rejects(use("Edit", { file_path: "b.txt", old_string: "x", new_string: "y" }), /2 times/);
    await use("Edit", { file_path: "b.txt", old_string: "x", new_string: "y", replace_all: true });
    assert.equal(file("b.txt"), "y y");
    await assert.rejects(use("Edit", { file_path: "b.txt", old_string: "z", new_string: "y" }), /isn't in the file/);
    await use("Write", { file_path: "new/c.txt", content: "é" });
    assert.equal(file("new/c.txt"), "é");
    await assert.rejects(use("Read", { file_path: "gone.txt" }), /doesn't exist/);
    await assert.rejects(use("Read", {}), /file_path/);
    fs.writeFileSync(path.join(folder, "d.bin"), Buffer.from([0, 255, 1]));
    await assert.rejects(use("Read", { file_path: "d.bin" }), /isn't text/);
  });

  test("commands run in the folder, say how they ended, and stop with the run", { skip: process.platform !== "win32" && "needs Windows" }, async () => {
    process.env.CODEX_API_KEY = "KEY-SECRET";
    assert.equal(await use("PowerShell", { command: "(Get-Location).Path; 'é'; $env:CODEX_API_KEY" }), `${folder}\r\né`);
    delete process.env.CODEX_API_KEY;
    await assert.rejects(use("PowerShell", { command: "'before'; exit 3" }), /code 3\.\s+before/);
    await assert.rejects(use("PowerShell", { command: "Start-Sleep 60", timeout: 1_000 }), /longer than 1 seconds/);
    const ending = new AbortController();
    setTimeout(() => ending.abort(), 500);
    await assert.rejects(use("PowerShell", { command: "Start-Sleep 60" }, ending.signal));
  });

  test("a program left running doesn't hold up the command, and ends with the run", { skip: process.platform !== "win32" && "needs Windows" }, async () => {
    const ending = new AbortController();
    try {
      // It gets PowerShell's own output, which stays open until it ends. It sleeps for longer than this test waits.
      const command = "(Start-Process powershell.exe -ArgumentList '-NoProfile', '-Command', 'Start-Sleep 400' -NoNewWindow -PassThru).Id";
      const said = await use("PowerShell", { command, timeout: 300_000 }, ending.signal);
      assert.match(said, /^\d+\s+\[Something it started is still running/);
      const id = parseInt(said, 10);
      const alive = () => {
        try {
          return process.kill(id, 0);
        } catch {
          return false;
        }
      };
      assert.ok(alive(), "the next command may need it");
      ending.abort();
      await until("it to end", () => !alive());
    } finally {
      ending.abort();
    }
  });

  test("pages: only public websites, as readable text", async () => {
    for (const url of ["http://localhost:4848/", "https://127.0.0.1/", "https://192.168.1.1/", "https://[::1]/", "https://router.local/", "file:///C:/x", "nonsense"]) await assert.rejects(use("WebFetch", { url }), /public website|web address/, url);
    for (const ip of ["10.0.0.1", "172.20.0.1", "169.254.1.1", "::1", "fe80::1", "fd00::1", "::ffff:127.0.0.1"]) assert.ok(isPrivate(ip), ip);
    for (const ip of ["8.8.8.8", "172.32.0.1", "2606:4700::1111"]) assert.ok(!isPrivate(ip), ip);
    assert.equal(pageText('<style>x</style><h1>Top</h1><p>a &amp; b <a href="https://x.example/y">here</a></p><script>bad()</script>'), "# Top\n\na & b here (https://x.example/y)");
  });
});

// From here on with the real program.

const exe = findCodex();
const skip = !exe && "Codex isn't on this PC";

test("the check of a new version finds nothing wrong with this one", { skip, timeout: 120_000 }, () => probeCodex(exe!));

for (const { trigger, used, shutdown } of [
  { trigger: "spare", used: 0.95, shutdown: false },
  { trigger: "spare", used: 0.2, shutdown: false },
  { trigger: "spare", used: 0.95, shutdown: true },
  { trigger: "spare", used: 0.2, shutdown: true },
  { trigger: "manual", used: 0.2, shutdown: false },
] as const) {
  test(`Automatic ${trigger} run honors ${shutdown ? "shutdown" : "stop"} during quota refresh (usage ${used})`, { timeout: 30_000 }, async (t) => {
    const paths = tempPaths();
    const db = new Db(paths.db);
    const routines = new Routines(paths);
    const openai = await startMockOpenAi();
    const previousEndpoint = process.env.NIGHTSHIFT_TEST_CODEX;
    process.env.NIGHTSHIFT_TEST_CODEX = openai.url;
    const codex = new CodexAccount(paths.codex, () => {}, () => {});
    const signedIn = { ...codex.state, signedIn: true };
    t.mock.getter(codex, "state", () => signedIn);
    const now = Date.now();
    const quota = (used: number) => savePlan(db, {
      at: now, status: "allowed", type: null, resetsAt: null,
      windows: [{ name: "five_hour", used, resetsAt: now + hour / 2 }],
    }, "codex");
    const refreshing = Promise.withResolvers<void>();
    const refresh = Promise.withResolvers<void>();
    t.mock.method(codex, "fresh", async () => {
      refreshing.resolve();
      await refresh.promise;
      quota(used);
    });
    const runner = new Runner({ paths, db, routines, codex } as RunnerDeps);
    try {
      const { id } = routines.create({ name: "Stopped Automatic", provider: "auto", permissions: permissions() }, "[[say:unexpected launch]]");
      const gap = `spare:${id}`;
      if (trigger === "spare") db.setSetting(gap, String(now - 11 * hour));
      const previousGap = db.setting(gap);
      quota(0.2);
      const run = runner.queue(id, trigger);
      assert.ok(run);
      await refreshing.promise;
      const ending = shutdown ? runner.shutdown() : runner.stop(run.id);
      refresh.resolve();
      await ending;

      const ended = await until("the Automatic run to end", () => {
        const current = db.run(run.id);
        return current?.endedAt ? current : null;
      }, 10_000);
      assert.deepEqual([ended.status, ended.error], shutdown
        ? ["interrupted", "The app was closed during this run."]
        : ["stopped", null]);
      assert.equal(ended.provider, null, "the run stops before assigning a provider");
      assert.equal(openai.requests.length, 0);
      assert.equal(db.setting(gap), previousGap);
    } finally {
      refresh.resolve();
      await runner.shutdown();
      db.close();
      await openai.close();
      if (previousEndpoint === undefined) delete process.env.NIGHTSHIFT_TEST_CODEX;
      else process.env.NIGHTSHIFT_TEST_CODEX = previousEndpoint;
    }
  });
}

test("withdrawn Automatic spare quota leaves the next scheduler tick eligible", { skip, timeout: 150_000 }, async (t) => {
  const paths = tempPaths();
  const db = new Db(paths.db);
  const routines = new Routines(paths);
  const openai = await startMockOpenAi();
  const previousEndpoint = process.env.NIGHTSHIFT_TEST_CODEX;
  process.env.NIGHTSHIFT_TEST_CODEX = openai.url;
  const codex = new CodexAccount(paths.codex, () => {}, () => {});
  const signedIn = { ...codex.state, signedIn: true };
  t.mock.getter(codex, "state", () => signedIn);
  const now = Date.now();
  const quota = (used: number) => savePlan(db, {
    at: now, status: "allowed", type: null, resetsAt: null,
    windows: [{ name: "five_hour", used, resetsAt: now + hour / 2 }],
  }, "codex");
  const refresh = Promise.withResolvers<void>();
  const refreshing = Promise.withResolvers<void>();
  t.mock.method(codex, "fresh", async () => {
    if (refreshingFlag) return;
    refreshingFlag = true;
    refreshing.resolve();
    await refresh.promise;
    quota(0.95);
  });
  let refreshingFlag = false;
  let port = 0;
  const runner = new Runner({ paths, db, routines, codex, url: () => `http://127.0.0.1:${port}` } as RunnerDeps);
  const scheduler = new Scheduler(db, routines, runner);
  // Codex requires the MCP handshake even when the model only returns text.
  const app = createServer({ paths, db, routines, codex, runner, scheduler, port: () => port } as ServerDeps);
  const listening = Promise.withResolvers<void>();
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, (info) => {
    port = info.port;
    listening.resolve();
  });
  server.once("error", listening.reject);
  try {
    await listening.promise;
    db.setSetting("cleaned", String(now));
    for (const check of ["checkedCodex", "checkedCodexSubagents"]) db.setSetting(check, codexApproval(exe!));
    db.setSetting("providers", JSON.stringify({ codexModel: "gpt-mock" }));
    const { id } = routines.create({
      name: "Spare Codex", provider: "auto", spare: { gapHours: 10 }, permissions: permissions(),
    }, "[[say:spare success]]");
    const gap = `spare:${id}`;
    const previousGap = String(now - 11 * hour);
    db.setSetting(gap, previousGap);
    const runs = () => db.runsOf(id, 10);
    quota(0.2);

    scheduler.tick(now);
    await refreshing.promise;
    scheduler.tick();
    assert.equal(runs().length, 1, "an active run blocks duplicate dispatch");
    refresh.resolve();
    const withdrawn = await until("withdrawn spare run to stop", () => runs().find((r) => r.endedAt));
    assert.deepEqual([withdrawn.status, withdrawn.error, withdrawn.provider, openai.requests.length],
      ["stopped", "No spare window remains.", null, 0]);
    assert.equal(db.setting(gap), previousGap);

    quota(0.2);
    scheduler.tick();
    assert.equal(runs().length, 2, "restored quota can be used on the next tick");
    const launched = await until("restored spare run to end", () => runs().find((r) => r.id !== withdrawn.id && r.endedAt));
    const diagnostics = db.events(launched.id).slice(-8).map(({ kind, text }) => `${kind}: ${text}`).join("\n");
    assert.deepEqual([launched.status, launched.provider, launched.summary], ["succeeded", "codex", "spare success"],
      `Restored spare run ended with ${launched.error ?? "no recorded error"}.\n${diagnostics}`);
    assert.ok(openai.requests.length > 0);
    assert.equal(db.setting(gap), String(launched.startedAt));

    quota(0.2);
    scheduler.tick();
    assert.equal(runs().length, 2, "a genuine launch keeps its gap");
  } finally {
    refresh.resolve();
    scheduler.stop();
    await runner.shutdown();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    await openai.close();
    if (previousEndpoint === undefined) delete process.env.NIGHTSHIFT_TEST_CODEX;
    else process.env.NIGHTSHIFT_TEST_CODEX = previousEndpoint;
  }
});

test("Automatic dispatch uses Codex when it becomes ready during a Claude quota wait", { skip, timeout: 90_000 }, async (t) => {
  const paths = tempPaths();
  const db = new Db(paths.db);
  const routines = new Routines(paths);
  const openai = await startMockOpenAi();
  const previousEndpoint = process.env.NIGHTSHIFT_TEST_CODEX;
  process.env.NIGHTSHIFT_TEST_CODEX = openai.url;
  const codex = new CodexAccount(paths.codex, () => {}, () => {});
  const starting = codex.state;
  let signedIn: boolean | null = null;
  t.mock.getter(codex, "state", () => ({ ...starting, signedIn }));
  let looks = 0;
  t.mock.method(codex, "fresh", async () => {
    const attempt = ++looks;
    await Promise.resolve();
    if (attempt === 2) signedIn = true;
  });
  let port = 0;
  const runner = new Runner({ paths, db, routines, codex, url: () => `http://127.0.0.1:${port}` } as RunnerDeps);
  const scheduler = new Scheduler(db, routines, runner);
  const app = createServer({ paths, db, routines, codex, runner, scheduler, port: () => port } as ServerDeps);
  const listening = Promise.withResolvers<void>();
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, (info) => {
    port = info.port;
    listening.resolve();
  });
  server.once("error", listening.reject);
  try {
    await listening.promise;
    for (const check of ["checkedCodex", "checkedCodexSubagents"]) db.setSetting(check, codexApproval(exe!));
    db.setSetting("providers", JSON.stringify({ codexModel: "gpt-mock" }));
    const claudeReset = Date.now() + hour;
    markBlocked(db, "claude", claudeReset);
    const { id } = routines.create({
      name: "Automatic quota", provider: "auto", changes: "direct", permissions: permissions(),
    }, "[[say:Codex is ready]]");
    const run = runner.queue(id, "agent")!;
    assert.equal(run.status, "queued");
    assert.equal(run.notBefore, claudeReset);
    assert.equal(openai.requests.length, 0);

    runner.retry();
    assert.equal(looks, 1);
    assert.equal(db.run(run.id)?.status, "queued");
    await Promise.resolve();
    runner.retry();
    assert.equal(looks, 2);
    assert.equal(db.run(run.id)?.status, "queued");
    await Promise.resolve();
    runner.retry();
    assert.equal(db.run(run.id)?.status, "running");
    const ended = await until("Automatic quota run to end", () => {
      const current = db.run(run.id);
      return current?.endedAt ? current : null;
    });
    assert.deepEqual([ended.status, ended.provider, ended.summary], ["succeeded", "codex", "Codex is ready"], ended.error ?? undefined);
    assert.ok(openai.requests.length > 0);
    assert.equal(currentPlan(db)?.blockedUntil, claudeReset);
  } finally {
    scheduler.stop();
    await runner.shutdown();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    await openai.close();
    if (previousEndpoint === undefined) delete process.env.NIGHTSHIFT_TEST_CODEX;
    else process.env.NIGHTSHIFT_TEST_CODEX = previousEndpoint;
  }
});

describe("runs on Codex", { skip, concurrency: 2, timeout: 300_000 }, () => {
  const root = tempDir();
  const work = path.join(root, "my work");
  const secret = path.join(root, "secret.txt");
  const at = (file: string) => path.join(work, file);
  const tool = (name: string, input: object) => `[[tool:${name} ${JSON.stringify(input)}]]`;
  const own = (name: string, input: object) => tool(`mcp__nightshift__${name}`, input);
  const read = (file: string) => tool("Read", { file_path: file });
  const write = (file: string) => tool("Write", { file_path: file, content: "made it" });
  const mine = (name: string) => openai.requests.filter((r) => r.userText.includes(`Routine: ${name}`));
  const create = async (name: string, instructions: string, more: object = {}) =>
    (await app.api("POST", "/routines", { name, instructions, folder: work, permissions: permissions(), notify: "always", provider: "codex", ...more })).id as string;
  let app: TestApp, claude: MockApi, openai: MockOpenAi;

  before(async () => {
    if (skip) return;
    fs.mkdirSync(work);
    fs.writeFileSync(at("a.txt"), "alpha contents");
    fs.writeFileSync(at("AGENTS.md"), "PROJECT-NOTES");
    fs.writeFileSync(secret, "TOP-SECRET");
    [claude, openai] = await Promise.all([startMockApi(), startMockOpenAi()]);
    app = await startApp(path.join(root, "data"), claude.url, { NIGHTSHIFT_TEST_CODEX: openai.url, NIGHTSHIFT_CODEX: exe! });
    await app.api("PUT", "/claude", { model: null, runsAtOnce: 5, dailyTokens: 0 });
    await app.api("PUT", "/providers", { provider: "claude", codexModel: "gpt-mock" });
    await until("Codex to be ready", async () => (await app.api("GET", "/state")).codex.account.signedIn);
  });
  after(async () => {
    app?.child.kill();
    await Promise.all([claude?.close(), openai?.close()]);
  });

  test("the rules hold, its own tools are gone, and it reports", async () => {
    const steps = [
      read(at("a.txt")), read(secret), write(at("new.txt")), write(path.join(root, "outside.txt")),
      tool("PowerShell", { command: "Get-Date -Year 2001 -Format yyyy" }), tool("PowerShell", { command: "whoami" }),
      own("add_memory", { note: "alpha was read" }), own("finish_run", { headline: "Did it", summary: "All of it", needs_user: false }),
    ];
    const run = await app.run(await create("Worker", steps.join(" "), { permissions: permissions({ ...EDIT, commands: [{ match: "Get-Date *", answer: "allow" }] }) }));
    assert.deepEqual([run.status, run.headline, run.summary, run.provider, run.model, run.toolCalls, run.blocked], ["succeeded", "Did it", "All of it", "codex", "gpt-mock", 8, 3], JSON.stringify(run));
    assert.equal(fs.readFileSync(at("new.txt"), "utf8"), "made it");
    assert.ok(!fs.existsSync(path.join(root, "outside.txt")));
    const last = mine("Worker").at(-1)!;
    assert.match(last.results, /alpha contents[\s\S]*Not allowed by the user's rules[\s\S]*2001/);
    assert.ok(!/TOP-SECRET|PROJECT-NOTES/.test(JSON.stringify(openai.requests)));
    assert.ok(run.tokensIn >= mine("Worker").length * 100, `${run.tokensIn} tokens`);
    assert.equal(claude.requests.filter((r) => r.userText.includes("Routine: Worker")).length, 0);
    assert.match((await app.api("GET", `/routines/${run.routineId}`)).memory, /alpha was read/);
  });

  test("ask-first actions wait for you, and a no is passed on", async () => {
    const id = await create("Asker", [write(at("yes.txt")), write(at("no.txt")), "[[say:done]]"].join(" "), { permissions: permissions(ASK) });
    const { id: runId } = await app.api("POST", `/routines/${id}/run`);
    for (const [file, allow] of [["yes.txt", true], ["no.txt", false]] as const) {
      const item = await until(file, async () => (await app.api("GET", "/state")).inbox.find((i: any) => i.runId === runId && i.answer === "pending" && i.body.includes(file)));
      assert.ok(!fs.existsSync(at(file)));
      await app.api("POST", `/inbox/${item.id}/answer`, { allow });
    }
    const run = await app.ended(runId);
    assert.deepEqual([run.status, run.summary, fs.existsSync(at("yes.txt")), fs.existsSync(at("no.txt"))], ["succeeded", "done", true, false], JSON.stringify(run));
    assert.match(mine("Asker").at(-1)!.results, /The user didn't approve this/);
  });

  test("a reply carries on the same conversation, also if the setting has changed", async () => {
    const id = await create("Talker", `${read(at("a.txt"))} [[say:first answer]]`);
    const first = await app.run(id);
    assert.equal(first.summary, "first answer", JSON.stringify(first));
    const next = await app.ended((await app.api("POST", `/runs/${first.id}/reply`, { text: "And this [[say:second answer]]" })).id);
    assert.deepEqual([next.status, next.summary, next.sessionId, next.provider], ["succeeded", "second answer", first.sessionId, "codex"], JSON.stringify(next));
    assert.ok(mine("Talker").at(-1)!.userText.includes("And this"), "the whole conversation went along");
  });

  test("automatic goes to Codex at once when Claude's sign-in is refused, or its limit turns out to be used up", { skip: noClaude }, async () => {
    const asked = (name: string) => claude.requests.filter((r) => r.userText.includes(`Routine: ${name}`)).length;
    claude.trouble = "signin";
    const refused = await app.run(await create("Refused", "[[trouble:0]] [[say:made it]]", { provider: "auto" }));
    assert.deepEqual([refused.status, refused.summary, refused.provider, asked("Refused") > 0], ["succeeded", "made it", "codex", true], JSON.stringify(refused));
    assert.equal((await app.api("GET", "/state")).claude.account.signedIn, false, "so you can sign in again");
    const after = await app.run(await create("After that", "[[say:hi]]", { provider: "auto" }));
    assert.deepEqual([after.status, after.provider, asked("After that")], ["succeeded", "codex", 0], JSON.stringify(after));
    fs.mkdirSync(path.join(root, "data-claude"), { recursive: true });
    fs.writeFileSync(path.join(root, "data-claude", ".credentials.json"), "{}"); // what signing in again changes

    claude.trouble = "limit";
    const run = await app.run(await create("Either", "[[trouble:0]] [[say:made it]]", { provider: "auto" }));
    assert.deepEqual([run.status, run.summary, run.provider], ["succeeded", "made it", "codex"], JSON.stringify(run));
    const state = await app.api("GET", "/state");
    assert.ok(state.claude.plan.blockedUntil, "and it's remembered");
    const next = await app.run(await create("Next one", "[[say:hi]]", { provider: "auto" }));
    assert.deepEqual([next.status, next.provider], ["succeeded", "codex"], JSON.stringify(next));
    assert.equal(claude.requests.filter((r) => r.userText.includes("Routine: Next one")).length, 0);
  });
});
