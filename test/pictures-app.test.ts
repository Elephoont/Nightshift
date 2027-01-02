// Pictures in conversations in the real app: what the page can send and get, and whether the real Claude and Codex pass
// them on to their model, which is a pretend one. The rest is in pictures.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { skip as noClaude, startApp, type TestApp } from "./app.ts";
import { permissions, png, tempDir, until } from "./helpers.ts";
import { type MockApi, startMockApi } from "./mock-api.ts";
import { startMockOpenAi } from "./mock-openai.ts";
import { findCodex } from "../src/codex.ts";
import { MOST_BYTES } from "../src/pictures.ts";

const codex = findCodex();
const base64 = (data: Buffer) => data.toString("base64");

const upload = (app: TestApp, data: Buffer | string, headers: Record<string, string> = { cookie: app.cookie }, name = "a.png") =>
  fetch(`${app.url}/api/pictures?name=${encodeURIComponent(name)}`, { method: "POST", headers, body: typeof data === "string" ? data : new Uint8Array(data) });
async function add(app: TestApp, data: Buffer, name = "a.png"): Promise<string> {
  const answer = await upload(app, data, undefined, name);
  const json: any = await answer.json();
  assert.equal(answer.status, 200, JSON.stringify(json));
  return json.id;
}

describe("in the app", { skip: noClaude, timeout: 300_000 }, () => {
  let app: TestApp, model: MockApi;
  const root = tempDir();
  const data = path.join(root, "data");
  const files = () => (fs.existsSync(path.join(data, "pictures")) ? fs.readdirSync(path.join(data, "pictures")) : []);
  before(async () => {
    model = await startMockApi();
    app = await startApp(data, model.url);
  });
  after(async () => {
    app?.child.kill();
    await model?.close();
  });

  test("only the signed-in page can send and get them, and they're never anything but a picture", async () => {
    const id = await add(app, png(1), "<b>mine</b>.html");
    assert.equal((await upload(app, png(1), {})).status, 401);
    assert.equal((await upload(app, png(1), { cookie: app.cookie, origin: "http://evil.example" })).status, 403);
    const get = (where: string, headers: Record<string, string> = { cookie: app.cookie }) => fetch(`${app.url}/api/pictures/${where}`, { headers });
    assert.equal((await get(id, {})).status, 401);
    assert.equal((await get(id, { cookie: app.cookie, origin: "http://evil.example" })).status, 403);
    const shown = await get(id);
    assert.deepEqual([shown.status, shown.headers.get("content-type"), shown.headers.get("x-content-type-options")], [200, "image/png", "nosniff"]);
    assert.match(shown.headers.get("content-security-policy")!, /default-src 'none'/);
    assert.ok(Buffer.from(await shown.arrayBuffer()).equals(png(1)));
    for (const wrong of ["nothing", `${id}.png`, "..%2Fnightshift.db", "..%5Cnightshift.db"]) assert.equal((await get(wrong)).status, 404, wrong);

    for (const [what, problem] of [['<svg onload="alert(1)"/>'.padEnd(60), /isn't a PNG, JPEG or WebP/], ["", /isn't a PNG/], [png(1, { extra: MOST_BYTES }), /too big/]] as const) {
      const answer = await upload(app, what as Buffer);
      assert.equal(answer.status, 400);
      assert.match(((await answer.json()) as any).problems[0], problem);
    }
    assert.equal(files().length, 1);
    await app.api("DELETE", `/pictures/${id}`);
    assert.deepEqual(files(), []);
  });

  test("Claude gets them in the message, a conversation keeps them, and they survive a restart", async () => {
    const mine = () => model.requests.filter((r) => r.userText.includes("PICTURE-CHAT"));
    const turn = (chat: string, n: number) => until("the answer", async () => {
      const { turns } = await app.api("GET", `/chats/${chat}`);
      return turns[n]?.endedAt ? turns[n] : null;
    });
    const { id: chat } = await app.api("POST", "/chats", { id: null, text: "PICTURE-CHAT [[say:A square]]", pictures: [await add(app, png(1)), await add(app, png(2))] });
    const first = await turn(chat, 0);
    assert.deepEqual([first.status, first.answer, first.pictures.length], ["succeeded", "A square", 2], JSON.stringify(first));
    assert.deepEqual(mine().at(-1)!.sent, [png(1), png(2)].map(base64));

    app.child.kill();
    app = await startApp(data, model.url);
    // Only a picture, without words. What was sent before is still in Claude's own conversation.
    await app.api("POST", "/chats", { id: chat, text: "", pictures: [await add(app, png(3))] });
    const second = await turn(chat, 1);
    assert.deepEqual([second.status, second.said, second.pictures.length], ["succeeded", "[Picture]", 1], JSON.stringify(second));
    assert.deepEqual(mine().at(-1)!.sent, [png(1), png(2), png(3)].map(base64));
    const old = first.pictures[0].id;
    assert.equal((await fetch(`${app.url}/api/pictures/${old}`, { headers: { cookie: app.cookie } })).status, 200);

    // It looks at one again with the tool.
    await app.api("POST", "/chats", { id: chat, text: `[[tool:mcp__nightshift__view_pictures ${JSON.stringify({ pictures: [old] })}]] [[say:Seen]]` });
    assert.equal((await turn(chat, 2)).answer, "Seen");
    assert.deepEqual(mine().at(-1)!.pictures, [base64(png(1))]);
    await assert.rejects(app.api("POST", "/chats", { id: chat, text: "Again", pictures: [old] }), /was sent already/);
    await assert.rejects(app.api("POST", "/chats", { id: chat, text: " ", pictures: [] }), /Write something first/);
  });

  test("a routine attaches one for you, and you reply to a run with one, also once more", async () => {
    const folder = path.join(root, "work");
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, "chart.png"), png(5));
    const attach = `[[tool:mcp__nightshift__attach_picture ${JSON.stringify({ path: path.join(folder, "chart.png"), description: "A chart" })}]]`;
    const { id } = await app.api("POST", "/routines", { name: "Draws", instructions: `${attach} [[say:Here]]`, folder, notify: "always", permissions: permissions() });
    const run = await app.run(id);
    assert.deepEqual([run.status, run.blocked, run.pictures.map((p: any) => [p.name, p.fromUser])], ["succeeded", 0, [["A chart", false]]], JSON.stringify(run));
    const item = (await app.api("GET", "/state")).inbox.find((i: any) => i.runId === run.id && i.kind === "report");
    assert.deepEqual(item.pictures, run.pictures);

    const reply = (body: object) => app.api("POST", `/runs/${run.id}/reply`, body).then((r) => app.ended(r.id));
    const one = await reply({ text: "REPLY-ONE [[say:Fine]]", pictures: [await add(app, png(6))] });
    const two = await reply({ text: "REPLY-TWO [[say:Fine]]", again: one.id });
    for (const r of [one, two]) assert.deepEqual([r.status, r.pictures.length], ["succeeded", 1], JSON.stringify(r));
    assert.notEqual(one.pictures[0].id, two.pictures[0].id);
    for (const word of ["REPLY-ONE", "REPLY-TWO"]) assert.ok(model.requests.find((r) => r.userText.includes(word))!.sent.includes(base64(png(6))), word);

    // One that also read a note has more than fit in a message, and still goes again.
    const fresh = (from: number) => Promise.all([0, 1, 2].map((i) => add(app, png(from + i))));
    await app.api("POST", `/routines/${id}/reply`, { text: "", about: "your report", pictures: await fresh(20) });
    const full = await reply({ text: "REPLY-FULL [[say:Fine]]", pictures: await fresh(30) });
    assert.equal(full.pictures.length, 6);
    const again = await reply({ text: "REPLY-MORE [[say:Fine]]", again: full.id });
    assert.deepEqual([again.status, again.pictures.map((p: any) => p.fromUser)], ["succeeded", [true, true, true]], JSON.stringify(again));
    const before = files().length;
    await app.api("PUT", "/paused", { paused: true });
    await assert.rejects(app.api("POST", `/runs/${run.id}/reply`, { text: "No", again: full.id }), /paused/);
    await app.api("PUT", "/paused", { paused: false });
    await assert.rejects(app.api("POST", "/runs/nothing/reply", { text: "No", again: full.id }), /doesn't exist/);
    assert.equal(files().length, before, "a send that's refused leaves no copies");

    // A note for the next run.
    await app.api("POST", `/routines/${id}/reply`, { text: "", about: "your report", pictures: [await add(app, png(7))] });
    const next = await app.run(id);
    assert.deepEqual(next.pictures.map((p: any) => p.fromUser).sort(), [false, true]);
    assert.ok(model.requests.at(-1)!.sent.includes(base64(png(7))));
  });
});

test("Codex gets them in the message too, also one that comes later", { skip: !codex && "Codex isn't on this PC", timeout: 180_000 }, async (t) => {
  const openai = await startMockOpenAi();
  t.after(() => openai.close());
  const app = await startApp(path.join(tempDir(), "data"), undefined, { NIGHTSHIFT_TEST_CODEX: openai.url, NIGHTSHIFT_CODEX: codex! });
  t.after(() => void app.child.kill());
  await app.api("PUT", "/providers", { provider: "codex", codexModel: "gpt-mock" });
  await until("Codex to be ready", async () => (await app.api("GET", "/state")).codex.account.signedIn);
  const { id } = await app.api("POST", "/routines", { name: "Looks", notify: "always", provider: "codex", permissions: permissions(), instructions: "[[say:ok]]" });
  const run = await app.run(id);
  const reply = async (after: string, n: number) => app.ended((await app.api("POST", `/runs/${after}/reply`, { text: `LOOK-${n} [[say:ok]]`, pictures: [await add(app, png(n))] })).id);
  const one = await reply(run.id, 1);
  const two = await reply(one.id, 2);
  for (const r of [one, two]) assert.deepEqual([r.status, r.pictures.map((p: any) => p.note)], ["succeeded", [null]], JSON.stringify(r));
  assert.deepEqual(openai.requests.at(-1)!.sent, [1, 2].map((n) => `data:image/png;base64,${base64(png(n))}`));
});
