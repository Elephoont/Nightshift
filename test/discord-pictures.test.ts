// Pictures through Discord, both ways: what you attach there reaches the agent, and what an agent attaches comes with its
// report. With a pretend Discord and a model that the test plays itself. Everything else about pictures is in pictures.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test, type TestContext } from "node:test";
import type { AgentRequest } from "../src/claude.ts";
import { boardText } from "../src/board.ts";
import { fileAddress, isPicture } from "../src/discord-files.ts";
import { Discord } from "../src/discord.ts";
import type { Seen } from "../src/pc.ts";
import { MOST_BYTES } from "../src/pictures.ts";
import { Runner, type RunnerDeps } from "../src/runner.ts";
import { Db } from "../src/store/db.ts";
import { Routines } from "../src/store/routines.ts";
import { handleMcp, type RunTools } from "../src/tools.ts";
import type { Run } from "../src/types.ts";
import { permissions, png, tempDir, tempPaths, until } from "./helpers.ts";
import { startMockDiscord } from "./mock-discord.ts";

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Longer than it waits after a change before it sends anything. */
const SETTLE = 1_500;
const CHAT = { guild_id: "900", channel_id: "901" };
const LOG = "905";
const base64 = (data: Buffer) => data.toString("base64");

test("only Discord's own file hosts are asked, and only for pictures", () => {
  for (const fine of ["https://cdn.discordapp.com/attachments/1/2/a.png?ex=1", "https://media.discordapp.net/a.png"]) assert.equal(fileAddress(fine)?.href, fine);
  for (const wrong of ["http://cdn.discordapp.com/a.png", "https://cdn.discordapp.com.evil.example/a.png", "https://evil.example/cdn.discordapp.com/a.png", "https://cdn.discordapp.com@evil.example/a.png", "https://me:pw@cdn.discordapp.com/a.png", "https://cdn.discordapp.com:8443/a.png", "https://127.0.0.1/a.png", "file:///c:/a.png", "a.png", "", undefined, null]) assert.equal(fileAddress(wrong), null, String(wrong));
  assert.ok(fileAddress("http://127.0.0.1:5/a.png", "http://127.0.0.1:5"));
  assert.equal(fileAddress("http://127.0.0.1:6/a.png", "http://127.0.0.1:5"), null);

  for (const yes of [{ content_type: "image/png" }, { content_type: "image/jpeg; charset=x", filename: "a" }, { filename: "A.WEBP" }]) assert.ok(isPicture(yes), JSON.stringify(yes));
  for (const no of [{ content_type: "image/svg+xml", filename: "a.png" }, { content_type: "image/gif" }, { content_type: "text/plain" }, { filename: "a.pdf" }, {}]) assert.ok(!isPicture(no), JSON.stringify(no));
});

interface Attempt {
  request: AgentRequest;
  tools: RunTools;
  done(words?: string): void;
  fail(error?: string): void;
}

async function fixture(t: TestContext, { onlyAway = false } = {}) {
  const mock = await startMockDiscord();
  mock.flags = 1 << 19; // it may read messages in the server
  mock.guild.channels.push({ id: LOG, type: 0, name: "nightshift-log", guild_id: "900" });
  const paths = tempPaths();
  const db = new Db(paths.db);
  const settings = {
    geminiModel: "gemini-3-pro", discordSeen: "0", discordChatted: "0", askControl: "given", askIdeas: "given",
    discord: JSON.stringify({ when: "needed", onlyAway }),
    discordChat: JSON.stringify({ id: "901", name: "general", server: "900", serverName: "My place" }),
    discordServer: JSON.stringify({ id: "900", name: "My place", channel: LOG }),
    discordLogged: JSON.stringify({ inbox: 0, at: Date.now() }),
  };
  for (const [key, value] of Object.entries(settings)) db.setSetting(key, value);
  const routines = new Routines(paths);
  const create = (name: string) => routines.create({ name, provider: "gemini", model: "gemini-3-pro", folder: "sandbox", changes: "direct", notify: "always", permissions: permissions() }, "Look.").id;
  const ask = create("Ask Claude");
  db.setSetting("askRoutine", ask);
  const attempts: Attempt[] = [];
  const deps: RunnerDeps = {
    paths, db, routines, account: { refused() {}, worked() {} } as unknown as RunnerDeps["account"], url: () => "http://localhost",
    runGemini: (request, events, tools) => {
      const over = Promise.withResolvers<string>();
      events.started("session");
      attempts.push({ request, tools, done: (words = "Done") => over.resolve(words), fail: (error = "It broke") => over.reject(new Error(error)) });
      return { finished: over.promise, stop: async () => over.resolve("") };
    },
  };
  const runner = new Runner(deps);
  let seen: Seen = { idle: 0, locked: false };
  Object.assign(process.env, { NIGHTSHIFT_TEST_DISCORD: mock.url, NIGHTSHIFT_TEST_DISCORD_FILES: mock.filesUrl });
  const discord = new Discord({ db, routines, runner, secrets: { get: () => mock.token } as any, tick() {}, seen: () => seen });
  delete process.env.NIGHTSHIFT_TEST_DISCORD;
  delete process.env.NIGHTSHIFT_TEST_DISCORD_FILES;
  discord.start();
  t.after(async () => {
    discord.close();
    await runner.shutdown();
    await mock.close();
    db.close();
  });
  await until("the bot to listen", () => discord.state.status === "online" && discord.state.chat === "on", 30_000);

  const said = (channel = "77") => mock.sent.filter((m) => m.channel === channel);
  const work = tempDir();
  return {
    mock, db, routines, runner, discord, paths, create, ask, said,
    attempt: (n: number) => until(`attempt ${n}`, () => attempts[n - 1], 30_000),
    attempts,
    /** What the model got with its message. */
    got: (a: Attempt) => (a.request.pictures ?? []).map((p) => p.data),
    message: (what: string, channel: string, match: RegExp) => until(what, () => said(channel).find((m) => match.test(m.content)), 40_000),
    /** The pictures in Nightshift's folder. */
    kept: () => (fs.existsSync(paths.pictures) ? fs.readdirSync(paths.pictures).length : 0),
    /** What the tool does once the rules allow it. */
    attach(run: Run, n: number, about: string) {
      const file = path.join(work, `${n}.png`);
      fs.writeFileSync(file, png(n));
      return runner.pictures.attach(file, about, run);
    },
    newest: () => db.recentRuns(1)[0],
    leave() {
      seen = { idle: 0, locked: true };
      discord.look();
    },
  };
}

describe("from you to the agent", { concurrency: true, timeout: 120_000 }, () => {
  test("in the channel and its threads, they go along with your words or without any", async (t) => {
    const f = await fixture(t);
    const thread = f.mock.say("What are these?", { ...CHAT, attachments: [f.mock.attach("one.png", png(1)), f.mock.attach("notes.pdf", Buffer.from("x")), f.mock.attach("two.png", png(2))] });
    const first = await f.attempt(1);
    assert.deepEqual(f.got(first), [1, 2].map((n) => base64(png(n))));
    assert.match(first.request.prompt, /What are these\?\n\[Attached: notes\.pdf, http/, "other files are links, as before");
    assert.ok(!first.request.prompt.includes(f.mock.filesUrl + "/one") && !/\[Attached: (one|two)\.png/.test(first.request.prompt));
    assert.deepEqual(f.mock.threads.map((x) => x.id), [thread]);
    first.done("Two squares");
    await f.message("the answer", thread, /^Two squares$/);

    f.mock.say("", { guild_id: "900", channel_id: thread, attachments: [f.mock.attach("three.png", png(3))] });
    const second = await f.attempt(2);
    assert.equal(f.got(second).at(-1), base64(png(3)));
    assert.match(f.newest().reply!, /^\[Picture\]$/);
    second.done("Another");
    await f.message("the next answer", thread, /^Another$/);
    assert.equal(f.said(thread).length, 2, "nothing was left out, so it says nothing about that");

    assert.equal(f.mock.fetched.length, 3, "the other file wasn't loaded");
    for (const { headers } of f.mock.fetched) assert.ok(!JSON.stringify(headers).includes(f.mock.token) && !headers.authorization);
  });

  test("what can't go along stays a link, and you're told which and why", async (t) => {
    const f = await fixture(t);
    let sent = 0;
    const endless = (res: any) => {
      res.writeHead(200, { "content-type": "image/png", "content-length": String(MOST_BYTES * 20) });
      res.write(png(1));
      const more = () => {
        while (!res.destroyed && sent < MOST_BYTES * 20) {
          sent += 100_000;
          if (!res.write(Buffer.alloc(100_000))) return res.once("drain", more);
        }
      };
      more();
    };
    const elsewhere = f.mock.attach("target.png", png(9));
    const attachments = [
      f.mock.attach("good.png", png(1)),
      f.mock.attach("big.png", endless, { size: 90 }),
      f.mock.attach("fake.png", Buffer.from("<svg onload=alert(1)>".padEnd(80))),
      { ...f.mock.attach("away.png", png(4)), url: f.mock.url + "/away.png" },
      f.mock.attach("moved.png", (res) => res.writeHead(302, { location: elsewhere.url }).end()),
      f.mock.attach("sixth.png", png(6)),
    ];
    const thread = f.mock.say("Compare these", { ...CHAT, attachments });
    const a = await f.attempt(1);
    assert.deepEqual(f.got(a), [base64(png(1))]);
    for (const name of ["big", "fake", "away", "moved", "sixth"]) assert.ok(a.request.prompt.includes(`[Attached: ${name}.png, `), name);
    const { content } = await f.message("what was left out", thread, /^The agent only got a link to 5 of your pictures:/);
    for (const line of [/`big\.png`: That picture is too big\. The limit is 3\.7 MB/, /`fake\.png`: That isn't a PNG/, /`away\.png`: It isn't on one of Discord's own/, /`moved\.png`: Discord didn't hand it out \(302\)/, /`sixth\.png`: Only 5 pictures/]) assert.match(content, line);
    assert.ok(sent < MOST_BYTES * 10, `it stopped loading, after ${sent}`);
    assert.deepEqual(f.mock.fetched.map((x) => x.path.split("/").at(-1)).sort(), ["big.png", "fake.png", "good.png", "moved.png"], "neither the redirect nor the other host was followed");
    assert.equal(f.kept(), 1);

    // With nothing else in the message, there's nothing to start.
    f.mock.say("", { ...CHAT, attachments: [f.mock.attach("gone.png", (res) => res.writeHead(404).end())] });
    await f.message("that it's nothing", "901", /^I couldn't pass that on:\n- `gone\.png`: Discord didn't hand it out \(404\)/);
    await pause(SETTLE);
    assert.deepEqual([f.attempts.length, f.mock.threads.length], [1, 1]);
  });

  test("in direct messages: a question, a reply to a report, a note for a routine and an answer", async (t) => {
    const f = await fixture(t);
    f.mock.say("", { attachments: [f.mock.attach("a.png", png(1))] });
    const asked = await f.attempt(1);
    assert.deepEqual([f.got(asked), f.newest().cause], [[base64(png(1))], "[Picture]"]);
    asked.done("A square");
    const report = await f.message("the report", "77", /A square/);

    f.mock.say("And this?", { message_reference: { message_id: report.id }, attachments: [f.mock.attach("b.png", png(2))] });
    const reply = await f.attempt(2);
    assert.equal(f.got(reply).at(-1), base64(png(2)));
    assert.equal(f.newest().reply, "And this?");
    reply.done();
    await until("it to end", () => f.newest().endedAt);

    f.create("Look around");
    f.mock.say("run look around: with this", { attachments: [f.mock.attach("c.png", png(3))] });
    const started = await f.attempt(3);
    assert.deepEqual(f.got(started), [base64(png(3))]);
    assert.match(started.request.prompt, /with this/);

    const answer: Promise<any> = Promise.resolve(handleMcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask_user", arguments: { questions: [{ question: "Which one?", options: [{ label: "A" }, { label: "B" }] }] } } }, started.tools));
    const question = await f.message("the question", "77", /Which one\?/);
    f.mock.say("", { message_reference: { message_id: question.id }, attachments: [f.mock.attach("d.png", png(4))] });
    const { result } = await answer;
    assert.match(result.content[0].text, /\[Picture\]/);
    assert.equal(result.content[1].data, base64(png(4)));
    started.done();
    await until("it to end", () => f.newest().endedAt);
    assert.equal(f.kept(), 4);
  });

  test("what's refused loads nothing and leaves no copies, also if it's refused late", async (t) => {
    const f = await fixture(t);
    const attachments = () => [f.mock.attach("a.png", png(1))];
    f.mock.say("Look at this please", { author: { id: "666" }, attachments: attachments() });
    f.mock.say("Look at this please", { ...CHAT, author: { id: "666" }, attachments: attachments() });
    f.mock.say("Look at this please", { guild_id: "9", channel_id: "901", attachments: attachments() });
    f.mock.say("Look at this please", { guild_id: "900", channel_id: LOG, attachments: attachments() });
    f.runner.setPaused(true);
    f.mock.say("Look at this please", { attachments: attachments() });
    await f.message("that it's paused", "77", /^Everything is paused/);
    f.mock.say("Look at this please", { ...CHAT, attachments: attachments() });
    await f.message("that it's paused there too", "901", /^Everything is paused/);
    f.runner.setPaused(false);
    f.db.setSetting("discord", JSON.stringify({ when: "needed", control: false }));
    f.mock.say("Look at this please", { attachments: attachments() });
    await f.message("that it only reads", "77", /^I only tell you things/);
    f.mock.say("Look at this please", { ...CHAT, attachments: attachments() });
    await f.message("that it only reads there too", "901", /^I only tell you things/);
    await pause(300);
    assert.deepEqual([f.mock.fetched.length, f.kept(), f.attempts.length], [0, 0, 0]);

    f.db.setSetting("discord", JSON.stringify({ when: "needed", control: true }));
    f.mock.say("Do something long first");
    await f.attempt(1);
    f.mock.say("Look at this please", { attachments: attachments() });
    await f.message("that it's busy", "77", /still busy with what you asked/);
    await until("the copy to go", () => f.mock.fetched.length === 1 && f.kept() === 0);

    // Someone else's picture in a message that you reply to stays a link.
    const other = f.mock.attach("theirs.png", png(5));
    f.mock.say("What does it mean?", { ...CHAT, type: 19, referenced_message: { author: { id: "666" }, content: "Look", attachments: [other] } });
    const quoted = await f.attempt(2);
    assert.match(quoted.request.prompt, /someone else wrote[\s\S]*> \[Attached: theirs\.png/);
    assert.deepEqual([f.got(quoted), f.mock.fetched.length], [[], 1]);
  });

  test("what you write after a slow picture doesn't overtake it", async (t) => {
    const f = await fixture(t);
    const slow = (n: number) => f.mock.attach(`slow${n}.png`, (res) => void setTimeout(() => res.writeHead(200).end(png(n)), 1_500));
    f.mock.say("Look at this please", { attachments: [slow(1)] });
    f.mock.say("stop");
    await f.message("that it stopped what came first", "77", /^Stopped \*\*Ask Claude\*\*/);

    const thread = f.mock.say("Begin here", CHAT);
    (await until("the thread's run", () => f.attempts.find((a) => a.request.prompt.includes("Begin here")))).done();
    await f.message("the answer", thread, /^Done$/);
    f.mock.say("With a picture", { guild_id: "900", channel_id: thread, attachments: [slow(2)] });
    f.mock.say("Without one", { guild_id: "900", channel_id: thread });
    await until("both", () => f.db.runsInThread(thread).length === 3);
    assert.deepEqual(f.db.runsInThread(thread).map((r) => r.reply).reverse().slice(1), ["With a picture", "Without one"]);
  });
});

describe("from an agent to you", { concurrency: true, timeout: 180_000 }, () => {
  /** What arrived in a channel: the description of each picture with its bytes, and the words of the rest. */
  const arrived = (sent: ReturnType<Awaited<ReturnType<typeof fixture>>["said"]>) => sent.map((m) => (m.picture ? [m.content, base64(m.picture.data), m.picture.about, m.quiet] : m.content));
  const shown = (n: number, about: string) => [about, base64(png(n)), about, true];

  test("they come after the answer in a thread, and the log and the overview only count them", async (t) => {
    const f = await fixture(t);
    const thread = f.mock.say("Draw me two", { ...CHAT, attachments: [f.mock.attach("mine.png", png(7))] });
    const a = await f.attempt(1);
    const run = f.newest();
    f.attach(run, 1, "A chart");
    f.attach(run, 2, "A map");
    a.done("Here they are");
    await until("all of it", () => f.said(thread).length === 3);
    assert.deepEqual(arrived(f.said(thread)), ["Here they are", shown(1, "A chart"), shown(2, "A map")], "and not the one you sent");
    const entry = await f.message("the entry in the log", LOG, /, 2 pictures/);
    await pause(SETTLE);
    assert.ok(!entry.file && f.said(LOG).every((m) => !m.picture) && !f.said().length);
    assert.match(boardText(f.db, f.routines.all(), false, []), /\(Ask Claude, <t:\d+:R>, 2 pictures\)/);

    // You can reply to a picture too.
    f.mock.say("Make it blue", { guild_id: "900", channel_id: thread, type: 19, message_reference: { message_id: f.said(thread)[2].id } });
    (await f.attempt(2)).done("Blue now");
    await f.message("the next answer", thread, /^Blue now$/);
    assert.equal(f.said(thread).length, 4, "the old ones don't come again");
  });

  test("with a report in direct messages, also a long one with a file, and with the last report when you ask for it", async (t) => {
    const f = await fixture(t);
    f.mock.say("Write me a long story");
    const a = await f.attempt(1);
    f.attach(f.newest(), 1, "A chart");
    a.done("word ".repeat(1_000));
    await until("both", () => f.said().some((m) => m.picture));
    const [, report, picture] = f.said();
    assert.ok(report.file!.length > 4_000 && !report.picture);
    assert.deepEqual(arrived([picture]), [shown(1, "A chart")]);

    f.mock.say("report ask claude");
    await until("it again", () => f.said().filter((m) => m.picture).length === 2);
    f.mock.say("What's on it?", { message_reference: { message_id: f.said().at(-1)!.id } });
    await f.attempt(2);
    assert.equal(f.newest().continues, f.db.runsOf(f.ask, 5).at(-1)!.id, "a reply to the picture goes on with its run");
  });

  test("they wait with their report while you're at the PC, and both come once after you leave", async (t) => {
    const f = await fixture(t, { onlyAway: true });
    f.db.setSetting("discord", JSON.stringify({ when: "all", onlyAway: true }));
    f.db.setSetting("discordServer", "null");
    const run = f.runner.queue(f.create("Draws"), "manual")!;
    const a = await f.attempt(1);
    f.attach(run, 1, "A chart");
    a.done("Drawn");
    await until("it to end", () => f.db.run(run.id)!.endedAt);
    await pause(SETTLE);
    assert.deepEqual(f.said(), []);
    f.leave();
    await until("both", () => f.said().length === 2);
    f.runner.emit("change");
    await pause(SETTLE);
    assert.match(f.said()[0].content, /Drawn/);
    assert.deepEqual(arrived(f.said().slice(1)), [shown(1, "A chart")]);
  });

  for (const where of ["a thread", "direct messages"]) {
    for (const breaks of ["before", "after"] as const) {
      test(`in ${where}, a connection that fails ${breaks} a picture arrived loses nothing and sends nothing twice`, async (t) => {
        const f = await fixture(t);
        f.db.setSetting("discordServer", "null"); // so that only what's tested is sent
        const thread = f.mock.say("Draw me two", where === "a thread" ? CHAT : {});
        const a = await f.attempt(1);
        f.attach(f.newest(), 1, "A chart");
        f.attach(f.newest(), 2, "A map");
        const channel = where === "a thread" ? thread : "77";
        if (channel === "77") await f.message("that it's at work", "77", /^On it/);
        const from = f.said(channel).length;
        f.mock.breaks.push(null, breaks);
        a.done("Here they are");
        await until("all of it", () => f.said(channel).length === from + 3, 60_000);
        await pause(SETTLE);
        const all = f.said(channel).slice(from);
        assert.match(all[0].content, /Here they are/);
        assert.deepEqual(arrived(all.slice(1)), [shown(1, "A chart"), shown(2, "A map")]);
        for (const m of all) assert.equal(f.db.post(m.id)?.runId, f.newest().id, "a reply to it still finds its run");
      });
    }
  }

  test("if Discord takes no files, the words still arrive and say where the picture is", async (t) => {
    const f = await fixture(t);
    f.mock.refusesPictures = { status: 413, code: 40005, message: "Request entity too large" };
    const thread = f.mock.say("Draw me one", CHAT);
    const a = await f.attempt(1);
    f.attach(f.newest(), 1, "A chart");
    a.done("Here it is");
    await f.message("that it's too big", thread, /^A chart\n\nThis picture is too big for Discord, so it's only in Nightshift\.$/);
    assert.equal(f.said(thread)[0].content, "Here it is");

    f.mock.refusesPictures = { status: 403, code: 50013, message: "Missing Permissions" };
    f.mock.say("Once more", { guild_id: "900", channel_id: thread });
    const b = await f.attempt(2);
    f.attach(f.newest(), 2, "A map");
    b.done("Again");
    await f.message("that it may not", thread, /^A map\n\nI may not attach files here, so it's only in Nightshift\.$/);
    await pause(SETTLE);
    assert.deepEqual([f.said(thread).length, f.said().length], [4, 0], "it stays in the thread");
  });

  test("picking between matching routines delivers note and pictures once, refuses stale or missing ones, and keeps plain buttons", async (t) => {
    const f = await fixture(t);
    f.db.setSetting("discordServer", "null");
    const one = f.create("Git one");
    const two = f.create("Git two");
    const question = () => f.mock.sent.filter((m) => m.channel === "77" && m.content === "Which one?");
    f.mock.say("run git: first note", { attachments: [f.mock.attach("one.png", png(1))] });
    const firstQ = await until("first question", () => question()[0]);
    assert.equal(f.kept(), 1, "picture is kept until picked");
    const [b1One, b1Two] = firstQ.buttons.map((b) => b.custom_id);
    assert.match(b1One, new RegExp(`^run:${one}:`));
    assert.match(b1Two, new RegExp(`^run:${two}:`));

    f.mock.say("run git: second note", { attachments: [f.mock.attach("two.png", png(2))] });
    const secondQ = await until("second question", () => question()[1]);
    const b2Two = secondQ.buttons.find((b) => b.label === "Git two")!.custom_id;

    // Pick the first question's routine: gets its own note and picture once.
    f.mock.press(b1One);
    const a1 = await f.attempt(1);
    assert.match(a1.request.prompt, /first note/);
    assert.doesNotMatch(a1.request.prompt, /second note/);
    assert.deepEqual(f.got(a1), [base64(png(1))]);
    a1.done("First done");
    await f.message("first done", "77", /First done/);

    // Second press or other button from the same question starts nothing.
    const countAfterFirst = f.attempts.length;
    f.mock.press(b1One);
    f.mock.press(b1Two);
    await until("stale messages", () => f.said().filter((m) => m.content.includes("isn't waiting any more")).length === 2);
    assert.equal(f.attempts.length, countAfterFirst);

    // Missing picture file on disk refuses to start silently without it.
    f.mock.say("run git: third note", { attachments: [f.mock.attach("three.png", png(3))] });
    const thirdQ = await until("third question", () => question()[2]);
    const pic3 = f.db.allPictures().find((p) => p.name === "three.png")!;
    fs.rmSync(path.join(f.paths.pictures, `${pic3.id}.png`));
    f.mock.press(thirdQ.buttons[0].custom_id);
    await f.message("missing picture notice", "77", /pictures for that note aren't there any more/);
    assert.equal(f.attempts.length, countAfterFirst);

    // After restart, pending picks are gone and pressing an older button starts nothing.
    f.discord.start();
    await until("back online", () => f.discord.state.status === "online", 30_000);
    f.mock.press(b2Two);
    await until("restart stale notice", () => f.said().filter((m) => m.content.includes("isn't waiting any more")).length === 3);
    assert.equal(f.attempts.length, countAfterFirst);

    // Plain run buttons from "routines" keep working without notes.
    f.mock.say("routines");
    const list = await f.message("routines list", "77", /Press one to start it/);
    const plain = list.buttons.find((b) => b.label === "Git two")!.custom_id;
    assert.equal(plain, `run:${two}`);
    f.mock.press(plain);
    const a2 = await f.attempt(2);
    assert.deepEqual(f.got(a2), []);
    a2.done("Plain done");
    await f.message("plain done", "77", /Plain done/);
  });

  test("attached pictures follow a failed run's own problem message once, never other problems, and the log only counts them", async (t) => {
    const f = await fixture(t);
    const run = f.runner.queue(f.create("Draws"), "manual")!;
    const a = await f.attempt(1);
    f.attach(run, 1, "Failure chart");
    a.fail("Boom");
    const problem = await f.message("problem message", "77", /\*\*Draws failed\*\*/);
    assert.match(problem.content, /Boom/);
    await until("picture after problem", () => f.said().some((m) => m.picture));
    assert.deepEqual(arrived(f.said().filter((m) => m.picture)), [shown(1, "Failure chart")]);
    const entry = await f.message("log entry", LOG, /, 1 picture/);
    assert.ok(!entry.file && f.said(LOG).every((m) => !m.picture));

    // Follow-up problem items tied to the same run must not send the picture again.
    const ended = f.db.run(run.id)!;
    f.db.addInbox(ended, "problem", "Draws is paused", "Paused after 3 runs in a row didn't finish.");
    f.db.addInbox(ended, "problem", "The update of Nightshift wasn't fixed", "Ended before it could do anything: Boom");
    f.runner.emit("change");
    await f.message("paused notice", "77", /\*\*Draws is paused\*\*/);
    await f.message("update notice", "77", /\*\*The update of Nightshift wasn't fixed\*\*/);
    await pause(SETTLE);
    assert.equal(f.said().filter((m) => m.picture).length, 1);
  });

  for (const [breaks, what] of [["before", "never arrived"], ["after", "arrived, but its answer was lost"]] as const) {
    test(`server log retries when an entry ${what}, without duplicates`, async (t) => {
      const f = await fixture(t);
      await pause(SETTLE);
      const fromPosts = f.mock.posts;
      const run1 = f.runner.queue(f.create("Logged one"), "manual")!;
      const a1 = await f.attempt(1);
      const run2 = f.runner.queue(f.create("Logged two"), "manual")!;
      const a2 = await f.attempt(2);
      // First entry succeeds and advances discordLogged; second breaks.
      f.mock.breaks.push(null, breaks);
      a1.done("First log");
      await until("first logged", () => f.said(LOG).some((m) => m.content.includes("First log")), 30_000);
      a2.done("Second log");
      await until("broken try", () => f.mock.posts >= fromPosts + 2, 30_000);
      await until("retried second", () => f.said(LOG).some((m) => m.content.includes("Second log")) && f.mock.posts >= fromPosts + 3, 40_000);
      await pause(SETTLE);
      assert.equal(f.said(LOG).filter((m) => m.content.includes("First log")).length, 1);
      assert.equal(f.said(LOG).filter((m) => m.content.includes("Second log")).length, 1);
      assert.equal(f.mock.posts, fromPosts + 3);
      assert.ok(f.db.run(run1.id)!.endedAt && f.db.run(run2.id)!.endedAt);
    });
  }

  test("server log stops when its channel is gone, and does not retry after close or server change", async (t) => {
    const f = await fixture(t);
    await pause(SETTLE);
    // Turning the bot off stops a pending retry.
    f.mock.breaks.push("before");
    const r1 = f.runner.queue(f.create("Closed one"), "manual")!;
    (await f.attempt(1)).done("After close");
    await until("first broken try", () => f.mock.posts === 1, 30_000);
    f.discord.close();
    await pause(17_000);
    assert.equal(f.mock.posts, 1);
    assert.ok(f.db.run(r1.id)!.endedAt);

    // Changing the server off stops a pending retry too.
    f.discord.start();
    await until("back online", () => f.discord.state.status === "online", 30_000);
    await pause(SETTLE);
    const postsBeforeSwap = f.mock.posts;
    f.mock.breaks.push("before");
    const r2 = f.runner.queue(f.create("Swapped one"), "manual")!;
    (await f.attempt(2)).done("After swap");
    await until("broken before swap", () => f.mock.posts === postsBeforeSwap + 1, 30_000);
    await f.discord.useServer("");
    await pause(17_000);
    assert.equal(f.mock.posts, postsBeforeSwap + 1);
    assert.ok(f.db.run(r2.id)!.endedAt);

    // A channel that's gone still stops the log without retrying.
    f.mock.guild.channels = f.mock.guild.channels.filter((c) => c.id !== LOG);
    f.db.setSetting("discordServer", JSON.stringify({ id: "900", name: "My place", channel: LOG }));
    const postsBeforeGone = f.mock.posts;
    const r3 = f.runner.queue(f.create("Gone one"), "manual")!;
    (await f.attempt(3)).done("Gone log");
    await f.message("log stopped", "77", /can't write to the log in \*\*My place\*\*/);
    assert.match(f.discord.state.logProblem ?? "", /Unknown Channel/);
    await pause(17_000);
    assert.equal(f.mock.posts, postsBeforeGone + 1, "one DM after the 404, no retry");
    assert.equal(f.said().filter((m) => /can't write to the log/.test(m.content)).length, 1);
    assert.ok(f.db.run(r3.id)!.endedAt);
  });
});
