// An accepted pull request waits for its turn while the source is being changed or installed, with real Git in temporary
// folders, a pretend GitHub and pretend models.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test, type TestContext } from "node:test";
import { GITHUB_MANAGE, manageGitHubRepo, type TakesIn } from "../src/github-management.ts";
import { GitHubPosts } from "../src/github-posts.ts";
import { maySource } from "../src/pull-line.ts";
import { setStanding } from "../src/role.ts";
import { startCause } from "../src/start.ts";
import type { PullToTake } from "../src/take-in.ts";
import type { Run } from "../src/types.ts";
import { allowing, only, permissions, tempDir, until } from "./helpers.ts";
import { code, everything, fakeGitHub, git, nightshift, PASSES, repo, type World, world } from "./take-in-world.ts";

const windows = { skip: process.platform !== "win32", timeout: 300_000 };

/** The pretend GitHub of each test, by its token, because some of them run side by side. */
const gitHubs = new Map<string, typeof fetch>();
const online = globalThis.fetch;
globalThis.fetch = (url, init) => (gitHubs.get(new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "") ?? online)(url, init);

/** Also with a routine that changes the source, one that manages the repository and one that does neither. */
function setUp(t: TestContext, w: World) {
  const n = nightshift(t, w, { pretend: true });
  const answers = (send: typeof fetch) => void gitHubs.set(n.token, send);
  n.db.setSetting("githubManagement", "yes");
  n.db.setSetting("claude", JSON.stringify({ runsAtOnce: 5 }));
  const create = (name: string, more: object = {}) => n.routines.create({ name, provider: "gemini", notify: "never", ...more }, "Work.").id;
  const grant = { connections: [GITHUB_MANAGE], githubManageRepo: repo };
  const ids = { writer: create("Writer", { updates: "allow" }), feature: create("Feature", { changes: "direct", permissions: permissions({ files: [{ path: path.join(w.source, "src"), ...only("allow", "allow") }] }) }), taker: create("Taker", grant), other: create("Other") };
  /** Starts a run and gives what it can do, once it's at work. */
  const work = async (id: string, trigger: "manual" | "agent" = "manual") => {
    const before = n.attempts.length;
    const run = n.runner.queue(id, trigger)!;
    const attempt = await until("the run to begin", () => n.attempts[before]);
    return { ...attempt, run, end: async () => (attempt.finish(), await until("the run to end", () => n.db.run(run.id)!.endedAt)) };
  };
  const status = (run: Run) => n.db.run(run.id)!.status;
  return { ...n, answers, grant, ids, work, status, line: () => n.runner.updater!.pulls.list(), problems: () => n.db.inbox().filter((i) => i.kind === "problem") };
}
type Setup = ReturnType<typeof setUp>;

/** Has a run ask for it with the tool, and the user say yes. */
async function take(n: Setup, { tools, run }: Awaited<ReturnType<Setup["work"]>>, pull: PullToTake, operation = "take_in_pull"): Promise<string> {
  const answer = Promise.resolve(tools.connected.find((x) => x.name === "github_request")!.run({ operation, number: pull.number, sha: pull.sha })).then(String, (e: Error) => e.message);
  const asked = await Promise.race([answer.then(() => null), until("the question", () => n.db.pendingApprovals(run.id)[0])]);
  if (asked) await n.runner.answer(asked.id, true);
  return answer;
}

describe("the line for the source", { concurrency: 3 }, () => {
  test("a run that's changing the source finishes and installs first, then the pull request gets in by itself, and then the next feature", windows, async (t) => {
    const w = world();
    const n = setUp(t, w);
    const pull = w.pull({ "src/theirs.ts": "theirs\n", "src/code.ts": code({ 20: "from a friend" }) });
    const fake = fakeGitHub(pull.sha, w.main);
    n.answers(fake.send);

    const writer = await n.work(n.ids.writer);
    w.write(w.source, "src/new.ts", "half");
    const taker = await n.work(n.ids.taker);
    assert.match(await take(n, taker, pull), /in line now\. Waits: Writer is at work and may change the source\./);
    assert.match(await take(n, taker, pull), /yes to this commit already, so they weren't asked again\. Waits: Writer/);
    assert.match(await take(n, taker, pull, "list_taken_in"), /"waiting":\[\{.*"number":7.*Writer is at work.*"takenIn":\[\]/);
    assert.equal(n.db.inbox().filter((i) => i.kind === "approval").length, 1);
    assert.equal(n.line().length, 1);
    assert.deepEqual(n.folders(), [], "nothing is fetched before its turn");
    assert.doesNotMatch(n.db.setting("pullLine")!, /secret-token/);
    await taker.end();

    // What comes next waits for the pull request, and everything else goes on.
    const feature = n.runner.queue(n.ids.feature, "manual")!;
    assert.match(n.runner.waitOf(feature)!.reason, /^waits until pull request #7 is taken in, because it may change the source too$/);
    await (await n.work(n.ids.other)).end();

    w.write(w.source, "src/new.ts", "the writer's own\n");
    w.setVersion("1.0.1");
    assert.match(writer.tools.update!("A feature"), /1\.0\.1 is on its way/);
    await writer.end();
    await until("its own version", () => n.installs[0]);
    assert.equal(n.installs[0].files["src/theirs.ts"], undefined);
    assert.equal(n.status(feature), "queued");

    const updater = n.restartAs("1.0.1");
    const { files } = await until("the pull request", () => n.installs[1]);
    assert.deepEqual([files["src/new.ts"], files["src/theirs.ts"], files["src/code.ts"], JSON.parse(files["package.json"]).version], ["the writer's own\n", "theirs\n", code({ 2: "my own work", 20: "from a friend" }), "1.0.2"]);
    assert.equal(n.status(feature), "queued", "also while it's being tested");
    assert.deepEqual([n.line(), updater.look().taking], [[], { number: 7, author: "Friend" }]);

    const count = n.attempts.length;
    n.restartAs("1.0.2", "app-3");
    await until("the feature to begin", () => n.attempts[count]);
    assert.equal(n.status(feature), "running");
    assert.deepEqual(n.runner.updater!.takenIn.map((x) => [x.number, x.version]), [[7, "1.0.2"]]);
    assert.deepEqual([n.problems(), fake.sent], [[], []]);
  });

  test("the run that asks doesn't block itself, and a restart during the tests doesn't lose the yes", windows, async (t) => {
    const w = world();
    const n = setUp(t, w);
    n.routines.change(n.ids.writer, n.grant);
    const pull = w.pull({ "src/theirs.ts": "theirs\n" });
    n.answers(fakeGitHub(pull.sha, w.main).send);
    const run = await n.work(n.ids.writer);
    assert.match(await take(n, run, pull), /Waits: Writer is at work/);
    await run.end();
    await until("its tests", () => n.updater.taking && !n.line().length);
    n.restart();
    assert.match(n.problems()[0].body, /Your yes still counts, so it's tried again by itself/);
    const { files } = await until("it to install", () => n.installs[0]);
    assert.equal(files["src/theirs.ts"], "theirs\n");
    assert.equal(n.installs.length, 1);
  });

  test("the fix of a failed update goes first, and nobody waits for each other", windows, async (t) => {
    const w = world();
    const n = setUp(t, w);
    const pull = w.pull({ "src/theirs.ts": "theirs\n" });
    n.answers(fakeGitHub(pull.sha, w.main).send);
    const writer = await n.work(n.ids.writer);
    w.write(w.source, "test/bad.test.ts", PASSES.replace("{}", '{ throw new Error("no"); }'));
    w.setVersion("1.0.1");
    writer.tools.update!("Broken");
    const taker = await n.work(n.ids.taker);
    assert.match(await take(n, taker, pull), /Waits: an update of Nightshift is being tested or installed/);
    await taker.end();
    await writer.end();
    // The routine that has to fix it has another run in the queue, which has to be over before that.
    const count = n.attempts.length;
    const next = n.runner.queue(n.ids.writer, "agent", { cause: startCause(writer.run.id, "More") })!;
    await until("that run to begin", () => n.attempts[count]);
    assert.match(n.line()[0].state, /may change the source|a failed update is fixed first/);
    n.attempts[count].finish();
    await until("the fix", () => n.attempts[count + 1]);
    assert.ok(n.db.run(next.id)!.endedAt);
    assert.equal(n.line()[0].state, "Waits: Writer fixes a failed update first.");
    fs.rmSync(path.join(w.source, "test/bad.test.ts"));
    n.attempts[count + 1].finish();
    const { files } = await until("it to install", () => n.installs[0]);
    assert.equal(files["src/theirs.ts"], "theirs\n");
  });

  test("what changed while it waited ends it, with the reason and without fetching anything", windows, async (t) => {
    const w = world();
    const n = setUp(t, w);
    const pull = w.pull({ "src/theirs.ts": "theirs\n" });
    const before = everything(w.source);
    let fake = fakeGitHub(pull.sha, w.main);
    n.answers((...args) => fake.send(...args));
    const asker = n.db.addRun({ routineId: n.ids.taker, routineName: "Taker", trigger: "manual", model: "m" });
    n.db.updateRun(asker.id, { status: "succeeded", endedAt: Date.now() });
    /** In line behind a run that's at work, and what ends that. */
    const wait = async (pulls = [pull]) => {
      const writer = await n.work(n.ids.writer);
      for (const p of pulls) assert.match(await n.runner.updater!.pulls.hands({ runId: asker.id, routineId: n.ids.taker }).start(p, "secret-token", async () => ""), /in line now/);
      return writer.end;
    };
    const main = () => setStanding(n.db, "main", repo);
    const cases: [string, () => void, RegExp, () => void][] = [
      ["new commits", () => void (fake.pull.head.sha = "b".repeat(40)), /has changed\. Its head is now bbbb/, () => {}],
      ["closed", () => void (fake.pull.state = "closed"), /isn't open any more/, () => {}],
      ["another base", () => void (fake.pull.base.ref = "other"), /goes into other and not into main/, () => {}],
      ["role", () => setStanding(n.db, "contributor", repo, "friend/app"), /isn't the main Nightshift/, main],
      ["another main repository", () => setStanding(n.db, "main", "me/other"), /main repository is me\/other/, main],
      ["management off", () => n.db.setSetting("githubManagement", "no"), /management is disabled/, () => n.db.setSetting("githubManagement", "yes")],
      ["no grant", () => void n.routines.change(n.ids.taker, { connections: [] }), /grant or token is missing/, () => void n.routines.change(n.ids.taker, n.grant)],
    ];
    for (const [name, change, why, back] of cases) {
      fake = fakeGitHub(pull.sha, w.main);
      const count = n.problems().length;
      const end = await wait();
      change();
      if (name === "closed") n.restart(); // it's still there then
      assert.equal(n.line().length, 1, name);
      await end();
      await until(`it to be dropped: ${name}`, () => !n.line().length && n.problems().length > count);
      const [item] = n.problems();
      assert.equal(item.title, "Pull request #7 by Friend wasn't taken in");
      assert.match(item.body, why, name);
      assert.match(n.db.unusedReplies(n.ids.taker).at(-1)!.text, why, name);
      assert.deepEqual(n.folders(), [], name);
      back();
    }

    // The user doesn't want it after all.
    fake = fakeGitHub(pull.sha, w.main);
    const count = n.problems().length;
    const end = await wait();
    const { pulls } = n.runner.updater!;
    assert.throws(() => pulls.takeOut(7, "b".repeat(40)), /isn't waiting any more/);
    pulls.takeOut(7, pull.sha);
    assert.deepEqual(n.line(), []);
    assert.match(n.db.unusedReplies(n.ids.taker).at(-1)!.text, /user took pull request #7 by Friend.*out of the line/);
    await end();

    // A newer commit takes the place of the older one, and another pull request goes behind it.
    const newer = { ...pull, sha: "d".repeat(40) };
    const more = await wait([pull, { ...pull, number: 8 }, newer]);
    assert.deepEqual(n.line().map((e) => [e.number, e.sha]), [[7, newer.sha], [8, pull.sha]]);
    assert.equal(n.line()[1].state, "Waits for #7, which goes first.");
    for (const { number, sha } of n.line()) pulls.takeOut(number, sha);
    await more();

    // Without an answer from GitHub nothing is decided, and work goes on meanwhile.
    n.answers(() => Promise.reject(new Error("offline")));
    await (await wait())();
    await until("the try", () => /GitHub couldn't be reached/.test(n.line()[0].state));
    await (await n.work(n.ids.feature)).end();
    assert.equal(n.line().length, 1);
    // But not for ever.
    n.db.setSetting("pullLine", n.db.setting("pullLine")!.replace(/"at":\d+/, `"at":${Date.now() - 4 * 86_400_000}`));
    n.runner.emit("change");
    assert.deepEqual(n.line(), []);
    assert.match(n.problems()[0].body, /didn't get its turn within 3 days: GitHub couldn't be reached/);
    assert.deepEqual([n.problems().length, n.folders(), everything(w.source), n.installs], [count + 1, [], before, []]);
  });

  test("if main moved on, it waits until the source folder is level, and other work goes on meanwhile", windows, async (t) => {
    const w = world();
    const n = setUp(t, w);
    const pull = w.pull({ "src/theirs.ts": "theirs\n" });
    let fake = fakeGitHub(pull.sha, "c".repeat(40));
    n.answers((...args) => fake.send(...args));
    const asker = n.db.addRun({ routineId: n.ids.taker, routineName: "Taker", trigger: "manual", model: "m" });
    n.db.updateRun(asker.id, { status: "succeeded", endedAt: Date.now() });
    const writer = await n.work(n.ids.writer);
    assert.match(await n.runner.updater!.pulls.hands({ runId: asker.id, routineId: n.ids.taker }).start(pull, "secret-token", async () => ""), /in line now/);
    await writer.end();
    await until("the try", () => /^Waits: the source folder isn't level with main on GitHub/.test(n.line()[0].state));
    await (await n.work(n.ids.feature)).end();
    assert.deepEqual([n.line().length, n.problems(), n.folders()], [1, [], []]);

    // The folder is level again, and a restart tries at once.
    fake = fakeGitHub(pull.sha, w.main);
    n.restart();
    const { files } = await until("it to install", () => n.installs[0]);
    assert.equal(files["src/theirs.ts"], "theirs\n");
    assert.deepEqual([n.problems(), n.db.inbox().filter((i) => i.kind === "approval")], [[], []]);
  });

  test("if main moves on right after the yes, it waits in line too", windows, async (t) => {
    const w = world();
    const n = setUp(t, w);
    const pull = w.pull({ "src/theirs.ts": "theirs\n" });
    n.answers(fakeGitHub(pull.sha, w.main).send);
    git(w.friend, "checkout", "-q", "--detach", "origin/main");
    w.write(w.friend, "src/more.ts", "more\n");
    git(w.friend, "add", "-A");
    git(w.friend, "commit", "-qm", "Third");
    git(w.friend, "push", "-q", "origin", "HEAD:refs/heads/main");
    const asker = n.db.addRun({ routineId: n.ids.taker, routineName: "Taker", trigger: "manual", model: "m" });
    n.db.updateRun(asker.id, { status: "succeeded", endedAt: Date.now() });
    assert.match(await n.updater.pulls.hands({ runId: asker.id, routineId: n.ids.taker }).start(pull, "secret-token", async () => ""), /in line now\. Waits: the source folder isn't level/);
    assert.deepEqual([n.line().length, n.problems(), n.folders()], [1, [], []]);
  });

  test("if main and the source folder move on during its tests, it starts over without a second yes, but not for ever", windows, async (t) => {
    const w = world();
    const n = setUp(t, w);
    const pull = w.pull({ "src/theirs.ts": "theirs\n" });
    let fake = fakeGitHub(pull.sha, w.main);
    n.answers((...args) => fake.send(...args));
    const asker = n.db.addRun({ routineId: n.ids.taker, routineName: "Taker", trigger: "manual", model: "m" });
    n.db.updateRun(asker.id, { status: "succeeded", endedAt: Date.now() });
    /** As after a release: what was only in the folder is on main now. */
    const release = (name: string) => {
      w.write(w.source, `src/${name}.ts`, `${name}\n`);
      git(w.source, "add", "-A");
      git(w.source, "commit", "-qm", name);
      git(w.source, "push", "-q", w.remote, "HEAD:refs/heads/main");
      fake = fakeGitHub(pull.sha, git(w.source, "rev-parse", "HEAD"));
    };
    let busy = await n.work(n.ids.other);
    await n.updater.pulls.hands({ runId: asker.id, routineId: n.ids.taker }).start(pull, "secret-token", async () => "");
    for (const [i, name] of ["one", "two", "three"].entries()) {
      await until(`its tests to be over, ${name}`, () => n.updater.look().stage === "waiting", 60_000);
      release(name);
      await busy.end();
      await until(`the notice, ${name}`, () => n.problems().length === i + 1, 60_000);
      const [{ title, body }] = n.problems();
      assert.match(title, /wasn't installed/);
      assert.match(body, i < 2 ? /Your yes still counts, so it's tried again by itself[\s\S]*isn't level with main/ : /with a new yes[\s\S]*isn't level with main/);
      if (i < 2) busy = await n.work(n.ids.other); // so the next try waits too, once its tests are over
    }
    assert.deepEqual([n.line(), n.installs.length, fs.existsSync(path.join(w.source, "src/theirs.ts"))], [[], 0, false]);
  });

  test("what the pull request waits for never waits for the pull request", windows, async (t) => {
    const w = world();
    const n = setUp(t, w);
    const { pulls } = n.updater;
    const pull = w.pull({ "src/theirs.ts": "x\n" });
    n.db.setSetting("paused", "yes"); // nothing starts by itself
    const add = (trigger: Run["trigger"], change: Partial<Run> = {}, routineId = n.ids.writer) => {
      const run = n.db.addRun({ routineId, routineName: "Writer", trigger, model: "m", ...(change.thread && { thread: change.thread }) });
      n.db.updateRun(run.id, { ...change, thread: undefined } as Partial<Run>);
      return n.db.run(run.id)!;
    };
    const over = (run: Run) => n.db.updateRun(run.id, { status: "stopped", endedAt: Date.now() });
    const asker = add("manual", { status: "running" });
    await pulls.hands({ runId: asker.id, routineId: n.ids.taker }).start(pull, "", async () => "");
    const queued = add("manual");
    const [first] = [pulls.holdsBack(queued)];
    assert.match(first!, /#7/);
    assert.equal(pulls.holdsBack(add("manual", {}, n.ids.other)), null, "one that can't change the source");
    assert.equal(pulls.holdsBack(add("chat", { thread: "talk" })), null, "you're there and wait for the answer");
    assert.equal(pulls.holdsBack(add("update")), null, "the fix of a failed update");
    for (const run of n.db.activeRuns().filter((r) => r.trigger === "update")) over(run);
    // One that was cut off halfway and waits for hours for a usage limit holds up the pull request, but not all other work.
    const cutOff = add("schedule", { carryOn: true, notBefore: Date.now() + 3_600_000 });
    over(asker);
    assert.match(pulls.list()[0].state, /Writer is at work/);
    assert.deepEqual([pulls.holdsBack(cutOff), pulls.holdsBack(queued)], [null, null]);
  });

  test("a conflict with main is told to its author once for each commit, and one with work from here isn't", windows, async (t) => {
    const w = world();
    const n = setUp(t, w);
    const before = everything(w.source);
    const run = n.db.addRun({ routineId: n.ids.taker, routineName: "Taker", trigger: "manual", model: "m" });
    n.db.updateRun(run.id, { status: "succeeded", endedAt: Date.now() });
    let asked = 0;
    const take = (fake: ReturnType<typeof fakeGitHub>, sha: string) => manageGitHubRepo(repo, () => ({ repo, token: "secret-token" }), "take_in_pull", { number: 7, sha }, fake.send, undefined, {
      confirm: async () => !!++asked, posts: new GitHubPosts(n.db), standing: () => n.updater.standing, takeIn: n.updater.pulls.hands({ runId: run.id, routineId: n.ids.taker }),
    }).then(() => assert.fail("it fits"), (e: Error) => e.message);

    const own = w.pull({ "src/new.ts": "theirs\n" });
    let fake = fakeGitHub(own.sha, w.main);
    assert.match(await take(fake, own.sha), /conflicts with the source as it is now.*src\/new\.ts\. That's with work on this PC that isn't on main yet.*can be tried again once main has that version/);
    assert.deepEqual(fake.sent, [], "its author can't solve that");
    assert.match(n.problems()[0].body, /isn't on main yet/);

    // From before main got src/later.ts.
    const both = w.pull({ "src/new.ts": "theirs\n", "src/later.ts": "theirs\n" }, w.first);
    fake = fakeGitHub(both.sha, w.main);
    assert.match(await take(fake, both.sha), /src\/later\.ts, src\/new\.ts.*conflicts with main on GitHub too.*author was told so in a comment/);
    assert.deepEqual(fake.sent, ["/issues/7/comments"]);
    const { body } = JSON.parse(fake.bodies[0]) as { body: string };
    assert.match(body, /^<!-- nightshift:ai -->[\s\S]*- `src\/later\.ts`[\s\S]*git merge upstream\/main/);
    assert.doesNotMatch(body, /new\.ts|this PC|[A-Z]:\\|secret/);
    assert.match(await take(fake, both.sha), /told about this commit's conflict already/);
    assert.equal(fake.sent.length, 1);

    // GitHub knows it before, so the user isn't even asked, and nothing is fetched.
    const count = asked;
    const sha = "e".repeat(40);
    fake = fakeGitHub(sha, w.main, { mergeable: false });
    Object.assign(fake, { files: ["src/a.ts", "src/b`.ts"], onMain: ["src/b`.ts", "src/secret-plan.ts"] });
    for (const said of [/conflicts with main on GitHub.*wasn't asked.*src\/b`\.ts\. Its author was told/, /already/]) assert.match(await take(fake, sha), said);
    assert.deepEqual([fake.sent.length, asked], [1, count]);
    assert.match(fake.bodies[0], /- `src\/b'\.ts`/);
    assert.doesNotMatch(fake.bodies[0], /secret-plan|src\/a\.ts/);
    assert.deepEqual([n.line(), n.folders(), everything(w.source)], [[], [], before]);
  });
});

test("a refused comment isn't counted as told", async () => {
  const sha = "a".repeat(40);
  const kept = new Map<string, string>();
  const posts = new GitHubPosts({ setting: (k: string) => kept.get(k) ?? null, setSetting: (k: string, v: string) => void kept.set(k, v) });
  const fake = fakeGitHub(sha, sha, { mergeable: false });
  let status = 422;
  const send = (async (url, init) => (init?.method === "POST" && status ? Response.json({}, { status }) : fake.send(url, init))) as typeof fetch;
  const takeIn = { may: () => {}, known: () => null, asks: () => () => {} } as unknown as TakesIn;
  const take = () => manageGitHubRepo(repo, () => ({ repo, token: "secret-token" }), "take_in_pull", { number: 7, sha }, send, undefined, { posts, takeIn }).then(() => "", (e: Error) => e.message);
  assert.match(await take(), /couldn't be told on GitHub: GitHub request failed \(HTTP 422\)/);
  status = 0;
  assert.match(await take(), /author was told so in a comment/);
  assert.match(await take(), /already/);
});

test("only what may change the source without asking counts as changing it", () => {
  const [source, elsewhere, data] = [tempDir(), tempDir(), tempDir()];
  const may = (change: object, folder = elsewhere) => maySource({ updates: "refuse", changes: "direct", folder, permissions: permissions(), ...change } as Parameters<typeof maySource>[0], folder, source, data);
  const edits = permissions({ ownFolder: only("allow", "allow") });
  assert.equal(may({}), false);
  assert.equal(may({ updates: "ask" }), true);
  assert.equal(may({ permissions: edits }), false, "its own folder is another one");
  assert.equal(may({ permissions: edits }, source), true);
  for (const [changes, yes] of [["ask", false], ["never", false], ["apply", true]] as const) assert.equal(may({ permissions: edits, changes }, source), yes, changes);
  assert.equal(may({ permissions: permissions({ files: [{ path: path.join(source, "docs"), ...only("allow", "allow") }] }) }), true, "a part of it");
  assert.equal(may({ permissions: permissions({ elsewhere: only("allow", "ask") }) }), false, "each of those needs your yes");
  assert.equal(may({ permissions: permissions({ otherCommands: "allow" }) }), true);
  assert.equal(may({ permissions: permissions({ commands: allowing("npm test") }) }), false);
  assert.equal(may({ permissions: permissions({ commands: allowing("npm test") }) }, source), true);
});
