// What someone changed in Nightshift themselves stays when a release comes in, or nothing is installed.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { ownChanges } from "../src/keep-own.ts";
import { until } from "./helpers.ts";
import { stateOf, unfinished, world } from "./keep-own-world.ts";
import { code, everything } from "./take-in-world.ts";

test("only real differences from the release count as own changes", () => {
  const files = (all: Record<string, string>) => new Map(Object.entries(all).map(([n, text]) => [n, Buffer.from(text)]));
  const release = files({ "src/a.ts": "one\ntwo\n", "src/b.ts": "b\n", "install.cmd": "x", "test/release-smoke.test.ts": "x" });
  const same = { "src/a.ts": "one\r\ntwo\r\n", "src/b.ts": "b\n", "server-watch/watch.json": "private", "test/release-smoke.test.ts": "x", "test/other.test.ts": "x" };
  assert.deepEqual(ownChanges(files(same), release), []);
  assert.deepEqual(ownChanges(files({ "src/a.ts": "one\n2\n", "src/c.ts": "mine" }), release), ["src/a.ts", "src/b.ts", "src/c.ts"]);
});

test("without own changes a release is installed as it is, also without Git or a clone", async (t) => {
  const w = await world(t);
  const app = w.installed({ "server-watch/watch.json": "private", "src/windows.ts": code({}, "\r\n") });
  w.publish("1.1.0", { "src/code.ts": code({ 20: "theirs" }) });
  fs.rmSync(w.remote, { recursive: true }); // Git would fail
  fs.rmSync(w.clone, { recursive: true });
  w.begin(app);
  const folder = await w.installing();
  const files = JSON.parse(w.releases.get("1.1.0")!.toString()) as Record<string, string>;
  const there = everything(folder);
  for (const [name, text] of Object.entries(files)) assert.equal(there[name], Buffer.from(text, "base64").toString("latin1"), name);
  assert.equal(there["test/full.test.ts"], undefined, "a release has only its own test");
  const next = w.begin(w.program(folder));
  assert.equal(w.notices()[0], "Nightshift 1.1.0 is installed");
  assert.doesNotMatch(w.db.inbox()[0].body, /own/);
  assert.equal(next.look().own, null);
});

test("own changes are merged with a release and tested in full, and nothing in the clone changes", async (t) => {
  const w = await world(t);
  const app = w.installed({
    "src/code.ts": code({ 2: "mine" }), "src/windows.ts": code({ 3: "mine" }, "\r\n"), "src/mine.ts": "a new file\n", "src/note.local": "ignored", "server-watch/watch.json": "private",
  });
  w.publish("1.1.0", { "src/code.ts": code({ 20: "theirs" }), "src/windows.ts": code({ 25: "theirs" }), "src/theirs.ts": "theirs\n", "src/old.ts": null, "install.cmd": "second\n", "docs/guide.md": "more\n" });
  const before = unfinished(w);
  w.begin(app);
  const folder = await w.installing();
  const there = everything(folder);
  assert.equal(there["src/code.ts"], code({ 2: "mine", 20: "theirs" }));
  assert.equal(there["src/windows.ts"], code({ 3: "mine", 25: "theirs" }, "\r\n"), "with the line ends it had");
  assert.deepEqual([there["src/mine.ts"], there["src/theirs.ts"], there["src/old.ts"], there["install.cmd"]], ["a new file\n", "theirs\n", undefined, "second\n"]);
  assert.deepEqual([there["src/note.local"], there["server-watch/watch.json"], there["docs/guide.md"]], ["ignored", "private", undefined]);
  assert.deepEqual([there["README.md"], there["ui/app.js"], there["src/unfinished.ts"]], ["x\n", "x\n", undefined], "unfinished work isn't installed");

  const next = w.begin(w.program(folder));
  const [notice] = w.db.inbox();
  assert.equal(notice.title, "Nightshift 1.1.0 is installed");
  assert.match(notice.body, /Your own changes were merged with it and kept, in src\/code\.ts, src\/mine\.ts, src\/windows\.ts\./);
  assert.match(notice.body, /Preinstall outcomes: 2 passed, 0 failed/, "the full tests ran");
  assert.deepEqual(next.look().own, ["src/code.ts", "src/mine.ts", "src/windows.ts"]);
  assert.deepEqual(stateOf(w.clone), before);

  // The main one takes them in, in a commit of its own and with more around it. Then nothing of their own is left.
  w.publish("1.2.0", { "src/code.ts": code({ 2: "mine", 10: "later", 20: "theirs" }), "src/windows.ts": code({ 3: "mine", 25: "theirs" }), "src/mine.ts": "a new file\n" });
  const plain = await w.installing(2);
  assert.equal(everything(plain)["test/full.test.ts"], undefined, "it's the release as it was published");
  const last = w.begin(w.program(plain));
  assert.match(w.db.inbox()[0].body, /nothing of your own is left/);
  assert.deepEqual(last.look().own, []);

  // And the next one needs no Git any more.
  w.publish("1.3.0");
  fs.rmSync(w.remote, { recursive: true });
  const after = w.begin(w.program(await w.installing(3)));
  assert.doesNotMatch(w.db.inbox()[0].body, /own/);
  assert.equal(after.look().own, null);
  assert.deepEqual(stateOf(w.clone), before);
});

test("a conflict changes nothing and is said once, until there's a newer release or another version is installed", async (t) => {
  const w = await world(t);
  const app = w.installed({ "src/code.ts": code({ 5: "mine" }), "src/windows.ts": code({ 5: "mine" }) });
  const fits = w.installed({ "src/code.ts": code({ 15: "mine" }) });
  w.publish("1.1.0", { "src/code.ts": code({ 5: "theirs" }) });
  const before = unfinished(w);
  let updater = w.begin(app);
  await until("the notice", () => w.notices().length === 1, 60_000);
  const [notice] = w.db.inbox();
  assert.equal(notice.title, "Nightshift 1.1.0 wasn't installed");
  assert.match(notice.body, /conflicts with your own changes in: src\/code\.ts\. Nothing was changed/);
  assert.match(notice.body, /git fetch upstream` and `git merge upstream\/main`[\s\S]*press \*\*Install\*\*/);
  await w.tidied();

  w.github.asked.length = 0;
  await w.polls();
  updater = w.begin(app); // also after a restart
  await w.polls();
  assert.ok(w.github.asked.every((u) => u === "latest"), "nothing is fetched or merged again");
  assert.equal(w.notices().length, 1);
  assert.equal(updater.look().held?.version, "1.1.0");
  assert.match(updater.look().releases.last!.text, /conflicts with your own changes in: src\/code\.ts/);
  assert.throws(() => updater.replaceOwn("1.0.9"), /isn't waiting/);

  w.publish("1.1.1", { "src/old.ts": "newer\n" });
  await until("a notice about the newer one", () => w.notices()[0] === "Nightshift 1.1.1 wasn't installed", 60_000);
  assert.equal(w.notices().length, 2);
  assert.deepEqual([w.installs, w.db.runsOf(w.keeper, 9), stateOf(w.clone)], [[], [], before]);

  w.begin(fits);
  assert.equal(everything(await w.installing())["src/code.ts"], code({ 5: "theirs", 15: "mine" }));
});

test("only the user's yes for this release replaces own changes", async (t) => {
  const w = await world(t);
  const app = w.installed({ "src/code.ts": code({ 5: "mine" }) });
  w.publish("1.1.0", { "src/code.ts": code({ 5: "theirs" }) });
  const updater = w.begin(app);
  await until("the notice", () => w.notices().length === 1, 60_000);
  updater.replaceOwn("1.1.0");
  const folder = await w.installing();
  assert.equal(everything(folder)["src/code.ts"], code({ 5: "theirs" }));
  const next = w.begin(w.program(folder));
  assert.match(w.db.inbox()[0].body, /replaced your own changes, as you asked/);
  assert.deepEqual([next.look().own, next.look().held, w.db.setting("releaseReplaces")], [[], null, ""]);
});
