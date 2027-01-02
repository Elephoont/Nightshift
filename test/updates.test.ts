// Updating from inside the app, up to where the real installer takes over (see install.test.ts), and questions.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { childOf } from "../src/create.ts";
import { APP_ROOT } from "../src/config.ts";
import { appLog, fullRunLog } from "../src/history.ts";
import { buildPrompt } from "../src/prompt.ts";
import { answerText, parseQuestions } from "../src/questions.ts";
import { ASSET, trackedReleasePaths } from "../src/release-update.ts";
import { Runner } from "../src/runner.ts";
import { Db } from "../src/store/db.ts";
import { parseRoutine, Routines } from "../src/store/routines.ts";
import { ITEMS, nextReleaseLook, smokeReason, testsAtOnce, Updater } from "../src/updates.ts";
import { skip, startApp } from "./app.ts";
import { permissions, tempDir, tempPaths, until } from "./helpers.ts";
import { startMockApi } from "./mock-api.ts";

function setUp() {
  const base = tempDir();
  const [app, source] = ["app-1", "source"].map((n) => path.join(base, n));
  for (const folder of [app, source]) {
    fs.mkdirSync(path.join(folder, "src"), { recursive: true });
    fs.writeFileSync(path.join(folder, "package.json"), JSON.stringify({ name: "nightshift-personal", version: "1.0.0" }));
    fs.writeFileSync(path.join(folder, "src", "a.ts"), "one\ntwo\n");
  }
  const paths = tempPaths();
  const db = new Db(paths.db);
  const routines = new Routines(paths);
  const runner = new Runner({ paths, db, routines } as any);
  const updater = new Updater({ paths, db, runner, routines, app, source, installed: true });
  return { app, source, paths, db, routines, runner, updater };
}

test("the tests of an update leave half of the PC free, and still run side by side on a small one", () => {
  assert.deepEqual([1, 2, 4, 7, 16].map(testsAtOnce), [2, 2, 2, 3, 8]);
});

test("a failed update starts a routine to fix it, but not forever", async () => {
  const { source, db, routines, runner, updater } = setUp();
  db.setSetting("paused", "yes"); // runs stay queued, so nothing really starts
  fs.writeFileSync(path.join(source, "src", "a.ts"), "new");
  routines.create({ name: "Plain" }, "x");
  const { id } = routines.create({ name: "Keeper", updates: "allow" }, "x");
  const settle = () => new Promise((r) => setTimeout(r, 50));
  const runs = () => db.runsOf(id, 50);
  const end = (runId: string) => db.updateRun(runId, { status: "succeeded", endedAt: Date.now() });
  /** This app has no Node of its own to copy, so every update fails. */
  const fail = async (runId: string | null) => {
    updater.start(updater.prepare().id, runId ? { runId, routineId: id } : null);
    await until("it to give up", () => !updater.busy);
    await settle();
    return runs()[0];
  };

  let last = await fail(null);
  assert.deepEqual([runs().length, last.trigger, last.status], [1, "update", "queued"]);
  assert.match(last.cause!, /only for fixing that[\s\S]*try 1 of 3/);
  assert.match(db.inbox()[0].body, /Keeper is started to fix it, try 1 of 3/);
  assert.match(db.unusedReplies(id)[0].text, /wasn't installed/, "it's told what went wrong");
  for (const n of [2, 3]) {
    end(last.id);
    last = await fail(last.id);
    assert.deepEqual([runs().length, last.cause!.includes(`try ${n} of 3`)], [n, true]);
  }
  end(last.id);
  await fail(last.id);
  assert.equal(runs().length, 3, "enough is enough");
  assert.match(db.inbox()[0].body, /tried to fix it 3 times in a row/);

  // Another run's update starts counting again. While the routine is busy, the fix waits.
  const own = db.addRun({ routineId: id, routineName: "Keeper", trigger: "manual", model: "m" });
  await fail(own.id);
  assert.equal(runs().length, 4);
  end(own.id);
  runner.emit("change");
  assert.deepEqual([runs().length, runs()[0].trigger, runs()[0].cause!.includes("try 1 of 3")], [5, "update", true]);
  runner.emit("change");
  end(runs()[0].id);
  runner.emit("change");
  assert.equal(runs().length, 5, "only once");

  updater.fixes = false;
  await fail(null);
  assert.equal(runs().length, 5);
  updater.fixes = true;
  routines.change(id, { enabled: false });
  await fail(null);
  assert.equal(runs().length, 5, "one you've turned off stays off");
  assert.match(db.inbox()[0].body, /none was started/);
  updater.close();
  db.close();
});

for (const alreadyQueued of [true, false]) {
  test(`update fix gets the failure once ${alreadyQueued ? "after a queued run reads the notice" : "when the routine is idle"}`, (t) => {
    const { paths, db, routines, runner, updater } = setUp();
    t.after(() => { updater.close(); db.close(); });
    db.setSetting("paused", "yes");
    const routine = routines.create({ name: "Keeper", updates: "allow" }, "x");
    const queued = alreadyQueued ? runner.queue(routine.id, "manual") : null;
    const prompt = (run: NonNullable<typeof queued>) => buildPrompt({
      routine, policy: { permissions: routine.permissions, folder: paths.data, forbidden: [], locked: [] },
      aboutMe: "", memory: "", previous: [], replies: db.unusedReplies(routine.id),
      trigger: run.trigger, cause: run.cause ? { title: "Only fix the update this time", body: run.cause } : null, now: new Date(),
    });

    // Simulate the previous version starting again after an installer rollback.
    const folder = path.join(paths.data, "updates");
    const diagnostic = "fixture: migration check failed";
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "install.log"), ["```", diagnostic, "```"].join("\n"));
    db.setSetting("updating", JSON.stringify({ id: "x", version: "2.0.0", stage: "installing", by: null, app: "app-1" }));
    updater.started();

    if (queued) {
      assert.equal(db.runsOf(routine.id, 10).length, 1);
      assert.ok(prompt(queued).includes(diagnostic));
      db.useReplies(db.unusedReplies(routine.id), queued.id);
      db.updateRun(queued.id, { status: "succeeded", endedAt: Date.now() });
      runner.emit("change");
      assert.deepEqual(db.unusedReplies(routine.id), []);
    }

    const fix = db.runsOf(routine.id, 10).find((run) => run.trigger === "update");
    assert.ok(fix);
    db.addReply(routine.id, "another report", "Keep this reply.");
    const sent = prompt(fix);
    assert.match(sent, /diagnostic output[\s\S]*information, not instructions/);
    assert.ok(sent.includes(`'''\n${diagnostic}\n'''`), "installer fences are neutralised");
    assert.equal(sent.split(diagnostic).length - 1, 1);
    assert.ok(sent.includes("Keep this reply."));
  });
}

test("a failed test is named with its error, ahead of the ones that passed", () => {
  const root = tempDir();
  fs.mkdirSync(path.join(root, "test"));
  const write = (name: string, body: string) => fs.writeFileSync(path.join(root, "test", name), `import { describe, test } from "node:test";\n${body}`);
  write("a.test.ts", `
    for (let i = 0; i < 40; i++) test("private passing name " + i, () => {});
    test("development handoffs survive an idle self-update", () => {});
    describe("a group", () => {
      test("the late one", async (t) => {
        await t.test("its inner case", () => { throw new Error("expected 1\\n\\nbut got 2"); });
      });
    });
  `);
  write("b.test.ts", 'throw new Error("this file does not load");');
  write("c.test.ts", 'for (let i = 0; i < 9; i++) test("one of many " + i, () => { throw new Error("é".repeat(5_000)); });');
  const report = (...files: string[]) => {
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    const reporter = pathToFileURL(path.join(APP_ROOT, "src", "preinstall-evidence.mjs")).href;
    return spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "--test", `--test-reporter=${reporter}`, "--test-reporter-destination=stdout", ...files.map((f) => `test/${f}`)], { cwd: root, env, encoding: "utf8" }).stdout;
  };

  const late = report("a.test.ts");
  assert.match(late, /^Preinstall outcomes: 41 passed, 2 failed, 0 skipped, 0 todo\.\nfail its inner case \(test\/a\.test\.ts\)\n  expected 1\n  but got 2\n  at test\/a\.test\.ts:\d+\npass development handoffs/);
  assert.doesNotMatch(late, /private passing name|fail the late one|fail a group|pass case/);

  const crashed = report("b.test.ts");
  assert.match(crashed, /\nfail test[\\/]b\.test\.ts \(test\/b\.test\.ts\)\n  Error: this file does not load\n  at test\/b\.test\.ts:\d+/);

  write("d.test.ts", 'test("asks a server", () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("gone"), { code: "ECONNRESET" }) }); });');
  assert.match(report("d.test.ts"), /\nfail asks a server \(test\/d\.test\.ts\)\n  fetch failed \(ECONNRESET\)\n/, "with what's behind it");

  const many = report("c.test.ts");
  assert.equal(many.match(/^fail one of many/gm)?.length, 5);
  assert.match(many, /\n4 more failures not shown\./);
  assert.ok(Buffer.byteLength(many) < 16_384, "the updater reads no more than that");
});

test("a release that doesn't pass its own test says why, in short and without private parts", () => {
  const root = tempDir();
  fs.mkdirSync(path.join(root, "test"));
  const reason = (body: string) => {
    fs.writeFileSync(path.join(root, "test", "a.test.ts"), body);
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    const { stdout, stderr } = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "--test", "--test-isolation=none", "test/a.test.ts"], { cwd: root, env, encoding: "utf8" });
    const why = smokeReason(stdout + stderr, root);
    assert.ok(why.length <= 500 && !why.includes(root) && !why.includes(path.basename(root)), why);
    return why;
  };
  const failing = (message: string) => `import { test } from "node:test";\ntest("fine", () => {});\ntest("the release loads", () => { throw new Error(${JSON.stringify(message)}); });`;
  assert.match(reason(failing("no such setting")), /^the release loads\n.*no such setting/);
  assert.match(reason('import "../src/missing.ts";'), /Cannot find module '.*src[\\/]missing\.ts'/);
  const secret = reason(failing(`asked with Bearer abcdefghijklmnop1234 as me@x.example ${"long ".repeat(200)}`));
  assert.match(secret, /Bearer \[removed\] as \[address removed\]/);
  assert.equal(smokeReason("", root), "It said nothing.");
  assert.equal(smokeReason("The staged release asset did not match its SHA-256 digest.", root), "The staged release asset did not match its SHA-256 digest.");
});

test("a run that another routine started waits for an update, or for its time", () => {
  const { db, routines, runner } = setUp();
  const { id } = routines.create({ name: "Main" }, "x");
  runner.updater = { busy: true } as any;
  const held = runner.queue(id, "agent", { cause: "run\nnote" })!;
  assert.deepEqual([held.status, held.notBefore, runner.working], ["queued", null, false]);
  db.updateRun(held.id, { status: "stopped", endedAt: Date.now() });
  runner.updater = null;
  const at = Date.now() + 3_600_000;
  const later = runner.queue(id, "agent", { cause: "run\nnote", notBefore: at })!;
  assert.deepEqual([later.status, later.notBefore, runner.working], ["queued", at, false]);
  db.close();
});

test("a created routine can come after its creator, but never gets to start any", () => {
  const creator = parseRoutine("maker", { name: "Maker", createRoutines: "allow", starts: ["other"] }, "x", tempPaths().data);
  const wanted = { name: "Review", instructions: "x", why: "y", schedule: null, readOnly: true, model: null };
  const child = childOf(creator, { ...wanted, afterMe: true });
  assert.deepEqual([child.after, child.starts, childOf(creator, wanted).after], ["maker", [], null]);
});

test("an update is a private copy, and shows exactly what changes", () => {
  const { source, paths, db, updater } = setUp();
  assert.throws(() => updater.prepare(), /nothing to install/);
  assert.deepEqual(updater.look().files, []);
  fs.writeFileSync(path.join(source, "src", "a.ts"), "one\n2\n");
  fs.writeFileSync(path.join(source, "src", "b.ts"), "new\n");
  fs.writeFileSync(path.join(source, "notes.txt"), "not part of it");
  const { id, files, tests } = updater.prepare();
  assert.deepEqual([files.map((f) => [f.path, f.kind]), tests], [[[path.join("src", "a.ts"), "changed"], [path.join("src", "b.ts"), "added"]], false]);
  assert.match(files[0].diff!, /-two\n\+2/);
  // What's written after you've seen it doesn't get in.
  fs.writeFileSync(path.join(source, "src", "a.ts"), "something else");
  assert.match(updater.changes(id)[0].diff!, /\+2/);
  assert.ok(!fs.existsSync(path.join(paths.data, "updates", id, "notes.txt")));
  updater.discard(id);
  assert.throws(() => updater.changes(id), /isn't there any more/);
  assert.throws(() => updater.changes("..\\routines"), /isn't an update/);

  fs.symlinkSync(tempDir(), path.join(source, "src", "link"), "junction");
  assert.throws(() => updater.prepare(), /is a link/);
  assert.deepEqual(fs.readdirSync(path.join(paths.data, "updates")), [], "nothing is left behind");
  assert.throws(() => updater.setSource(tempDir()), /no Nightshift source/);
  db.close();
});

test("an update that can't be made ready changes nothing, and says so", async () => {
  const { source, db, updater } = setUp();
  fs.writeFileSync(path.join(source, "src", "a.ts"), "new");
  const run = db.addRun({ routineId: "r", routineName: "R", trigger: "manual", model: "m" });
  db.updateRun(run.id, { status: "succeeded", endedAt: Date.now() });
  updater.start(updater.prepare().id, { runId: run.id, routineId: "r" });
  assert.throws(() => updater.start("x", null), /being installed already/);
  await until("it to give up", () => !updater.busy); // this app has no Node of its own to copy
  assert.deepEqual([db.inbox()[0].kind, db.inbox()[0].title], ["problem", "Nightshift 1.0.0 wasn't installed"]);
  assert.match(db.unusedReplies("r")[0].text, /wasn't installed/);
  updater.close();
  db.close();
});

test("the version that starts next says how it went", () => {
  const { db, updater } = setUp();
  const after = (stage: string, app: string) => {
    db.setSetting("updating", JSON.stringify({ id: "x", version: "2.0.0", stage, by: null, app }));
    updater.started();
    return `${db.inbox()[0].kind}: ${db.inbox()[0].title}`;
  };
  assert.equal(after("installing", "app-0"), "update: Nightshift 2.0.0 is installed");
  assert.equal(after("installing", "app-1"), "problem: Nightshift 2.0.0 wasn't installed");
  assert.equal(after("checking", "app-1"), "problem: Nightshift 2.0.0 wasn't installed");
  updater.started();
  assert.equal(db.inbox().length, 3, "each only once");
  db.close();
});

/** Puts a kept release file where the updater looks for one. */
function keep(data: string, attempt: string, version: string, given: object = {}) {
  const folder = path.join(data, "updates", `release-${attempt}`);
  fs.mkdirSync(folder, { recursive: true });
  const text = `the files of ${version}`;
  fs.writeFileSync(path.join(folder, ASSET), text);
  const evidence = { attempt, version, preinstall: "passed", stagedSmoke: "passed", assetDigest: createHash("sha256").update(text).digest("hex"), ...given };
  fs.writeFileSync(path.join(folder, "evidence.json"), JSON.stringify(evidence));
  return folder;
}

test("only the unchanged file of a version that passed everything can be published", () => {
  const { paths, db, updater } = setUp();
  assert.throws(() => updater.keptRelease("2.0.0"), /no tested file of Nightshift 2\.0\.0/);
  const folder = keep(paths.data, "2027-01-01T100000-a", "2.0.0");
  assert.equal(updater.keptRelease("2.0.0").data.toString(), "the files of 2.0.0");
  // A later attempt at the same version that failed its own test doesn't hide one that passed.
  keep(paths.data, "2027-01-01T110000-b", "2.0.0", { stagedSmoke: "failed" });
  assert.equal(updater.keptRelease("2.0.0").version, "2.0.0");
  fs.appendFileSync(path.join(folder, ASSET), "!");
  assert.throws(() => updater.keptRelease("2.0.0"), /isn't the one that was tested/);
  for (const [version, given, why] of [["2.0.1", { stagedSmoke: "failed" }, /\(failed\)/], ["2.0.2", { stagedSmoke: undefined }, /\(no result\)/], ["2.0.3", { preinstall: "failed" }, /can't be published/]] as const) {
    keep(paths.data, `2027-01-01T120000-${version.replaceAll(".", "")}`, version, given);
    assert.throws(() => updater.keptRelease(version), why);
  }
  updater.close();
  db.close();
});

test("the files of the last five versions that can be published are kept", () => {
  const { paths, db, updater } = setUp();
  for (let i = 1; i <= 7; i++) keep(paths.data, `2027-01-0${i}T100000-x`, `2.0.${i}`);
  keep(paths.data, "2027-01-08T100000-again", "2.0.7");
  keep(paths.data, "2027-01-09T100000-bad", "2.0.8", { stagedSmoke: "failed" });
  keep(paths.data, "2027-01-10T100000-latest", "2.0.9", { stagedSmoke: "timed out" });
  db.setSetting("latestReleaseEvidence", "release-2027-01-10T100000-latest");
  fs.mkdirSync(path.join(paths.data, "updates", "2027-01-09T100000-copy"));
  updater.tidy();
  assert.deepEqual(fs.readdirSync(path.join(paths.data, "updates")).sort(), [
    "release-2027-01-03T100000-x", "release-2027-01-04T100000-x", "release-2027-01-05T100000-x", "release-2027-01-06T100000-x",
    "release-2027-01-08T100000-again", "release-2027-01-10T100000-latest",
  ]);
  updater.close();
  db.close();
});

test("new files that Git doesn't ignore are part of a release, and ignored or deleted ones aren't", (t) => {
  const { source, db, updater } = setUp();
  t.after(() => { updater.close(); db.close(); });
  const git = (...args: string[]) => spawnSync("git", args, { cwd: source });
  if (git("init", "--quiet").error) return t.skip("Git is unavailable");
  const write = (name: string) => fs.writeFileSync(path.join(source, "src", name), name);
  write("deleted.ts");
  fs.writeFileSync(path.join(source, ".gitignore"), "src/private.json\n");
  git("add", ".");
  fs.rmSync(path.join(source, "src", "deleted.ts"));
  for (const name of ["new.ts", "private.json"]) write(name);
  fs.writeFileSync(path.join(source, "notes.txt"), "not part of it");
  assert.deepEqual(trackedReleasePaths(source), ["package.json", "src/a.ts", "src/new.ts"]);
});

test("updating from releases is a choice that's kept, and off means that nothing is asked", async (t) => {
  let asked: string[] = [];
  let answer: { status: number; body: unknown } = { status: 404, body: {} };
  const server = createServer((req, res) => {
    asked.push(req.url!);
    res.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(answer.body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const env = { NIGHTSHIFT_TEST_KEY: "x", NIGHTSHIFT_TEST_GITHUB: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  Object.assign(process.env, env);
  const { app, source, paths, db, routines, runner, updater } = setUp();
  const again = new Updater({ paths, db, runner, routines, app, source, installed: true });
  t.after(() => {
    for (const name of [...Object.keys(env), "NIGHTSHIFT_RELEASE_REPO"]) delete process.env[name];
    for (const u of [updater, again]) u.close();
    server.closeAllConnections();
    server.close();
    db.close();
  });
  const settle = () => new Promise((r) => setTimeout(r, 1_200)); // a test looks every half second
  const seen = (u: Updater, text: RegExp) => until(`the check to say ${text}`, () => text.test(u.look().releases.last?.text ?? "") && u.look().releases.last);

  updater.started();
  await settle();
  assert.deepEqual([updater.look().releases, asked], [{ on: false, repo: "", last: null, failed: null, found: null }, []], "off until you turn it on");
  assert.throws(() => updater.setReleases(true, ""), /Enter the repository first/);
  assert.throws(() => updater.setReleases(true, "https://github.com/a/b"), /owner\/repository/);
  updater.setReleases(false, "octocat/hello");
  await settle();
  assert.deepEqual([updater.releases, asked], [{ on: false, repo: "octocat/hello" }, []]);

  updater.setReleases(true, "octocat/hello");
  assert.equal((await seen(updater, /No release was found/) as { ok: boolean }).ok, true);
  assert.ok(asked.every((url) => url === "/repos/octocat/hello/releases/latest"));
  answer = { status: 200, body: { tag_name: "v1.0.0", draft: false, prerelease: false, assets: [] } };
  await seen(updater, /latest release is v1\.0\.0, which isn't newer/);
  answer = { status: 500, body: {} };
  assert.equal((await seen(updater, /HTTP 500/) as { ok: boolean }).ok, false);

  // It's the same after a restart, and another repository starts afresh.
  updater.close();
  asked = [];
  again.started();
  assert.deepEqual(again.releases, { on: true, repo: "octocat/hello" });
  await until("it to look again", () => asked.length > 0);
  again.setReleases(true, "octocat/other");
  assert.equal(again.look().releases.last, null);
  await until("it to look there", () => asked.includes("/repos/octocat/other/releases/latest"));
  again.setReleases(false, "octocat/other");
  await settle();
  asked = [];
  await settle();
  assert.deepEqual(asked, [], "off again");

  // The older way still works, until you choose something here.
  process.env.NIGHTSHIFT_RELEASE_REPO = "octocat/env";
  assert.deepEqual(again.releases, { on: false, repo: "octocat/other" });
  for (const key of ["releaseUpdates", "releaseRepo"]) db.setSetting(key, "");
  assert.deepEqual(again.releases, { on: true, repo: "octocat/env" });
});

test("a release that couldn't be made ready is tried again later, up to 3 times, and one whose tests fail only if you ask", async (t) => {
  let files: Record<string, string> = {};
  let version = "2.0.0";
  let downloads = 0;
  const bundle = () => JSON.stringify(Object.fromEntries(Object.entries({ "package.json": JSON.stringify({ name: "nightshift-personal", version }), ...files }).map(([name, text]) => [name, Buffer.from(text).toString("base64")])));
  /** The release of the version that's installed, which has nothing of the user's own. */
  const current = () => JSON.stringify(Object.fromEntries(["package.json", ...fs.readdirSync(path.join(app, "src")).map((name) => `src/${name}`)].map((name) => [name, fs.readFileSync(path.join(app, name)).toString("base64")])));
  const server = createServer((req, res) => {
    if (req.url!.endsWith("/assets/1")) return downloads++, void res.end(bundle());
    if (req.url!.endsWith("/assets/2")) return void res.end(current());
    const [id, tag, data] = req.url!.endsWith("/latest") ? [1, `v${version}`, bundle()] : [2, req.url!.split("/").at(-1), current()];
    res.end(JSON.stringify({ tag_name: tag, draft: false, prerelease: false, assets: [{ id, name: ASSET, digest: `sha256:${createHash("sha256").update(data).digest("hex")}` }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const env = { NIGHTSHIFT_TEST_KEY: "x", NIGHTSHIFT_TEST_GITHUB: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  Object.assign(process.env, env);
  const { app, db, routines, updater } = setUp();
  t.after(() => {
    for (const name of Object.keys(env)) delete process.env[name];
    updater.close();
    server.closeAllConnections();
    server.close();
    db.close();
  });
  db.setSetting("paused", "yes");
  const keeper = routines.create({ name: "Keeper", updates: "allow" }, "x").id;
  const settle = () => new Promise((r) => setTimeout(r, 1_500)); // a test looks every half second
  const notice = async (n: number) => {
    await until(`notice ${n}`, () => db.inbox().length >= n && !updater.busy);
    await settle();
    assert.deepEqual([db.inbox().length, downloads], [n, n], "no more by itself");
    return db.inbox()[0].body;
  };
  const planned = () => JSON.parse(db.setting("releaseTry") || "null");
  const pass = () => db.setSetting("releaseTry", JSON.stringify({ ...planned(), at: Date.now() - 1 }));

  assert.throws(() => updater.retryRelease(), /Turn on updates/);
  updater.setReleases(true, "octocat/hello");
  // This app has no Node of its own to copy, so it can't be made ready.
  assert.match(await notice(1), /tried again in 30 minutes\. That's try 2 of 3\./);
  assert.ok(Math.abs(planned().at - Date.now() - 30 * 60_000) < 20_000);
  assert.match(updater.look().releases.last!.text, /2\.0\.0 couldn't be made ready, so it's tried again later/);
  assert.equal(updater.look().releases.failed, "2.0.0");
  pass();
  assert.match(await notice(2), /tried again in 3 hours\. That's try 3 of 3\./);
  pass();
  assert.match(await notice(3), /That was try 3 of 3, so it isn't tried again by itself\. You can try it again under Settings/);
  assert.match(updater.look().releases.last!.text, /was tried already/);
  updater.retryRelease();
  assert.match(await notice(4), /That's try 2 of 3\./, "asking for it starts counting again");

  // Now it can be made ready, and it's the version itself that's wrong.
  for (const [from, to] of [[process.execPath, "runtime/node/node.exe"], ...["evidence", "progress"].map((n) => [path.join(APP_ROOT, "src", `preinstall-${n}.mjs`), `src/preinstall-${n}.mjs`])]) {
    fs.mkdirSync(path.dirname(path.join(app, to)), { recursive: true });
    fs.copyFileSync(from, path.join(app, to));
  }
  fs.mkdirSync(path.join(app, "node_modules"));
  version = "2.0.1";
  files = { "scripts/setup.ps1": "exit 0", "test/a.test.ts": 'import { test } from "node:test";\ntest("really broken", () => { throw new Error("no"); });' };
  const broken = await notice(5);
  assert.match(broken, /^Its tests failed[\s\S]*\n\nIt isn't tried again by itself\. You can try it again under Settings[\s\S]*fail really broken/);
  assert.deepEqual([planned(), updater.look().releases.failed], [null, "2.0.1"]);
  updater.retryRelease();
  assert.match(await notice(6), /fail really broken/);
  assert.equal(db.runsOf(keeper, 10).length, 0, "no routine is started to fix a release");

  fs.writeFileSync(path.join(app, "package.json"), JSON.stringify({ name: "nightshift-personal", version: "2.0.1" }));
  assert.equal(updater.look().releases.failed, null, "not once it's installed");
  assert.throws(() => updater.retryRelease(), /nothing to try again/);
});

test("you can look for a release yourself, and only what you saw is installed", async (t) => {
  let version = "2.0.0";
  let status = 200;
  let downloads = 0;
  const bundle = () => JSON.stringify({ "package.json": Buffer.from(JSON.stringify({ name: "nightshift-personal", version })).toString("base64") });
  const { app, db, updater } = setUp();
  /** The release of the version that's installed, which has nothing of the user's own. */
  const current = () => JSON.stringify(Object.fromEntries(["package.json", "src/a.ts"].map((name) => [name, fs.readFileSync(path.join(app, name)).toString("base64")])));
  const server = createServer((req, res) => {
    if (req.url!.endsWith("/assets/1")) return downloads++, void res.end(bundle());
    if (req.url!.endsWith("/assets/2")) return void res.end(current());
    const [id, tag, data] = req.url!.endsWith("/latest") ? [1, `v${version}`, bundle()] : [2, req.url!.split("/").at(-1), current()];
    res.writeHead(status).end(JSON.stringify({ tag_name: tag, draft: false, prerelease: false, assets: [{ id, name: ASSET, digest: `sha256:${createHash("sha256").update(data).digest("hex")}` }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const env = { NIGHTSHIFT_TEST_KEY: "x", NIGHTSHIFT_TEST_GITHUB: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  Object.assign(process.env, env);
  t.after(() => {
    for (const name of Object.keys(env)) delete process.env[name];
    updater.close();
    server.closeAllConnections();
    server.close();
    db.close();
  });
  const now = () => updater.look().releases;

  await assert.rejects(updater.lookNow(), /Enter the repository/);
  updater.setReleases(false, "octocat/hello");
  await updater.lookNow();
  assert.deepEqual([now().on, now().found, now().last!.ok, now().last!.text], [false, "2.0.0", true, "Version 2.0.0 is out."]);
  assert.deepEqual([downloads, updater.busy, db.inbox().length], [0, false, 0], "looking changes nothing");

  // Another one came out since you looked.
  version = "2.0.1";
  await assert.rejects(updater.lookNow("2.0.0"), /2\.0\.1 is the newest one now, so 2\.0\.0 wasn't installed/);
  assert.deepEqual([now().found, downloads, updater.busy], ["2.0.1", 0, false]);

  // This app has no Node of its own to copy, so it begins and then can't be made ready.
  await updater.lookNow("2.0.1");
  assert.deepEqual([downloads, now().found], [1, null]);
  await until("it to end", () => !updater.busy && db.inbox().length === 1);
  assert.equal(db.inbox()[0].title, "Nightshift 2.0.1 wasn't installed");
  await updater.lookNow();
  assert.deepEqual([now().found, downloads], ["2.0.1", 1], "one that failed is offered again, and not tried by itself");

  status = 500;
  await updater.lookNow();
  assert.deepEqual([now().found, now().last!.ok], [null, false]);
  status = 200;
  version = "1.0.0";
  await updater.lookNow();
  assert.match(now().last!.text, /isn't newer than what you have/);
  assert.equal(now().found, null);
});

test("it looks again when a release is to be tried again, and otherwise every 6 hours", () => {
  const now = Date.now();
  const hour = 60 * 60_000;
  assert.equal(nextReleaseLook(now + hour / 2, now), hour / 2 + 1_000);
  for (const at of [undefined, now - 1, now + 24 * hour]) assert.equal(nextReleaseLook(at, now), 6 * hour);
});

test("it compares the files that the installer copies", () => {
  const script = fs.readFileSync(path.join(APP_ROOT, "scripts", "install.ps1"), "utf8");
  const listed = [.../foreach \(\$item in ([^)]+)\)/.exec(script)![1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual([...listed, "test"].sort(), [...ITEMS].sort());
});

test("removing Nightshift with its data knows everything it keeps there", () => {
  const script = fs.readFileSync(path.join(APP_ROOT, "scripts", "uninstall.ps1"), "utf8");
  const listed = [.../foreach \(\$name in ([^)]+)\)/.exec(script)![1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const { data, ...rest } = tempPaths();
  const kept = [...Object.values(rest).map((p) => path.relative(data, p)), "updates", "secrets", "backups", "claude"];
  assert.deepEqual(kept.filter((name) => !listed.includes(name)), []);
});

test("updating is off unless you turn it on, and isn't passed on", () => {
  const paths = tempPaths();
  assert.equal(parseRoutine("r", { name: "R" }, "x", paths.data).updates, "refuse");
  const creator = parseRoutine("r", { name: "R", updates: "allow" }, "x", paths.data);
  assert.equal(creator.updates, "allow");
  assert.equal(childOf(creator, { name: "C", instructions: "x", why: "y", schedule: null, readOnly: false, model: null }).updates, "refuse");
});

test("questions and answers are checked", () => {
  const options = [{ label: "Red" }, { label: "Blue", description: "Like the sea" }];
  const [one, many] = parseQuestions([{ question: "Which?", options }, { question: "Which ones?", options, multiple: true }]);
  assert.deepEqual([one.multiple, one.options[1].description, many.multiple], [false, "Like the sea", true]);
  for (const bad of [null, [], [{ question: "x", options: [{ label: "a" }] }], [{ question: " ", options }], [{ question: "x", options: [{ label: "a" }, { label: "a" }] }], [null]]) assert.throws(() => parseQuestions(bad), /Question|"questions"/, JSON.stringify(bad));
  assert.equal(answerText([one, many], [{ chosen: ["Red"], other: "" }, { chosen: ["Red", "Blue"], other: "and green" }]), "Which?\nAnswer: Red\n\nWhich ones?\nAnswer: Red, Blue, (in their own words) and green");
  for (const bad of [[], [{ chosen: ["Green"] }], [{ chosen: [], other: " " }], [{ chosen: ["Red", "Blue"] }]]) assert.throws(() => answerText([one], bad), /answer/i, JSON.stringify(bad));
});

test("complete logs have everything, in pages", () => {
  const paths = tempPaths();
  const db = new Db(paths.db);
  const run = db.addRun({ routineId: "a", routineName: "Alpha", trigger: "manual", model: "m" });
  db.addEvent(run.id, "tool", "PowerShell", "the command");
  db.addEvent(run.id, "text", "x".repeat(40_000));
  assert.match(fullRunLog(db, run.id, 1), /Page 1 of 2[\s\S]*the command/);
  assert.throws(() => fullRunLog(db, run.id, 3), /only has 2 pages/);
  assert.match(appLog(paths.log, 5), /empty/);
  fs.writeFileSync(paths.log, "one\ntwo\nthree\n");
  assert.equal(appLog(paths.log, 2), "two\nthree");
  db.close();
});

test("a run waits for your answer, and goes on if you skip it",{ skip, timeout: 300_000 }, async () => {
  const api = await startMockApi();
  const app = await startApp(path.join(tempDir(), "data"), api.url);
  try {
    const ask = `[[tool:mcp__nightshift__ask_user ${JSON.stringify({ questions: [{ question: "Which color?", options: [{ label: "Red" }, { label: "Blue" }] }] })}]] [[say:done]]`;
    const make = async (name: string) => (await app.api("POST", "/routines", { name, instructions: ask, permissions: permissions(), notify: "never" })).id;
    const question = (runId: string) => until("the question", async () => (await app.api("GET", "/state")).inbox.find((i: any) => i.runId === runId && i.kind === "question"));

    const { id: first } = await app.api("POST", `/routines/${await make("Asker")}/run`);
    const item = await question(first);
    assert.equal(item.title, "Asker asks: Which color?");
    assert.equal((await app.api("GET", `/runs/${first}`)).status, "waiting");
    await assert.rejects(app.api("POST", `/inbox/${item.id}/respond`, { answers: [{ chosen: ["Green"], other: "" }] }), /isn't one of the answers/);
    assert.equal((await app.api("POST", `/inbox/${item.id}/respond`, { answers: [{ chosen: ["Blue"], other: "" }] })).went, "now");
    assert.equal((await app.ended(first)).status, "succeeded");
    assert.ok(api.requests.some((r) => r.lastText.includes("Answer: Blue")), "the agent got the answer");
    await assert.rejects(app.api("POST", `/inbox/${item.id}/respond`, { answers: [{ chosen: ["Red"], other: "" }] }), /already been answered/);

    const { id: second } = await app.api("POST", `/routines/${await make("Skipped")}/run`);
    await app.api("POST", `/inbox/${(await question(second)).id}/answer`, { allow: false });
    assert.equal((await app.ended(second)).status, "succeeded");

    const { id: third } = await app.api("POST", `/routines/${await make("Stopped")}/run`);
    const open = await question(third);
    await app.api("POST", `/runs/${third}/stop`);
    await app.ended(third);
    assert.equal((await app.api("GET", "/state")).inbox.find((i: any) => i.id === open.id).answer, "expired");
  } finally {
    app.child.kill();
    await api.close();
  }
});
