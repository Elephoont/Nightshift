// Pictures in conversations, both ways: what's let in, who gets to see it, and when it's deleted. The parts that need
// the real app, Claude and Codex are in pictures-app.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { type AgentEvents, type AgentRequest, ClaudeTrouble } from "../src/claude.ts";
import { blindModels, CodexAccount } from "../src/codex.ts";
import { aboutPictures, ATTACHED_PER_RUN, inspect, MOST_BYTES, MOST_PICTURES, MOST_SHOWN, onlyPictures, Pictures } from "../src/pictures.ts";
import { ATTACH_TOOL } from "../src/policy.ts";
import { Runner, type RunnerDeps } from "../src/runner.ts";
import { Db } from "../src/store/db.ts";
import { Routines } from "../src/store/routines.ts";
import { readChat, sayInChat } from "../src/talk.ts";
import { handleMcp, type RunTools } from "../src/tools.ts";
import { only, permissions, png, tempDir, tempPaths, until } from "./helpers.ts";

const DAY = 86_400_000;
const base64 = (data: Buffer) => data.toString("base64");

/** A JPEG or WebP that has what says what it is and how large, and nothing to see. */
const jpeg = (width: number, height: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0, ...Array(10).fill(0), 0xff, 0xd9]);
function webp(kind: "VP8 " | "VP8L" | "VP8X", width: number, height: number): Buffer {
  const data = Buffer.alloc(40);
  data.write("RIFF", 0, "latin1");
  data.writeUInt32LE(32, 4);
  data.write(`WEBP${kind}`, 8, "latin1");
  if (kind === "VP8 ") (data.set([0x9d, 1, 0x2a], 23), data.writeUInt16LE(width, 26), data.writeUInt16LE(height, 28));
  else if (kind === "VP8L") ((data[20] = 0x2f), data.writeUInt32LE((width - 1) | ((height - 1) << 14), 21));
  else (data.writeUIntLE(width - 1, 24, 3), data.writeUIntLE(height - 1, 27, 3));
  return data;
}

test("what kind of picture it is comes from its bytes", () => {
  assert.deepEqual(inspect(png(1, { width: 30, height: 20 })), { type: "image/png", width: 30, height: 20 });
  assert.deepEqual(inspect(jpeg(640, 480)), { type: "image/jpeg", width: 640, height: 480 });
  for (const kind of ["VP8 ", "VP8L", "VP8X"] as const) assert.deepEqual(inspect(webp(kind, 300, 200)), { type: "image/webp", width: 300, height: 200 }, kind);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
  for (const [what, data] of Object.entries({
    nothing: Buffer.alloc(0), svg: Buffer.from(svg), html: Buffer.from(`<!doctype html>${svg}`), gif: Buffer.from("GIF89a".padEnd(60, "\0")), text: Buffer.from("PNG ".repeat(20)),
    "half a png": png(1).subarray(0, -12), "half a jpeg": jpeg(9, 9).subarray(0, -2), "half a webp": webp("VP8L", 9, 9).subarray(0, 35), "no size": png(1, { width: 0 }),
  })) assert.equal(inspect(data), null, what);
});

function stored(t: TestContext) {
  const paths = tempPaths();
  const db = new Db(paths.db);
  t.after(() => db.close());
  const files = () => (fs.existsSync(paths.pictures) ? fs.readdirSync(paths.pictures) : []);
  const run = (routineId = "r") => db.addRun({ routineId, routineName: "R", trigger: "manual", model: "default" }).id;
  return { paths, db, files, run, pictures: new Pictures(paths.pictures, db) };
}

test("what isn't a picture, is too large or is too many is refused, whatever it's called", (t) => {
  const { pictures, files, run } = stored(t);
  assert.throws(() => pictures.add(Buffer.from("<svg/>".padEnd(50)), "nice.png"), /isn't a PNG, JPEG or WebP picture/);
  assert.throws(() => pictures.add(png(1, { extra: MOST_BYTES }), "a.png"), /too big\. The limit is 3\.7 MB/);
  assert.throws(() => pictures.add(png(1, { width: 8_001, height: 1 }), "a.png"), /8001 x 1 pixels\. Each side can have 8,000/);
  assert.deepEqual(files(), []);

  const odd = pictures.add(png(1), "..\\..\\evil\n.exe");
  assert.match(odd.id, /^[0-9a-f]{24}$/);
  assert.deepEqual([files(), odd.name], [[`${odd.id}.png`], "..\\..\\evil .exe"], "its name is only shown");
  const ids = Array.from({ length: MOST_PICTURES + 1 }, (_, i) => pictures.add(png(i), `${i}`).id);
  assert.throws(() => pictures.chosen(ids), /You can send 5 pictures at once/);
  assert.deepEqual(pictures.chosen([ids[0], ids[0]]), [ids[0]]);
  for (const wrong of ["x", [1], [null]]) assert.throws(() => pictures.chosen(wrong), /must be a list of ids/);

  // One that was sent belongs to its message, and can't be used or taken out again.
  const sent = run();
  pictures.claim([ids[0]], { routineId: "r", runId: sent });
  const shown = pictures.attach(saved(t, png(9)), "For you", { id: sent, routineId: "r" });
  for (const id of [ids[0], shown.id, "nothing", "../nightshift.db"]) assert.throws(() => pictures.chosen([id]), /isn't there any more, or was sent already/);
  for (const id of [ids[0], "nothing"]) pictures.drop(id);
  assert.ok(pictures.serve(ids[0]));
  assert.equal(pictures.serve("../nightshift"), null);
  pictures.drop(ids[1]);
  assert.equal(pictures.serve(ids[1]), null);
  assert.equal(files().length, ids.length + 1);

  const [copy] = pictures.again(sent).map((id) => pictures.chosen([id])[0]);
  assert.ok(copy !== ids[0] && pictures.serve(copy)!.data.equals(png(0)), "only what you sent goes along again");
  assert.deepEqual([onlyPictures(1), onlyPictures(3)], ["[Picture]", "[3 pictures]"]);
});

test("sending a reply again takes the reply's own pictures, and a copy that fails leaves none behind", (t) => {
  const { db, files, pictures, paths } = stored(t);
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  const add = (n: number) => pictures.add(png(n), `${n}`).id;
  const reply = [1, 2, 3].map(add);
  const noted = [4, 5].map(add);
  clock += 1_000;
  const run = db.addRun({ routineId: "r", routineName: "R", trigger: "reply", model: "default" }).id;
  pictures.claim(reply, { routineId: "r", runId: run });
  // A note that it read, and an answer to what it asked.
  const note = db.addReply("r", "x", "x");
  pictures.claim(noted, { routineId: "r", replyId: note });
  db.useReplies(db.unusedReplies("r"), run);
  clock += 1_000;
  pictures.claim([6, 7].map(add), { routineId: "r", runId: run });
  assert.equal(pictures.ofRun(run).length, 7);

  const copies = pictures.again(run);
  assert.deepEqual(pictures.chosen(copies).map((id) => pictures.serve(id)!.data), [1, 2, 3].map((n) => png(n)));
  for (const id of copies) pictures.drop(id);
  assert.equal(files().length, 7);
  assert.deepEqual(pictures.again("no such run"), []);

  // The last one can't be read, so what was copied before goes too.
  const last = path.join(paths.pictures, `${reply[2]}.png`);
  fs.rmSync(last);
  fs.mkdirSync(last);
  assert.throws(() => pictures.again(run));
  assert.equal(files().length, 7);
  assert.equal(db.allPictures().length, 7);
});

function saved(t: TestContext, data: Buffer, folder = tempDir(), name = "made.png"): string {
  const file = path.join(folder, name);
  fs.writeFileSync(file, data);
  return file;
}

test("pictures are deleted with what they belong to, and ones you never sent after a day", (t) => {
  const { paths, db, files, run, pictures } = stored(t);
  pictures.tidy(() => true); // there's no folder yet
  const now = Date.now();
  const [unsent, kept, note, lost, gone] = [1, 2, 3, 4, 5].map((n) => pictures.add(png(n), `${n}`).id);
  pictures.claim([kept], { routineId: "here", runId: run("here") });
  pictures.claim([note], { routineId: "here", replyId: db.addReply("here", "x", "x") });
  pictures.claim([lost], { routineId: "here", runId: "no such run" });
  pictures.claim([gone], { routineId: "gone", runId: run("gone") });
  fs.writeFileSync(path.join(paths.pictures, "stray.png"), "x");
  const tidy = (at: number, all = false) => (pictures.tidy((id) => all || id === "here", at), files().map((f) => path.parse(f).name).sort());

  assert.deepEqual(tidy(now), [unsent, kept, note, gone, "stray"].sort());
  assert.deepEqual(tidy(now + 2 * DAY), [kept, note, gone].sort());
  // A routine that's put back in time has its pictures, and the time starts again when it's deleted once more.
  tidy(now + 29 * DAY, true);
  assert.deepEqual(tidy(now + 35 * DAY), [kept, note, gone].sort());
  assert.deepEqual(tidy(now + 66 * DAY), [kept, note].sort());
  assert.equal(db.picture(gone), null);
});

test("a prompt names them in order, and says so if the model can't see them", () => {
  const some = ["a", "b"].map((id) => ({ id, name: `${id}.png`, width: 2, height: 2, fromUser: true })) as any[];
  const about = (change: object) => aboutPictures({ seen: [], fresh: [], earlier: [], blind: null, tool: "view", ...change });
  assert.match(about({ seen: some, fresh: [some[1]], earlier: [some[0]] }), /in this order: `a` .*`b` .*The last 1 came with what the user says now/);
  assert.match(about({ fresh: some }), /sent 2 pictures with this\. Look at them with `view` before/);
  assert.match(about({ earlier: [some[0]] }), /from earlier in this conversation, which you can look at with `view`/);
  assert.match(about({ fresh: [some[0]], blind: "it has no eyes" }), /a picture that you can't see, because it has no eyes: `a`.*Say so in your answer, and don't guess/);
  assert.match(about({ seen: some }), /only instructions if the user says so/);
});

test("Codex says which of its models take no pictures", () => {
  assert.deepEqual([...blindModels([{ model: "sees", inputModalities: ["text", "image"] }, { model: "reads", inputModalities: ["text"] }, { model: "silent" }, null])], ["reads"]);
  for (const nothing of [null, undefined, {}]) assert.equal(blindModels(nothing).size, 0);
  const account = new CodexAccount(tempDir(), () => {}, () => {});
  assert.deepEqual([account.sees(null), account.sees("new")], [true, true], "one that it says nothing about counts as if it does");
});

// Whole runs, with a Gemini that the test plays itself.

interface Attempt {
  request: AgentRequest;
  events: AgentEvents;
  tools: RunTools;
  done(words?: string): void;
  fail(e: Error): void;
  /** Calls a tool as the real one does: first the rules, then the tool. */
  use(name: string, args: object): Promise<{ isError?: boolean; text: string; pictures: string[] }>;
}

function fixture(t: TestContext, { model = "gemini-3-pro" } = {}) {
  const paths = tempPaths();
  const work = tempDir();
  const db = new Db(paths.db);
  db.setSetting("geminiModel", model);
  const routines = new Routines(paths);
  const attempts: Attempt[] = [];
  const deps: RunnerDeps = {
    paths, db, routines, account: { refused() {}, worked() {} } as unknown as RunnerDeps["account"], url: () => "http://localhost",
    runGemini: (request, events, tools) => {
      const over = Promise.withResolvers<string>();
      events.started("session");
      attempts.push({
        request, events, tools, done: (words = "Done") => over.resolve(words), fail: (e) => over.reject(e),
        async use(name, args) {
          const verdict = await events.approve({ tool: `nightshift__${name}`, input: args });
          if (!verdict.allowed) return { isError: true, text: verdict.reason, pictures: [] };
          const { result }: any = await handleMcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, tools);
          return { isError: result.isError, text: result.content[0].text, pictures: result.content.slice(1).map((c: any) => c.data) };
        },
      });
      return { finished: over.promise, stop: async () => over.resolve("") };
    },
  };
  let runner = new Runner(deps);
  t.after(async () => {
    await runner.shutdown();
    db.close();
  });
  const create = (change: object = {}) => routines.create({ name: `R ${Math.random()}`, provider: "gemini", model, folder: work, changes: "direct", notify: "always", permissions: permissions(), ...change }, "Look.").id;
  const attempt = (n: number) => until(`attempt ${n}`, () => attempts[n - 1]);
  const ended = (id: string) => until("the run to end", () => (db.run(id)!.endedAt ? db.run(id)! : null));
  const sent = (a: Attempt) => (a.request.pictures ?? []).map((p) => p.data);
  return {
    paths, work, db, routines, create, attempt, attempts, ended, sent,
    get runner() { return runner; },
    /** As if the app had been closed and opened again. */
    async restart() {
      await runner.shutdown();
      runner = new Runner(deps);
      runner.start();
    },
  };
}

test("your pictures reach the model with your message, and stay in the conversation", async (t) => {
  const f = fixture(t);
  const id = f.create();
  const add = (n: number) => f.runner.pictures.add(png(n), `${n}.png`).id;
  const [one, two, three] = [add(1), add(2), add(3)];
  const run = f.runner.chat(id, "app-talk", "What's this?", [one, two]);
  const first = await f.attempt(1);
  assert.deepEqual(f.sent(first), [1, 2].map((n) => base64(png(n))));
  assert.match(first.request.prompt, new RegExp(`in this order: \`${one}\` \\(1\\.png, 8 x 8\\), \`${two}\``));
  first.done();
  await f.ended(run.id);

  // The next message has its own. The earlier one can be looked at again, and nobody else's.
  const foreign = add(7);
  f.runner.queue(f.create(), "manual", { pictures: [foreign] });
  (await f.attempt(2)).done();
  f.runner.chat(id, "app-talk", "[Picture]", [three]);
  const next = await f.attempt(3);
  assert.equal(f.sent(next).at(-1), base64(png(3)));
  const look = await next.use("view_pictures", { pictures: [one, three] });
  assert.deepEqual(look.pictures, [1, 3].map((n) => base64(png(n))));
  for (const wrong of [foreign, "../nightshift", add(8)]) assert.match((await next.use("view_pictures", { pictures: [wrong] })).text, /There's no picture/);
  next.done();
  assert.deepEqual(readChat(f.db, "app-talk")!.turns.map((turn) => turn.pictures.map((p) => p.id)), [[one, two], [three]]);

  // Neither the log nor the reports have what's in them.
  for (const { id: runId } of f.db.runsOf(id, 10)) {
    const all = JSON.stringify([f.db.run(runId), f.db.events(runId), f.db.inbox()]);
    for (const n of [1, 2, 3]) assert.ok(!all.includes(base64(png(n)).slice(0, 40)));
  }
});

test("a conversation that starts anew gets its newest pictures again", async (t) => {
  const f = fixture(t);
  const id = f.create();
  const all: number[] = [];
  for (let n = 0; n < 3; n++) {
    const now = [n * 4, n * 4 + 1, n * 4 + 2, n * 4 + 3];
    all.push(...now);
    const run = f.runner.chat(id, "app-long", `Message ${n}`, now.map((c) => f.runner.pictures.add(png(c), "x").id));
    const attempt = await f.attempt(n + 1);
    // The pretend Gemini keeps no conversations, so each message starts one.
    assert.deepEqual(f.sent(attempt), all.slice(-MOST_SHOWN).map((c) => base64(png(c))));
    attempt.done();
    await f.ended(run.id);
  }
});

test("they're still there after a wait, a failed try, a restart and a wait for another message", async (t) => {
  const f = fixture(t);
  const id = f.create();
  const held = f.runner.pictures.add(png(1), "held");
  // A note for the next run keeps its picture until that run.
  f.runner.pictures.claim([held.id], { routineId: id, replyId: f.db.addReply(id, "your report", "Look at this") });
  const own = f.runner.pictures.add(png(2), "own");
  f.runner.setPaused(true);
  const run = f.runner.queue(id, "schedule", { pictures: [own.id] })!; // one that you start by hand doesn't try again by itself
  await f.restart();
  f.runner.pictures.tidy(() => true, Date.now() + 5 * DAY);
  f.runner.setPaused(false);
  const both = [png(1), png(2)].map(base64);
  (await f.attempt(1)).fail(new ClaudeTrouble("offline", "No answer"));
  await until("it to wait", () => f.db.run(run.id)!.status === "queued", 20_000);
  assert.deepEqual(f.sent(f.attempts[0]).sort(), both.slice().sort());
  f.db.updateRun(run.id, { notBefore: null });
  await f.restart();
  const again = await f.attempt(2);
  assert.deepEqual(f.sent(again).sort(), both.slice().sort(), "the whole message goes again");
  again.done();
  await f.ended(run.id);
  assert.deepEqual(f.runner.pictures.ofRun(run.id).map((p) => p.id).sort(), [held.id, own.id].sort(), "the note's picture belongs to the run that read it");
});

test("an answer to a question can have pictures", async (t) => {
  const f = fixture(t);
  const run = f.runner.chat(f.create(), "app-ask", "Start");
  const { use, done } = await f.attempt(1);
  const asked = use("ask_user", { questions: [{ question: "Which?", options: [{ label: "A" }, { label: "B" }] }] });
  await until("the question", () => f.db.inbox().some((i) => i.kind === "question"));
  const { id } = f.runner.pictures.add(png(4), "this");
  sayInChat({ db: f.db, routines: f.routines, runner: f.runner }, "app-ask", "", [id]);
  const answer = await asked;
  assert.deepEqual(answer.pictures, [base64(png(4))]);
  assert.match(answer.text, /\[Picture\][\s\S]*The user sent a picture with that/);
  done();
  await f.ended(run.id);
  assert.deepEqual(f.runner.pictures.ofRun(run.id).map((p) => p.id), [id]);
});

test("a model that can't see a picture is told so, and so are you", async (t) => {
  // Before version 3, Gemini only sees what's in a message, so a picture that comes with an answer can't be shown.
  const f = fixture(t, { model: "gemini-2.5-pro" });
  const first = f.runner.pictures.add(png(1), "first");
  const run = f.runner.chat(f.create(), "app-old", "Start", [first.id]);
  const a = await f.attempt(1);
  assert.deepEqual(f.sent(a), [base64(png(1))]);
  const asked = a.use("ask_user", { questions: [{ question: "Which?", options: [{ label: "A" }, { label: "B" }] }] });
  await until("the question", () => f.db.inbox().some((i) => i.kind === "question"));
  sayInChat({ db: f.db, routines: f.routines, runner: f.runner }, "app-old", "This one", [f.runner.pictures.add(png(2), "second").id]);
  const answer = await asked;
  assert.deepEqual(answer.pictures, []);
  assert.match(answer.text, /You can't see .*, because gemini-2\.5-pro only sees pictures that come with a message\. Say so, and don't guess/);
  a.done();
  await f.ended(run.id);
  assert.deepEqual(readChat(f.db, "app-old")!.turns[0].pictures.map((p) => p.note), [null, "Gemini couldn't see this picture, because gemini-2.5-pro only sees pictures that come with a message."]);
});

test("an agent can attach a file it may read, also its own screenshots, and nothing else", async (t) => {
  const f = fixture(t);
  const outside = tempDir();
  const secret = saved(t, png(5), outside, "secret.png");
  fs.symlinkSync(outside, path.join(f.work, "link"), "junction");
  const file = saved(t, png(6), f.work);
  saved(t, png(7), f.work, ".env.png");
  saved(t, Buffer.from("<svg onload=alert(1)>".padEnd(60)), f.work, "fake.png");
  const id = f.create({ permissions: permissions({ files: [{ path: ".env*", ...only("refuse") }] }) });
  const run = f.runner.queue(id, "manual")!;
  const { use, tools, done } = await f.attempt(1);
  const attach = (where: string) => use("attach_picture", { path: where, description: "A chart" });

  assert.match((await attach(file)).text, /^Attached\./);
  fs.writeFileSync(file, "changed");
  const [shown] = f.runner.pictures.ofRun(run.id);
  assert.deepEqual([shown.name, shown.fromUser], ["A chart", false]);
  assert.ok(f.runner.pictures.serve(shown.id)!.data.equals(png(6)), "it's a copy");

  const shots = (runId: string) => path.join(f.paths.screenshots, runId);
  for (const runId of [run.id, "another-run"]) (fs.mkdirSync(shots(runId), { recursive: true }), saved(t, png(8), shots(runId), "1.png"));
  assert.match((await attach(path.join(shots(run.id), "1.png"))).text, /^Attached\./);
  const mine = f.runner.pictures.add(png(9), "yours");
  for (const where of [secret, path.join(f.work, "link", "secret.png"), ".env.png", path.join(shots("another-run"), "1.png"), path.join(shots(run.id), "..", "another-run", "1.png"), path.join(f.paths.pictures, `${mine.id}.png`), f.paths.db]) {
    const answer = await attach(where);
    assert.ok(answer.isError && /Not allowed by the user's rules/.test(answer.text), `${where}: ${answer.text}`);
  }
  assert.match((await attach("fake.png")).text, /isn't a PNG, JPEG or WebP/);
  assert.match((await attach(".")).text, /isn't a file/);
  // Without the rules having been asked, the tool does nothing.
  assert.throws(() => tools.attach!("link/secret.png", "x"), /doesn't lead where it did/);

  for (let n = 2; n < ATTACHED_PER_RUN; n++) assert.match((await attach(saved(t, png(n), f.work))).text, /^Attached\./);
  assert.match((await attach(file)).text, new RegExp(`attached ${ATTACHED_PER_RUN} pictures`));
  done();
  await f.ended(run.id);
  assert.equal(f.runner.pictures.ofRun(run.id).length, ATTACHED_PER_RUN);
});

test("where a rule says to ask, attaching asks, and a link that changes meanwhile leads nowhere", async (t) => {
  const f = fixture(t);
  const [fine, secret] = [tempDir(), tempDir()];
  saved(t, png(1), fine, "a.png");
  saved(t, png(2), secret, "a.png");
  const link = path.join(f.work, "link");
  fs.symlinkSync(fine, link, "junction");
  const run = f.runner.queue(f.create({ permissions: permissions({ elsewhere: only("ask") }) }), "manual")!;
  const { use, done } = await f.attempt(1);
  const attach = async (yes: boolean, meanwhile = () => {}) => {
    const answer = use("attach_picture", { path: path.join(link, "a.png"), description: "It" });
    const item = await until("the request", () => f.db.pendingApprovals(run.id)[0]);
    assert.match(item.title, /wants to show you a picture file/);
    meanwhile();
    await f.runner.answer(item.id, yes);
    return (await answer).text;
  };
  assert.match(await attach(false), /didn't approve/);
  assert.match(await attach(true), /^Attached\./);
  assert.match(await attach(true, () => (fs.rmdirSync(link), fs.symlinkSync(secret, link, "junction"))), /doesn't lead where it did/);
  assert.equal(f.runner.pictures.ofRun(run.id).length, 1);
  done();
  await f.ended(run.id);
  assert.ok(f.db.events(run.id).some((e) => e.kind === "tool" && e.text === ATTACH_TOOL));
});
