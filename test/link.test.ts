// Claude apps that control Nightshift from outside: who gets in, what still needs your yes, and the program between them.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { after, before, describe, test } from "node:test";
import { crc32 } from "node:zlib";
import { APP_ROOT } from "../src/config.ts";
import { keyFor } from "../src/network.ts";
import { zip } from "../src/zip.ts";
import { startApp, type TestApp } from "./app.ts";
import { tempDir, until } from "./helpers.ts";

test("a zip holds the files as they are", () => {
  const files = { "a.txt": "hello", "b/ü.md": "wörld\n" };
  const packed = zip(files);
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    assert.equal(packed.readUInt32LE(at), 0x04034b50);
    const [crc, size, nameSize] = [packed.readUInt32LE(at + 14), packed.readUInt32LE(at + 18), packed.readUInt16LE(at + 26)];
    assert.equal(packed.subarray(at + 30, at + 30 + nameSize).toString(), name);
    const data = packed.subarray(at + 30 + nameSize, at + 30 + nameSize + size);
    assert.equal(data.toString(), text);
    assert.equal(crc, crc32(data));
    at += 30 + nameSize + size;
  }
  assert.equal(packed.readUInt32LE(at), 0x02014b50);
  const end = packed.length - 22;
  assert.equal(packed.readUInt32LE(end), 0x06054b50);
  assert.deepEqual([packed.readUInt16LE(end + 10), packed.readUInt32LE(end + 12), packed.readUInt32LE(end + 16)], [2, end - at, at]);
});

describe("a Claude app on this PC", () => {
  const data = tempDir();
  let app: TestApp;
  let key = "";
  before(async () => {
    app = await startApp(data);
    key = keyFor(fs.readFileSync(path.join(data, "ui-token"), "utf8").trim(), "claude");
  });
  after(() => void app?.child.kill());

  const post = (message: object, given = key, headers: Record<string, string> = {}) => fetch(`${app.url}/claude`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${given}`, ...headers }, body: JSON.stringify(message) });
  const call = async (name: string, args: object = {}): Promise<{ text: string; failed: boolean }> => {
    const response = await post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    const { result }: any = await response.json();
    return { text: result.content[0].text, failed: result.isError === true };
  };
  const state = () => app.api("GET", "/state");
  const asked = (what: RegExp) => until(`a request like ${what}`, async () => (await state()).inbox.find((i: any) => i.kind === "approval" && i.answer === "pending" && what.test(i.title)));

  test("gets in only with the key, and only once you've turned it on", async () => {
    const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    assert.equal((await post(list)).status, 403, "it's off at first");
    await app.api("PUT", "/claude-link", { on: true });
    assert.equal((await post(list, "0".repeat(32))).status, 401);
    assert.equal((await post(list, "")).status, 401);
    assert.equal((await post(list, key, { origin: "https://example.com" })).status, 403, "no web page may use it");
    const { result }: any = await (await post(list)).json();
    const names = result.tools.map((t: any) => t.name);
    assert.ok(names.includes("make_routine") && names.includes("undo_change"), names.join());
    assert.ok(!names.some((n: string) => /approve|answer|inbox/.test(n)), "it can't answer requests");
    assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);

    const folder = (await state()).claudeLink.folder;
    for (const file of ["nightshift.mcpb", "nightshift-skill.zip", "Set up Claude Code.cmd", path.join("skill", "nightshift", "SKILL.md")]) assert.ok(fs.existsSync(path.join(folder, file)), file);
    assert.ok(!fs.readFileSync(path.join(folder, "nightshift.mcpb")).includes(key), "the key isn't in the extension");
  });

  test("makes and changes routines at once, and you can undo that", async () => {
    const made = await call("make_routine", { name: "From outside", instructions: "Look around" });
    assert.equal(made.failed, false, made.text);
    assert.equal((await call("edit_routine", { routine: "From outside", changes: { model: "haiku" } })).failed, false);
    assert.match((await call("all_routines")).text, /From outside/);
    const [change] = (await app.api("GET", "/controls")).changes;
    assert.deepEqual([change.kind, change.byName, change.runId], ["changed", "Claude on this PC", ""]);
    await app.api("POST", `/controls/${change.id}/undo`);
    assert.match((await call("routine_details", { routine: "From outside" })).text, /"model": null/);
    const wrong = await call("no_such_tool");
    assert.deepEqual([wrong.failed, /no tool called/.test(wrong.text)], [true, true]);
  });

  test("still needs your yes to delete a routine", async () => {
    await call("make_routine", { name: "Doomed", instructions: "x" });
    const exists = async () => (await state()).routines.some((r: any) => r.name === "Doomed");

    const first = call("delete_routine", { routine: "Doomed" });
    const request = await asked(/delete the routine "Doomed"/);
    assert.match(request.body, /A Claude app that you connected/);
    const again = await call("delete_routine", { routine: "Doomed" });
    assert.match(again.text, /asked about that already/);
    await app.api("POST", `/inbox/${request.id}/answer`, { allow: false });
    assert.match((await first).text, /didn't approve/);
    assert.equal(await exists(), true);

    const second = call("delete_routine", { routine: "Doomed" });
    await app.api("POST", `/inbox/${(await asked(/"Doomed"/)).id}/answer`, { allow: true });
    assert.match((await second).text, /^Deleted "Doomed"/);
    assert.equal(await exists(), false);
  });

  test("goes through the bridge, which also says when Nightshift isn't there", async () => {
    const talk = async (port: string, messages: object[]) => {
      const child = spawn(process.execPath, [path.join(APP_ROOT, "src", "bridge.cjs")], { env: { ...process.env, NIGHTSHIFT_DATA: data, NIGHTSHIFT_PORT: port, NIGHTSHIFT_BRIDGE_WAIT: "100" }, stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
      const replies: any[] = [];
      createInterface({ input: child.stdout }).on("line", (line) => replies.push(JSON.parse(line)));
      const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
      child.stdin.end(messages.map((m) => `${JSON.stringify(m)}\n`).join(""));
      await closed;
      return (id: number) => replies.find((r) => r.id === id);
    };
    const messages = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "all_routines", arguments: {} } },
    ];
    const there = await talk(new URL(app.url).port, messages);
    assert.equal(there(1).result.serverInfo.name, "nightshift");
    assert.ok(there(2).result.tools.length > 5);
    assert.match(there(3).result.content[0].text, /From outside/);

    const gone = await talk("9", messages);
    assert.equal(gone(1).result.serverInfo.name, "nightshift");
    assert.match(gone(2).error.message, /isn't running/);
    assert.deepEqual([gone(3).result.isError, /isn't running/.test(gone(3).result.content[0].text)], [true, true]);
  });

  test("a yes that comes late still counts, and it's told why if Ask Claude loses control", async () => {
    const folder = tempDir();
    const hasty = await startApp(folder, undefined, { NIGHTSHIFT_TEST_PATIENCE: "300" });
    try {
      await hasty.api("PUT", "/claude-link", { on: true });
      const bearer = `Bearer ${keyFor(fs.readFileSync(path.join(folder, "ui-token"), "utf8").trim(), "claude")}`;
      const use = async (name: string, args: object = {}): Promise<{ text: string; failed: boolean }> => {
        const response = await fetch(`${hasty.url}/claude`, { method: "POST", headers: { "content-type": "application/json", authorization: bearer }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
        const { result }: any = await response.json();
        return { text: result.content[0].text, failed: result.isError === true };
      };
      await use("make_routine", { name: "Doomed", instructions: "x" });
      const left = await use("delete_routine", { routine: "Doomed" });
      assert.deepEqual([left.failed, /hasn't answered yet/.test(left.text)], [false, true], left.text);
      const now = () => hasty.api("GET", "/state");
      const request = (await now()).inbox.find((i: any) => i.kind === "approval" && i.answer === "pending");
      assert.ok((await now()).routines.some((r: any) => r.name === "Doomed"));
      await hasty.api("POST", `/inbox/${request.id}/answer`, { allow: true });
      await until("it to be deleted", async () => !(await now()).routines.some((r: any) => r.name === "Doomed"));
      assert.match((await use("past_changes")).text, /deleted "Doomed"/);

      const lost = await use("edit_routine", { routine: "Ask Claude", changes: { connections: ["runs"] } });
      assert.equal(lost.failed, false, lost.text);
      const refused = await use("all_routines");
      assert.deepEqual([refused.failed, /rules of the routine "Ask Claude"/.test(refused.text)], [true, true], refused.text);
    } finally {
      hasty.child.kill();
    }
  });

  test("is out again as soon as you turn it off", async () => {
    await app.api("PUT", "/claude-link", { on: false });
    assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 403);
  });
});
