// Routines that start by themselves for another reason than the time: another routine, or files.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { Scheduler } from "../src/scheduler.ts";
import { Db } from "../src/store/db.ts";
import { Routines } from "../src/store/routines.ts";
import { SETTLE, Watcher } from "../src/watch.ts";
import { skip, startApp, type TestApp } from "./app.ts";
import { permissions, tempDir, tempPaths, until } from "./helpers.ts";
import { type MockApi, startMockApi } from "./mock-api.ts";

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Long enough for Windows to report a change that shouldn't count. */
const NOTICE = 400;

describe("watching files", { concurrency: true }, () => {
  const watching = async (files: string | null, busy = () => false) => {
    const folder = tempDir();
    for (const dir of ["sub", "node_modules"]) fs.mkdirSync(path.join(folder, dir));
    const old = path.join(folder, "old.txt");
    fs.writeFileSync(old, "x");
    fs.utimesSync(old, new Date("2020-01-01"), new Date("2020-01-01"));
    await pause(NOTICE);
    const watcher = new Watcher(busy);
    assert.equal(watcher.sync(new Map([["r", { folder, files }]])).size, 0);
    const later = () => Date.now() + SETTLE + 1_000;
    return { folder, watcher, later, write: (name: string) => fs.writeFileSync(path.join(folder, name), "new"), names: () => watcher.take("r").map((f) => path.relative(folder, f)) };
  };

  test("notices new, changed, moved and deleted files, once they've settled", async () => {
    const { folder, watcher, later, write, names } = await watching(null);
    assert.equal(watcher.ready("r", later()), false);
    write("new.txt");
    write("sub\\deep.txt");
    await until("the change", () => watcher.ready("r", later()));
    await pause(NOTICE);
    assert.equal(watcher.ready("r", Date.now() + SETTLE - 5_000), false, "too soon");
    assert.deepEqual(names(), ["new.txt", "sub\\deep.txt"]);
    assert.equal(watcher.ready("r", later()), false, "each change counts once");
    fs.rmSync(path.join(folder, "new.txt"));
    fs.renameSync(path.join(folder, "old.txt"), path.join(folder, "moved.txt"));
    await until("the changes", () => watcher.ready("r", later()));
    await pause(NOTICE);
    assert.deepEqual(names(), ["moved.txt", "new.txt", "old.txt"]);
    watcher.close();
    write("after.txt");
    await pause(NOTICE);
    assert.equal(watcher.ready("r", later()), false);
  });

  test("leaves out what isn't a change of yours", async () => {
    let busy = false;
    const { folder, watcher, later, write } = await watching(null, () => busy);
    write("node_modules\\x.js");
    write("~$report.docx");
    write("half.tmp");
    fs.rmSync(path.join(folder, "half.tmp"));
    fs.readFileSync(path.join(folder, "old.txt"));
    fs.chmodSync(path.join(folder, "old.txt"), 0o444); // its settings, not its contents
    await pause(NOTICE);
    assert.equal(watcher.ready("r", later()), false);
    busy = true;
    write("mine.txt");
    await pause(NOTICE);
    assert.equal(watcher.ready("r", later()), false, "the routine did this itself");
    busy = false;
    write("yours.txt");
    await until("the change", () => watcher.ready("r", later()));
    watcher.close();
  });

  test("a pattern picks files by name, or by place if it has a slash", async () => {
    const [byName, byPlace] = await Promise.all([watching("*.csv"), watching("sub/*.csv")]);
    for (const { write } of [byName, byPlace]) ["a.csv", "a.txt", "sub\\b.CSV"].forEach(write);
    await until("the changes", () => byName.watcher.ready("r", byName.later()) && byPlace.watcher.ready("r", byPlace.later()));
    await pause(NOTICE);
    assert.deepEqual([byName.names(), byPlace.names()], [["a.csv", "sub\\b.CSV"], ["sub\\b.CSV"]]);
    byName.watcher.close();
    byPlace.watcher.close();
  });

  test("starts the routine with what changed, not too often, and not during a pause", async () => {
    const paths = tempPaths();
    const db = new Db(paths.db);
    const routines = new Routines(paths);
    const queued: { id: string; trigger: string; cause?: string }[] = [];
    const runner = { paused: false, tidy: async () => {}, isBusy: () => false, emit: () => true, retry: () => {}, queue(id: string, trigger: any, from: any) {
      queued.push({ id, trigger, ...from });
      return db.addRun({ routineId: id, routineName: id, trigger, model: "m", ...from });
    } };
    const scheduler = new Scheduler(db, routines, runner as any);
    const folder = tempDir();
    const { id } = routines.create({ name: "Importer", watch: { folder, files: "*.csv", gapMinutes: 30 } }, "Import it");
    const change = async (name: string) => (fs.writeFileSync(path.join(folder, name), "x"), pause(NOTICE));
    const minutes = (n: number) => scheduler.tick(Date.now() + n * 60_000);

    scheduler.tick();
    await change("one.csv");
    scheduler.tick();
    assert.equal(queued.length, 0, "not quiet yet");
    minutes(2);
    assert.deepEqual(queued, [{ id, trigger: "files", cause: path.join(folder, "one.csv") }]);
    await change("two.csv");
    minutes(20);
    assert.equal(queued.length, 1, "too soon after the last one");
    minutes(31);
    assert.equal(queued[1].cause, path.join(folder, "two.csv"), "but it isn't forgotten");
    runner.paused = true;
    await change("three.csv");
    minutes(62);
    runner.paused = false;
    minutes(63);
    assert.equal(queued.length, 2, "changes during a pause are dropped");

    routines.change(id, { enabled: false });
    scheduler.tick();
    await change("four.csv");
    minutes(120);
    assert.equal(queued.length, 2);
    scheduler.stop();
    db.close();
  });
});

describe("one routine after another", { skip, concurrency: true, timeout: 300_000 }, () => {
  const data = path.join(tempDir(), "data");
  let app: TestApp, api: MockApi;
  before(async () => {
    if (skip) return;
    api = await startMockApi();
    app = await startApp(data, api.url);
    await app.api("PUT", "/claude", { model: null, runsAtOnce: 4, dailyTokens: 0 });
  });
  after(async () => {
    app?.child.kill();
    await api?.close();
  });
  const settings = (name: string, instructions: string, more: object = {}) => ({ name, instructions, permissions: permissions(), notify: "always", ...more });
  const create = async (...args: Parameters<typeof settings>): Promise<string> => (await app.api("POST", "/routines", settings(...args))).id;
  const runs = async (id: string) => (await app.api("GET", `/routines/${id}`)).runs;
  const report = (headline: string) => `[[tool:mcp__nightshift__finish_run ${JSON.stringify({ headline, summary: `${headline} in full`, needs_user: false })}]]`;

  test("starts when the other finishes, and gets its report", async () => {
    const first = await create("First", report("Found three bugs"));
    const same = await create("Second", report("Fixed them"), { after: first });
    const off = await create("Turned off", report("No"), { after: first, enabled: false });
    const last = await create("Last", report("Wrapped up"), { after: same });
    const run = await app.run(first);
    const end: any = await until("the end of the chain", async () => (await runs(last)).find((r: any) => r.endedAt));
    assert.deepEqual([end.trigger, end.status], ["after", "succeeded"]);
    const [second] = await runs(same);
    assert.deepEqual([second.trigger, second.cause], ["after", run.id]);
    const prompt = api.requests.find((r) => r.userText.includes("Routine: Second"))!.userText;
    assert.ok(prompt.includes('What "First" reported') && prompt.includes("Found three bugs in full") && prompt.includes("another routine finished"));
    assert.equal((await runs(off)).length, 0);
    assert.equal((await app.api("GET", `/routines/${same}`)).afterName, "First");
    assert.deepEqual((await app.api("GET", `/routines/${first}`)).followers.map((f: any) => f.name).sort(), ["Second", "Turned off"]);
  });

  test("not after a failure, a stop or a reply", async () => {
    const first = await create("Shaky", "[[fail:400]]");
    const next = await create("Follower", report("ok"), { after: first });
    assert.equal((await app.run(first)).status, "failed");
    await app.api("PUT", `/routines/${first}`, settings("Shaky", report("Fine now")));
    const run = await app.run(first);
    await until("the follower", async () => (await runs(next))[0]?.endedAt);
    const { id } = await app.api("POST", `/runs/${run.id}/reply`, { text: `More ${report("Answered")}` });
    assert.equal((await app.ended(id)).status, "succeeded");
    await pause(300);
    assert.equal((await runs(next)).length, 1);
  });

  test("can't go round in circles", async () => {
    const a = await create("A", report("a"));
    const b = await create("B", report("b"), { after: a });
    const c = await create("C", report("c"), { after: b });
    await assert.rejects(app.api("PUT", `/routines/${a}`, settings("A", report("a"), { after: c })), /go round in circles, because A already comes before C/);
    await assert.rejects(app.api("PUT", `/routines/${a}`, settings("A", report("a"), { after: a })), /can't start after itself/);
    await assert.rejects(create("D", "x", { after: "gone" }), /doesn't exist any more/);
    // Made by hand in the file, it runs through once and stops.
    const file = path.join(data, "routines", a, "routine.yaml");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("after: null", `after: ${c}`));
    await app.run(a);
    const [end] = await until("the last one", async () => ((await runs(c))[0]?.endedAt ? runs(c) : null));
    await pause(300);
    assert.equal((await runs(a)).length, 1);
    assert.ok((await app.api("GET", `/runs/${end.id}`)).events.some((e: any) => /go round in circles/.test(e.text)));
  });
});
