// Undoing what runs changed directly in your folders.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { Undo } from "../src/undo.ts";
import { skip, startApp, type TestApp } from "./app.ts";
import { EDIT, permissions, tempDir, tempPaths } from "./helpers.ts";
import { type MockApi, startMockApi } from "./mock-api.ts";

const text = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);
const states = (undo: Undo, run = "r1") => undo.edits(run).map((e) => `${e.kind} ${path.basename(e.path)} ${e.state}`);

function setup() {
  const root = tempDir();
  const paths = tempPaths();
  const at = (...names: string[]) => path.join(root, ...names);
  fs.writeFileSync(at("a.txt"), "one\ntwo\n");
  return { paths, at, undo: new Undo(paths) };
}

test("puts back changed, new and deleted files", () => {
  const { paths, at, undo } = setup();
  fs.writeFileSync(at("gone.txt"), "gone\n");
  for (const name of ["a.txt", "gone.txt", "same.txt"]) undo.keep("r1", at(name));
  undo.keep("r1", at("new", "deep", "b.txt"));
  fs.writeFileSync(at("a.txt"), "one\nTWO\n");
  undo.keep("r1", at("a.txt")); // a second edit mustn't replace what was kept
  fs.writeFileSync(at("a.txt"), "one\nTHREE\n");
  fs.rmSync(at("gone.txt"));
  fs.mkdirSync(at("new", "deep"), { recursive: true });
  fs.writeFileSync(at("new", "deep", "b.txt"), "b\n");
  assert.deepEqual(undo.edits("r1"), [], "nothing while it runs");
  undo.settle("r1");
  assert.deepEqual(states(undo), ["changed a.txt ready", "deleted gone.txt ready", "added b.txt ready"], "same.txt was never made");
  assert.equal(undo.edits("r1")[0].diff, "@@ line 1 @@\n one\n-two\n+THREE");

  assert.deepEqual(undo.undo("r1", at("a.txt"), false).files, [at("a.txt")]);
  assert.deepEqual([text(at("a.txt")), text(at("gone.txt"))], ["one\ntwo\n", null], "only the one you picked");
  const { files, backup } = undo.undo("r1", null, false);
  assert.equal(files.length, 2);
  assert.deepEqual([text(at("gone.txt")), fs.existsSync(at("new"))], ["gone\n", false]);
  assert.ok(backup!.startsWith(paths.trash));
  assert.equal(text(path.join(backup!, "1 b.txt")), "b\n", "undoing can be undone by hand");
  assert.ok(undo.edits("r1").every((e) => e.state === "undone"));
  assert.throws(() => undo.undo("r1", null, true), /already was/);
});

test("later changes aren't lost without asking", () => {
  const { at, undo } = setup();
  fs.writeFileSync(at("b.txt"), "b\n");
  for (const name of ["a.txt", "b.txt"]) undo.keep("r1", at(name));
  for (const name of ["a.txt", "b.txt"]) fs.writeFileSync(at(name), "its\n");
  undo.settle("r1");
  fs.writeFileSync(at("b.txt"), "yours, later\n");
  assert.deepEqual(states(undo), ["changed a.txt ready", "changed b.txt changed"]);
  assert.throws(() => undo.undo("r1", null, false), /changed after this run/);
  assert.deepEqual([text(at("a.txt")), text(at("b.txt"))], ["its\n", "yours, later\n"], "all or nothing");
  const { backup } = undo.undo("r1", null, true);
  assert.deepEqual([text(at("a.txt")), text(at("b.txt"))], ["one\ntwo\n", "b\n"]);
  assert.equal(text(path.join(backup!, "2 b.txt")), "yours, later\n");

  // After a crash it isn't known who made the last change.
  undo.keep("r2", at("a.txt"));
  fs.writeFileSync(at("a.txt"), "half\n");
  undo.settle("r2", false);
  assert.deepEqual(states(undo, "r2"), ["changed a.txt changed"]);
});

test("a run that waits halfway: your changes meanwhile are told apart from its own", () => {
  const { at, undo } = setup();
  const names = ["a.txt", "b.txt", "c.txt"];
  for (const run of ["on", "off", "unknown"]) {
    for (const name of names) fs.writeFileSync(at(name), "old\n");
    for (const name of names) undo.keep(run, at(name));
    for (const name of names) fs.writeFileSync(at(name), "its\n");
    if (run !== "unknown") undo.pause(run);
    fs.writeFileSync(at("b.txt"), "yours, meanwhile\n");
    if (run !== "off") {
      undo.resume(run);
      fs.writeFileSync(at("c.txt"), "its, later\n");
    }
    undo.settle(run, run !== "off");
    const other = run === "unknown" ? "changed" : "ready";
    assert.deepEqual(states(undo, run), [`changed a.txt ${other}`, "changed b.txt changed", `changed c.txt ${other}`], run);
  }

  // It waits twice, and what you did in the first wait still counts.
  undo.keep("twice", at("a.txt"));
  fs.writeFileSync(at("a.txt"), "its again\n");
  undo.pause("twice");
  fs.writeFileSync(at("a.txt"), "yours again, longer\n");
  undo.resume("twice");
  undo.pause("twice");
  undo.resume("twice");
  undo.settle("twice");
  assert.deepEqual(states(undo, "twice"), ["changed a.txt changed"]);
});

test("a file whose old version couldn't be kept isn't undone to a later one", () => {
  const { paths, at, undo } = setup();
  const [copy, index] = [path.join(paths.undo, "r1", "0"), path.join(paths.undo, "r1", `index.json.${process.pid}.tmp`)];
  for (const name of ["b.txt", "c.txt"]) fs.writeFileSync(at(name), "old\n");
  // Folders in the way, so these files can't be written.
  fs.mkdirSync(copy, { recursive: true });
  assert.throws(() => undo.keep("r1", at("a.txt")));
  fs.mkdirSync(index);
  assert.throws(() => undo.keep("r1", at("b.txt")));
  for (const dir of [copy, index]) fs.rmdirSync(dir);

  for (const name of ["a.txt", "b.txt"]) {
    fs.writeFileSync(at(name), "its\n");
    undo.keep("r1", at(name)); // it works now, but this isn't the version from before the run
    fs.writeFileSync(at(name), "its second\n");
  }
  undo.keep("r1", at("c.txt"));
  fs.writeFileSync(at("c.txt"), "its\n");
  undo.settle("r1");
  assert.deepEqual(states(undo), ["changed a.txt lost", "changed b.txt lost", "changed c.txt ready"]);
  assert.deepEqual(undo.undo("r1", null, false).files, [at("c.txt")]);
  assert.deepEqual([text(at("a.txt")), text(at("c.txt"))], ["its second\n", "old\n"]);
});

test("never writes through a folder that became a link, and tidies up after a month", { skip: process.platform !== "win32" }, () => {
  const { paths, at, undo } = setup();
  const outside = tempDir();
  fs.mkdirSync(at("sub"));
  fs.writeFileSync(at("sub", "c.txt"), "c\n");
  undo.keep("r1", at("sub", "c.txt"));
  fs.writeFileSync(at("sub", "c.txt"), "its\n");
  undo.settle("r1");
  fs.rmSync(at("sub"), { recursive: true });
  fs.symlinkSync(outside, at("sub"), "junction");
  assert.throws(() => undo.undo("r1", null, true), /leads somewhere else/);
  assert.deepEqual(fs.readdirSync(outside), []);

  const later = Date.now() + 31 * 86_400_000;
  undo.tidy(["r1"], later);
  undo.tidy([]);
  assert.deepEqual(fs.readdirSync(paths.undo), ["r1"]);
  undo.tidy([], later);
  assert.deepEqual(fs.readdirSync(paths.undo), []);
});

describe("undoing a run", { skip, timeout: 300_000 }, () => {
  let app: TestApp, api: MockApi;
  before(async () => {
    if (skip) return;
    api = await startMockApi();
    app = await startApp(path.join(tempDir(), "data"), api.url);
  });
  after(async () => {
    app?.child.kill();
    await api?.close();
  });

  test("from its page, and the next run hears about it", async () => {
    const root = tempDir();
    const file = path.join(root, "made.txt");
    const { id } = await app.api("POST", "/routines", { name: "Direct", instructions: `[[tool:Write ${JSON.stringify({ file_path: file, content: "made\n" })}]] [[say:did it]]`, folder: root, changes: "direct", permissions: permissions(EDIT), notify: "never" });
    const run = await app.run(id);
    assert.deepEqual([run.status, text(file)], ["succeeded", "made\n"], JSON.stringify(run));
    const { files } = await app.api("GET", `/runs/${run.id}/edits`);
    assert.deepEqual(files.map((f: any) => [f.path, f.kind, f.state]), [[file, "added", "ready"]]);
    await assert.rejects(app.api("POST", `/runs/${run.id}/undo`, {}), /400: .*which file/);
    assert.deepEqual((await app.api("POST", `/runs/${run.id}/undo`, { file: null })).files, [file]);
    assert.equal(text(file), null);
    assert.ok((await app.api("GET", `/runs/${run.id}`)).events.some((e: any) => /You undid its changes to 1 file/.test(e.text)));
    await assert.rejects(app.api("POST", `/runs/${run.id}/undo`, { file: null }), /already was/);
    assert.deepEqual((await app.api("GET", `/runs/${encodeURIComponent("../trash")}/edits`)).files, []);

    await app.run(id);
    assert.ok(api.requests.some((r) => r.userText.includes("The user undid that run's changes") && r.userText.includes(file)));
  });
});
