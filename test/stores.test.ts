import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { briefDue, briefSettings, buildBrief, sendBrief } from "../src/brief.ts";
import { checkPace, childOf } from "../src/create.ts";
import { pastRuns, runLog } from "../src/history.ts";
import { buildPrompt } from "../src/prompt.ts";
import { due } from "../src/scheduler.ts";
import { claudeSettings, currentPlan, savePlan } from "../src/settings.ts";
import { Db } from "../src/store/db.ts";
import { MEMORY_LIMIT, parseRoutine, Routines } from "../src/store/routines.ts";
import { ValidationError } from "../src/store/validate.ts";
import type { Routine, RunStatus } from "../src/types.ts";
import { allowing, EDIT, permissions, tempDir, tempPaths } from "./helpers.ts";

const problems = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof ValidationError) return e.problems.join(" | ");
    throw e;
  }
  return "";
};

test("routine settings: safe defaults, and mistakes are reported together", () => {
  const paths = tempPaths();
  const parse = (raw: object, instructions = "Do it") => parseRoutine("r", raw, instructions, paths.data);
  const r = parse({ name: "R" });
  assert.deepEqual(r.permissions, permissions());
  assert.deepEqual([r.folder, r.schedule], ["sandbox", null]);
  const all = problems(() => parse({ schedule: "0 25 * * *", folder: "relative", permissions: { comands: ["x"], otherSites: "yes" }, limits: { minutes: 0 } }, " "));
  for (const part of ["name", "instructions", "schedule", "folder", "permissions.comands", "permissions.otherSites", "limits.minutes"]) assert.match(all, new RegExp(`"${part}"`), all);
  assert.match(problems(() => parse({ name: "R", folder: paths.data })), /own data folder/);
  assert.match(problems(() => parse({ name: "R", folder: path.join(paths.data, "..", "nope") })), /doesn't exist/);
  assert.match(problems(() => parse({ name: "R", schedule: "* * * * * *" })), /five-part/);
  assert.match(problems(() => parse({ name: "R", schedule: "0 0 31 2 *" })), /never comes around/);
});

test("permission rules: mistakes that would weaken or void a rule are caught", () => {
  const paths = tempPaths();
  const parse = (p: object) => parseRoutine("r", { name: "R", permissions: p }, "x", paths.data).permissions;
  const file = (f: string, read = "refuse", change = "refuse") => problems(() => parse({ files: [{ path: f, read, change }] }));
  for (const f of [".env*", "secrets", "sub\\x", "C:\\work", "\\\\server\\share\\x"]) assert.equal(file(f), "", f);
  assert.match(file("*.ts", "allow", "allow"), /can only make things stricter/);
  assert.match(file("C:\\work\\*.env"), /plain file name/);
  assert.match(file("C:work"), /isn't a path/);
  assert.match(problems(() => parse({ files: [{ path: "x", red: "allow" }] })), /"permissions.files 1.red"/);
  assert.match(problems(() => parse({ commands: [{ match: "git *", answer: "yes" }] })), /one of: allow, ask, refuse/);
  assert.equal(parse({ commands: [{ match: "git *" }] }).commands[0].answer, "ask", "a rule with no answer asks");
  assert.equal(parse({ sites: [{ match: "https://Learn.Microsoft.com/en-us/", answer: "allow" }] }).sites[0].match, "learn.microsoft.com");
  assert.ok(problems(() => parse({ commands: "git *" })));
});

test("routines on disk: create, rename-safe ids, hand edits, delete to trash", () => {
  const paths = tempPaths();
  const store = new Routines(paths);
  const a = store.create({ name: "Weekly Report!" }, "Write it");
  assert.equal(a.id, "weekly-report");
  assert.equal(store.create({ name: "Weekly report" }, "Again").id, "weekly-report-2");
  assert.deepEqual(store.load(a.id), { ok: true, routine: a });
  fs.writeFileSync(path.join(paths.routines, a.id, "routine.yaml"), "name: [broken");
  assert.equal(store.load(a.id)!.ok, false);
  assert.equal(store.all().length, 2);
  store.delete(a.id);
  assert.equal(store.load(a.id), null);
  assert.ok(fs.readdirSync(paths.trash)[0].startsWith("weekly-report-"));
  for (const id of ["../x", "a/b", "..", ""]) assert.ok(problems(() => store.load(id)), id);
});

test("memory: appends, keeps old versions, refuses to overflow", () => {
  const paths = tempPaths();
  const store = new Routines(paths);
  const { id } = store.create({ name: "M" }, "x");
  store.addMemory(id, "first\nline");
  store.addMemory(id, "second");
  store.addMemory(id, "first line");
  assert.match(store.memory(id), /^- \(\d{4}-\d\d-\d\d\) first line\n- \(.+\) second$/);
  assert.match(problems(() => store.setMemory(id, "x".repeat(MEMORY_LIMIT + 1))), /limited to/);
  assert.match(store.memory(id), /second/);
  store.setMemory(id, "rewritten");
  const history = path.join(paths.routines, id, "memory-history");
  assert.ok(fs.readdirSync(history).some((f) => fs.readFileSync(path.join(history, f), "utf8").includes("second")));
});

test("schedule: on time, late, slept through several, clock changes", () => {
  const at = (s: string) => new Date(s).getTime();
  assert.equal(due("0 9 * * *", at("2026-12-28T08:59:50"), at("2026-12-28T08:59:59")), "no");
  assert.equal(due("0 9 * * *", at("2026-12-28T08:59:50"), at("2026-12-28T09:00:05")), "on-time");
  assert.equal(due("0 9 * * *", at("2026-12-28T09:00:05"), at("2026-12-28T09:00:20")), "no");
  assert.equal(due("0 9 * * *", at("2026-12-28T08:00:00"), at("2026-12-28T11:00:00")), "missed");
  assert.equal(due("0 * * * *", at("2026-12-28T03:00:00"), at("2026-12-28T09:00:05")), "on-time");
  assert.equal(due("0 9 * * MON", at("2026-12-28T09:00:05"), at("2027-01-04T08:59:59")), "no");
});

test("schedules are put into words, however they were written", async () => {
  const { describeSchedule, describeStart, parseSchedule, toCron } = await import(String(new URL("../ui/schedule.js", import.meta.url)));
  const local = (text: string) => text.replace(/^(\w.*) at (\d\d):(\d\d)$/, (_, days, h, m) => `${days} at ${new Date(2026, 0, 1, +h, +m).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`);
  const hour = (h: number) => new Date(2026, 0, 1, h).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const words = {
    "0 9 * * MON": "Mondays at 09:00",
    "0 9 * * 1": "Mondays at 09:00",
    "30 7 * * mon-fri": "Weekdays at 07:30",
    "5 18 * * 7": "Sundays at 18:05",
    "0 * * * *": "Every hour",
    " 0  9 * * * ": "Every day at 09:00",
    "0 9 * * MON,WED": "Mondays and Wednesdays at 09:00",
    "20 */2 * * *": "Every 2 hours at :20",
    "7,37 * * * *": "Every hour at :07 and :37",
    "0 9,17 * * 1-5": `Weekdays at ${new Date(2026, 0, 1, 9, 0).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} and ${new Date(2026, 0, 1, 17, 0).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`,
    "30 9-17/2 * * 1-5": `Weekdays every 2 hours from ${new Date(2026, 0, 1, 9, 30).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} to ${new Date(2026, 0, 1, 17, 30).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`,
    "0 9 1 * *": "Custom: 0 9 1 * *",
    // Steps start again every hour or day, so these don't keep the same time between runs.
    "*/45 * * * *": "Every hour at :00 and :45",
    "*/20 * * * *": "Every 20 minutes",
    "*/7 * * * *": "Custom: */7 * * * *",
    "0 */5 * * *": `Every day at ${[0, 5, 10, 15].map(hour).join(", ")}, and ${hour(20)}`,
    "0 */6 * * 1-5": "Weekdays every 6 hours",
    // A range ends at the last hour that's reached.
    "0 9-18/4 * * *": `Every 4 hours from ${hour(9)} to ${hour(17)}`,
    "0 9-11/4 * * *": "Every day at 09:00",
    "0 9-17 * * *": `Every hour from ${hour(9)} to ${hour(17)}`,
  };
  for (const [cron, text] of Object.entries(words)) assert.equal(describeSchedule(cron), local(text));
  assert.equal(describeSchedule("0 9 1 * *", true), "Custom schedule", "where the expression is shown beside it");
  assert.equal(describeSchedule(null), "Only when you start it");
  assert.equal(describeStart({ schedule: "0 * * * *", after: "a", afterName: "Backup", watch: { folder: null, files: "*.csv" } }), "Every hour, and after Backup finishes, and when *.csv files change in its own folder");
  assert.equal(describeStart({ schedule: null, after: "a", afterName: null, watch: null }), "After a routine that's gone finishes");
  assert.equal(toCron(parseSchedule("0 9 * * MON,WED")), "0 9 * * MON,WED");
});

test("prompt: carries memory, last runs, replies and the rules", () => {
  const paths = tempPaths();
  const routine = new Routines(paths).create({ name: "R", permissions: permissions({ commands: allowing("git log *") }) }, "Do the thing");
  const run = (n: number, status: any) => ({ createdAt: Date.UTC(2026, 11, n, 12), status, summary: `summary ${n}`, error: null }) as any;
  const text = buildPrompt({
    routine, policy: { permissions: routine.permissions, folder: "C:\\work", forbidden: [], locked: [] }, aboutMe: "Likes brevity", memory: "- fact", trigger: "missed", cause: null, now: new Date("2026-12-28T09:05:00"),
    previous: [run(27, "succeeded"), run(26, "limit")], replies: [{ id: 1, at: 0, about: "Report", text: "Skip the intro" }],
  });
  for (const part of ["Do the thing", "Likes brevity", "- fact", "Skip the intro", "git log *", "`C:\\work`", "28 December 2026", "running late", "mcp__nightshift__finish_run"]) assert.ok(text.includes(part), part);
  assert.ok(text.indexOf("summary 26") < text.indexOf("summary 27"));
});

test("a routine named like a deleted one starts from nothing", () => {
  const paths = tempPaths();
  const routines = new Routines(paths);
  const first = routines.create({ name: "Same" }, "x");
  fs.writeFileSync(path.join(routines.workingFolder(first), "old.txt"), "private");
  routines.delete(first.id);
  const second = routines.create({ name: "Same" }, "x");
  assert.notEqual(second.id, first.id);
  assert.deepEqual(fs.readdirSync(routines.workingFolder(second)), []);
});

test("a created routine copies its creator, or asks for less", () => {
  const paths = tempPaths();
  const creator = parseRoutine("maker", { name: "Maker", createRoutines: "ask", cliTools: true, connections: ["sessions", "git", "github-manage"], githubManageRepo: "Owner/Repo", limits: { tokens: 1234 }, permissions: permissions({ ...EDIT, commands: allowing("npm test") }) }, "x", paths.data);
  const wanted = { name: "Child", instructions: "y", why: "z", schedule: "0 9 * * *", readOnly: false, model: null };
  const child = childOf(creator, wanted);
  assert.deepEqual(child.permissions, creator.permissions);
  assert.deepEqual(child.connections, ["git", "sessions"]);
  assert.deepEqual([child.folder, child.limits, child.createdBy, child.approved, child.createRoutines, child.cliTools], [creator.folder, creator.limits, "maker", false, "refuse", false]);
  assert.equal(childOf({ ...creator, createRoutines: "allow" }, wanted).approved, true);
  assert.equal(childOf(creator, { ...wanted, model: "haiku" }).model, "haiku");
  assert.match(problems(() => childOf(creator, { ...wanted, model: "huge" })), /Choose from: fable, opus/);
  const readOnlyChild = childOf(creator, { ...wanted, readOnly: true });
  assert.deepEqual(readOnlyChild.permissions.commands, []);
  assert.deepEqual(readOnlyChild.connections, ["git", "sessions"]);
  assert.equal(child.githubManageRepo, null);
  assert.equal(readOnlyChild.githubManageRepo, null);
  for (const often of ["*/5 * * * *", "0,30 9 * * *", "* 3 1 1 *"]) assert.match(problems(() => checkPace(often)), /once an hour/, often);
  for (const fine of [null, "0 * * * *", "0 9 * * MON", "0 9,10 * * *"]) checkPace(fine);
});

test("cliTools defaults off, is omitted from routine.yaml when false, and survives reload when true", () => {
  const paths = tempPaths();
  const store = new Routines(paths);
  const off = store.create({ name: "Off" }, "x");
  assert.equal(off.cliTools, false);
  const yamlOff = fs.readFileSync(path.join(paths.routines, off.id, "routine.yaml"), "utf8");
  assert.doesNotMatch(yamlOff, /cliTools/);
  const on = store.create({ name: "On", cliTools: true }, "x");
  assert.equal(on.cliTools, true);
  const yamlOn = fs.readFileSync(path.join(paths.routines, on.id, "routine.yaml"), "utf8");
  assert.match(yamlOn, /cliTools: true/);
  const reloaded = new Routines(paths);
  assert.equal((reloaded.load(on.id) as any).routine.cliTools, true);
  assert.equal((reloaded.load(off.id) as any).routine.cliTools, false);
  // Turning it back off removes it from routine.yaml again
  reloaded.change(on.id, { cliTools: false });
  assert.doesNotMatch(fs.readFileSync(path.join(paths.routines, on.id, "routine.yaml"), "utf8"), /cliTools/);
  assert.match(problems(() => parseRoutine("r", { name: "R", cliTools: "yes" }, "x", paths.data)), /true or false/);
});

test("a browser is off by default, only in routine.yaml when it's on, and never goes to a routine that one creates", () => {
  const paths = tempPaths();
  const store = new Routines(paths);
  const yaml = (id: string) => fs.readFileSync(path.join(paths.routines, id, "routine.yaml"), "utf8");
  const off = store.create({ name: "Off" }, "x"), on = store.create({ name: "On", browser: true }, "x");
  assert.deepEqual([off.browser, on.browser], [false, true]);
  assert.doesNotMatch(yaml(off.id), /browser/);
  assert.match(yaml(on.id), /browser: true/);
  const reloaded = new Routines(paths);
  assert.deepEqual([off.id, on.id].map((id) => (reloaded.load(id) as any).routine.browser), [false, true]);
  reloaded.change(on.id, { browser: false });
  assert.doesNotMatch(yaml(on.id), /browser/);
  assert.match(problems(() => parseRoutine("r", { name: "R", browser: "yes" }, "x", paths.data)), /true or false/);
  const creator = parseRoutine("maker", { name: "Maker", createRoutines: "allow", browser: true }, "x", paths.data);
  assert.equal(childOf(creator, { name: "Child", instructions: "y", why: "z", schedule: null, readOnly: false, model: null }).browser, false);
});

test("morning brief: when it's due", () => {
  const at = (s: string) => new Date(s).getTime();
  const s = { enabled: true, time: "08:00", days: "weekdays" as const };
  const monday = "2026-12-28";
  assert.equal(briefDue(s, at("2026-12-25T08:00:05"), at(`${monday}T07:59:00`)), false);
  assert.equal(briefDue(s, at("2026-12-25T08:00:05"), at(`${monday}T08:00:05`)), true);
  assert.equal(briefDue(s, at("2026-12-25T08:00:05"), at(`${monday}T11:30:00`)), true, "late, because the PC was off");
  assert.equal(briefDue(s, at(`${monday}T08:00:05`), at(`${monday}T18:00:00`)), false);
  assert.equal(briefDue(s, at("2026-12-25T08:00:05"), at("2026-12-26T09:00:00")), false, "Saturday");
  assert.equal(briefDue({ ...s, days: "daily" }, at("2026-12-25T08:00:05"), at("2026-12-26T09:00:00")), true);
  assert.equal(briefDue({ ...s, enabled: false }, 0, at(`${monday}T09:00:00`)), false);
});

test("morning brief: what needs you comes first, and silence when there's nothing", () => {
  const db = new Db(path.join(tempDir(), "b.db"));
  const now = new Date("2026-12-28T08:00:10").getTime();
  const routine = (id: string, more: Partial<Routine> = {}) => ({ ok: true as const, routine: { id, name: id.toUpperCase(), enabled: true, approved: true, schedule: null, ...more } as Routine });
  const all = [routine("a"), routine("b"), routine("c")];
  assert.equal(buildBrief(db, all, 0, now), null);
  assert.equal(sendBrief(db, () => all, now), false, "the first start has nothing to look back on");
  assert.equal(briefSettings(db).enabled, true);

  const add = (id: string, status: RunStatus, more: object = {}) => {
    const run = db.addRun({ routineId: id, routineName: id.toUpperCase(), trigger: "schedule", model: "m" });
    db.updateRun(run.id, { status, ...(status === "running" ? {} : { endedAt: now }), ...more });
    return db.run(run.id)!;
  };
  add("a", "succeeded", { headline: "All\ngood" });
  add("a", "succeeded", { headline: "Still good" });
  const fine = buildBrief(db, all, 0, now)!;
  assert.equal(fine.title, "Your brief: 2 runs, nothing needs you");
  assert.match(fine.body, /^## Finished\n\n- \[A\]\(#\/runs\/[\w-]+\) \(2 runs\): Still good$/);

  const question = add("b", "succeeded", { headline: "Which branch?", needsUser: true });
  add("c", "failed", { error: "No key" });
  add("c", "running");
  db.addInbox(question, "proposal", "B suggests a routine: D", "why", { about: "d", answer: "pending" });
  db.pause("c", "failures");
  const busy = buildBrief(db, [...all, { ok: false, id: "broken", problems: ["x"] }], 0, now)!;
  assert.equal(busy.title, "Your brief: 4 things waiting for you, 1 didn't finish");
  for (const part of ["[B suggests a routine: D](#/routines/d)", "Which branch?", "[C](#/routines/c) is paused", "[broken](#/routines/broken)", "No key"]) assert.ok(busy.body.includes(part), part);
  assert.ok(busy.body.indexOf("Waiting for you") < busy.body.indexOf("Didn't finish") && busy.body.indexOf("Didn't finish") < busy.body.indexOf("Finished"));

  // Once you've replied, the question is dealt with.
  db.addRun({ routineId: "b", routineName: "B", trigger: "reply", model: "m", continues: question.id, reply: "main" });
  assert.ok(!buildBrief(db, all, 0, now)!.body.includes("Which branch?"));
  db.close();
});

test("run history: what went wrong is in it, what tools were given and gave back isn't", () => {
  const db = new Db(path.join(tempDir(), "h.db"));
  const now = Date.now();
  assert.match(pastRuns(db, 7, now), /No runs ended/);
  const run = db.addRun({ routineId: "a", routineName: "Alpha", trigger: "manual", model: "m" });
  db.updateRun(run.id, { status: "failed", startedAt: now - 5_000, endedAt: now, error: "It\nbroke", summary: "PRIVATE report", blocked: 2 });
  db.addEvent(run.id, "prompt", "Sent the prompt", "PRIVATE prompt");
  db.addEvent(run.id, "text", "PRIVATE words");
  db.addEvent(run.id, "tool", "Read", "PRIVATE input");
  db.addEvent(run.id, "blocked", "Write: not allowed", "PRIVATE input");
  db.addEvent(run.id, "note", "Read didn't work", "PRIVATE output");
  const runs = pastRuns(db, 7, now);
  for (const part of ["Alpha: 1 runs, 1 didn't finish, 2 tool calls refused", "Error: It broke", run.id]) assert.ok(runs.includes(part), runs);
  const log = runLog(db, run.id);
  for (const part of ["tool: Read", "blocked: Write: not allowed", "note: Read didn't work"]) assert.ok(log.includes(part), log);
  assert.doesNotMatch(runs + log, /PRIVATE/);
  assert.match(problems(() => runLog(db, "nope")), /no run "nope"/);
  db.close();
});

test("Claude's settings and plan: safe defaults, and what's over doesn't count", () => {
  const db = new Db(path.join(tempDir(), "c.db"));
  assert.deepEqual([claudeSettings(db), currentPlan(db)], [{ model: null, runsAtOnce: 2, dailyTokens: 0 }, null]);
  const hour = 3_600_000;
  const windows = [{ name: "five_hour", used: 1, resetsAt: 1_000 + hour }, { name: "seven_day", used: 0.5, resetsAt: 1_000 + 100 * hour }];
  savePlan(db, { at: 1_000, status: "rejected", type: "five_hour", resetsAt: 1_000 + hour, windows });
  assert.deepEqual([currentPlan(db, 2_000)!.blockedUntil, currentPlan(db, 2_000)!.windows.length], [1_000 + hour, 2]);
  assert.deepEqual([currentPlan(db, 2 * hour)!.blockedUntil, currentPlan(db, 2 * hour)!.windows.map((w) => w.name)], [null, ["seven_day"]]);
  // A limit for one model says nothing about the others.
  savePlan(db, { at: 1_000, status: "rejected", type: "seven_day_opus", resetsAt: 1_000 + hour, windows });
  assert.equal(currentPlan(db, 2_000)!.blockedUntil, null);
  db.close();
});
