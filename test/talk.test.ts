// The Chat page, against a pretend Claude.
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { skip, startApp, type TestApp } from "./app.ts";
import { tempDir, until } from "./helpers.ts";
import { type MockApi, startMockApi } from "./mock-api.ts";

describe("the Chat page", { skip, timeout: 600_000 }, () => {
  const data = path.join(tempDir(), "data");
  let app: TestApp, api: MockApi;
  const say = async (text: string, id: string | null = null): Promise<string> => (await app.api("POST", "/chats", { id, text })).id;
  const read = (id: string) => app.api("GET", `/chats/${id}`);
  const last = async (id: string) => (await read(id)).turns.at(-1);
  const answer = (id: string, text: string) => until(`"${text}"`, async () => ((await last(id)).answer === text ? read(id) : null));
  const listed = async (id: string) => (await app.api("GET", "/chats")).chats.find((c: any) => c.id === id);
  let first = "";

  before(async () => {
    if (skip) return;
    api = await startMockApi();
    app = await startApp(data, api.url);
  });
  after(async () => {
    app?.child.kill();
    await api?.close();
  });

  test("answers what you write, and knows where you are", async () => {
    assert.deepEqual((await app.api("GET", "/chats")).chats, []);
    first = await say("My colour is teal [[say:Noted, teal]]");
    assert.match(first, /^app-\w+$/);
    const chat = await answer(first, "Noted, teal");
    assert.equal(chat.title, "My colour is teal [[say:Noted, teal]]");
    assert.deepEqual(chat.turns.map((t: any) => [t.said, t.status, t.items.length, t.steps.length]), [["My colour is teal [[say:Noted, teal]]", "succeeded", 0, 0]]);
    assert.ok(api.requests.some((r) => ["My colour is teal", "a conversation on the Chat page of Nightshift", "# What the user asks"].every((part) => r.userText.includes(part))));
    assert.ok(!api.requests.some((r) => r.userText.includes("a conversation in a thread on Discord")));

    const { routines, runs } = await app.api("GET", "/state");
    assert.deepEqual([routines.map((r: any) => r.name), runs.map((r: any) => [r.trigger, r.thread])], [["Ask Claude"], [["chat", first]]]);
  });

  test("an answer is new until you've seen it", async () => {
    const news = async () => (await app.api("GET", "/state")).inbox.filter((i: any) => !i.readAt).length;
    await until("the answer in the inbox", async () => (await news()) === 1);
    assert.deepEqual([(await listed(first)).unread, (await read(first)).unread], [true, true]);
    await app.api("POST", `/chats/${first}/read`);
    assert.deepEqual([(await listed(first)).unread, (await read(first)).unread, await news()], [false, false, 0]);
  });

  test("goes on in the same conversation, and keeps others apart", async () => {
    assert.equal(await say("Which one was it? [[say:Teal]]", first), first);
    const { turns } = await answer(first, "Teal");
    assert.deepEqual(turns.map((t: any) => t.answer), ["Noted, teal", "Teal"]);
    const later = api.requests.findLast((r) => r.userText.includes("Which one was it?"))!;
    assert.ok(later.userText.includes("My colour is teal"));

    const second = await say("Something else [[say:Other chat]]");
    assert.notEqual(second, first);
    await answer(second, "Other chat");
    assert.ok(!api.requests.findLast((r) => r.userText.includes("Something else"))!.userText.includes("My colour is teal"));
    assert.deepEqual((await app.api("GET", "/chats")).chats.map((c: any) => c.id), [second, first], "the last one first");
  });

  test("asks there before a command", async () => {
    const id = await say(`What time is it? [[tool:PowerShell {"command":"Get-Date"}]] [[say:That's the time]]`);
    const item = await until("the request", async () => (await last(id)).items[0]);
    assert.deepEqual([item.kind, item.answer, (await listed(id)).status], ["approval", "pending", "waiting"]);
    assert.ok(item.body.includes("Get-Date"));
    await app.api("POST", `/inbox/${item.id}/answer`, { allow: true });
    const { turns } = await answer(id, "That's the time");
    assert.deepEqual(turns[0].items, []);
  });

  test("what you write while Claude waits for an answer is the answer", async () => {
    const question = { questions: [{ question: "Which size?", options: [{ label: "Small" }, { label: "Large" }] }] };
    const id = await say(`Order one [[tool:mcp__nightshift__ask_user ${JSON.stringify(question)}]] [[say:Ordered]]`);
    await until("the question", async () => (await last(id)).items.some((i: any) => i.kind === "question" && i.answer === "pending"));
    await assert.rejects(say("x".repeat(6_000), id), /Your answer to the pending question is limited to 5,000 characters\./);
    await say("Medium if they have it", id);
    const { turns } = await answer(id, "Ordered");
    assert.equal(turns.length, 1);
    assert.match(turns[0].items[0].response, /Medium if they have it/);
    assert.ok(api.requests.some((r) => r.lastText.includes("Medium if they have it")));
  });

  test("Stop ends what it's doing and what you wrote after it", async () => {
    const id = await say("Now wait [[delay:60000]] [[say:never]]");
    await say("And then this [[say:never either]]", id);
    await until("it to be at work", () => api.requests.some((r) => r.userText.includes("Now wait")));
    const { turns: [running, queued] } = await read(id);
    const { routines } = await app.api("GET", "/state");
    assert.ok(routines.some((routine: any) => routine.id === queued.routineId && routine.name === "Ask Claude"));
    assert.equal(running.routineId, queued.routineId);
    assert.equal(queued.status, "queued");
    assert.equal(queued.carryOn, false);

    await app.api("POST", `/chats/${id}/stop`);
    const { turns } = await until("both to end", async () => {
      const chat = await read(id);
      return chat.turns.every((t: any) => t.endedAt) ? chat : null;
    });
    assert.deepEqual(turns.map((t: any) => t.status), ["stopped", "stopped"]);
    assert.ok(!api.requests.some((r) => r.userText.includes("And then this")));
  });

  test("refuses what isn't a chat, and starts nothing while everything is paused", async () => {
    const runs = async () => (await app.api("GET", "/state")).runs.length;
    const before = await runs();
    await assert.rejects(say("  "), /Write something first/);
    await assert.rejects(say("x".repeat(50_001)), /Save it as a file/);
    for (const id of ["app-nothing", "901", "../x"]) await assert.rejects(say("Hello", id), /doesn't exist any more/);
    await assert.rejects(read("901"), /doesn't exist any more/);
    await app.api("PUT", "/paused", { paused: true });
    await assert.rejects(say("Hello"), /Everything is paused/);
    await app.api("PUT", "/paused", { paused: false });
    assert.equal(await runs(), before);
  });
});
