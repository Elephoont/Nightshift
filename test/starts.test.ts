// Everything else that starts a routine or tells you something: this PC, GitHub, plan left over, other programs and other PCs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { buildBrief } from "../src/brief.ts";
import { APP_ROOT } from "../src/config.ts";
import { GitHub } from "../src/github.ts";
import { PcChanges, PcEvents, type Snapshot } from "../src/pc.ts";
import { Scheduler } from "../src/scheduler.ts";
import { Servers } from "../src/servers.ts";
// @ts-expect-error A plain script, because it runs on a server that has no TypeScript.
import { judge, online, parseList, withKey } from "../server-watch/linux.mjs";
import { spareNow, tight } from "../src/spare.ts";
import { byRoutines, checkStarts, MAX_STARTS, planText, readCause, startCause, startTime } from "../src/start.ts";
import { Db } from "../src/store/db.ts";
import { Routines } from "../src/store/routines.ts";
import type { GitHubTrigger, PcTrigger } from "../src/types.ts";
import { skip, startApp, type TestApp } from "./app.ts";
import { EDIT, permissions, tempDir, tempPaths, until } from "./helpers.ts";
import { type MockApi, startMockApi } from "./mock-api.ts";

const HOUR = 3_600_000;
const MINUTE = 60_000;

describe("plan left over", () => {
  const now = Date.now();
  const plan = (five: [number, number] | null, week: [number, number] | null) => ({ windows: [...(five ? [{ name: "five_hour", used: five[0], resetsAt: now + five[1] * HOUR }] : []), ...(week ? [{ name: "seven_day", used: week[0], resetsAt: now + week[1] * HOUR }] : [])] });
  test("only near the end of a limit, and only with enough left of both", () => {
    const spare = (...args: Parameters<typeof plan>) => spareNow(plan(...args), now) !== null;
    assert.equal(spareNow(null, now), null);
    assert.ok(spare([0.3, 0.5], null));
    assert.ok(!spare([0.3, 2], null), "too early");
    assert.ok(!spare([0.85, 0.5], null), "nearly used up");
    assert.ok(!spare([0.3, -1], null), "over already");
    assert.ok(!spare([0.1, 0.5], [0.6, 84]), "the week is ahead: 60% used halfway");
    assert.ok(spare([0.1, 0.5], [0.4, 84]));
    assert.ok(spare(null, [0.7, 20]), "the last day of the week");
    assert.ok(!spare([0.85, 3], [0.7, 20]) && !spare(null, [0.95, 20]));
    assert.ok(tight(plan([0.8, 3], null), now) && !tight(plan([0.5, 3], [0.5, 50]), now));
  });

  test("routines may start others while there's enough of your plan left, and not too often", () => {
    const at = (five: [number, number] | null, week: [number, number] | null, wait = false) => startTime(plan(five, week), wait, now);
    assert.equal(startTime(null, false, now), null);
    assert.equal(at([0.5, 2], [0.5, 50]), null);
    assert.throws(() => at([0.8, 2], null), /80% of the user's 5-hour limit[\s\S]*wait_for_limit/);
    assert.equal(at([0.8, 2], [0.5, 50], true), now + 2 * HOUR + MINUTE);
    assert.equal(at([0.8, -1], null), null, "it has started again");
    assert.throws(() => at([0.1, 2], [0.9, 50], true), /weekly limit/, "waiting for the 5-hour limit doesn't help then");
    assert.match(planText({ at: now, ...plan([0.42, 2], [0.1, 50]) }, now), /5-hour limit: 42% used[\s\S]*Weekly limit: 10% used/);
    assert.match(planText(null, now), /Nothing is known/);
    assert.match(planText(null, now, "Codex"), /Codex only mentions them/);
    const codex = planText({ at: now, ...plan([0.42, 2], null) }, now, "Codex");
    assert.match(codex, /5-hour limit: 42% used[\s\S]*everything the user does with Codex/);
    assert.doesNotMatch(codex, /Claude/);

    const runs = (n: number, trigger: "agent" | "manual", createdAt = now - HOUR) => Array.from({ length: n }, () => ({ trigger, createdAt }));
    checkStarts([...runs(MAX_STARTS - 1, "agent"), ...runs(20, "manual"), ...runs(20, "agent", now - 25 * HOUR)], now);
    assert.throws(() => checkStarts(runs(MAX_STARTS, "agent"), now), /which is the limit/);
    assert.deepEqual(readCause(startCause("run-1", "one\ntwo ")), { runId: "run-1", note: "one\ntwo" });

    // What you had Claude start for you doesn't count, but one run can't go on starting another.
    const triggers: Record<string, "chat" | "after"> = { "my-chat": "chat", review: "after" };
    const by = (runId: string) => ({ trigger: "agent" as const, cause: startCause(runId, "Go") });
    const all = [by("review"), by("my-chat"), by(""), by("cleaned-up"), { trigger: "agent" as const, cause: null }, { trigger: "manual" as const, cause: null }];
    const counted = (asking?: string) => byRoutines(all, (id) => triggers[id], asking).map((r) => all.indexOf(r as (typeof all)[number]));
    assert.deepEqual([counted(), counted("my-chat")], [[0, 3, 4], [0, 1, 3, 4]]);
  });

  test("starts the one that waited longest, once nothing else runs", () => {
    const paths = tempPaths();
    const db = new Db(paths.db);
    const routines = new Routines(paths);
    const queued: string[] = [];
    let tickAt = now;
    const runner = {
      paused: false, tidy: async () => {}, isBusy: () => false, emit: () => true, retry() {},
      queue(id: string, trigger: "spare") {
        queued.push(id);
        db.setSetting(`spare:${id}`, String(tickAt));
        return db.addRun({ routineId: id, routineName: id, trigger, model: "m" });
      },
    };
    const scheduler = new Scheduler(db, routines, runner as any);
    const make = (name: string) => routines.create({ name, spare: { gapHours: 10 } }, "x").id;
    const a = make("A"), b = make("B");
    // Older than both, but Codex has no capacity reading.
    routines.create({ name: "Waiting", provider: "codex", spare: { gapHours: 10 } }, "x");
    db.setSetting(`spare:${a}`, "1");
    db.setSetting(`spare:${b}`, "2");
    const done = () => db.activeRuns().forEach((r) => db.updateRun(r.id, { status: "succeeded", endedAt: now }));
    const tick = (at: number) => scheduler.tick((tickAt = at));
    tick(now);
    assert.deepEqual(queued, [], "nothing known yet");
    db.setSetting("plan", JSON.stringify({ at: now, status: "allowed", type: null, resetsAt: null, ...plan(null, [0.2, 23]) }));
    tick(now);
    tick(now + 1);
    assert.deepEqual(queued, [a]);
    done();
    tick(now + 2);
    done();
    tick(now + 3);
    assert.deepEqual(queued, [a, b]);
    tick(now + 11 * HOUR);
    assert.deepEqual(queued, [a, b, a]);
    scheduler.stop();
    db.close();
  });
});

describe("this PC", { concurrency: true }, () => {
  const look = (change: Partial<Snapshot>): Snapshot => ({ idle: 0, locked: false, running: [], crashes: [], ...change });
  const on = (event: PcTrigger["event"], program: string | null = null): PcTrigger => ({ event, program, idleMinutes: 10, gapMinutes: 60 });

  test("notices leaving, coming back, and programs that close or crash", () => {
    const wanted = new Map([["idle", on("idle")], ["unlock", on("unlock")], ["close", on("close", "Blender.exe")], ["crash", on("crash", "game")], ["any", on("crash")]]);
    const changes = new PcChanges();
    const ids = (change: Partial<Snapshot>) => changes.step(look(change), wanted).map((f) => f.id);
    assert.deepEqual(ids({ idle: 599, running: ["blender.exe"] }), []);
    assert.deepEqual(ids({ idle: 601, locked: true, running: ["blender.exe"] }), ["idle"]);
    assert.deepEqual(ids({ idle: 900, locked: true }), ["close"], "once per time you're away");
    assert.deepEqual(ids({}), ["unlock"]);
    assert.deepEqual(ids({ idle: 700 }), ["idle"]);
    const crash = { program: "GAME.exe", hang: false, version: "1.0", module: "gpu.dll", at: "10:00" };
    const [one, two] = changes.step(look({ crashes: [crash, { ...crash, program: "other.exe", hang: true }] }), wanted);
    assert.deepEqual([one.what, two.what.split("\n").length], ["GAME.exe 1.0 crashed in gpu.dll at 10:00.", 2]);
  });

  test("the real script sees a program close", { skip: process.platform !== "win32", timeout: 50_000 }, async () => {
    const program = path.join(tempDir(), "nightshift-probe.exe");
    fs.copyFileSync(path.join(process.env.SystemRoot!, "System32", "PING.EXE"), program);
    const child = spawn(program, ["-n", "9", "127.0.0.1"], { windowsHide: true, stdio: "ignore" });
    const seen: string[] = [];
    const pc = new PcEvents((id, what) => seen.push(`${id}: ${what}`));
    pc.sync(new Map([["r", on("close", "nightshift-probe.exe")]]));
    await until("it to close", () => seen.length);
    assert.deepEqual([seen, pc.problem, child.exitCode !== null], [["r: nightshift-probe.exe was closed."], null, true]);
    pc.close();
  });
});

describe("GitHub", () => {
  test("starts with what's new, once, and leaves out strangers", async () => {
    const issues: any[] = [], runs: any[] = [], asked: string[] = [];
    const old = { author_association: "OWNER", created_at: new Date(Date.now() - HOUR).toISOString(), user: { login: "me" } };
    issues.push({ ...old, number: 1, title: "Old one", html_url: "u1" });
    const server = http.createServer((req, res) => {
      asked.push(req.url!);
      const url = req.url!.split("?")[0];
      const answer = url.endsWith("/issues") ? issues : url.endsWith("/runs") ? { workflow_runs: runs } : url.endsWith("/jobs") ? { jobs: [{ id: 5, name: "build", conclusion: "failure", steps: [{ name: "npm test", conclusion: "failure" }] }] } : null;
      if (url.endsWith("/logs")) return res.end("2026-01-01T00:00:00.0Z boom at line 7\n");
      if (!answer) return res.writeHead(404).end("{}");
      res.end(JSON.stringify(answer));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    process.env.NIGHTSHIFT_TEST_GITHUB = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const db = new Db(tempPaths().db);
    const github = new GitHub(db, { get: () => "t" } as any);
    delete process.env.NIGHTSHIFT_TEST_GITHUB;
    const t: GitHubTrigger = { repo: "me/app", events: ["issues", "failures"], from: "members" };
    const got: string[] = [];
    let free = true;
    let at = Date.now();
    const check = (trigger = t) => github.check("r", trigger, (at += 6 * MINUTE), (what) => free && !!got.push(what));

    await check();
    assert.equal(got.length, 0, "what's there already isn't news");
    const fresh = { ...old, created_at: new Date(Date.now() + 5_000).toISOString() };
    issues.unshift({ ...fresh, number: 2, title: "It breaks", html_url: "u2", body: "When I click" }, { ...fresh, number: 3, title: "Spam", author_association: "NONE" }, { ...fresh, number: 4, title: "A pull request", pull_request: {} });
    runs.push({ id: 9, run_attempt: 1, name: "CI", updated_at: fresh.created_at, head_branch: "main", head_commit: { message: "Try\n\nmore" }, html_url: "u9", repository: { full_name: "me/app" }, head_repository: { full_name: "me/app" } }, { id: 10, run_attempt: 1, updated_at: fresh.created_at, repository: { full_name: "me/app" }, head_repository: { full_name: "them/app" } });
    free = false;
    await check();
    free = true;
    await check();
    assert.equal(got.length, 1);
    for (const part of ["#2 by me: It breaks", "When I click", 'The build "CI" failed on main', 'at the step "npm test"', "boom at line 7"]) assert.ok(got[0].includes(part), part);
    for (const part of ["Spam", "A pull request", "Old one", "2026-01-01T"]) assert.ok(!got[0].includes(part), part);
    await check();
    assert.equal(got.length, 1);
    const before = asked.length;
    await github.check("r", t, at + 1_000, () => true);
    assert.equal(asked.length, before, "not too often");
    await check({ ...t, repo: "me/gone", events: ["pulls"] });
    assert.match(github.trouble.get("r")!, /doesn't know this repository/);
    server.close();
    db.close();
  });
});

describe("other PCs", () => {
  const setUp = () => {
    const db = new Db(tempPaths().db);
    const servers = new Servers(db, "ui", () => {});
    const t0 = Date.now();
    let sent = 0;
    const report = (ok: boolean, minutes: number, key = servers.key) => {
      const body = JSON.stringify({ name: "BOX", at: t0 + minutes * MINUTE + ++sent, everyMinutes: 5, checks: [{ name: "Pin Bot", ok, text: ok ? "Fine" : "It stopped." }] });
      return servers.receive(body, createHmac("sha256", key).update(body).digest("hex"), t0 + minutes * MINUTE).status;
    };
    const titles = () => db.inbox().map((i) => i.title).reverse();
    return { db, servers, t0, report, titles };
  };

  test("tells you once when something stops, and when it works again", () => {
    const { db, report, titles, t0 } = setUp();
    assert.equal(report(true, 0, "wrong"), 403);
    assert.equal(report(false, 0), 200);
    assert.deepEqual(titles(), [], "it may just be restarting");
    [5, 10, 15].forEach((m) => report(false, m));
    assert.deepEqual(titles(), ["Pin Bot has a problem"]);
    assert.match(buildBrief(db, [], 0, t0)!.body, /On your other PCs[\s\S]*Pin Bot: It stopped\./);
    [20, 25].forEach((m) => report(true, m));
    assert.deepEqual(titles(), ["Pin Bot has a problem", "Pin Bot works again"]);
    db.close();
  });

  test("notices when a PC goes quiet, but not after sleeping itself", () => {
    const { db, servers, t0, report, titles } = setUp();
    report(true, 0);
    const tickTo = (from: number, to: number) => {
      for (let m = from; m <= to; m++) servers.look(t0 + m * MINUTE);
    };
    tickTo(0, 14);
    servers.look(t0 + 500 * MINUTE); // this PC was asleep
    tickTo(500, 510);
    assert.deepEqual(titles(), []);
    tickTo(511, 520);
    assert.deepEqual(titles(), ["Nothing heard from BOX"]);
    report(true, 521);
    assert.deepEqual(titles(), ["Nothing heard from BOX", "BOX is back"]);
    db.close();
  });

  test("the Linux script judges what pm2 says, and only opens the door for itself", () => {
    const now = Date.now();
    const app = (change: object = {}, status = "online") => ({ name: "Reggie", pid: 20, pm2_env: { status, restart_time: 3, pm_uptime: now - HOUR, ...change } });
    const yes = () => true;
    assert.equal(judge(app(), {}, now, yes), null);
    assert.match(judge(app(), {}, now, () => false), /no connection/);
    assert.match(judge(app({}, "errored"), {}, now, yes), /pm2 says: errored/);
    assert.match(judge(undefined, {}, now, yes), /any more/);
    const seen = {};
    judge(app(), seen, now, yes);
    assert.equal(judge(app({ restart_time: 7 }), seen, now + MINUTE, yes), null);
    assert.match(judge(app({ restart_time: 8 }), seen, now + 2 * MINUTE, yes), /5 times/);
    assert.equal(judge(app({ restart_time: 0 }), seen, now + 3 * MINUTE, yes), null, "you reset the counter");
    assert.equal(judge(app({ restart_time: 1, pm_uptime: now }), {}, now, () => false), null, "still starting");

    assert.deepEqual([parseList('>>>> [PM2] note\n[{"name":"a"}]'), parseList("[]\n")], [[{ name: "a" }], []]);
    assert.throws(() => parseList("nothing"));

    // 20 is npm, and the bot is its child 21. 30 is something else.
    const files: Record<string, string> = { "/proc/20/stat": "20 (npm (x) y) S 1 0", "/proc/21/stat": "21 (node) S 20 0", "/proc/30/stat": "30 (node) S 1 0", "/proc/20/net/tcp6": "", "/proc/20/net/tcp": "head\n 0: 0100007F:A000 01020304:01BB 01 0:0 0:0 0 1000 0 555 1\n 1: 0100007F:A001 01020304:0050 01 0:0 0:0 0 1000 0 556 1" };
    files["/proc/30/net/tcp"] = files["/proc/20/net/tcp"];
    const fake = (fd: string) => ({ list: (p: string) => (p === "/proc" ? ["20", "21", "30", "self"] : p === "/proc/21/fd" ? ["7"] : []), read: (p: string) => files[p] ?? assert.fail(), link: () => fd });
    assert.deepEqual([online(20, fake("socket:[555]")), online(20, fake("socket:[556]")), online(30, fake("socket:[555]"))], [true, false, false]);

    const first = withKey("ssh-rsa AAA me", "restrict ssh-ed25519 B nightshift-server-watch");
    assert.equal(first, "ssh-rsa AAA me\nrestrict ssh-ed25519 B nightshift-server-watch\n");
    assert.equal(withKey(first, null), "ssh-rsa AAA me\n");
  });

  test("a report can't be sent twice", () => {
    const { db, servers } = setUp();
    const body = JSON.stringify({ name: "BOX", at: 1000, everyMinutes: 5, checks: [] });
    const signature = createHmac("sha256", servers.key).update(body).digest("hex");
    assert.deepEqual([servers.receive(body, signature).status, servers.receive(body, signature).status], [200, 409]);
    db.close();
  });
});

describe("in the running app", { skip, concurrency: true, timeout: 300_000 }, () => {
  const data = path.join(tempDir(), "data");
  let app: TestApp, api: MockApi;
  // Answers like the server would, or fails like ssh does.
  const ssh = path.join(tempDir(), "ssh.cjs");
  fs.writeFileSync(ssh, `const a = process.argv.slice(2);
if (a.at(-1) !== "bots.example" || a[a.indexOf("-l") + 1] !== "me") { console.error("me@x: Permission denied (publickey)."); process.exit(255); }
console.log(JSON.stringify({ name: "vps", at: Date.now(), everyMinutes: 5, checks: [{ name: "Reggie", ok: true, text: "It runs and is online." }] }));`);
  before(async () => {
    if (skip) return;
    api = await startMockApi();
    app = await startApp(data, api.url, { NIGHTSHIFT_LAN_PORT: "0", NIGHTSHIFT_TEST_SSH: ssh });
    await app.api("PUT", "/claude", { model: null, runsAtOnce: 4, dailyTokens: 0 });
  });
  after(async () => {
    app?.child.kill();
    await api?.close();
  });
  const create = async (name: string, instructions: string, more: object = {}): Promise<string> => (await app.api("POST", "/routines", { name, instructions, permissions: permissions(), notify: "always", ...more })).id;
  const report = (headline: string, needs_user = false) => `[[tool:mcp__nightshift__finish_run ${JSON.stringify({ headline, summary: `${headline} in full`, needs_user })}]]`;
  const runs = async (id: string) => (await app.api("GET", `/routines/${id}`)).runs;

  test("another program starts a routine with its address, here and from the network once that's on", async () => {
    const id = await create("Gadget", report("Lights on"), { web: true });
    const closed = await create("Closed", report("No"));
    const { here, network } = (await app.api("GET", `/routines/${id}`)).address;
    assert.equal(network, null);
    const get = async (url: string, init?: RequestInit) => (await fetch(url, init)).status;
    assert.equal(await get(here.replace(/.$/, (c: string) => (c === "0" ? "1" : "0"))), 403);
    assert.equal(await get(here.replace("gadget", closed)), 403);
    assert.equal(await get(here, { headers: { origin: "http://evil.example" } }), 403);
    assert.equal(await get(here, { method: "POST", body: "The door opened" }), 202);
    await until("the run", async () => (await runs(id))[0]?.endedAt);
    assert.equal((await runs(id))[0].trigger, "web");
    assert.ok(api.requests.some((r) => r.userText.includes("The door opened") && r.userText.includes("another program of the user's asked")));

    await app.api("PUT", "/network", { on: true });
    const lan = (await app.api("GET", `/routines/${id}`)).address.network.replace(/\/\/[^:]+/, "//127.0.0.1");
    assert.equal(await get(lan), 202);
    assert.deepEqual([await get(new URL("/api/state", lan).href), await get(new URL("/", lan).href, { headers: { cookie: app.cookie } })], [404, 404], "nothing else is there");
    await until("the second run", async () => (await runs(id))[0]?.endedAt && (await runs(id)).length === 2);

    // The script for the other PC, looking at a service that isn't there. It makes no task.
    const { network: n } = await app.api("GET", "/state");
    const folder = tempDir();
    fs.writeFileSync(path.join(folder, "watch.json"), JSON.stringify({ everyMinutes: 5, programs: [{ name: "Ghost", service: "NightshiftNoSuchService" }] }));
    const code = await new Promise((resolve) => spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(APP_ROOT, "server-watch", "server-watch.ps1"), "-Config", path.join(folder, "watch.json"), "-NoTask", "-Connect", n.code.replace(/\/\/[^:]+/, "//127.0.0.1")], { windowsHide: true, stdio: "ignore" }).once("exit", resolve));
    assert.equal(code, 0);
    const server = (await app.api("GET", "/state")).network.servers.find((s: any) => s.name !== "vps");
    assert.deepEqual([server.checks[0].name, server.checks[0].ok, server.checks[0].text], ["Ghost", false, "Its service, NightshiftNoSuchService, isn't on this PC."]);
    await app.api("PUT", "/network", { on: false });
    await assert.rejects(fetch(lan));
  });

  test("a routine after another one can wait for trouble, and sees what it changed", async () => {
    const project = tempDir();
    fs.writeFileSync(path.join(project, "a.txt"), "one\n");
    const first = await create("Fixer", `[[tool:Write {"file_path":"fix.txt","content":"the fix"}]] ${report("Fixed it")}`, { folder: project, changes: "ask", permissions: permissions(EDIT) });
    const review = await create("Reviewer", report("Looks good"), { after: first, folder: project });
    const blind = await create("Elsewhere", report("Hm"), { after: first });
    const needed = await create("Only if needed", report("x"), { after: first, afterWhen: "needed" });
    const failed = await create("Only if failed", report("Saw the failure"), { after: first, afterWhen: "failed" });
    await app.run(first);
    await until("both to finish", async () => (await runs(review))[0]?.endedAt && (await runs(blind))[0]?.endedAt);
    const prompt = (name: string) => api.requests.find((r) => r.userText.includes(`Routine: ${name}`))!.userText;
    assert.ok(prompt("Reviewer").includes("### fix.txt (added)") && prompt("Reviewer").includes("+the fix"));
    assert.ok(!prompt("Elsewhere").includes("the fix"), "it may not read that folder");
    assert.deepEqual([(await runs(needed)).length, (await runs(failed)).length], [0, 0]);

    await app.api("PUT", `/routines/${first}`, { name: "Fixer", instructions: "[[fail:400]]", permissions: permissions() });
    await app.run(first);
    await until("the one for failures", async () => (await runs(failed))[0]?.endedAt);
    assert.ok(prompt("Only if failed").includes("It didn't finish:"));
    assert.equal((await runs(review)).length, 1);
  });

  test("asks a Linux server over SSH, with a key of its own", async () => {
    const linux = async () => (await app.api("GET", "/state")).network;
    assert.equal((await linux()).key, null);
    await app.api("POST", "/remotes/key");
    assert.match((await linux()).key, /^ssh-ed25519 [A-Za-z0-9+/]+$/);
    await assert.rejects(app.api("POST", "/remotes", { address: "-oProxyCommand=calc@x" }), /user@server/);
    await assert.rejects(app.api("POST", "/remotes", { address: "me@elsewhere.example" }), /doesn't let Nightshift in/);
    await app.api("POST", "/remotes", { address: "me@bots.example" });
    const vps = async () => (await linux()).servers.find((s: any) => s.name === "vps");
    assert.deepEqual([(await vps()).address, (await vps()).checks[0].name], ["me@bots.example", "Reggie"]);
    await app.api("DELETE", "/servers/vps");
    assert.equal(await vps(), undefined);
  });

  test("says what's wrong with a trigger", async () => {
    await assert.rejects(create("Bad", "x", { github: { repo: "nope", events: ["issues"] } }), /octocat/);
    await assert.rejects(create("Bad", "x", { github: { repo: "a/b", events: [] } }), /at least one/);
    const named = (...people: string[]) => ({ github: { repo: "a/b", events: ["updates"], from: "named", people } });
    await assert.rejects(create("Bad", "x", named()), /at least one GitHub account/);
    await assert.rejects(create("Bad", "x", named("-x", "ok")), /like octocat, not -x\./);
    const friends = await create("Friends", "x", { ...named("@Octocat", "octocat", "https://github.com/some-bot[bot]"), enabled: false });
    assert.deepEqual((await app.api("GET", `/routines/${friends}`)).github, { repo: "a/b", events: ["updates"], from: "named", people: ["octocat", "some-bot[bot]"] });
    await assert.rejects(create("Bad", "x", { pc: { event: "close" } }), /blender/);
    const id = await create("Pasted", "x", { github: { repo: "https://github.com/a/b.git", events: ["pulls"] }, enabled: false });
    assert.equal((await app.api("GET", `/routines/${id}`)).github.repo, "a/b");
  });
});
