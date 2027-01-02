// Own changes and release updates when something is missing, fails or is cut off. Nothing may be lost then.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { until } from "./helpers.ts";
import { stateOf, unfinished, world } from "./keep-own-world.ts";
import { code, everything, git } from "./take-in-world.ts";

const MINE = { "src/code.ts": code({ 5: "mine" }) };

test("without a release of the installed version, nothing is replaced and it's said once", async (t) => {
  const w = await world(t);
  const app = w.installed(w.numbered("1.0.5"));
  w.publish("1.1.0");
  const updater = w.begin(app);
  await until("the notice", () => w.notices().length === 1, 60_000);
  assert.match(w.db.inbox()[0].body, /has no release of the version you have, 1\.0\.5/);
  await w.polls();
  assert.deepEqual([w.notices().length, w.installs, updater.look().held?.version], [1, [], "1.1.0"]);
  await w.tidied();
});

test("without Git, own changes aren't replaced, and it goes on once Git is there", async (t) => {
  const w = await world(t);
  const app = w.installed(MINE);
  w.publish("1.1.0");
  const places = process.env.PATH;
  t.after(() => { process.env.PATH = places; });
  process.env.PATH = "";
  w.begin(app);
  await until("the notice", () => w.notices().length === 1, 60_000);
  assert.match(w.db.inbox()[0].body, /src\/code\.ts[\s\S]*Git isn't installed where Nightshift can find it/);
  await w.polls();
  assert.deepEqual([w.notices().length, w.installs], [1, []]);
  process.env.PATH = places;
  assert.equal(everything(await w.installing())["src/code.ts"], MINE["src/code.ts"]);
});

test("a tag with other code than its release isn't used", async (t) => {
  const w = await world(t);
  const app = w.installed(MINE);
  w.publish("1.1.0");
  w.write(w.main, { "src/old.ts": "moved\n" });
  git(w.main, "commit", "-qam", "Other code");
  git(w.main, "tag", "-f", "v1.1.0");
  git(w.main, "push", "-qf", "origin", "v1.1.0");
  w.begin(app);
  await until("the notice", () => w.notices().length === 1, 60_000);
  assert.match(w.db.inbox()[0].body, /v1\.1\.0 isn't the same as the file of that release: src\/old\.ts/);
  assert.deepEqual(w.installs, []);
});

test("if you ask for a release that conflicts with your own changes, it says why and changes nothing", async (t) => {
  const w = await world(t);
  const app = w.installed(MINE);
  w.publish("1.1.0", { "src/code.ts": code({ 5: "theirs" }) });
  w.db.setSetting("releaseUpdates", "no");
  const updater = w.begin(app);
  await updater.lookNow();
  assert.deepEqual([updater.look().releases.found, w.notices()], ["1.1.0", []]);
  await updater.lookNow("1.1.0");
  assert.match(updater.look().releases.last!.text, /^Version 1\.1\.0 wasn't installed\. [\s\S]*src\/code\.ts/);
  assert.deepEqual([updater.look().releases.found, updater.busy, w.installs, w.notices().length], ["1.1.0", false, [], 1]);
});

test("if GitHub is out of reach, it's only tried later", async (t) => {
  const w = await world(t);
  const app = w.installed(MINE);
  w.publish("1.1.0");
  const away = `${w.remote}-away`;
  fs.renameSync(w.remote, away);
  const updater = w.begin(app);
  await until("a failed look", () => updater.look().releases.last?.ok === false, 60_000);
  assert.match(updater.look().releases.last!.text, /couldn't be fetched, so it's tried again later/);
  assert.deepEqual([w.notices(), w.installs], [[], []]);
  fs.renameSync(away, w.remote);
  await w.installing();
});

test("if the merged version fails its tests, the old one stays and no routine starts", async (t) => {
  const w = await world(t);
  const app = w.installed({ "src/code.ts": code({ 5: "BREAKS" }) });
  w.publish("1.1.0");
  const before = unfinished(w);
  const updater = w.begin(app);
  await until("the notice", () => w.notices().length === 1, 60_000);
  assert.match(w.db.inbox()[0].body, /^Its tests failed[\s\S]*tested with your own changes in src\/code\.ts\. They may be the cause[\s\S]*fail the full tests/);
  await w.polls();
  assert.deepEqual([w.notices().length, w.installs, w.db.runsOf(w.keeper, 9)], [1, [], []]);
  await w.tidied();
  assert.deepEqual([updater.look().held?.version, updater.look().releases.failed], ["1.1.0", "1.1.0"]);
  assert.deepEqual(stateOf(w.clone), before);
});

test("a restart while it's merged or tested leaves nothing half done, and it's offered again", async (t) => {
  const w = await world(t);
  const app = w.installed(MINE);
  w.publish("1.1.0");
  const before = unfinished(w);
  const merging = () => w.left().some((n) => n.startsWith("own-"));
  let updater = w.begin(app);
  await until("the merge to begin", merging, 60_000);
  updater.tidy();
  assert.ok(merging(), "tidying up leaves it alone");
  updater = w.begin(app);
  await until("its tests", () => updater.look().stage === "checking", 60_000);
  w.begin(app);
  assert.match(w.db.inbox()[0].body, /closed before it got to that/);
  assert.equal(everything(await w.installing())["src/code.ts"], MINE["src/code.ts"]);
  assert.deepEqual(stateOf(w.clone), before);
});

test("an older source folder is only installed if the user says so", async (t) => {
  const w = await world(t);
  w.write(w.main, w.numbered("1.1.0"));
  const updater = w.begin(w.program(w.main));
  const look = updater.look();
  assert.deepEqual([look.older, look.version, look.files.length > 0], [true, "1.0.0", true]);
  assert.throws(() => updater.prepare(), /version 1\.0\.0, and 1\.1\.0 is installed[\s\S]*git merge upstream\/main[\s\S]*Only the user/);
  const { id } = updater.prepare(true);
  assert.throws(() => updater.start(id, { runId: "r", routineId: w.keeper }), /would undo an update/, "also if it was prepared before the release came");
  assert.equal(updater.busy, false);
  updater.start(id, null);
  assert.equal(path.basename(await w.installing()), id);
});
