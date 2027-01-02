// An update whose tests never end: which files weren't done, and that it's neither a failed test nor a passed one.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { killTree } from "../src/claude.ts";
import { APP_ROOT } from "../src/config.ts";
import { Runner } from "../src/runner.ts";
import { Db } from "../src/store/db.ts";
import { Routines } from "../src/store/routines.ts";
import { stoppedTests, summarizeTests, Updater } from "../src/updates.ts";
import { tempDir, tempPaths, until } from "./helpers.ts";

test("what began and ended is written down while another file still hangs", { timeout: 60_000 }, async () => {
  const root = tempDir();
  fs.mkdirSync(path.join(root, "test"));
  const write = (name: string, body: string) => fs.writeFileSync(path.join(root, "test", `${name}.test.ts`), `import { test, after } from "node:test";\n${body}`);
  write("a-hangs", 'test("fine", () => {}); after(() => new Promise((r) => setTimeout(r, 600_000)));');
  write("b-passes", 'test("fine too", () => {});');
  write("c-fails", 'test("the broken one", () => { throw new Error("expected 1"); });');
  write("d-crashes", 'throw new Error("does not load");');
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const progress = path.join(root, "progress");
  const reporter = pathToFileURL(path.join(APP_ROOT, "src", "preinstall-progress.mjs")).href;
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--test", "--test-concurrency=2", `--test-reporter=${reporter}`, `--test-reporter-destination=${progress}`, ...["a-hangs", "b-passes", "c-fails", "d-crashes"].map((n) => `test/${n}.test.ts`)], { cwd: root, env, stdio: "ignore", windowsHide: true });
  const text = () => (fs.existsSync(progress) ? fs.readFileSync(progress, "utf8") : "");
  try {
    await until(() => `the others to end, with only:\n${text()}`, () => ["b-passes", "c-fails", "d-crashes"].every((n) => text().includes(`"what":"end","file":"test/${n}.test.ts"`)), 30_000);
    const snapshot = summarizeTests(text(), ["a-hangs", "b-passes", "c-fails", "d-crashes"].map((name) => `test/${name}.test.ts`), Date.now());
    assert.equal(snapshot.filesCompleted, 3);
    assert.equal(snapshot.filesTotal, 4);
    assert.ok(snapshot.results.some((row) => row.name === "fine too" && row.status === "pass"));
    assert.ok(snapshot.results.some((row) => row.name === "the broken one" && row.status === "fail"));
    assert.match(text(), /"what":"begin","file":"test\/a-hangs\.test\.ts"/);
    assert.doesNotMatch(text(), /"what":"end","file":"test\/a-hangs/);
    assert.match(text(), /fail the broken one \(test\/c-fails\.test\.ts\)\\n  expected 1/);
  } finally {
    killTree(child);
  }
});

test("the test estimate needs two timed file completions and disappears when all files finish", () => {
  const files = ["test/a.test.ts", "test/b.test.ts", "test/c.test.ts"];
  const end = (file: string, at: number) => JSON.stringify({ what: "end", file, at });
  const first = end(files[0], 2_000);
  const second = end(files[1], 4_000);
  assert.equal(summarizeTests(first, files, 0, 2_000).remainingMs, null);
  assert.equal(summarizeTests([first, second, second, '{"what":'].join("\n"), files, 0, 4_500).remainingMs, 1_500);
  assert.equal(summarizeTests([first, second, end(files[2], 5_000)].join("\n"), files, 0, 5_000).remainingMs, null);
});

test("the notice sorts the files by how far they got, and a line that was cut off doesn't matter", () => {
  const now = 10 * 60_000;
  const row = (what: string, more: object, at = 0) => JSON.stringify({ at, what, ...more });
  const files = ["test/a.test.ts", "test/b.test.ts", "test/c.test.ts", "test/d.test.ts"];
  const some = [row("begin", { file: files[1] }, 9 * 60_000), row("begin", { file: files[0] }), row("begin", { file: files[2] }), row("end", { file: files[2] }), row("fail", { text: "fail x (test/c.test.ts)\n  no" }), '{"at":1,"wh'].join("\n");
  assert.equal(stoppedTests(some, files, now, now), ["Preinstall timed out after 10 min: 1 of 4 test files were done.", "Not done yet:", "  test/a.test.ts, at it for 10 min", "  test/b.test.ts, at it for 60 s", "Not begun yet:", "  test/d.test.ts", "Failed before that:", "fail x (test/c.test.ts)", "  no"].join("\n"));
  assert.match(stoppedTests("", files, now, now), /0 of 4[\s\S]*Not begun yet:\n {2}test\/a/);
  assert.match(stoppedTests(files.map((file) => row("end", { file })).join("\n"), files, now, now), /4 of 4 test files were done\.\nAll files were done/);
  assert.match(stoppedTests("", Array.from({ length: 30 }, (_, i) => `test/${i}.test.ts`), now, now), /\nand 20 more$/);
});

test("an update whose tests hang isn't installed, and the inbox and the repair name the file that hung", { skip: process.platform !== "win32", timeout: 300_000 }, async (t) => {
  const base = tempDir();
  const [app, source] = ["app-1", "source"].map((n) => path.join(base, n));
  const write = (root: string, name: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  };
  for (const [root, version] of [[app, "1.0.0"], [source, "1.0.1"]]) write(root, "package.json", JSON.stringify({ name: "nightshift-personal", version }));
  for (const name of ["evidence", "progress"]) write(app, `src/preinstall-${name}.mjs`, fs.readFileSync(path.join(APP_ROOT, "src", `preinstall-${name}.mjs`), "utf8"));
  fs.mkdirSync(path.join(app, "runtime", "node"), { recursive: true });
  fs.copyFileSync(process.execPath, path.join(app, "runtime", "node", "node.exe"));
  fs.mkdirSync(path.join(app, "node_modules"));
  write(source, "scripts/setup.ps1", "exit 0");
  write(source, "test/a.test.ts", 'import { test } from "node:test";\ntest("fine", () => {});');
  write(source, "test/b.test.ts", 'import { test } from "node:test";\ntest("hangs", () => new Promise((r) => setTimeout(r, 600_000)));');

  const paths = tempPaths();
  const db = new Db(paths.db);
  const routines = new Routines(paths);
  const runner = new Runner({ paths, db, routines } as any);
  // The file that passes has to be done by then. With all test files at once on a busy PC, starting Node twice took more than 8 s.
  const updater = new Updater({ paths, db, runner, routines, app, source, installed: true, testLimit: 40_000 });
  t.after(() => {
    updater.close();
    db.close();
  });
  db.setSetting("paused", "yes"); // the repair stays queued
  const keeper = routines.create({ name: "Keeper", updates: "allow" }, "x").id;
  updater.start(updater.prepare().id, null);
  await until("the passing result while tests are running", () => {
    const progress = updater.progress();
    return progress?.stage === "testing" && progress.tests?.completed === 1 && progress.tests.filesCompleted === 1;
  }, 60_000);
  await until("it to give up", () => !updater.busy, 240_000);
  const progress = updater.progress();
  assert.equal(progress?.stage, "failed");
  assert.equal(progress.tests?.completed, 1);
  assert.equal(progress.tests?.remainingMs, null);
  assert.match(db.setting("lastUpdateProgress") ?? "", /"stage":"failed"/);
  const [notice] = db.inbox();
  assert.deepEqual([notice.kind, notice.title], ["problem", "Nightshift 1.0.1 wasn't installed"]);
  const named = /Preinstall timed out after \d+ s: 1 of 2 test files were done\.\nNot done yet:\n {2}test\/b\.test\.ts, at it for \d+ s/;
  for (const text of [notice.body, db.runsOf(keeper, 1)[0].cause!]) {
    assert.match(text, named);
    assert.match(text, /That's a timeout and not a failed test/);
    assert.doesNotMatch(text, /Preinstall outcomes|Its tests failed|tests passed|Source provenance|TAP version/);
  }
  assert.equal(fs.readdirSync(path.join(paths.data, "updates")).some((n) => n.startsWith("release-")), false, "nothing can be published");
});
