// The private Discord bot, against a pretend Discord and a pretend Claude.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { COMMANDS, findRoutine, parseUser } from "../src/discord.ts";
import { accessOf, checkCall, needsYes } from "../src/guild.ts";
import { skip, startApp, type TestApp } from "./app.ts";
import { ASK, EDIT, only, permissions, tempDir, until } from "./helpers.ts";
import { type MockApi, startMockApi } from "./mock-api.ts";
import { OTHER, type Sent, startMockDiscord } from "./mock-discord.ts";

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const report = (headline: string, more = "") => `${more} [[tool:mcp__nightshift__finish_run ${JSON.stringify({ headline, summary: `${headline} in full`, needs_user: false })}]]`;

test("finds the routine you mean", () => {
  const list = ["Daily git summary", "Dependency check", "Git cleanup"].map((name) => ({ name }));
  const names = (asked: string) => findRoutine(asked, list).map((r) => r.name);
  assert.deepEqual(names("the git summary"), ["Daily git summary"]);
  assert.deepEqual(names("dep"), ["Dependency check"]);
  assert.deepEqual(names("git"), ["Daily git summary", "Git cleanup"]);
  assert.deepEqual([names("backup"), names("the"), names("")], [[], [], []]);
});

test("a user ID is taken, a token isn't", () => {
  assert.deepEqual([OTHER, ` ${OTHER} `, `<@${OTHER}>`, "", null].map(parseUser), [OTHER, OTHER, OTHER, "", ""]);
  const token = `${"a".repeat(26)}.${"b".repeat(6)}.${"c".repeat(38)}`;
  assert.throws(() => parseUser(token), (e: Error) => /looks like a token/.test(e.message) && !e.message.includes(token));
  for (const wrong of ["1234", "someone", `${OTHER}/x`]) assert.throws(() => parseUser(wrong), /17 to 20 digits/);
});

test("slash commands keep to what Discord accepts", () => {
  for (const c of COMMANDS as { name: string; description: string; contexts: number[]; options?: { name: string; description: string }[] }[]) {
    assert.deepEqual(c.contexts, [1], "only in direct messages");
    for (const { name, description } of [c, ...(c.options ?? [])]) assert.ok(/^[a-z]{1,32}$/.test(name) && description.length <= 100, name);
  }
  assert.equal(new Set(COMMANDS.map((c) => c.name)).size, COMMANDS.length);
});

test("a routine's requests stay in your server, and the drastic ones wait for you", () => {
  const check = (method: string, path: string, body?: unknown) => needsYes({ method, path, body }, checkCall({ method, path, body }, "900").parts);
  for (const path of ["/users/@me/channels", "/guilds/901/channels", "/guilds/900/../901", "/guilds/900/%2e%2e/901", "/channels/1/%2e%2e%2f2", "/channels/1/%zz", "https://example.com", "/guilds/900#", "/webhooks/1/x", "/guilds/9001", "guilds/900"]) assert.throws(() => check("GET", path), /path|another server/, path);
  assert.throws(() => check("TRACE", "/guilds/900"), /method/);
  const free: [string, string][] = [["GET", "/guilds/900?with_counts=true"], ["GET", "/guilds/900/bans"], ["POST", "/guilds/900/channels"], ["PATCH", "/channels/1"], ["POST", "/channels/1/messages"], ["PUT", "/channels/1/permissions/2"], ["DELETE", "/channels/1/messages/2/reactions/%F0%9F%91%8D/@me"], ["DELETE", "/guilds/900/members/1/roles/2"]];
  for (const [method, path] of free) assert.equal(check(method, path), null, `${method} ${path}`);
  const asks: [string, string][] = [["DELETE", "/channels/1"], ["DELETE", "/guilds/900/roles/1"], ["DELETE", "/channels/1/messages/2"], ["POST", "/channels/1/messages/bulk-delete"], ["PUT", "/guilds/900/bans/1"], ["DELETE", "/guilds/900/members/1"], ["POST", "/channels/1/invites"], ["POST", "/channels/1/webhooks"], ["POST", "/guilds/900/prune"]];
  for (const [method, path] of asks) assert.ok(check(method, path), `${method} ${path}`);
  assert.ok(check("PATCH", "/guilds/900", { owner_id: "2" }));
  assert.throws(() => check("PATCH", "/channels/01"), /path/, "one id can't be written in two ways");

  const button = { type: 2, style: 2, label: "Show more", custom_id: "5:yes" };
  for (const body of [{ components: [{ type: 1, components: [button] }] }, { components: [{ type: 17, components: [{ type: 9, components: [], accessory: button }] }] }, { message: { components: [button] } }, [button]]) {
    assert.throws(() => check("POST", "/channels/1/messages", body), /buttons or menus/);
  }
  assert.equal(check("POST", "/channels/1/messages", { content: "custom_id", components: [{ type: 1, components: [{ type: 2, style: 5, label: "Docs", url: "https://example.com" }] }] }), null);
});

test("knows whose access a request changes", () => {
  const access = (method: string, path: string, body?: unknown) => {
    const { channels, roles, administrator } = accessOf({ method, path, body }, checkCall({ method, path, body }, "900"));
    return [channels, roles, administrator];
  };
  const nothing = [[], [], false];
  for (const method of ["PUT", "DELETE"]) assert.deepEqual(access(method, "/channels/1/permissions/2"), [["1"], [], false]);
  assert.deepEqual(access("PATCH", "/channels/1", { permission_overwrites: [] }), [["1"], [], false]);
  assert.deepEqual(access("PATCH", "/guilds/900/channels", [{ id: "1", position: 2 }, { id: "02", lock_permissions: true, parent_id: "3" }]), [["2"], [], false]);
  assert.deepEqual(access("POST", "/guilds/900/roles", { permissions: "1032" }), [[], [], true]);
  assert.deepEqual(access("PATCH", "/guilds/900/roles/5", { permissions: 8 }), [[], [], true]);
  assert.deepEqual(access("PATCH", "/guilds/900/roles/5", { permissions: "what" }), [[], [], true], "it asks if it can't tell");
  assert.deepEqual(access("PUT", "/guilds/900/members/1/roles/5"), [[], ["5"], false]);
  assert.deepEqual(access("PATCH", "/guilds/900/members/1", { roles: ["5", "6"] }), [[], ["5", "6"], false]);
  for (const [method, path, body] of [["GET", "/channels/1"], ["PATCH", "/channels/1", { name: "x" }], ["POST", "/channels/1/messages", { content: "x" }], ["PATCH", "/guilds/900/roles/5", { name: "x", permissions: "1024" }], ["DELETE", "/guilds/900/members/1/roles/5"], ["PATCH", "/guilds/900/channels", [{ id: "1", position: 2 }]]] as [string, string, unknown?][]) {
    assert.deepEqual(access(method, path, body), nothing, `${method} ${path}`);
  }
});

describe("Discord", { skip, timeout: 420_000 }, () => {
  const data = path.join(tempDir(), "data");
  let app: TestApp, api: MockApi, discord: Awaited<ReturnType<typeof startMockDiscord>>;
  const message = (what: string, match: (m: Sent) => boolean) => until(what, () => discord.sent.find(match));
  const state = async () => (await app.api("GET", "/state")).discord;
  const online = () => until("the bot to be online", async () => (await state()).status === "online");
  const create = async (name: string, instructions: string, more: object = {}): Promise<string> => (await app.api("POST", "/routines", { name, instructions, permissions: permissions(), notify: "never", ...more })).id;
  before(async () => {
    if (skip) return;
    [api, discord] = await Promise.all([startMockApi(), startMockDiscord()]);
    app = await startApp(data, api.url, { NIGHTSHIFT_TEST_DISCORD: discord.url });
  });
  after(async () => {
    app?.child.kill();
    await Promise.all([api?.close(), discord?.close()]);
  });

  test("a wrong token is refused, a good one is kept encrypted", async () => {
    await assert.rejects(app.api("PUT", "/discord/token", { token: "x y" }), /doesn't look like a token/);
    await app.api("PUT", "/discord/token", { token: "wrong-token-wrong-token" });
    await until("the refusal", async () => (await state()).status === "failed");
    await app.api("PUT", "/discord/token", { token: discord.token });
    await online();
    const s = await state();
    assert.deepEqual([s.bot, s.owner, s.hasToken], ["Night Owl", "someone", true]);
    assert.ok(!JSON.stringify(s).includes(discord.token));
    assert.ok(!fs.readFileSync(path.join(data, "secrets", "discord"), "utf8").includes("good-token"));
    assert.equal(discord.hellos[0].intents, 4096);
    await app.api("POST", "/discord/test");
    await message("the test", (m) => m.content.includes("can reach you here"));
  });

  test("starts a routine, with a note, and brings back the result", async () => {
    const id = await create("Daily git summary", report("Two commits"));
    discord.say("run the git summary: only today");
    await message("the answer", (m) => m.content.startsWith("Started **Daily git summary**"));
    const done = await message("the result", (m) => m.content.startsWith("**Two commits**"));
    assert.match(done.content, /Two commits in full/);
    const [run] = (await app.api("GET", `/routines/${id}`)).runs;
    assert.equal(run.trigger, "discord");
    assert.ok(api.requests.some((r) => r.userText.includes("only today") && r.userText.includes("from Discord")));

    discord.say(`Do more ${report("Did more")}`, { message_reference: { message_id: done.id } });
    await message("the answer to the reply", (m) => m.content.startsWith("**Did more**"));
  });

  test("listens to nobody else", async () => {
    const before = discord.sent.length;
    discord.say("run git summary", { author: { id: "666" } });
    discord.say("run git summary", { guild_id: "9" });
    discord.press("run:daily-git-summary", { user: { id: "666" } });
    discord.press("run:daily-git-summary", { guild_id: "9", user: undefined, member: { user: { id: "1001" } } });
    await pause(500);
    assert.equal(discord.sent.length, before);
    assert.equal((await app.api("GET", "/routines/daily-git-summary")).runs.length, 2);
  });

  test("slash commands: suggests names, starts, reports, and only for you", async () => {
    await until("the commands", async () => (await state()).slash === "on");
    assert.deepEqual([discord.commands.map((c) => c.name), discord.registered], [COMMANDS.map((c) => c.name), 1]);
    const id = await create("Evening check", report("All quiet"));
    discord.typing("run", "routine", "eve");
    const { data: suggested } = await until("the suggestions", () => discord.callbacks.find((c) => c.type === 8));
    assert.deepEqual(suggested.choices, [{ name: "Evening check", value: id }]);

    const [callbacks, messages] = [discord.callbacks.length, discord.sent.length];
    discord.slash("run", { routine: id }, { user: { id: "666" } });
    discord.slash("run", { routine: id }, { guild_id: "9" });
    await pause(500);
    assert.deepEqual([discord.callbacks.length, discord.sent.length], [callbacks, messages]);

    discord.slash("run", { routine: id, note: "only tonight" });
    await message("the answer", (m) => m.content.startsWith("Started **Evening check**"));
    await message("the result", (m) => m.content.startsWith("**All quiet**"));
    assert.equal(discord.callbacks[callbacks].type, 5, "it answers in time, and says the rest later");
    assert.ok(api.requests.some((r) => r.userText.includes("only tonight")));

    discord.slash("report", { routine: "evening" });
    const last = await message("the last report", (m) => m.content.startsWith("**All quiet**\nEvening check, <t:"));
    discord.say(report("Went on"), { message_reference: { message_id: last.id } });
    await message("the answer to a reply to it", (m) => m.content.startsWith("**Went on**"));

    discord.slash("run", { routine: "backup" });
    await message("that it doesn't know that one", (m) => m.content.startsWith("I don't know a routine"));
    discord.slash("limits");
    await message("the limits", (m) => /^\*\*Claude, 5-hour limit\*\*: 25% used, starts again <t:\d+:R>\n[\s\S]*tokens today/.test(m.content));
    discord.slash("stop");
    await message("that nothing runs", (m) => m.content === "Nothing is running.");
    discord.slash("pause");
    await message("the pause", (m) => m.content.startsWith("Everything is paused. Runs"));
    discord.slash("run", { routine: id });
    await message("that it's paused", (m) => m.content.startsWith("Everything is paused. Say resume"));
    discord.slash("resume");
    await message("going on", (m) => m.content === "Going on again.");
  });

  test("ideas: you add them there, and what a routine suggests waits until you look", async () => {
    const thinker = await create("Thinker", `[[tool:mcp__nightshift__add_idea ${JSON.stringify({ title: "Sort the photos", description: "By year" })}]] ${report("Had a thought")}`, { connections: ["ideas"] });
    discord.say("idea: Back up the laptop\nEvery Sunday");
    await message("that it's saved", (m) => m.content.startsWith("Saved as idea 1: **Back up the laptop**\nA routine that sees"));
    await app.run(thinker);
    const ideas = async () => (await app.api("GET", "/ideas")).ideas.map((i: any) => [i.title, i.about, i.status]).sort();
    assert.deepEqual(await ideas(), [["Back up the laptop", "Every Sunday", "open"], ["Sort the photos", "By year", "suggested"]]);
    await pause(1_500);
    assert.ok(!discord.sent.some((m) => m.content.includes("Sort the photos")), "it doesn't buzz your phone");

    discord.slash("ideas");
    await message("the board", (m) => m.content.startsWith("On your board:\n- **1** Back up the laptop\n\n1 suggestion waiting"));
    const asked = await message("the suggestion", (m) => m.content.startsWith("**Thinker has an idea: Sort the photos**"));
    assert.deepEqual(asked.buttons.map((b) => b.label), ["Approve", "Turn down"]);
    discord.press(asked.buttons[0].custom_id);
    await until("the buttons to go", () => asked.content.endsWith("**Approved.**"));
    assert.deepEqual((await ideas())[1][2], "open");
    discord.slash("idea", { idea: "Learn to juggle" });
    await message("that this one is saved too", (m) => m.content.startsWith("Saved as idea 3: **Learn to juggle**"));
  });

  test("listens to the account you enter instead, and leaves another program's commands alone", async () => {
    const said = (text: string) => discord.sent.filter((m) => m.content.startsWith(text)).length;
    const help = "Here's what you can say";
    await assert.rejects(app.api("PUT", "/discord/user", { id: "x".repeat(60) }), /looks like a token/);
    await app.api("PUT", "/discord/user", { id: OTHER });
    await online();
    assert.deepEqual([(await state()).owner, (await state()).user], ["another", OTHER]);
    await app.api("PUT", "/discord", { when: "needed", control: true });
    assert.equal((await state()).user, OTHER, "other settings don't change it");
    discord.say("help");
    discord.slash("help");
    await pause(500);
    assert.equal(said(help), 0, "not even to the one that made it");
    discord.say("help", { author: { id: OTHER } });
    await until("help", () => said(help) === 1);

    await app.api("PUT", "/discord/user", { id: "300000000000000003" });
    await until("the refusal", async () => (await state()).status === "failed");
    assert.match((await state()).problem, /doesn't know an account/);

    const ours = discord.commands;
    Object.assign(discord, { app: "43", commands: [{ name: "pin", description: "Pin a message" }] });
    await app.api("PUT", "/discord/user", { id: "" });
    await until("it to look", async () => (await state()).slash === "taken");
    assert.deepEqual([(await state()).owner, discord.commands.length, discord.registered], ["someone", 1, 1]);
    Object.assign(discord, { app: "42", commands: ours });
    await app.api("PUT", "/discord/token", { token: discord.token });
    await until("the commands", async () => (await state()).slash === "on");
    await online();
    assert.equal(discord.registered, 1, "they were still there");
  });

  test("asks before a command, shows all of it,and the buttons go once it's answered", async () => {
    const id = await create("Asker", `[[tool:PowerShell {"command":"Get-Date"}]] ${report("Asked")}`, { permissions: permissions(ASK) });
    const { id: run } = await app.api("POST", `/routines/${id}/run`);
    const ask = await message("the question", (m) => m.content.includes("Asker wants to run a command"));
    assert.ok(ask.content.includes("Get-Date"));
    assert.deepEqual(ask.buttons.map((b) => b.label), ["Allow once", "Refuse"]);
    discord.press(ask.buttons[0].custom_id);
    assert.equal((await app.ended(run)).blocked, 0);
    await until("the buttons to go", () => !ask.buttons.length && ask.content.endsWith("**Allowed.**"));
    discord.press("999:yes");

    const long = "x".repeat(3000);
    await app.api("PUT", `/routines/${id}`, { name: "Asker", instructions: `[[tool:PowerShell {"command":"Write-Output ${long}"}]]`, permissions: permissions(ASK) });
    await app.api("POST", `/routines/${id}/run`);
    const second = await message("the long question", (m) => !!m.file?.includes(long));
    // Answered on the PC instead.
    const item = (await app.api("GET", "/state")).inbox.find((i: any) => i.answer === "pending");
    await app.api("POST", `/inbox/${item.id}/answer`, { allow: false });
    await until("the buttons to go", () => second.content.endsWith("**Refused.**"));
  });

  test("shows changes, and asks twice before it throws them away", async () => {
    const project = tempDir();
    fs.writeFileSync(path.join(project, "a.txt"), "one\n");
    const id = await create("Changer", `[[tool:Write {"file_path":"b.txt","content":"new"}]] ${report("Added b")}`, { folder: project, changes: "ask", permissions: permissions(EDIT) });
    await app.run(id);
    const first = await message("the changes", (m) => m.content.startsWith("**Added b**"));
    assert.match(first.content, /`b\.txt` added, \+1 -0/);
    assert.match(first.file!, /=== b\.txt \(added\)[\s\S]*\+new/);
    discord.press(first.buttons[1].custom_id);
    const asked = await until("the second question", () => discord.callbacks.find((c) => c.type === 7));
    const [away, keep] = asked.data.components[0].components;
    assert.deepEqual([away.label, keep.label], ["Throw them away for good", "Keep them"]);
    discord.press(keep.custom_id);
    await until("the first buttons", () => discord.callbacks.filter((c) => c.type === 7).at(-1).data.components[0].components[0].label === "Apply");
    discord.press(first.buttons[0].custom_id);
    await until("the file", () => fs.existsSync(path.join(project, "b.txt")));
    await until("the buttons to go", () => first.content.endsWith("**Applied.**"));
  });

  test("what's meant for you doesn't go to the account from before", async () => {
    await app.api("PUT", "/discord/user", { id: OTHER });
    await online();
    let release = () => {};
    discord.hold = new Promise<void>((r) => (release = r));
    const late = assert.rejects(app.api("POST", "/discord/test"), /account it writes to changed/);
    await until("it to open the messages", () => discord.holding > 0);
    await app.api("PUT", "/discord/user", { id: "" });
    release();
    discord.hold = null;
    await late;
    await online();
    const before = discord.sent.length;
    await app.api("POST", "/discord/test");
    assert.deepEqual(discord.sent.slice(before).map((m) => m.channel), ["77"]);
    assert.ok(!discord.sent.some((m) => m.channel === "78" && m.content.includes("can reach you here")));
  });

  test("puts the log in your server, and then only what matters in your direct messages", async () => {
    discord.say("server");
    const link = await message("the link", (m) => m.content.startsWith("I may not change **My place** yet"));
    assert.match(link.content, /permissions=8&guild_id=900/);
    assert.equal(discord.guild.channels.length, 1);
    await app.api("PUT", "/discord", { when: "all", control: true });
    discord.guild.permissions = "8";
    discord.slash("server");
    await message("that it's set up", (m) => m.content.startsWith("The log now goes to <#"));
    const log = discord.guild.channels.find((c) => c.name === "nightshift-log");
    assert.deepEqual(log.permission_overwrites.map((o: any) => [o.id, o.deny ?? o.allow]), [["900", "1024"], ["1001", "101376"], ["42", "101376"]]);
    assert.deepEqual([(await state()).server, (await state()).when], [{ id: "900", name: "My place", channel: log.id }, "needed"]);

    const quiet = await create("Quiet one", report("Nothing new today"));
    await app.run(quiet);
    const entry = await message("the entry", (m) => m.content.includes("**Nothing new today**"));
    assert.deepEqual([entry.channel, entry.buttons], [log.id, []]);
    assert.match(entry.content, /^✅ .*\nQuiet one, Claude, \d+ (?:s|min), \d+ tool calls?, [\d,]+ tokens\n\nNothing new today in full$/);

    const tell = (title: string) => `[[tool:mcp__nightshift__message_user ${JSON.stringify({ title, message: "The disk is almost full" })}]]`;
    const run = await app.run(await create("Messenger", `${["One", "Two", "Three", "Four"].map(tell).join(" ")} ${report("Told you")}`));
    await message("the third message", (m) => m.channel === "77" && m.content.startsWith("**Three**\nMessenger, Claude\n\nThe disk"));
    await message("its entry", (m) => m.channel === log.id && m.content.includes("**Told you**"));
    assert.ok(!discord.sent.some((m) => m.content.includes("**Four**") || (m.channel === "77" && /Nothing new today|Told you/.test(m.content))));
    assert.deepEqual((await app.api("GET", "/state")).inbox.filter((i: any) => i.runId === run.id).map((i: any) => [i.kind, i.title]).reverse(), [["message", "One"], ["message", "Two"], ["message", "Three"]]);

    discord.guild.channels = discord.guild.channels.filter((c) => c !== log);
    await app.run(quiet);
    await message("that the log stopped", (m) => m.channel === "77" && m.content.startsWith("I can't write to the log in **My place**"));
    assert.match((await state()).logProblem, /Unknown Channel/);
  });

  test("does what you ask Claude, also in your server, but deletes nothing there without your yes", async () => {
    await app.api("PUT", "/discord/server", { id: "900" });
    assert.equal((await state()).logProblem, null);
    const request = (method: string, path: string, body?: object) => `[[tool:mcp__nightshift__discord_request ${JSON.stringify({ method, path, body })}]]`;
    const steps = ["[[tool:mcp__nightshift__discord_server {}]]", request("POST", "/guilds/900/channels", { name: "ideas", type: 0 }), request("GET", "/channels/77/messages"), request("DELETE", "/channels/901")];
    const from = api.requests.length;
    discord.say(`set up my server ${steps.join(" ")} ${report("Set it up")}`);
    await message("that it's busy", (m) => m.content.startsWith("On it."));
    const asked = await message("the question", (m) => m.content.includes("Ask Claude wants to use your Discord server") && m.buttons.length > 0);
    assert.match(asked.content, /It deletes something[\s\S]*#general in My place[\s\S]*DELETE \/channels\/901/);
    assert.equal(asked.channel, "77");
    discord.say("ask something else meanwhile");
    await message("that it's still busy", (m) => m.content.startsWith("The agent is still busy"));
    discord.press(asked.buttons[1].custom_id);
    await message("the answer", (m) => m.channel === "77" && m.content.startsWith("**Set it up**"));
    const names = () => discord.guild.channels.map((c) => c.name);
    assert.deepEqual(names(), ["general", "nightshift-log", "ideas"]);
    const got = api.requests.slice(from).map((r) => r.lastText).join("\n");
    for (const part of [/"name":"general"/, /off limits/, /didn't approve this/]) assert.match(got, part);
    assert.ok(api.requests.slice(from).some((r) => r.userText.includes("# What the user asks\n\nset up my server")));

    discord.slash("ask", { request: `${request("DELETE", "/channels/901")} ${report("Deleted it")}` });
    const again = await until("the second question", () => discord.sent.find((m) => m !== asked && m.content.includes("Ask Claude wants to use") && m.buttons.length > 0));
    discord.press(again.buttons[0].custom_id);
    await message("the second answer", (m) => m.channel === "77" && m.content.startsWith("**Deleted it**"));
    assert.deepEqual(names(), ["nightshift-log", "ideas"]);
    assert.equal((await app.api("GET", "/state")).routines.filter((r: any) => r.name === "Ask Claude").length, 1);

    discord.say("server off");
    await message("that it's off", (m) => m.content.startsWith("The log is off"));
    assert.equal((await state()).server, null);
  });

  test("sends you files that a routine may read, and asks first where its rules say so", async () => {
    const [project, outside] = [tempDir(), tempDir()];
    fs.writeFileSync(path.join(project, "notes.txt"), "buy milk");
    fs.writeFileSync(path.join(project, ".env"), "KEY=1");
    fs.writeFileSync(path.join(outside, "far.txt"), "from far away");
    const send = (input: object) => `[[tool:mcp__nightshift__discord_send_file ${JSON.stringify(input)}]]`;
    const far = path.join(outside, "far.txt");
    const steps = [send({ file: "notes.txt", message: "Your list" }), send({ file: ".env" }), send({ file: "gone.txt" }), send({ file: project }), send({ file: "notes.txt", channel: "77" }), send({ file: far }), send({ file: far })];
    const rules = permissions({ ownFolder: only("allow"), elsewhere: only("ask"), files: [{ path: ".env", ...only("refuse") }] });
    const id = await create("Sender", `${steps.join(" ")} ${report("Sent them")}`, { folder: project, connections: ["discord"], permissions: rules });
    const from = api.requests.length;
    const { id: run } = await app.api("POST", `/routines/${id}/run`);
    const isFileApproval = (m: Sent) => m.content.includes("Sender wants to send you a file on Discord");
    const first = await message("the first file approval", (m) => isFileApproval(m) && m.buttons.length > 0);
    assert.ok(first.content.includes(far));
    const firstApproval = first.buttons[0].custom_id;
    discord.press(first.buttons[1].custom_id);
    await until("the first file approval to be refused", () => first.buttons.length === 0 && first.content.endsWith("**Refused.**"));

    // Both prompts describe the same file. A second post can still represent the first approval.
    const second = await message("a different file approval", (m) =>
      isFileApproval(m) && m.buttons.some((b) => b.custom_id.endsWith(":yes") && b.custom_id !== firstApproval));
    assert.ok(second.content.includes(far));
    discord.press(second.buttons[0].custom_id);
    const ended = await app.ended(run);
    assert.deepEqual([ended.status, ended.blocked], ["succeeded", 1], JSON.stringify(ended));
    const files = discord.sent.filter((m) => m.content.startsWith("📎"));
    assert.deepEqual(files.map((m) => [m.channel, m.content, m.file]), [["77", "📎 **notes.txt** from Sender\nYour list", "buy milk"], ["77", "📎 **far.txt** from Sender", "from far away"]]);
    const got = api.requests.slice(from).map((r) => r.lastText).join("\n");
    for (const part of [/Sent notes\.txt to the user/, /may not read that file/, /no file at gone\.txt/, /isn't a file/, /hasn't picked a Discord server/, /didn't approve this/]) assert.match(got, part);
  });

  test("keeps an overview pinned in the log's channel, until you say so", async () => {
    await assert.rejects(app.api("PUT", "/discord/board", { on: true }), /set up the log first/);
    await app.api("PUT", "/discord/server", { id: "900" });
    const { channel } = (await state()).server;
    const board = () => discord.sent.filter((m) => m.channel === channel && m.content.startsWith("🌙"));
    discord.slash("board");
    await message("that it's there", (m) => m.content.startsWith("There's a live overview in <#"));
    const [first] = board();
    assert.deepEqual([board().length, discord.pinned.includes(first.id), (await state()).board], [1, true, true]);
    assert.match(first.content, /Nothing is running\.[\s\S]*\*\*Latest\*\*\n- ✅ Sent them \(Sender, <t:\d+:R>\)/);

    const poke = `[[tool:mcp__nightshift__discord_request ${JSON.stringify({ method: "PATCH", path: `/channels/${channel}/messages/${first.id}`, body: { content: "x" } })}]]`;
    const from = api.requests.length;
    await app.run(await create("Poker", `${poke} ${report("Poked it")}`, { connections: ["discord"], schedule: "0 9 * * 1" }));
    await until("the news to be on it", () => first.content.includes("✅ Poked it (Poker,"));
    assert.match(first.content, /\*\*Next\*\*\n[\s\S]*\*\*Poker\*\* <t:/);
    assert.ok(api.requests.slice(from).some((r) => r.lastText.includes("sent that message itself")));

    // You delete it by accident, and something happens.
    discord.sent.splice(discord.sent.indexOf(first), 1);
    await app.api("PUT", "/paused", { paused: true });
    const again = await until("a new one", () => board()[0]);
    assert.ok(again.id !== first.id && again.content.includes("Everything is paused."));
    await app.api("PUT", "/paused", { paused: false });
    discord.say("board off");
    await message("that it's gone", (m) => m.content === "The overview is gone.");
    assert.deepEqual([board().length, (await state()).board], [0, false]);

    await app.api("PUT", "/discord/board", { on: true });
    assert.equal(board().length, 1);
    await app.api("PUT", "/discord/server", { id: "" });
    assert.deepEqual([board().length, (await state()).board], [0, false], "it goes with the log");
  });

  test("starts a run that waits for the usage limit, with both notes, and never mixes it up with what you ask Claude", async () => {
    api.trouble = "limit";
    api.resetsAt = Math.round(Date.now() / 1_000) * 1_000 + 3_600_000;
    const id = await create("Limited one", `[[trouble:0]] ${report("Went early")}`);
    const runs = async () => (await app.api("GET", `/routines/${id}`)).runs;
    discord.say("run limited one: the first note");
    await until("it to wait", async () => (await runs())[0]?.notBefore);
    const [waiting] = await runs();
    discord.say("status");
    await message("why it waits", (m) => m.content.includes(`- **Limited one**: waits for Claude's usage limit to start again, and can start <t:${api.resetsAt / 1_000}:R>`));
    const { waits } = await app.api("GET", "/state");
    assert.deepEqual(waits, [{ id: waiting.id, routineId: id, routineName: "Limited one", reason: "waits for Claude's usage limit to start again", until: api.resetsAt, needsAnswer: false, canTry: true }]);

    // What you ask Claude waits too. Asking something else doesn't start that, and isn't taken for a note.
    discord.say(`ask what's the first thing [[trouble:0]] ${report("First answer")}`);
    const asked = async () => (await app.api("GET", "/state")).waits.find((w: any) => w.routineName === "Ask Claude");
    await until("the question to wait", async () => (await asked())?.until);
    discord.say("ask what's the second thing");
    await message("that it's busy", (m) => m.content.startsWith("The agent is still busy with what you asked before"));
    assert.equal((await asked()).until, api.resetsAt);

    api.trouble = null;
    discord.say("run limited one: the second note");
    await message("that it starts", (m) => m.content.startsWith("Started **Limited one**, which was waiting."));
    await message("the result", (m) => m.content.startsWith("**Went early**"));
    const after = await runs();
    assert.deepEqual([after.length, after[0].id, after[0].status], [1, waiting.id, "succeeded"]);
    const { userText } = api.requests.findLast((r) => r.userText.includes("# Routine: Limited one\n"))!;
    for (const note of ["the first note", "the second note"]) assert.ok(userText.includes(note), note);

    discord.say("run ask claude");
    await message("the first answer", (m) => m.content.startsWith("**First answer**"));
    await until("everything to be done", async () => !(await app.api("GET", "/state")).runs.some((r: any) => !r.endedAt));
  });

  test("only tells you things if you've turned the rest off", async () => {
    await app.api("PUT", "/discord", { when: "all", control: false });
    const runs = (await app.api("GET", "/state")).runs.length;
    discord.say("run git summary");
    await message("the refusal", (m) => m.content.startsWith("I only tell you things"));
    discord.press("run:daily-git-summary");
    await until("the second one", () => discord.sent.filter((m) => m.content.startsWith("I only tell you things")).length === 2);
    discord.slash("run", { routine: "daily-git-summary" });
    await until("the third one", () => discord.sent.filter((m) => m.content.startsWith("I only tell you things")).length === 3);
    assert.equal((await app.api("GET", "/state")).runs.length, runs);
    await app.api("PUT", "/discord", { when: "needed", control: true });
  });

  test("picks up again after losing the connection", async () => {
    const limits = () => discord.sent.filter((m) => m.content.includes("tokens today")).length;
    const [before, hellos] = [limits(), discord.hellos.length];
    discord.drop();
    discord.say("limits"); // while it's away
    await until("it to come back", () => discord.hellos.slice(hellos).some((h) => h.op === 6));
    await until("what it missed", () => limits() > before);
    await online();
    discord.say("status");
    await message("the status", (m) => m.content.startsWith("Nothing is running.\n\nLast:"));
    assert.equal(limits(), before + 1, "once, not twice");
    await app.api("PUT", "/discord/token", { token: "" });
    assert.equal((await state()).status, "off");
    await until("it to leave", () => !discord.online);
    assert.ok(!fs.existsSync(path.join(data, "secrets", "discord")));
  });
});
