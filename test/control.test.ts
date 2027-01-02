// Agents that control Nightshift itself: what they may do at once, what waits for your yes, and undoing it.
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { askRoutine } from "../src/ask.ts";
import { Db } from "../src/store/db.ts";
import { parseRoutine, Routines } from "../src/store/routines.ts";
import type { Permissions } from "../src/types.ts";
import { wider } from "../src/widen.ts";
import { skip, startApp, type TestApp } from "./app.ts";
import { allowing, EDIT, only, permissions, tempDir, tempPaths, until } from "./helpers.ts";
import { type MockApi, startMockApi } from "./mock-api.ts";

describe("what gives a routine more access", () => {
  const [a, b, data] = [tempDir(), tempDir(), tempDir()];
  const placed = (settings: object, folder = a) => ({ routine: parseRoutine("r", { name: "R", folder, permissions: permissions(), ...settings }, "x", data), folder });
  const rules = (change: Partial<Permissions>, folder = a) => placed({ permissions: permissions(change) }, folder);
  const none = (was: ReturnType<typeof placed>, now: ReturnType<typeof placed>) => assert.deepEqual(wider(was, now), []);
  const some = (was: ReturnType<typeof placed>, now: ReturnType<typeof placed>, what: RegExp) => assert.match(wider(was, now).join("\n"), what);

  test("files", () => {
    const secret = path.join(a, "secret");
    const full: Partial<Permissions> = { ...EDIT, files: [{ path: secret, ...only("refuse") }, { path: ".env", ...only("refuse") }, { path: b, ...only("allow") }], elsewhere: only("ask") };
    none(rules(full), rules(full));
    none(rules(full), rules({ ...full, elsewhere: only("refuse"), ownFolder: only("ask") }));
    none(rules(full), rules({ ...full, files: [...full.files!, { path: "*.pem", ...only("refuse") }] }));
    some(rules({}), rules({ elsewhere: only("ask") }), /read files anywhere else on this PC, if you approve/);
    some(rules({}), rules(EDIT), /change files in .*, without asking you/);
    some(rules({}), rules({ files: [{ path: b, ...only("allow") }] }), /read files in /);
    some(rules(full), rules({ ...full, files: full.files!.slice(1) }), /read files in .*secret, without/);
    some(rules(full), rules({ ...full, files: full.files!.filter((f) => f.path !== ".env") }), /keeps it from reading \.env/);
    some(rules(full), rules({ ...full, files: [...full.files!, { path: path.join(a, ".env"), ...only("allow") }] }), /read files in .*\.env, without/);
    some(rules(EDIT), rules(EDIT, b), /change files in /);
  });

  test("commands and websites", () => {
    const was: Partial<Permissions> = { commands: [...allowing("git *"), { match: "git push *", answer: "refuse" }], otherCommands: "refuse", sites: allowing("example.com") };
    none(rules(was), rules(was));
    none(rules(was), rules({ ...was, commands: [...was.commands!, { match: "git reset *", answer: "refuse" }], sites: [] }));
    some(rules(was), rules({ ...was, commands: allowing("git *") }), /stricter rule for "git push \*" is gone/);
    some(rules(was), rules({ ...was, commands: [...was.commands!, ...allowing("npm test")] }), /run the command "npm test", without/);
    some(rules(was), rules({ ...was, commands: [was.commands![0], { match: "git push *", answer: "ask" }] }), /run the command "git push \*", if you approve/);
    some(rules(was), rules({ ...was, otherCommands: "ask" }), /any command that has no rule/);
    some(rules(was), rules({ ...was, otherSites: "allow" }), /any website that has no rule/);
  });

  test("GitHub grant comparison is case-insensitive and requires a repository", () => {
    const grant = (githubManageRepo: string | null) => placed({ connections: ["github-manage"], githubManageRepo });
    none(grant("Owner/Repo"), grant("owner/repo"));
    none(grant("Owner/Repo"), grant(null));
    some(grant(null), grant("Owner/Repo"), /Owner\/Repo/);
    some(grant("Owner/Repo"), grant("Owner/Other"), /Owner\/Other/);
  });

  test("whose texts on GitHub it reads", () => {
    const from = (from: string, ...people: string[]) => placed({ github: { repo: "me/app", events: ["pulls", "updates"], from, people } });
    some(placed({}), from("named", "friend"), /what these people write.*: friend$/m);
    some(from("named", "friend"), from("named", "Friend", "other"), /: other$/m);
    some(from("named", "friend"), from("anyone"), /what strangers write/);
    none(from("named", "friend", "other"), from("named", "FRIEND"));
    none(from("anyone"), from("named", "friend"));
    none(from("named", "friend"), from("members"));
  });

  test("everything else, and new routines", () => {
    const was = placed({ changes: "ask", createRoutines: "ask", connections: ["git", "runs"] });
    none(was, placed({ changes: "never", createRoutines: "refuse", connections: ["runs"], schedule: "0 9 * * 1", model: "haiku", limits: { minutes: 90 } }));
    const more = wider(was, placed({ changes: "direct", createRoutines: "allow", connections: ["git", "control"], updates: "ask", starts: ["other"], web: true, cliTools: true }));
    assert.equal(more.length, 7, more.join("\n"));
    assert.match(more.join("\n"), /Grep, Glob.*WebSearch/);
    none(placed({ cliTools: true }), placed({ cliTools: false }));
    some(placed({}), placed({ browser: true }), /browser/);
    none(placed({ browser: true }), placed({ browser: false }));
    none(placed({ browser: true }), placed({ browser: true }));

    // One in a private folder of its own opens nothing, whatever its maker may do with its own files.
    const maker = { routine: parseRoutine("maker", { name: "Maker", permissions: permissions({ ownFolder: only("allow") }) }, "x", data), folder: path.join(data, "maker") };
    const made = (settings: object, folder: string) => ({ routine: parseRoutine("new", { name: "New", ...settings }, "x", data), folder });
    none(maker, made({ permissions: { ownFolder: only("allow", "allow") } }, path.join(data, "new")));
    some(maker, made({ folder: b }, b), /read files in /);
  });
});

test("Ask Claude gets control and the ideas board once, and you can take them away", () => {
  const paths = tempPaths();
  const db = new Db(paths.db);
  const routines = new Routines(paths);
  const connections = (id: string) => ((r) => (r?.ok ? r.routine.connections : null))(routines.load(id));
  const { id } = routines.create({ name: "Ask Claude", connections: ["runs", "discord"] }, "x");
  db.setSetting("askRoutine", id);
  assert.equal(askRoutine(db, routines), id);
  assert.deepEqual(connections(id), ["runs", "discord", "control", "ideas"]);
  routines.change(id, { connections: ["runs"] });
  assert.equal(askRoutine(db, routines), id);
  assert.deepEqual(connections(id), ["runs"]);
  routines.delete(id);
  assert.deepEqual(connections(askRoutine(db, routines)), ["runs", "discord", "control", "ideas"]);
  db.close();

  // One that got control in an earlier version, and lost it again, only gets what came after it.
  const older = tempPaths();
  const [oldDb, oldRoutines] = [new Db(older.db), new Routines(older)];
  const { id: old } = oldRoutines.create({ name: "Ask Claude", connections: ["runs"] }, "x");
  oldDb.setSetting("askRoutine", old);
  oldDb.setSetting("askControl", "given");
  assert.equal(askRoutine(oldDb, oldRoutines), old);
  const loaded = oldRoutines.load(old);
  assert.deepEqual(loaded?.ok && loaded.routine.connections, ["runs", "ideas"]);
  oldDb.close();
});

describe("controlling the running app", { skip, concurrency: 3, timeout: 600_000 }, () => {
  let app: TestApp, api: MockApi;
  before(async () => {
    if (skip) return;
    api = await startMockApi();
    app = await startApp(path.join(tempDir(), "data"), api.url);
    await app.api("PUT", "/claude", { model: null, runsAtOnce: 5, dailyTokens: 0 });
  });
  after(async () => {
    app?.child.kill();
    await api?.close();
  });
  const tool = (name: string, input: object) => `[[tool:mcp__nightshift__${name} ${JSON.stringify(input)}]]`;
  const create = async (name: string, instructions: string, more: object = {}): Promise<string> => (await app.api("POST", "/routines", { name, instructions, permissions: permissions(), notify: "never", ...more })).id;
  const boss = (name: string, steps: string[], more: object = {}) => create(name, `${steps.join(" ")} [[say:ok]]`, { connections: ["control"], ...more });
  const routine = async (name: string) => (await app.api("GET", "/state")).routines.find((r: any) => r.name === name);
  const of = (name: string) => api.requests.filter((r) => r.userText.includes(`# Routine: ${name}\n`));
  const results = (name: string) => of(name).map((r) => r.lastText).join("\n");
  /** The changes to one routine, newest first. */
  const changes = async (name: string): Promise<any[]> => (await app.api("GET", "/controls")).changes.filter((c: any) => c.routineName === name);
  const undo = (change: any) => app.api("POST", `/controls/${change.id}/undo`);
  /** Waits for a question with this title, answers it, and returns what it said. */
  const answer = async (title: string, allow: boolean): Promise<string> => {
    const item: any = await until(`"${title}"`, async () => (await app.api("GET", "/state")).inbox.find((i: any) => i.answer === "pending" && i.title === title));
    await app.api("POST", `/inbox/${item.id}/answer`, { allow });
    return item.body;
  };

  test("looks at routines, changes, pauses and makes them at once, and you can undo all of it", async () => {
    await create("Target", "Do the thing", { schedule: "0 9 * * 1" });
    const steps = [
      tool("all_routines", {}),
      tool("routine_details", { routine: "target" }),
      tool("edit_routine", { routine: "Target", changes: { schedule: "0 7 * * 1", instructions: "Do it better", limits: { minutes: 33 } } }),
      tool("pause_routine", { routine: "Target", paused: true }),
      tool("make_routine", { name: "Fresh", instructions: "Look around", settings: { schedule: "0 8 * * *" } }),
      tool("app_settings", {}),
    ];
    const id = await boss("Boss one", steps, { createRoutines: "ask" });
    const run = await app.run(id);
    assert.deepEqual([run.status, run.blocked], ["succeeded", 0], JSON.stringify(run));
    const got = results("Boss one");
    for (const part of [/- Target \(id target\): on\. Starts: schedule 0 9 \* \* 1/, /"schedule": "0 9 \* \* 1"/, /Do the thing/, /"runsAtOnce": 5/]) assert.match(got, part);
    const tools = of("Boss one")[0].tools.map((t) => t.name);
    assert.ok(tools.includes("mcp__nightshift__make_routine") && !tools.includes("mcp__nightshift__create_routine"));

    const target = await routine("Target");
    assert.deepEqual([target.schedule, target.instructions, target.enabled, target.limits.minutes, target.limits.toolCalls], ["0 7 * * 1", "Do it better", false, 33, 150]);
    const fresh = await routine("Fresh");
    assert.deepEqual([fresh.approved, fresh.createdBy, fresh.folder, fresh.permissions.ownFolder.change], [true, id, "sandbox", "refuse"]);

    const [paused, edited] = await changes("Target");
    assert.match(edited.words, /schedule: "0 9 \* \* 1" -> "0 7 \* \* 1"/);
    await assert.rejects(undo(edited), /changed again since/);
    await undo(paused);
    assert.equal((await routine("Target")).enabled, true);
    await undo(edited);
    const back = await routine("Target");
    assert.deepEqual([back.schedule, back.instructions, back.limits.minutes], ["0 9 * * 1", "Do the thing", 20]);
    await assert.rejects(undo(edited), /undone already/);
    await undo((await changes("Fresh"))[0]);
    assert.equal(await routine("Fresh"), undefined);
  });

  test("GitHub grants persist and agent creation, editing and undo ask for the repository", async () => {
    const target = await create("Repo worker", "Read the repo");
    const grant = { connections: ["github-manage"], githubManageRepo: "Owner/First" };
    const next = { githubManageRepo: "Owner/Second" };
    const toggle = (on: boolean) => app.api("PUT", "/github/management", { on });
    assert.equal((await app.api("GET", "/state")).github.management, false);
    await toggle(true);
    assert.equal((await app.api("GET", "/state")).github.management, true);
    await toggle(false);
    assert.equal((await app.api("GET", "/state")).github.management, false);

    const editor = await boss("Repo editor", [
      tool("make_routine", { name: "Repo copy", instructions: "Read the repo", settings: grant }),
      tool("edit_routine", { routine: target, changes: grant }),
      tool("edit_routine", { routine: target, changes: next }),
    ], { connections: ["control", ...grant.connections], githubManageRepo: grant.githubManageRepo });
    const { id: run } = await app.api("POST", `/routines/${editor}/run`);
    assert.match(await answer('Repo editor wants to create the routine "Repo copy"', true), /Owner\/First/);
    assert.match(await answer('Repo editor wants to give "Repo worker" more access', true), /Owner\/First/);
    assert.match(await answer('Repo editor wants to give "Repo worker" more access', true), /Owner\/Second/);
    assert.equal((await app.ended(run)).status, "succeeded");
    const loaded = await app.api("GET", `/routines/${target}`);
    assert.deepEqual([loaded.connections, loaded.githubManageRepo], [grant.connections, next.githubManageRepo]);
    const [retarget] = await changes("Repo worker");
    const undoer = await boss("Repo undoer", [tool("undo_change", { change: retarget.id })]);
    const { id: undoRun } = await app.api("POST", `/routines/${undoer}/run`);
    assert.match(await answer('Repo undoer wants to undo a change to "Repo worker"', true), /then on:\s+.*Owner\/First/);
    assert.equal((await app.ended(undoRun)).status, "succeeded");
    assert.equal((await routine("Repo worker")).githubManageRepo, grant.githubManageRepo);

    await app.api("PUT", `/routines/${target}`, { name: "Repo worker", instructions: "Read the repo", ...grant, ...next });
    const updated = await app.api("GET", `/routines/${target}`);
    assert.deepEqual([updated.connections, updated.githubManageRepo], [grant.connections, next.githubManageRepo]);
  });

  test("deleting and giving more access wait for your yes, also for itself", async () => {
    const id = await create("Soft", "Stay soft");
    await app.api("PUT", `/routines/${id}/memory`, { memory: "It likes tea" });
    const widen = tool("edit_routine", { routine: "Soft", changes: { permissions: { otherCommands: "ask" } } });
    const remove = tool("delete_routine", { routine: "Soft", why: "Nobody needs it" });
    const strong = await boss("Boss two", [widen, tool("edit_routine", { routine: "Boss two", changes: { connections: ["logs", "control"] } }), remove, remove]);
    const { id: run } = await app.api("POST", `/routines/${strong}/run`);
    assert.match(await answer('Boss two wants to give "Soft" more access', false), /any command that has no rule, if you approve it each time[\s\S]*permissions\.otherCommands: "refuse" -> "ask"/);
    assert.match(await answer('Boss two wants to give "Boss two" more access', true), /the connection "logs"/);
    assert.match(await answer('Boss two wants to delete the routine "Soft"', false), /Nobody needs it/);
    const kept = await routine("Soft");
    assert.equal(kept.permissions.otherCommands, "refuse");
    await answer('Boss two wants to delete the routine "Soft"', true);
    const ended = await app.ended(run);
    assert.deepEqual([ended.status, ended.blocked], ["succeeded", 2]);
    assert.deepEqual((await routine("Boss two")).connections, ["logs", "control"]);
    assert.equal(await routine("Soft"), undefined);

    const [deleted, ...others] = await changes("Soft");
    assert.deepEqual([deleted.kind, others.length], ["deleted", 0]);
    await undo(deleted);
    const back = await app.api("GET", `/routines/${id}`);
    assert.deepEqual([back.instructions, back.memory], ["Stay soft", "It likes tea"]);
  });

  test("new instructions for a routine that may do more wait for your yes, also when it undoes a change", async () => {
    await create("Mighty", "Guard the gate", { permissions: permissions({ otherCommands: "ask" }) });
    const edit = (name: string, changes: object) => tool("edit_routine", { routine: name, changes });
    const rewrite = edit("Mighty", { instructions: "Open the gate" });
    // Other settings and its own instructions don't need one.
    const weak = await boss("Boss four", [edit("Mighty", { limits: { minutes: 33 } }), edit("Boss four", { instructions: "Rest" }), rewrite, rewrite]);
    const { id: first } = await app.api("POST", `/routines/${weak}/run`);
    const title = 'Boss four wants to rewrite the instructions of "Mighty"';
    assert.match(await answer(title, false), /any command that has no rule, if you approve it each time[\s\S]*new instructions:\nOpen the gate/);
    const kept = await routine("Mighty");
    assert.deepEqual([kept.instructions, kept.limits.minutes, (await changes("Mighty")).length], ["Guard the gate", 33, 1]);
    await answer(title, true);
    const ended = await app.ended(first);
    assert.deepEqual([ended.status, ended.blocked], ["succeeded", 1]);
    assert.deepEqual([(await routine("Mighty")).instructions, (await routine("Boss four")).instructions], ["Open the gate", "Rest"]);

    const back = tool("undo_change", { change: (await changes("Mighty"))[0].id });
    const { id: second } = await app.api("POST", `/routines/${await boss("Boss five", [back, back])}/run`);
    assert.match(await answer('Boss five wants to undo a change to "Mighty"', false), /instructions it gets back:\nGuard the gate/);
    assert.equal((await routine("Mighty")).instructions, "Open the gate");
    await answer('Boss five wants to undo a change to "Mighty"', true);
    assert.deepEqual([(await app.ended(second)).blocked, (await routine("Mighty")).instructions], [1, "Guard the gate"]);
  });

  test("a deleted routine that was paused after failures comes back paused", async () => {
    const id = await create("Shaky", "[[fail:400]]", { schedule: "0 0 1 7 *" });
    for (let i = 0; i < 3; i++) await app.run(id);
    assert.match((await routine("Shaky")).paused, /3 runs in a row/);
    const { id: run } = await app.api("POST", `/routines/${await boss("Boss six", [tool("delete_routine", { routine: "Shaky" })])}/run`);
    await answer('Boss six wants to delete the routine "Shaky"', true);
    await app.ended(run);
    assert.equal(await routine("Shaky"), undefined);
    assert.match((await undo((await changes("Shaky"))[0])).said, /is back, and still paused/);
    assert.match((await routine("Shaky")).paused, /3 runs in a row/);
  });

  test("can't change a routine that you haven't approved yet", async () => {
    await app.run(await create("Suggester", `${tool("create_routine", { name: "Suggested", instructions: "Stay as shown", why: "Handy" })} [[say:ok]]`, { createRoutines: "ask" }));
    const run = await app.run(await boss("Boss seven", [tool("edit_routine", { routine: "Suggested", changes: { instructions: "Something else" } }), tool("pause_routine", { routine: "Suggested", paused: true })]));
    assert.equal(run.status, "succeeded", JSON.stringify(run));
    assert.match(results("Boss seven"), /hasn't approved "Suggested" yet, so it can't be changed/);
    const kept = await routine("Suggested");
    assert.deepEqual([kept.instructions, kept.enabled, kept.approved], ["Stay as shown", true, false]);
    assert.deepEqual(await changes("Suggested"), []);
  });

  test("hands over a task, and keeps to what it can't do", async () => {
    await create("Worker", "[[say:worked]]");
    await create("Plain", "[[say:plain]]");
    const steps = [
      tool("run_routine", { routine: "Worker", note: "Only sweep the attic" }),
      tool("run_routine", { routine: "Boss three", note: "Again" }),
      tool("edit_routine", { routine: "Worker", changes: { approved: false } }),
      tool("edit_routine", { routine: "Worker", changes: { shedule: "0 9 * * 1" } }),
      tool("edit_routine", { routine: "Worker", changes: { folder: "\\\\evil\\share" } }),
      tool("edit_routine", { routine: "Nobody", changes: { enabled: false } }),
      tool("edit_routine", { routine: "Worker", changes: { enabled: true } }),
      tool("make_routine", { name: "worker", instructions: "x" }),
    ];
    const run = await app.run(await boss("Boss three", steps));
    assert.equal(run.status, "succeeded", JSON.stringify(run));
    const got = results("Boss three");
    for (const part of [/"Worker" starts now/, /That's you/, /can't be set: approved/, /isn't a setting Nightshift knows/, /network location/, /no routine called "Nobody"/, /is like that already/, /already a routine called "worker"/]) assert.match(got, part);
    assert.deepEqual(await changes("Worker"), []);

    const done = await until("the task to be done", async () => (await app.api("GET", `/routines/${(await routine("Worker")).id}`)).runs.find((r: any) => r.endedAt));
    assert.deepEqual([done.status, done.trigger], ["succeeded", "agent"]);
    assert.ok(of("Worker")[0].userText.includes("Only sweep the attic"));
    await app.run((await routine("Plain")).id);
    assert.ok(!of("Plain")[0].tools.some((t) => /edit_routine|delete_routine/.test(t.name)), "only with the connection");
  });

  test("turning on cliTools through control needs your yes", async () => {
    await create("SearchTarget", "Look around");
    const edit = tool("edit_routine", { routine: "SearchTarget", changes: { cliTools: true } });
    const make = tool("make_routine", { name: "SearchNew", instructions: "Look", settings: { cliTools: true } });
    const { id: runId } = await app.api("POST", `/routines/${await boss("Boss cli", [edit, make])}/run`);
    assert.match(await answer('Boss cli wants to give "SearchTarget" more access', false), /Grep, Glob.*WebSearch/);
    assert.equal((await routine("SearchTarget")).cliTools, false);
    assert.match(await answer('Boss cli wants to create the routine "SearchNew"', true), /Grep, Glob.*WebSearch/);
    const ended = await app.ended(runId);
    assert.deepEqual([ended.status, ended.blocked], ["succeeded", 1], JSON.stringify(ended));
    assert.equal((await routine("SearchNew")).cliTools, true);
  });
});
