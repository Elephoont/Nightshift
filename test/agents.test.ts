// Agents that create routines, and replies that carry a run on. The real Claude CLI and a pretend model.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { skip, startApp, type TestApp } from "./app.ts";
import { allowing, EDIT, permissions, tempDir, until } from "./helpers.ts";
import { type MockApi, startMockApi } from "./mock-api.ts";

const root = tempDir();
const work = path.join(root, "work");
fs.mkdirSync(work);
fs.writeFileSync(path.join(work, "a.txt"), "alpha contents");
fs.writeFileSync(path.join(work, ".env"), "ENV-SECRET");
fs.writeFileSync(path.join(root, "outside.txt"), "OUTSIDE-SECRET");

let app: TestApp, api: MockApi;
const tool = (name: string, input: object) => `[[tool:${name} ${JSON.stringify(input)}]]`;
const read = (p: string) => tool("Read", { file_path: path.resolve(work, p) });
const suggest = (name: string, more: object = {}) => tool("mcp__nightshift__create_routine", { name, instructions: `Work of ${name}. (say hello)`, why: `Because ${name}`, ...more });
const create = async (name: string, instructions: string, more: object = {}) =>
  (await app.api("POST", "/routines", { name, instructions, folder: work, permissions: permissions(), notify: "never", ...more })).id as string;
const routine = async (name: string) => (await app.api("GET", "/state")).routines.find((r: any) => r.name === name);
const inbox = async (test: (i: any) => boolean) => (await app.api("GET", "/state")).inbox.filter(test);
const prompts = (from: MockApi, name: string) => from.requests.filter((r) => r.userText.includes(name));
const results = (from: MockApi, name: string) => prompts(from, name).map((r) => r.lastText).join("\n");

before(async () => {
  if (skip) return;
  api = await startMockApi();
  app = await startApp(path.join(root, "data"), api.url);
  await app.api("PUT", "/claude", { model: null, runsAtOnce: 5, dailyTokens: 0 });
});
after(async () => {
  app?.child.kill();
  await api?.close();
});

describe("agents and replies", { skip, concurrency: 4, timeout: 300_000 }, () => {
  test("a suggested routine waits for you, then runs with no more access than its creator", async () => {
    const rules = permissions({ commands: allowing("git log *"), files: [{ path: ".env*", read: "refuse", change: "refuse" }] });
    const maker = await create("Maker", [suggest("Child A", { schedule: "0 9 * * MON", model: "haiku" }), tool("mcp__nightshift__list_routines", {}), "[[say:ok]]"].join(" "), { createRoutines: "ask", permissions: rules });
    const run = await app.run(maker);
    assert.equal(run.status, "succeeded", JSON.stringify(run));
    assert.match(results(api, "Routine: Maker"), /Child A \(0 9 \* \* MON\): waiting for the user's approval/);

    const child = await routine("Child A");
    assert.deepEqual([child.approved, child.nextRun, child.model, child.creatorName, child.createRoutines], [false, null, "haiku", "Maker", "refuse"]);
    assert.deepEqual(child.permissions, rules);
    await assert.rejects(app.api("POST", `/routines/${child.id}/run`), /Approve it first/);
    // Saving the form can't approve it or hide where it came from.
    const { instructions, name, schedule, folder, limits, notify, createRoutines } = child;
    const reads = `${read("a.txt")} ${read(".env")} ${read(path.join(root, "outside.txt"))} [[say:child done]]`;
    await app.api("PUT", `/routines/${child.id}`, { name, schedule, folder, limits, notify, createRoutines, permissions: rules, instructions: `${instructions} ${reads}`, approved: true, createdBy: null });
    assert.deepEqual([(await routine("Child A")).approved, (await routine("Child A")).createdBy], [false, maker]);

    const [item] = await inbox((i) => i.about === child.id);
    assert.deepEqual([item.kind, item.title, item.body, item.answer], ["proposal", "Maker suggests a routine: Child A", "Because Child A", "pending"]);
    await app.api("POST", `/inbox/${item.id}/answer`, { allow: true });
    const approved = await routine("Child A");
    assert.ok(approved.approved && approved.nextRun > Date.now());
    const ran = await app.run(child.id);
    assert.deepEqual([ran.status, ran.blocked], ["succeeded", 2]);
    assert.ok(!JSON.stringify(api.requests).includes("ENV-SECRET") && !JSON.stringify(api.requests).includes("OUTSIDE-SECRET"));
    // It can't go on to create its own.
    assert.ok(!prompts(api, "Routine: Child A")[0].tools.some((t) => /create_routine|approve/.test(t.name)));
  });

  test("turning a suggestion down removes it and tells its creator", async () => {
    const maker = await create("Pushy", `${suggest("Unwanted")} [[say:ok]]`, { createRoutines: "ask" });
    await app.run(maker);
    const { id } = await routine("Unwanted");
    await app.api("DELETE", `/routines/${id}`);
    assert.equal(await routine("Unwanted"), undefined);
    assert.equal((await inbox((i) => i.about === id))[0].answer, "denied");
    await app.run(maker);
    assert.ok(prompts(api, "Routine: Pushy").at(-1)!.userText.includes('the routine you suggested, "Unwanted"'));
  });

  test("limits on creating: how many wait, how often they run, and who may", async () => {
    const eager = await create("Eager", [suggest("E1"), suggest("e1"), suggest("E2", { schedule: "*/5 * * * *" }), suggest("E2", { schedule: "whenever" }), suggest("E2", { model: "huge" }), suggest("E2"), suggest("E3"), suggest("E4"), "[[say:ok]]"].join(" "), { createRoutines: "ask" });
    await app.run(eager);
    const said = results(api, "Routine: Eager");
    for (const part of ["already created \\\"e1", "once an hour at most", "five-part cron", "Choose from: fable, opus, sonnet, haiku", "3 of your routines are still waiting"]) assert.ok(said.includes(part) || said.includes(part.replaceAll("\\", "")), `${part}\n${said}`);
    const { routines } = await app.api("GET", "/state");
    assert.deepEqual(routines.filter((r: any) => r.createdBy === eager).map((r: any) => r.name).sort(), ["E1", "E2", "E3"]);

    // One you trust starts them at once. One you don't isn't even offered the tool, and calling it anyway does nothing.
    await app.run(await create("Trusted", `${suggest("T1", { read_only: true })} [[say:ok]]`, { createRoutines: "allow", permissions: permissions({ ...EDIT, commands: allowing("npm test") }) }));
    const t1 = await routine("T1");
    assert.deepEqual([t1.approved, t1.permissions.ownFolder, t1.permissions.commands], [true, { read: "allow", change: "refuse" }, []]);
    assert.equal((await inbox((i) => i.about === t1.id))[0].title, "Trusted created a routine: T1");
    await app.run(await create("Barred", `${suggest("B1")} [[say:ok]]`));
    assert.ok(!prompts(api, "Routine: Barred")[0].tools.some((t) => t.name.includes("create_routine")));
    assert.equal(await routine("B1"), undefined);
  });

  test("a routine starts the ones you've chosen, and no others", async () => {
    const start = (name: string) => tool("mcp__nightshift__start_routine", { name, note: "Look at the third point" });
    const target = await create("Target", "Do the work. [[say:worked on it]]");
    const other = await create("Other", "[[say:no]]");
    const starter = await create("Starter", [tool("mcp__nightshift__plan_limits", {}), start("Other"), start("target"), "[[say:ok]]"].join(" "), { starts: [target] });
    assert.deepEqual((await routine("Starter")).startNames, ["Target"]);
    const run = await app.run(starter);
    assert.equal(run.status, "succeeded", JSON.stringify(run));
    assert.match(prompts(api, "Routine: Starter")[0].userText, /You may start these routines with `mcp__nightshift__start_routine`: "Target"/);
    assert.match(results(api, "Routine: Starter"), /You may not start .{1,3}Other/);

    const started = await until("the run it started", async () => (await app.api("GET", `/routines/${target}`)).runs.find((r: any) => r.trigger === "agent" && r.endedAt));
    assert.deepEqual([started.status, started.cause], ["succeeded", `${run.id}\nLook at the third point`]);
    const sent = prompts(api, "Routine: Target")[0];
    assert.match(sent.userText, /Why "Starter" started you[\s\S]*not from the user[\s\S]*Look at the third point/);
    assert.ok(!sent.tools.some((t) => /start_routine|plan_limits/.test(t.name)), "it can't start any itself");
    assert.equal((await app.api("GET", `/routines/${other}`)).runs.length, 0);
    await assert.rejects(app.api("PUT", `/routines/${target}`, { name: "Target", instructions: "x", starts: [target] }), /can't have the routine itself/);
  });

  test("a reply carries on the same conversation", async () => {
    const id = await create("Talker", `${read("a.txt")} [[say:first answer]]`);
    const first = await app.run(id);
    await assert.rejects(app.api("POST", `/runs/${first.id}/reply`, { text: " " }), /Write something/);
    const next = await app.ended((await app.api("POST", `/runs/${first.id}/reply`, { text: "And now this [[say:second answer]]" })).id);
    assert.deepEqual([next.status, next.summary, next.trigger, next.continues, next.sessionId], ["succeeded", "second answer", "reply", first.id, first.sessionId], JSON.stringify(next));
    const sent = prompts(api, "Routine: Talker").at(-1)!.userText;
    assert.ok(sent.includes("The user has replied") && sent.indexOf("Your task") < sent.indexOf("And now this"), "the whole conversation went along");
    assert.deepEqual([next.tokensIn, next.tokensOut], [100, 10], "only its own tokens are counted");
    assert.equal((await app.api("GET", `/runs/${first.id}`)).continuedBy.id, next.id);
    // You asked, so you get the answer, although this routine never reports.
    assert.deepEqual((await inbox((i) => i.routineId === id)).map((i: any) => i.title), ["second answer"]);
  });

  test("a conversation never follows a routine to another folder", async () => {
    const settings = { folder: work, permissions: permissions(), notify: "never", name: "Mover" };
    const id = await create("Mover", `${read("a.txt")} [[say:from the first]]`, settings);
    const first = await app.run(id);
    const folder = path.join(root, "new place");
    fs.mkdirSync(folder);
    await app.api("PUT", `/routines/${id}`, { ...settings, folder, instructions: "New place" });
    const next = await app.ended((await app.api("POST", `/runs/${first.id}/reply`, { text: "Carry on [[say:fresh]]" })).id);
    assert.deepEqual([next.status, next.summary], ["succeeded", "fresh"], JSON.stringify(next));
    assert.notEqual(next.sessionId, first.sessionId);
    const sent = JSON.stringify(prompts(api, "New place"));
    assert.ok(sent.includes("Carry on") && !sent.includes("alpha contents"));
    assert.ok(next.events.some((e: any) => /fresh start with your reply/.test(e.text)));
  });

  test("looks at git history and past sessions only if the routine may", async () => {
    const project = path.join(root, "history");
    fs.mkdirSync(project);
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Ada", "-c", "user.email=ada@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: project, stdio: "ignore" });
    git("init", "-b", "main");
    fs.writeFileSync(path.join(project, "a.txt"), "one");
    fs.writeFileSync(path.join(project, ".env"), "ENV-SECRET");
    git("add", "-A");
    git("commit", "-m", "First steps");
    const looks = [tool("mcp__nightshift__git_log", {}), tool("mcp__nightshift__git_changes", { commit: "HEAD" }), tool("mcp__nightshift__past_sessions", { days: 400 }), tool("mcp__nightshift__check_packages", {}), "[[say:ok]]"].join(" ");
    const rules = permissions({ files: [{ path: ".env*", read: "refuse", change: "refuse" }] });
    const run = await app.run(await create("Historian", looks, { folder: project, permissions: rules, connections: ["git", "sessions"] }));
    assert.equal(run.status, "succeeded", JSON.stringify(run));
    const seen = results(api, "Routine: Historian");
    assert.match(seen, /First steps[\s\S]*\+one[\s\S]*must be a whole number from 1 to 365/);
    assert.ok(!seen.includes("ENV-SECRET"));
    const names = (name: string) => prompts(api, `Routine: ${name}`)[0].tools.map((t) => t.name).filter((n) => /git_|past_|packages/.test(n)).sort();
    assert.deepEqual(names("Historian"), ["mcp__nightshift__git_changes", "mcp__nightshift__git_log", "mcp__nightshift__past_sessions"]);
    assert.match(prompts(api, "Routine: Historian")[0].userText, /To see this project's history, use `mcp__nightshift__git_log`/);

    await app.run(await create("Unaware", "[[say:ok]]", { folder: project }));
    assert.deepEqual(names("Unaware"), []);
    assert.ok(!prompts(api, "Routine: Unaware")[0].userText.includes("git_log"));
  });

  test("templates come ready to fill in, and work once they have a folder", async () => {
    const templates: any[] = await app.api("GET", "/templates");
    assert.deepEqual(templates.map((t) => [t.title, t.routine.folder]), [["Dependency check", ""], ["Daily git summary", ""], ["Review pull requests", "sandbox"], ["Workflow review", ""], ["Contribute to Nightshift", ""]]);
    const { id: _, createdBy: _by, approved: _yes, ...review } = templates[3].routine;
    const { id } = await app.api("POST", "/routines", { ...review, folder: work });
    const saved = await app.api("GET", `/routines/${id}`);
    assert.deepEqual([saved.connections, saved.approved, saved.permissions.ownFolder.change, saved.limits.minutes], [["git", "sessions"], true, "refuse", 60]);
  });

  test("brief settings are checked and saved", async () => {
    assert.deepEqual((await app.api("GET", "/state")).brief, { enabled: true, time: "08:00", days: "weekdays" });
    await assert.rejects(app.api("PUT", "/brief", { enabled: true, time: "25:00", days: "daily" }), /must be a time/);
    await app.api("PUT", "/brief", { enabled: false, time: "07:30", days: "daily" });
    assert.deepEqual((await app.api("GET", "/state")).brief, { enabled: false, time: "07:30", days: "daily" });
  });
});
