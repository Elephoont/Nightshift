// Direct messages on Discord that wait until you leave the PC, with a pretend Discord and a pretend look at the PC.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { describe, test, type TestContext } from "node:test";
import { Discord, type DiscordSettings } from "../src/discord.ts";
import { PcEvents, presenceOf, type Seen } from "../src/pc.ts";
import { Pictures } from "../src/pictures.ts";
import { Db } from "../src/store/db.ts";
import { Routines } from "../src/store/routines.ts";
import type { InboxKind, PcTrigger, Run, Trigger } from "../src/types.ts";
import { startApp } from "./app.ts";
import { skip as noBrowser } from "./browser-site.ts";
import { tempDir, tempPaths, until } from "./helpers.ts";
import { startMockDiscord } from "./mock-discord.ts";
import { openPage } from "./page.ts";

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Longer than it waits after a change before it sends anything. */
const SETTLE = 1_000;
const HERE: Seen = { idle: 5, locked: false };
const LOCKED: Seen = { idle: 5, locked: true };

test("you're away once the PC is locked, or after your minutes without keyboard or mouse", () => {
  const all: [Seen, string][] = [[HERE, "here"], [{ idle: 599, locked: false }, "here"], [{ idle: 600, locked: false }, "away"], [LOCKED, "away"], ["soon", "soon"], [null, "unknown"]];
  for (const [seen, is] of all) assert.equal(presenceOf(seen, 10), is);
  assert.equal(presenceOf({ idle: 600, locked: false }, 11), "here");
});

async function fixture(t: TestContext, settings: Partial<DiscordSettings> = { onlyAway: true }) {
  const mock = await startMockDiscord();
  const paths = tempPaths();
  const db = new Db(paths.db);
  const routines = new Routines(paths);
  let seen: Seen = HERE;
  const run = (trigger: Trigger, thread?: string) => db.addRun({ routineId: "r", routineName: "R", trigger, model: "m", thread });
  const runner: any = Object.assign(new EventEmitter(), { paused: false, pictures: new Pictures(paths.pictures, db), active: () => [], agyLimits: () => null, waitOf: () => null, reply: () => run("reply") });
  const set = (change: Partial<DiscordSettings>) => {
    db.setSetting("discord", JSON.stringify({ ...JSON.parse(db.setting("discord") ?? "{}"), ...change }));
    runner.emit("change");
  };
  set(settings);
  for (const key of ["discordSeen", "discordChatted"]) db.setSetting(key, "0");
  const start = async () => {
    process.env.NIGHTSHIFT_TEST_DISCORD = mock.url;
    const discord = new Discord({ db, routines, runner, secrets: { get: () => mock.token } as any, tick() {}, seen: () => seen });
    delete process.env.NIGHTSHIFT_TEST_DISCORD;
    discord.start();
    await until("the bot to be online", () => discord.state.status === "online", 20_000);
    return discord;
  };
  let discord = await start();
  t.after(async () => {
    discord.close();
    await mock.close();
    db.close();
  });
  return {
    mock, db, run, set,
    titles: (channel = "77") => mock.sent.filter((m) => m.channel === channel).map((m) => /^(?:⏳ )?\*\*(.+?)\*\*/.exec(m.content)?.[1] ?? m.content),
    add(title: string, more: { kind?: InboxKind; run?: Run; pending?: boolean } = {}) {
      const id = db.addInbox(more.run ?? null, more.kind ?? "problem", title, "What happened", more.pending ? { answer: "pending" } : {});
      runner.emit("change");
      return id;
    },
    /** What the next look at the PC says. */
    now(next: Seen) {
      seen = next;
      discord.look();
    },
    restart: async () => {
      discord.close();
      discord = await start();
    },
    change: () => runner.emit("change"),
    close: () => discord.close(),
  };
}

describe("messages that wait until you leave", { concurrency: true, timeout: 90_000 }, () => {
  test("at the PC they wait, and once it's locked each is sent, once", async (t) => {
    const f = await fixture(t);
    f.add("One");
    f.add("Two");
    await pause(SETTLE);
    assert.deepEqual(f.titles(), []);
    f.now(LOCKED);
    await until("both", () => f.titles().length === 2);
    f.add("Three");
    await until("one that came in while you're away", () => f.titles().length === 3);
    f.now(HERE);
    await pause(SETTLE);
    f.now({ idle: 600, locked: false });
    f.change();
    await pause(SETTLE);
    assert.deepEqual(f.titles(), ["One", "Two", "Three"]);
  });

  test("what you read or answered meanwhile isn't sent, and what still waits for you is", async (t) => {
    const f = await fixture(t);
    const read = f.add("Read");
    const answered = f.add("Answered", { kind: "approval", pending: true });
    f.add("Open", { kind: "approval", pending: true });
    f.add("Unread");
    await pause(SETTLE);
    f.db.markRead(read);
    f.db.answer(answered, "allowed");
    f.now(LOCKED);
    await until("the others", () => f.titles().length === 2);
    await pause(SETTLE);
    assert.deepEqual(f.titles(), ["Open", "Unread"]);
    assert.ok(f.mock.sent[0].buttons.length, "you can still answer it");
  });

  test("if it can't tell whether you're there, everything is sent, but it first waits for the first look", async (t) => {
    const f = await fixture(t);
    f.now("soon");
    f.add("One");
    await pause(SETTLE);
    assert.deepEqual(f.titles(), []);
    f.now(null);
    await until("it", () => f.titles().length === 1);
    f.add("Two");
    await until("the next one", () => f.titles().length === 2);
  });

  test("a restart neither loses what waits nor sends it twice", async (t) => {
    const f = await fixture(t);
    f.add("One");
    await pause(SETTLE);
    f.now("soon");
    await f.restart();
    await pause(SETTLE);
    assert.deepEqual(f.titles(), []);
    f.now(LOCKED);
    await until("it", () => f.titles().length === 1);
    await f.restart();
    await pause(SETTLE);
    assert.deepEqual(f.titles(), ["One"]);
  });

  test("off, it's sent at the PC as before, and turning it off sends what waited", async (t) => {
    const f = await fixture(t, {});
    const read = f.add("One");
    await until("it", () => f.titles().length === 1);
    assert.equal(f.db.setting("discordHeld"), null);
    assert.ok(read);
    f.set({ onlyAway: true });
    f.add("Two");
    await pause(SETTLE);
    assert.equal(f.titles().length, 1);
    f.set({ onlyAway: false });
    await until("what waited", () => f.titles().length === 2);
    f.add("Three");
    await until("the next one", () => f.titles().length === 3);
    assert.deepEqual(f.titles(), ["One", "Two", "Three"]);
  });

  test("what it sends still decides which items count", async (t) => {
    const f = await fixture(t);
    f.add("A plain report", { kind: "report" });
    f.add("A problem");
    await pause(SETTLE);
    f.now(LOCKED);
    await until("the problem", () => f.titles().length > 0);
    await pause(SETTLE);
    assert.deepEqual(f.titles(), ["A problem"]);
  });

  test("conversations, commands and replies there are answered at the PC too", async (t) => {
    const f = await fixture(t);
    const other = f.run("schedule");
    f.add("In a thread", { kind: "approval", pending: true, run: f.run("chat", "901") });
    f.add("Asked for", { kind: "report", run: f.run("discord") });
    f.add("Not asked for", { run: other });
    await until("both", () => f.titles("901").length === 1 && f.titles().length === 1);
    assert.deepEqual([f.titles("901"), f.titles()], [["In a thread"], ["Asked for"]]);

    f.mock.say("And then?", { message_reference: { message_id: f.mock.sent.find((m) => m.content.includes("Asked for"))!.id } });
    await until("it to pass that on", () => f.titles().some((text) => text.startsWith("Passed on")));
    const reply = f.db.recentRuns(1)[0];
    assert.equal(reply.trigger, "reply");
    f.add("The answer", { kind: "report", run: reply });
    await until("the answer", () => f.titles().includes("The answer"));
    f.add("A reply you wrote in the app", { kind: "report", run: f.run("reply") });
    await pause(SETTLE);
    assert.ok(!f.titles().some((text) => ["Not asked for", "A reply you wrote in the app"].includes(text)));
  });

  test("what you already looked at with inbox isn't sent again", async (t) => {
    const f = await fixture(t);
    f.add("Open", { kind: "approval", pending: true });
    await pause(SETTLE);
    f.mock.say("inbox");
    await until("it", () => f.titles().includes("Open"));
    f.now(LOCKED);
    await pause(SETTLE);
    assert.equal(f.titles().filter((text) => text === "Open").length, 1);
  });

  test("a lot at once is one message, and only what needs an answer comes by itself", async (t) => {
    const f = await fixture(t);
    for (let i = 0; i < 9; i++) f.add(`Problem ${i}`);
    f.add("Open", { kind: "approval", pending: true });
    await pause(SETTLE);
    f.now(LOCKED);
    await until("both", () => f.titles().length === 2);
    f.change();
    await pause(SETTLE);
    assert.equal(f.titles().length, 2);
    assert.match(f.mock.sent[0].content, /^10 things came in that you haven't seen yet\. These are the ones/);
    assert.equal(f.titles()[1], "Open");
  });

  test("the log in your server goes on, and says where you can answer", async (t) => {
    const f = await fixture(t);
    f.db.setSetting("discordLogged", JSON.stringify({ inbox: 0, at: Date.now() }));
    f.db.setSetting("discordServer", JSON.stringify({ id: "900", name: "My place", channel: "901" }));
    f.add("Open", { kind: "approval", pending: true });
    await until("the entry", () => f.titles("901").length === 1);
    assert.match(f.mock.sent[0].content, /in Nightshift on your PC\. To answer it here, say \*\*inbox\*\*/);
    assert.deepEqual(f.titles(), []);
  });
});

describe("direct messages when the connection fails", { concurrency: true, timeout: 120_000 }, () => {
  /** Longer than it waits before it tries again, and long enough to see a second timer if there were one. */
  const TWO_TRIES = 20_000;

  for (const [breaks, what] of [["before", "never arrived"], ["after", "arrived, but its answer was lost"]] as const) {
    test(`a question that ${what} gets there once, while nothing else happens`, async (t) => {
      const f = await fixture(t, {});
      await pause(SETTLE);
      f.mock.breaks.push(breaks);
      f.add("Open", { kind: "approval", pending: true });
      await until("the first try", () => f.mock.posts === 1);
      assert.equal(f.titles().length, breaks === "before" ? 0 : 1);
      await until("the next try", () => f.mock.posts === 2, 40_000);
      await pause(TWO_TRIES);
      assert.deepEqual([f.titles(), f.mock.posts], [["Open"], 2]);
      const [post] = f.db.openPosts();
      assert.equal(post.id, f.mock.sent[0].id, "so an answer there still finds its question");
    });
  }

  test("if a conversation and a direct message both fail, there's one more try for the two", async (t) => {
    const f = await fixture(t, {});
    f.mock.threads.push({ id: "902", name: "Talk", parent_id: "901", guild_id: "900" });
    await pause(SETTLE);
    f.mock.breaks.push("before", "before");
    f.db.addInbox(f.run("discord", "902"), "problem", "In a thread", "What happened", {});
    f.add("Direct");
    await until("both tries", () => f.mock.posts === 2);
    await until("both", () => f.titles("902").length === 1 && f.titles().length === 1, 40_000);
    await pause(TWO_TRIES);
    assert.deepEqual([f.titles("902"), f.titles(), f.mock.posts], [["In a thread"], ["Direct"], 4]);
  });

  test("after many at once, the next try goes on where it broke off", async (t) => {
    const f = await fixture(t, {});
    await pause(SETTLE);
    // The overview and the first question arrive, and the second question doesn't.
    f.mock.breaks.push(null, null, "before");
    for (let i = 0; i < 8; i++) f.db.addInbox(null, "problem", `Problem ${i}`, "What happened", {});
    f.add("First", { kind: "approval", pending: true });
    f.add("Second", { kind: "approval", pending: true });
    await until("all", () => f.titles().length === 3, 40_000);
    await pause(SETTLE);
    assert.match(f.titles()[0], /^While I was offline, 10 things came in\. These are the ones/);
    assert.deepEqual([f.titles().slice(1), f.mock.posts], [["First", "Second"], 4]);
  });

  test("what Discord refuses isn't tried again by itself, and neither is anything once it's turned off", async (t) => {
    const f = await fixture(t, {});
    await pause(SETTLE);
    f.mock.refusesPosts = true;
    f.add("Refused");
    await until("the try", () => f.mock.posts === 1);
    await pause(TWO_TRIES);
    assert.equal(f.mock.posts, 1);
    f.mock.refusesPosts = false;
    f.mock.breaks.push("before");
    f.change();
    await until("the one that breaks", () => f.mock.posts === 2);
    f.close();
    await pause(TWO_TRIES);
    assert.equal(f.mock.posts, 2);
  });
});

/** A pretend watcher: it prints what's in a file, notes that it was started, and stops if the file says so. */
function fakeWatcher() {
  const folder = tempDir();
  const [script, says, starts] = ["watch.cjs", "says.json", "starts.txt"].map((n) => path.join(folder, n));
  // In place, because Windows refuses to rename over a file while the watcher reads it. It skips what's half written.
  const say = (what: object | "stop") => fs.writeFileSync(says, JSON.stringify(what));
  say({ idle: 0, locked: false, running: [], crashes: [] });
  fs.writeFileSync(script, `const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(starts)}, "x");
process.stdin.resume().on("end", () => process.exit(0));
setInterval(() => {
  let text;
  try { JSON.parse((text = fs.readFileSync(${JSON.stringify(says)}, "utf8"))); } catch { return; }
  if (text === '"stop"') { console.error("It broke"); process.exit(1); }
  console.log(text);
}, 50);`);
  return { script, look: (idle: number, locked = false) => say({ idle, locked, running: [], crashes: [] }), stop: () => say("stop"), starts: () => (fs.existsSync(starts) ? fs.readFileSync(starts, "utf8").length : 0) };
}

test("one watcher does both, and routines that start when you leave aren't disturbed by the setting", { timeout: 60_000 }, async (t) => {
  const fake = fakeWatcher();
  const fired: string[] = [];
  const pc = new PcEvents((id) => fired.push(id), [process.execPath, fake.script]);
  t.after(() => pc.close());
  const idle: PcTrigger = { event: "idle", idleMinutes: 10, program: null, gapMinutes: 60 };
  const routines = new Map([["idle", idle], ["unlock", { ...idle, event: "unlock" as const }]]);
  const sees = (idle: number) => until(`a look with ${idle}`, () => typeof pc.seen === "object" && pc.seen?.idle === idle, 30_000);

  pc.sync(new Map(), true);
  assert.equal(pc.seen, "soon");
  await sees(0);
  pc.sync(routines, true);
  fake.look(700, true);
  await sees(700);
  assert.deepEqual(fired, ["idle"]);
  pc.sync(routines, false);
  await pause(300);
  pc.sync(routines, true);
  await pause(300);
  assert.deepEqual(fired, ["idle"], "switching it off and on isn't leaving again");
  fake.look(1);
  await sees(1);
  assert.deepEqual([fired, fake.starts()], [["idle", "unlock"], 1]);

  fake.stop();
  await until("it to notice", () => pc.seen === null, 30_000);
  assert.equal(pc.problem, "It broke");
});

test("the real script says whether you're there, also if no routine needs it", { skip: process.platform !== "win32", timeout: 90_000 }, async (t) => {
  const pc = new PcEvents(() => assert.fail("there's nothing to start"));
  t.after(() => pc.close());
  pc.sync(new Map(), true);
  const seen = await until("its first look", () => (typeof pc.seen === "object" ? pc.seen : null), 60_000);
  assert.ok(typeof seen === "object" && Number.isInteger(seen.idle) && seen.idle >= 0 && typeof seen.locked === "boolean", JSON.stringify(seen));
  assert.equal(pc.problem, null);
});

test("the setting is saved and shown, watches the PC only while it's on, and refuses bad minutes", { timeout: 120_000 }, async (t) => {
  const mock = await startMockDiscord();
  const fake = fakeWatcher();
  const app = await startApp(path.join(tempDir(), "data"), undefined, { NIGHTSHIFT_TEST_DISCORD: mock.url, NIGHTSHIFT_TEST_PC: fake.script });
  t.after(async () => {
    app.child.kill();
    await mock.close();
  });
  const state = async () => (await app.api("GET", "/state")).discord;
  const is = (presence: string) => until(`it to say ${presence}`, async () => (await state()).presence === presence, 60_000);
  const before = await state();
  assert.deepEqual([before.onlyAway, before.awayMinutes, before.presence], [false, 10, null], "off until you turn it on");
  await app.api("PUT", "/discord/token", { token: mock.token });
  assert.equal(fake.starts(), 0);

  for (const awayMinutes of [0, 241, 2.5, "10"]) await assert.rejects(app.api("PUT", "/discord", { onlyAway: true, awayMinutes }), /awayMinutes.*whole number from 1 to 240/);
  assert.equal((await state()).onlyAway, false);
  await app.api("PUT", "/discord", { when: "all", control: true, onlyAway: true, awayMinutes: 5 });
  await is("here");
  await app.api("PUT", "/discord", { when: "needed", control: true });
  const saved = await state();
  assert.deepEqual([saved.when, saved.onlyAway, saved.awayMinutes], ["needed", true, 5], "an older page doesn't turn it off");
  fake.look(300);
  await is("away");
  fake.look(1);
  await is("here");
  fake.look(1, true);
  await is("away");
  assert.equal(fake.starts(), 1);
  fake.stop();
  await is("unknown");
  assert.equal((await state()).presenceProblem, "It broke");
  await app.api("PUT", "/discord", { when: "needed", control: true, onlyAway: false });
  assert.equal((await state()).presence, null);
});

test("Settings has the switch and the minutes, and says whether you count as away, also on a narrow page", { skip: noBrowser, timeout: 180_000 }, async (t) => {
  const mock = await startMockDiscord();
  const fake = fakeWatcher();
  const app = await startApp(path.join(tempDir(), "data"), undefined, { NIGHTSHIFT_TEST_DISCORD: mock.url, NIGHTSHIFT_TEST_PC: fake.script });
  t.after(async () => {
    app.child.kill();
    await mock.close();
  });
  await app.api("PUT", "/discord/token", { token: mock.token });
  const page = await openPage(t, `${app.url}/?token=${app.cookie.split("=")[1]}&page=/settings/connections`);
  const has = (what: string, expression: string) => until(what, () => page.look(expression).catch(() => null), 30_000);
  const says = (text: string) => has(`it to say "${text}"`, `document.body.textContent.includes(${JSON.stringify(text)})`);
  const label = (words: string) => `[...document.querySelectorAll("label")].find((l) => l.querySelector("span")?.textContent === ${JSON.stringify(words)})`;
  const field = label("Away after");
  await has("the switch", `!!${label("Only send while I'm away from this PC")}`);
  assert.equal(await page.look(`!!${field}`), false, "the minutes only matter when it's on");
  await page.look(`${label("Only send while I'm away from this PC")}.click()`);
  await says("Right now you count as at this PC, so messages wait.");
  const enter = (value: string) => page.look(`(() => { const i = ${field}.querySelector("input"); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  const save = () => has("the button", `(() => { const b = [...document.querySelectorAll("button")].find((b) => b.textContent === "Save minutes"); b?.click(); return !!b; })()`);
  await enter("0");
  await save();
  await says("whole number from 1 to 240");
  await enter("25");
  await save();
  await until("it to be saved", async () => (await app.api("GET", "/state")).discord.awayMinutes === 25);
  fake.look(0, true);
  await says("Right now you count as away, so messages go out.");
  fake.stop();
  await says("It can't tell whether you're at this PC right now, so everything is sent. It broke");
  for (const width of [1_280, 390]) {
    await page.size(width, 900);
    await page.look(`${field}.scrollIntoView({ block: "center" })`);
    assert.ok((await page.look("document.documentElement.scrollWidth - innerWidth")) <= 0, `nothing sticks out at ${width}`);  }
});
