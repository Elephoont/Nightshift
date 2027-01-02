// Taking a friend's pull request into the source that versions are made from, with real Git in temporary folders and a
// pretend GitHub. Also what this Nightshift is for, which decides whether it may.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, test, type TestContext } from "node:test";
import { APP_ROOT } from "../src/config.ts";
import { type ConnectionContext, CONNECTIONS } from "../src/connections.ts";
import { GITHUB_MANAGE, type GitHubHands, manageGitHubRepo, type TakesIn } from "../src/github-management.ts";
import { aboutRole, beforeContributing, setStanding, type Standing, standing, standingSettings } from "../src/role.ts";
import { Runner, type RunnerDeps } from "../src/runner.ts";
import { Db } from "../src/store/db.ts";
import { Routines } from "../src/store/routines.ts";
import { checkLevel, mergePull, originOf, type PullToTake, settleMerge, writeMerge } from "../src/take-in.ts";
import { type AskedBy, Updater } from "../src/updates.ts";
import { tempDir, tempPaths, until } from "./helpers.ts";

const repo = "me/app";
const ME = { id: 1, login: "me" };
const FRIEND = { id: 2, login: "Friend" };
const git = (at: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", "-c", "core.safecrlf=false", "-c", "core.symlinks=false", ...args], { cwd: at, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const LINES = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
const code = (change: Record<number, string> = {}, end = "\n") => LINES.map((line, i) => change[i + 1] ?? line).join(end) + end;
const PASSES = 'import { test } from "node:test";\ntest("fine", () => {});\n';

/** Every file of a folder except Git's own, with what's in it. */
function everything(root: string): Record<string, string> {
  return Object.fromEntries((fs.readdirSync(root, { recursive: true, encoding: "utf8" })).filter((n) => !/^\.git(\\|\/|$)/.test(n) && fs.statSync(path.join(root, n)).isFile()).sort().map((n) => [n.replaceAll("\\", "/"), fs.readFileSync(path.join(root, n), "latin1")]));
}

/** A source folder that's level with main and has work that isn't committed, its GitHub, and a friend's clone. */
function world() {
  const base = tempDir();
  const [source, remote, friend] = ["source", "remote.git", "friend"].map((n) => path.join(base, n));
  const write = (root: string, name: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  };
  const manifest = { name: "nightshift-personal", version: "1.0.0" };
  write(source, "package.json", `${JSON.stringify(manifest, null, 2)}\n`);
  write(source, "package-lock.json", `${JSON.stringify({ ...manifest, packages: { "": manifest } }, null, 2)}\n`);
  write(source, ".gitignore", "server-watch/watch.json\nnode_modules/\n");
  write(source, "scripts/setup.ps1", "exit 0\n");
  write(source, "test/a.test.ts", PASSES);
  write(source, "src/code.ts", code());
  write(source, "src/windows.ts", code());
  write(source, "docs/guide.md", code());
  git(source, "init", "-q", "-b", "main");
  git(source, "add", ".");
  git(source, "commit", "-qm", "First");
  const first = git(source, "rev-parse", "HEAD");
  // Main goes on, so a branch from the first commit is stale.
  write(source, "src/later.ts", "later\n");
  git(source, "add", ".");
  git(source, "commit", "-qm", "Second");
  git(base, "clone", "-q", "--bare", source, remote);
  git(base, "clone", "-q", remote, friend);
  // Work that isn't committed, a new file, a private one, and one with the line ends of Windows.
  write(source, "src/code.ts", code({ 2: "my own work" }));
  write(source, "src/new.ts", "mine\n");
  write(source, "server-watch/watch.json", "private");
  write(source, "src/windows.ts", code({ 3: "mine too" }, "\r\n"));
  return {
    base, source, remote, friend, first, write,
    main: git(source, "rev-parse", "HEAD"),
    /** The friend's branch with these files, as pull request 7. Null deletes one. */
    pull(files: Record<string, string | null>, from = "origin/main", more?: () => void): PullToTake {
      git(friend, "checkout", "-q", "--detach", from);
      for (const [name, text] of Object.entries(files)) text === null ? fs.rmSync(path.join(friend, name)) : write(friend, name, text);
      git(friend, "add", "-A", "-f");
      more?.();
      git(friend, "commit", "-qm", "A friend's change");
      git(friend, "push", "-qf", "origin", "HEAD:refs/pull/7/head");
      return { repo, number: 7, sha: git(friend, "rev-parse", "HEAD"), title: "Add a thing", author: "Friend", authorId: 2, base: "main" };
    },
  };
}
type World = ReturnType<typeof world>;

const windows = { skip: process.platform !== "win32", timeout: 300_000 };
/** These mostly wait for Git and PowerShell, so a few run side by side, at the end of this file. */
const gitTests: [string, (t: TestContext) => Promise<void>][] = [];
const gitTest = (name: string, body: (t: TestContext) => Promise<void>) => gitTests.push([name, body]);

/** An installed Nightshift with that source, whose installer only notes that it was asked. */
function nightshift(t: TestContext, w: World, { role = "main" }: { role?: string } = {}) {
  const addApp = (name: string, version: string) => {
    const app = path.join(w.base, name);
    w.write(app, "package.json", JSON.stringify({ name: "nightshift-personal", version }));
    for (const part of ["evidence", "progress"]) w.write(app, `src/preinstall-${part}.mjs`, fs.readFileSync(path.join(APP_ROOT, "src", `preinstall-${part}.mjs`), "utf8"));
    fs.mkdirSync(path.join(app, "runtime", "node"), { recursive: true });
    fs.copyFileSync(process.execPath, path.join(app, "runtime", "node", "node.exe"));
    fs.mkdirSync(path.join(app, "node_modules"));
    return app;
  };
  const paths = tempPaths();
  const db = new Db(paths.db);
  setStanding(db, role, repo);
  const routines = new Routines(paths);
  const runner = new Runner({ paths, db, routines, githubToken: () => "secret-token", geminiKey: () => "mock-gemini-key", url: () => "http://127.0.0.1:9" } as RunnerDeps);
  const installs: { folder: string; files: Record<string, string>; fails: () => void }[] = [];
  const open: Updater[] = [];
  const start = (app: string) => {
    const updater = new Updater({
      paths, db, runner, routines, app, source: w.source, installed: true, remote: w.remote,
      install: (folder) => new Promise((done) => installs.push({ folder, files: everything(w.source), fails: () => done(1) })),
    });
    open.push(updater);
    return (runner.updater = updater);
  };
  const first = start(addApp("app-1", "1.0.0"));
  t.after(async () => {
    for (const u of open) u.close();
    await runner.shutdown();
    db.close();
  });
  const by: AskedBy = null;
  return {
    paths, db, routines, runner, installs, by, updater: first,
    /** As if the installer had put the new version in place of this one. */
    restartAs(version: string, app = "app-2"): Updater {
      for (const u of open) u.close();
      const updater = start(addApp(app, version));
      updater.started();
      return updater;
    },
    restart(): Updater {
      for (const u of open) u.close();
      const updater = start(path.join(w.base, "app-1"));
      updater.started();
      return updater;
    },
    folders: () => fs.readdirSync(path.join(paths.data, "updates")),
  };
}

gitTest("a stale branch goes in next to work that isn't committed, and survives the next own version", async (t) => {
  const w = world();
  const n = nightshift(t, w);
  const pull = w.pull({ "src/code.ts": code({ 20: "from a friend" }), "src/windows.ts": code({ 25: "also theirs" }), "docs/guide.md": code({ 5: "explained" }), "src/theirs.ts": "new\n", "test/b.test.ts": PASSES }, w.first);
  const before = everything(w.source);
  const { version, files } = await n.updater.takeIn(pull, "", n.by);
  assert.equal(version, "1.0.1");
  assert.deepEqual(files, ["docs/guide.md", "package-lock.json", "package.json", "src/code.ts", "src/theirs.ts", "src/windows.ts", "test/b.test.ts"]);
  assert.deepEqual(everything(w.source), before, "nothing changes before the tests have passed");
  assert.throws(() => n.updater.mayTakeIn(repo), /being installed already/);

  const { folder, files: written } = await until("it to install", () => n.installs[0]);
  assert.equal(written["src/code.ts"], code({ 2: "my own work", 20: "from a friend" }));
  assert.equal(written["src/windows.ts"], code({ 3: "mine too", 25: "also theirs" }, "\r\n"), "with the line ends it had");
  assert.equal(written["docs/guide.md"], code({ 5: "explained" }), "also what isn't part of the program");
  assert.deepEqual([written["src/theirs.ts"], written["src/new.ts"], written["src/later.ts"], written["server-watch/watch.json"]], ["new\n", "mine\n", "later\n", "private"]);
  assert.deepEqual([JSON.parse(written["package.json"]).version, JSON.parse(written["package-lock.json"]).packages[""].version], ["1.0.1", "1.0.1"]);
  for (const name of ["src/code.ts", "src/theirs.ts", "package.json"]) assert.equal(fs.readFileSync(path.join(folder, name), "latin1"), written[name], "what was tested is what's in the source");
  assert.ok(!JSON.parse(fs.readFileSync(path.join(folder, ".release-inputs.json"), "utf8")).includes("server-watch/watch.json"));
  assert.equal(git(w.source, "rev-parse", "HEAD"), w.main, "its own Git is only read");
  assert.equal(git(w.source, "diff", "--cached", "--name-only"), "");

  const next = n.restartAs("1.0.1");
  const notice = n.db.inbox().find((i) => i.title === "Nightshift 1.0.1 is installed")!;
  assert.match(notice.body, new RegExp(`pull request #7 by Friend, commit ${pull.sha}, which is in the source now`));
  assert.match(notice.body, /Co-authored-by: Friend <2\+Friend@users\.noreply\.github\.com>/);
  assert.deepEqual(next.takenIn.map((x) => [x.number, x.sha, x.author, x.version]), [[7, pull.sha, "Friend", "1.0.1"]]);
  assert.ok(!n.folders().some((f) => f.startsWith("take-in-")));
  assert.deepEqual(everything(w.source), written);

  w.write(w.source, "src/new.ts", "mine, newer\n");
  const own = path.join(n.paths.data, "updates", next.prepare().id);
  assert.equal(fs.readFileSync(path.join(own, "src/code.ts"), "latin1"), code({ 2: "my own work", 20: "from a friend" }), "the next version still has it");
});

gitTest("a conflict, another commit, a source that isn't level and a role that may not change nothing", async (t) => {
  const w = world();
  const n = nightshift(t, w);
  const before = everything(w.source);
  const refused = async (pull: PullToTake, why: RegExp) => {
    await assert.rejects(n.updater.takeIn(pull, "", n.by), why);
    assert.deepEqual(everything(w.source), before);
    assert.deepEqual([n.updater.busy, n.folders()], [false, []], "nothing is left behind");
  };
  await refused(w.pull({ "src/code.ts": code({ 2: "something else" }) }), /conflicts with the source as it is now.*src\/code\.ts/);
  const agreed = w.pull({ "src/theirs.ts": "one\n" });
  const moved = w.pull({ "src/theirs.ts": "two\n" });
  await refused(agreed, /has changed since the user said yes/);
  await refused(w.pull({ "src/new.ts": "theirs\n" }), /conflicts.*src\/new\.ts/);

  setStanding(n.db, "contributor", repo, "friend/app");
  await refused(moved, /isn't the main Nightshift/);
  n.db.setSetting("role", "");
  await refused(moved, /hasn't been chosen yet/);
  setStanding(n.db, "main", "me/other");
  await refused(moved, /main repository is me\/other/);
  setStanding(n.db, "main", repo);

  // Main has something that the source's Git doesn't know about.
  git(w.friend, "checkout", "-q", "--detach", "origin/main");
  w.write(w.friend, "src/more.ts", "more\n");
  git(w.friend, "add", "-A");
  git(w.friend, "commit", "-qm", "Third");
  git(w.friend, "push", "-q", "origin", "HEAD:refs/heads/main");
  await refused(w.pull({ "src/theirs.ts": "three\n" }), /isn't level with main on GitHub/);
  assert.equal(n.installs.length, 0);
});

gitTest("a pull request can't hide a conflict, reach private files or bring anything but real files", async (t) => {
  const w = world();
  const n = nightshift(t, w);
  const before = everything(w.source);
  const blob = git(w.friend, "rev-parse", "HEAD:src/code.ts");
  const cases: [Record<string, string | null>, RegExp, (() => void)?][] = [
    [{ ".gitattributes": "* merge=union\n", "src/code.ts": code({ 2: "something else" }) }, /conflicts.*src\/code\.ts/],
    [{ ".gitattributes": "*.ts filter=evil\n", "src/theirs.ts": "x\n" }, /Git's own settings files.*\.gitattributes/],
    [{ ".gitignore": "node_modules/\n" }, /Git's own settings files.*\.gitignore/],
    [{ "server-watch/watch.json": "theirs" }, /private or made here.*server-watch\/watch\.json/],
    [{ "node_modules/x/index.js": "x" }, /can't have.*node_modules/],
    [{}, /links or other repositories.*src\/link/, () => git(w.friend, "update-index", "--add", "--cacheinfo", `120000,${blob},src/link`)],
    [{}, /links or other repositories.*sub/, () => git(w.friend, "update-index", "--add", "--cacheinfo", `160000,${w.main},sub`)],
    [{}, /only differ in capitals.*SRC/, () => git(w.friend, "-c", "core.ignorecase=false", "update-index", "--add", "--cacheinfo", `100644,${blob},SRC/x.ts`)],
    // The last one, because Git on Windows can't take this name out of the friend's folder again.
    [{}, /can't have: docs\/aux\.md/, () => git(w.friend, "-c", "core.protectNTFS=false", "update-index", "--add", "--cacheinfo", `100644,${blob},docs/aux.md`)],
  ];
  for (const [files, why, more] of cases) {
    await assert.rejects(n.updater.takeIn(w.pull(files, "origin/main", more), "", n.by), why);
    git(w.friend, "reset", "-q", "--hard");
  }
  assert.deepEqual(everything(w.source), before);
  assert.equal(n.installs.length, 0);
});

gitTest("if its tests fail, the source stays as it was and no routine is started to fix it", async (t) => {
  const w = world();
  const n = nightshift(t, w);
  n.db.setSetting("paused", "yes");
  const keeper = n.routines.create({ name: "Keeper", updates: "allow" }, "x").id;
  const before = everything(w.source);
  await n.updater.takeIn(w.pull({ "test/b.test.ts": 'import { test } from "node:test";\ntest("the friend\'s test", () => { throw new Error("expected 1"); });\n' }), "", n.by);
  await until("it to give up", () => !n.updater.busy);
  assert.deepEqual(everything(w.source), before);
  const [notice] = n.db.inbox();
  assert.deepEqual([notice.kind, notice.title], ["problem", "Nightshift 1.0.1 wasn't installed"]);
  assert.match(notice.body, /pull request #7 by Friend.*isn't in the source now[\s\S]*Its tests failed[\s\S]*the friend's test/);
  assert.deepEqual([n.db.runsOf(keeper, 1).length, n.installs.length, n.updater.takenIn.length, n.folders()], [0, 0, 0, []]);
});

gitTest("if the source changes meanwhile, it's merged and tested again before anything is written", async (t) => {
  const w = world();
  const n = nightshift(t, w);
  await n.updater.takeIn(w.pull({ "src/code.ts": code({ 20: "from a friend" }) }), "", n.by);
  w.write(w.source, "src/code.ts", code({ 2: "my own work", 10: "written meanwhile" }));
  const { folder, files } = await until("it to install", () => n.installs[0]);
  const both = code({ 2: "my own work", 10: "written meanwhile", 20: "from a friend" });
  assert.deepEqual([files["src/code.ts"], fs.readFileSync(path.join(folder, "src/code.ts"), "latin1")], [both, both]);
  assert.equal(n.folders().length, 2, "the first copy is gone");

  // The installer fails, so the source goes back to how it was, and not to how it was at first.
  n.installs[0].fails();
  await until("it to give up", () => !n.updater.busy);
  const after = everything(w.source);
  assert.deepEqual([after["src/code.ts"], JSON.parse(after["package.json"]).version], [code({ 2: "my own work", 10: "written meanwhile" }), "1.0.0"]);
  assert.match(n.db.inbox()[0].body, /isn't in the source now/);
});

gitTest("after a crash halfway the source is as it was, or complete if the version is installed", async (t) => {
  const w = world();
  const n = nightshift(t, w);
  const pull = w.pull({ "src/code.ts": code({ 20: "from a friend" }), "docs/guide.md": null, "src/theirs.ts": "new\n" });
  const before = everything(w.source);
  const folder = "take-in-test";
  const dir = path.join(n.paths.data, "updates", folder);
  const merge = () => mergePull(dir, w.source, pull, "", () => "1.0.1", w.remote);
  const job = (stage: string) => n.db.setSetting("updating", JSON.stringify({ id: "x", version: "1.0.1", stage, by: null, app: "app-1", takes: { ...pull, folder } }));
  /** Only some of it was written, as if the PC went off then. */
  const half = async () => {
    await merge();
    writeMerge(dir);
    const all = everything(w.source);
    for (const name of ["docs/guide.md", "package.json"]) w.write(w.source, name, before[name]);
    w.write(w.source, "src/code.ts.nightshift-new", "half");
    return all;
  };
  await half();
  job("waiting");
  n.restart();
  assert.deepEqual(everything(w.source), before);
  assert.match(n.db.inbox()[0].body, /closed before it got to that/);
  assert.equal(fs.existsSync(dir), false);

  const all = await half();
  job("installing");
  n.restartAs("1.0.1");
  assert.deepEqual(everything(w.source), all);
  for (const [name, text] of Object.entries(before)) w.write(w.source, name, text);
  fs.rmSync(path.join(w.source, "src/theirs.ts"));

  // What someone else changed since isn't overwritten, and the way back isn't thrown away.
  await half();
  w.write(w.source, "src/code.ts", "changed by someone\n");
  assert.deepEqual([settleMerge(dir, false), fs.readFileSync(path.join(w.source, "src/code.ts"), "utf8")], [["src/code.ts"], "changed by someone\n"]);
  assert.equal(fs.existsSync(path.join(w.source, "src/theirs.ts")), false);
  w.write(w.source, "src/code.ts", before["src/code.ts"]);
  assert.deepEqual(settleMerge(dir, false), []);
  // A file that changed since the merge stops it before the first one is written.
  await merge();
  w.write(w.source, "src/code.ts", "changed just now\n");
  assert.throws(() => writeMerge(dir), /changed in the source just now/);
  assert.deepEqual(everything(w.source), { ...before, "src/code.ts": "changed just now\n" });
});

gitTest("bringing an old checkout level changes no file, and then a pull request fits", async () => {
  const w = world();
  // Git is behind, and everything since then is there without Git knowing.
  git(w.source, "update-ref", "HEAD", w.first);
  git(w.source, "read-tree", w.first);
  git(w.source, "remote", "add", "origin", w.remote);
  const before = everything(w.source);
  await assert.rejects(checkLevel(w.source, w.main), /isn't level with main/);
  assert.equal(git(w.source, "diff", "--cached", "--name-only"), "", "the index is empty");
  git(w.source, "fetch", "origin", "main");
  git(w.source, "reset", "--mixed", "FETCH_HEAD");
  assert.deepEqual(everything(w.source), before);
  await checkLevel(w.source, w.main);
  assert.equal(git(w.source, "ls-files", "--deleted"), "", "nothing on main is missing here");
  assert.equal(git(w.source, "check-ignore", "server-watch/watch.json"), "server-watch/watch.json");
  assert.deepEqual(git(w.source, "status", "--porcelain").split("\n").map((l) => l.trim().split(" ").at(-1)).sort(), ["src/code.ts", "src/new.ts", "src/windows.ts"]);
  const merged = await mergePull(path.join(w.base, "dir"), w.source, w.pull({ "src/theirs.ts": "x\n" }, w.first), "", () => "1.0.1", w.remote);
  assert.ok(merged.names.includes("src/theirs.ts") && !merged.names.includes("server-watch/watch.json"));
  // The way back.
  git(w.source, "reset", "--mixed", w.first);
  assert.deepEqual(everything(w.source), before);
});

// What agents may do, by what this Nightshift is for

const shaA = "a".repeat(40);
/** A pretend GitHub with pull request 7 by a friend. */
function fakeGitHub(sha: string, main: string, change: object = {}) {
  const fake = {
    sent: [] as string[], pull: { number: 7, title: "Add a thing", state: "open", merged: false, mergeable: true, changed_files: 1, commits: 1, user: FRIEND as object, head: { sha, label: "Friend:thing", repo: { full_name: "Friend/app" } }, base: { ref: "main" }, ...change },
    send: (async (url, init) => {
      const at = new URL(String(url)).pathname.replace(`/repos/${repo}`, "");
      if ((init?.method ?? "GET") !== "GET") return fake.sent.push(at), Response.json({ merged: true });
      const answers: Record<string, unknown> = { "": { default_branch: "main" }, "/user": ME, "/branches/main": { commit: { sha: main } }, "/pulls/7": fake.pull, "/pulls/7/files": [{ filename: "src/a.ts", status: "modified", additions: 3, deletions: 1 }], "/pulls/7/commits": [{ sha, author: ME, commit: {} }] };
      return at in answers ? Response.json(answers[at]) : new Response("{}", { status: 404 });
    }) as typeof fetch,
  };
  return fake;
}

test("a friend's pull request only goes in with a yes for the commit that's there then", async () => {
  const db = new Db(tempPaths().db);
  setStanding(db, "main", repo);
  const started: PullToTake[] = [];
  let level = true;
  const takeIn: TakesIn = {
    origin: () => repo, may: () => {}, taken: () => [],
    checkLevel: async () => {
      if (!level) throw new Error("isn't level");
    },
    start: async (pull) => (started.push(pull), "ok"),
  };
  const take = (fake: ReturnType<typeof fakeGitHub>, confirm?: GitHubHands["confirm"], operation = "take_in_pull") => manageGitHubRepo(repo, () => ({ repo, token: "secret-token" }), operation, { number: 7, sha: shaA }, fake.send, undefined, { confirm, takeIn, standing: () => standing(db) });
  try {
    await assert.rejects(take(fakeGitHub(shaA, shaA)), /didn't approve/, "nobody to ask");
    await assert.rejects(take(fakeGitHub(shaA, shaA), async () => false), /didn't approve this, so nothing was taken in/);
    const moved = fakeGitHub(shaA, shaA);
    await assert.rejects(take(moved, async () => ((moved.pull.head.sha = "b".repeat(40)), true)), /has changed/);
    const never = () => assert.fail("asked");
    await assert.rejects(take(fakeGitHub(shaA, shaA, { base: { ref: "other" } }), never), /goes into other and not into main/);
    level = false;
    await assert.rejects(take(fakeGitHub(shaA, shaA), never), /isn't level/);
    level = true;
    await assert.rejects(take(fakeGitHub(shaA, shaA), never, "merge_pull"), /Use take_in_pull/, "a merge on GitHub would get lost");
    assert.equal(started.length, 0);
    const asked: string[] = [];
    await take(fakeGitHub(shaA, shaA), async (wants, reason) => !!asked.push(`${wants}. ${reason}`));
    assert.match(asked[0], /^take in pull request #7 by Friend\. .*everything your Windows account can do.*releases.*only for this exact commit/);
    assert.deepEqual(started, [{ repo, number: 7, sha: shaA, title: "Add a thing", author: "Friend", authorId: 2, base: "main" }]);
  } finally {
    db.close();
  }
});

test("each role has its own limits, and one that wasn't chosen has none of them", async () => {
  const db = new Db(tempPaths().db);
  const own = { user: ME, head: { sha: shaA, label: "me:x", repo: { full_name: repo } } };
  const use = (operation: string, origin: string | null = null) => {
    const fake = fakeGitHub(shaA, shaA, own);
    const hands = { standing: () => standing(db), takeIn: { origin: () => origin } as TakesIn };
    return manageGitHubRepo(repo, () => ({ repo, token: "secret-token" }), operation, { number: 7, sha: shaA, version: "1.0.0", body: "x" }, fake.send, () => { throw new Error("no kept file"); }, hands).then(() => `sent ${fake.sent}`, (e: Error) => e.message);
  };
  try {
    assert.deepEqual(standing(db), { role: "use", repo: null, fork: null }, "a new installation isn't the main one");
    assert.match(await use("publish_release"), /only used here and isn't the main one, so it can't publish/);
    assert.equal(await use("merge_pull"), "sent /pulls/7/merge", "another repository isn't its business");
    assert.throws(() => setStanding(db, "contributor", ""), /main repository first/);
    assert.throws(() => setStanding(db, "main", "nonsense"), /owner\/repository/);
    assert.throws(() => setStanding(db, "owner", repo), /Choose/);
    setStanding(db, "contributor", "ME/App", "friend/app");
    assert.match(await use("publish_release"), /contributor's, so it can't publish/);
    assert.match(await use("merge_pull"), /contributor's, so it can't merge into the main repository/);
    setStanding(db, "main", repo);
    assert.match(await use("publish_release"), /no kept file/);
    assert.equal(await use("merge_pull", repo), "sent /pulls/7/merge", "its own pull requests go on as before");
    db.setSetting("role", "");
    assert.match(await use("publish_release"), /no kept file/);
    assert.equal(await use("merge_pull", repo), "sent /pulls/7/merge");
  } finally {
    db.close();
  }
  assert.match(aboutRole({ role: "main", repo, fork: null })!, /main Nightshift.*me\/app.*take_in_pull/);
  assert.match(aboutRole({ role: "contributor", repo, fork: "friend/app" })!, /contributor's.*me\/app.*friend\/app.*head `friend:branch`.*can't publish/);
  assert.match(aboutRole({ role: "contributor", repo, fork: null })!, /hasn't entered its fork yet.*`owner:branch`.*can't publish/);
  assert.equal(aboutRole({ role: null, repo: null, fork: null }), null);
});

test("a contributor's pull request into the main repository comes from their fork", async () => {
  const paths = tempPaths();
  let db = new Db(paths.db);
  const sent: { at: string; body: unknown }[] = [];
  let status = 201;
  const send = (async (url, init) => {
    // Whether the branch is recent enough has a test of its own.
    if (new URL(String(url)).pathname.includes("/compare/")) return Response.json({ behind_by: 0 });
    sent.push({ at: new URL(String(url)).pathname, body: JSON.parse(String(init?.body)) });
    return Response.json({ number: 8 }, { status });
  }) as typeof fetch;
  const open = (head: string, into = repo) => manageGitHubRepo(into, () => ({ repo: into, token: "secret-token" }), "create_pull", { title: "Add a thing", body: "Why", head, base: "main" }, send, undefined, { standing: () => standing(db) });
  const goes = async (head: string, into = repo) => {
    sent.length = 0;
    await open(head, into);
    assert.deepEqual(sent, [{ at: `/repos/${into}/pulls`, body: { title: "Add a thing", body: "Why", head, base: "main" } }]);
  };
  const refused = async (head: string, why: RegExp) => {
    sent.length = 0;
    await assert.rejects(open(head), why);
    assert.deepEqual(sent, []);
  };
  const described = () => JSON.stringify(CONNECTIONS.find((c) => c.id === GITHUB_MANAGE)!.tools({ githubManagement: () => ({ repo, token: "secret-token" }), githubHands: { standing: () => standing(db) } } as ConnectionContext));
  try {
    assert.throws(() => setStanding(db, "contributor", repo), /Enter your fork/);
    for (const wrong of ["friend", "friend/app/x", "https://github.com/friend/app", "friend:app"]) assert.throws(() => setStanding(db, "contributor", repo, wrong), /Enter your fork/);
    for (const same of [repo, "ME/App", "me/other"]) assert.throws(() => setStanding(db, "contributor", repo, same), /can't belong to me/);
    assert.equal(standing(db).role, "use", "nothing is saved halfway");

    setStanding(db, "contributor", repo, " friend/app ");
    await goes("friend:feature");
    await goes("Friend:feature/one");
    for (const head of ["feature", "me:feature", "stranger:feature"]) await refused(head, /from its fork friend\/app.*friend:branch/);
    await refused("friend:a:b", /Invalid GitHub branch/);
    await goes("feature", "friend/app"); // within the fork it's up to them
    assert.match(described(), /always its fork friend\/app, so give friend:branch/);
    assert.deepEqual(standingSettings(standing(db)), { thisNightshiftIs: "contributor", mainRepository: repo, fork: "friend/app", headOfItsPullRequests: "friend:branch" });
    status = 422;
    await assert.rejects(open("friend:feature"), /HTTP 422.*friend:feature was pushed/);
    status = 201;

    db.close();
    db = new Db(paths.db);
    assert.deepEqual(standing(db), { role: "contributor", repo, fork: "friend/app" }, "after a restart");
    setStanding(db, "contributor", repo, "friend/renamed");
    for (const role of ["main", "use"]) {
      setStanding(db, role, repo);
      assert.deepEqual(standing(db), { role, repo, fork: "friend/renamed" }, "kept for later");
      await goes("feature");
      await goes("friend:feature");
      assert.doesNotMatch(described() + aboutRole(standing(db)) + JSON.stringify(standingSettings(standing(db))), /friend/);
    }
    for (const role of ["", "contributor"]) {
      // From before there were roles, or before there were forks.
      db.setSetting("role", role);
      db.setSetting("forkRepo", "");
      await goes("feature");
      await goes("friend:feature");
    }
    assert.deepEqual(standingSettings(standing(db)), { thisNightshiftIs: "contributor", mainRepository: repo, fork: "not entered yet", headOfItsPullRequests: "owner:branch" });
  } finally {
    db.close();
  }
});

test("a contributor's pull request is only sent from a branch that's pushed and recent", async () => {
  const clone = tempDir();
  const commit = (name: string, hoursAgo: number) => {
    const at = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
    execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", name], { cwd: clone, env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at }, stdio: "ignore" });
  };
  git(clone, "init", "-b", "main");
  commit("Start", 90);
  git(clone, "branch", "stale");
  commit("Second", 30);
  git(clone, "branch", "drifted");
  commit("Third", 2);
  commit("Fourth", 1);
  for (const branch of ["stale", "drifted"]) {
    git(clone, "switch", branch);
    commit(`A feature on ${branch}`, 0);
  }
  git(clone, "switch", "-c", "feature/fresh", "main");
  commit("A fresh feature", 0);

  const asked: string[] = [];
  let posts = 0;
  let broken: RegExp | null = null;
  /** Answers like GitHub, from that folder. The fork has the same branches. */
  const send = (async (url, init) => {
    const { pathname, searchParams } = new URL(String(url));
    const at = decodeURIComponent(pathname).replace(/^\/repos\/[^/]+\/[^/]+/, "");
    if (init?.method === "POST") return posts++, Response.json({ number: 8 }, { status: 201 });
    asked.push(at);
    if (broken?.test(at)) return Response.json({}, { status: 500 });
    try {
      if (at.startsWith("/branches/")) return Response.json({ commit: { sha: git(clone, "rev-parse", "--verify", at.slice(10)) } });
      if (at === "/commits") {
        const found = git(clone, "rev-list", "-1", `--before=${searchParams.get("until")}`, searchParams.get("sha")!);
        return Response.json(found ? [{ sha: found }] : []);
      }
      const [, base, head] = /^\/compare\/(.+)\.\.\.friend:(.+)$/.exec(at)!;
      assert.equal(searchParams.get("page"), "2", "without the changed files, which can be too large to read");
      return Response.json({ behind_by: Number(git(clone, "rev-list", "--count", `${head}..${base}`)) });
    } catch {
      return Response.json({}, { status: 404 });
    }
  }) as typeof fetch;
  const db = new Db(tempPaths().db);
  const open = async (head: string, { into = repo, base = "main" } = {}) => {
    asked.length = posts = 0;
    const said = await manageGitHubRepo(into, () => ({ repo: into, token: "secret-token" }), "create_pull", { title: "Add a thing", head, base }, send, undefined, { standing: () => standing(db) }).then(() => "sent", (e: Error) => e.message);
    assert.equal(posts, said === "sent" ? 1 : 0);
    return said;
  };
  try {
    setStanding(db, "contributor", repo, "friend/app");
    assert.equal(await open("friend:feature/fresh"), "sent");
    assert.deepEqual(asked, ["/compare/main...friend:feature/fresh"]);
    assert.equal(await open("friend:drifted"), "sent", "main moved on in the last hours");
    assert.match(await open("friend:stale"), /^friend:stale is 3 commits behind main of me\/app\. It may only lack commits from the last 6 hours.*nothing was sent.*git fetch upstream and git merge upstream\/main.*push/);
    assert.match(await open("friend:unpushed"), /doesn't know the branch friend:unpushed\. Push it to the fork friend\/app first/);
    assert.match(await open("friend:feature/fresh", { base: "nowhere" }), /couldn't check whether friend:feature\/fresh is recent enough, so nothing was sent/);
    for (const at of [/^\/compare/, /^\/commits/]) {
      broken = at;
      assert.match(await open("friend:drifted"), /couldn't check whether friend:drifted is recent enough, so nothing was sent\. GitHub request failed \(HTTP 500\)/);
    }
    broken = null;

    // Everyone else goes on as before, without a question to GitHub.
    const free = async (head: string, into = repo) => {
      assert.equal(await open(head, { into }), "sent");
      assert.deepEqual(asked, []);
    };
    await free("stale", "friend/app");
    for (const role of ["main", "use", ""]) {
      db.setSetting("role", role);
      await free("friend:stale");
    }
    db.setSetting("role", "contributor");
    db.setSetting("forkRepo", "");
    await free("friend:stale");
  } finally {
    db.close();
  }
});

test("a contributor's ready-made routine says what has to be done first", () => {
  const ready = { origin: "Friend/App", upstream: "me/app", github: true };
  const friend = { role: "contributor" as const, repo, fork: "friend/app" };
  assert.deepEqual(beforeContributing(friend, ready), []);
  const first = (who: Standing, now = ready) => beforeContributing(who, now)[0];
  for (const role of [null, "use" as const]) assert.match(first({ role, repo: null, fork: null }), /choose Contributor/);
  assert.match(first({ ...friend, fork: null }), /enter your fork/);
  assert.match(first(friend, { ...ready, origin: "me/app" }), /isn't a clone of friend\/app/);
  assert.match(first(friend, { ...ready, upstream: null! }), /git remote add upstream https:\/\/github\.com\/me\/app\.git/);
  assert.match(first(friend, { ...ready, github: false }), /save a token/);
});

test("an installation from before is asked once, and goes on as it was until then", async () => {
  const paths = tempPaths();
  new Db(paths.db).close();
  const old = new DatabaseSync(paths.db);
  old.exec("DELETE FROM settings"); // as it was before there were roles
  old.close();
  const db = new Db(paths.db);
  const runner = new Runner({ paths, db, routines: new Routines(paths) } as RunnerDeps);
  const updater = new Updater({ paths, db, runner, routines: new Routines(paths), app: APP_ROOT, source: APP_ROOT, installed: true });
  try {
    assert.deepEqual(updater.standing, { role: null, repo: null, fork: null });
    updater.started();
    updater.started();
    assert.deepEqual(db.inbox().map((i) => i.title), ["What is this Nightshift for?"]);
    const clone = tempDir();
    fs.mkdirSync(path.join(clone, ".git"));
    fs.writeFileSync(path.join(clone, "package.json"), '{ "name": "nightshift-personal", "version": "1.0.0" }');
    fs.writeFileSync(path.join(clone, ".git", "config"), '[remote "origin"]\n\turl = https://github.com/friend/app.git\n[remote "upstream"]\n\turl = https://github.com/me/app.git\n');
    updater.setSource(clone);
    const { origin, upstream } = updater.look().standing;
    assert.deepEqual([origin, upstream, updater.standing.fork], ["friend/app", "me/app", null], "only suggested");
    updater.setStanding("contributor", repo, "friend/app");
    assert.deepEqual([updater.standing.role, updater.standing.fork], ["contributor", "friend/app"]);
  } finally {
    updater.close();
    db.close();
  }
});

test("the repository of the source comes from its Git settings", () => {
  const at = tempDir();
  assert.equal(originOf(at), null);
  fs.mkdirSync(path.join(at, ".git"));
  for (const [url, name] of [["https://github.com/me/app.git", "me/app"], ["https://github.com/me/app", "me/app"], ["git@github.com:me/my.app.git", "me/my.app"], ["https://example.com/me/app", null]]) {
    fs.writeFileSync(path.join(at, ".git", "config"), `[core]\n\tbare = false\n[remote "other"]\n\turl = https://github.com/x/y\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch "main"]\n\tremote = origin\n`);
    assert.equal(originOf(at), name);
    assert.equal(originOf(at, "upstream"), null);
  }
});

test("in a real run a routine takes it in with the user's yes, and without one nothing happens", windows, async (t) => {
  const w = world();
  const n = nightshift(t, w);
  const pull = w.pull({ "src/theirs.ts": "new\n" });
  const fake = fakeGitHub(pull.sha, w.main);
  for (const [key, value] of [["cleaned", String(Date.now())], ["geminiModel", "gemini-test"], ["geminiAuto", "yes"], ["githubManagement", "yes"]]) n.db.setSetting(key, value);
  const { id } = n.routines.create({ name: "Taker", provider: "gemini", notify: "never", connections: [GITHUB_MANAGE], githubManageRepo: repo }, "Take it in.");
  const bodies: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.startsWith("https://api.github.com/")) return fake.send(url, init);
    bodies.push(String(init.body));
    const part = bodies.at(-1)!.includes("functionResponse") ? { text: "Done" } : { functionCall: { name: "github_request", id: "1", args: { operation: "take_in_pull", number: 7, sha: pull.sha } } };
    return new Response(`data: ${JSON.stringify({ candidates: [{ content: { parts: [part] }, finishReason: "STOP" }] })}\n\n`);
  });
  const before = everything(w.source);
  for (const yes of [false, true]) {
    const run = n.runner.queue(id, "manual")!;
    const item = await until("the question", () => n.db.inbox().find((i) => i.runId === run.id && i.kind === "approval"));
    assert.equal(item.title, "Taker wants to take in pull request #7 by Friend");
    assert.equal(fs.existsSync(path.join(n.paths.data, "updates")), false, "nothing is even fetched before the yes");
    n.runner.answer(item.id, yes);
    await until("the run to end", () => n.db.run(run.id)?.endedAt);
    if (!yes) assert.deepEqual([n.updater.busy, everything(w.source)], [false, before]);
  }
  assert.match(bodies[0], /This is the main Nightshift/);
  assert.match(bodies.at(-1)!, /being tested as version 1\.0\.1/);
  const { files } = await until("it to install", () => n.installs[0]);
  assert.deepEqual([files["src/theirs.ts"], fake.sent], ["new\n", []], "and GitHub stays as it is");
  assert.ok(n.db.inbox().some((i) => i.title === "Taker is taking in pull request #7 by Friend, as Nightshift 1.0.1"));
});

describe("with real Git", { concurrency: 3 }, () => {
  for (const [name, body] of gitTests) test(name, windows, body);
});
