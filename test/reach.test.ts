// Requests that couldn't connect are tried again, and ones that may have arrived aren't.
import assert from "node:assert/strict";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { startApp } from "./app.ts";
import { tempDir, until } from "./helpers.ts";
import { inWords, neverArrived, reach } from "../src/reach.ts";

const listen = (server: http.Server, port = 0) => new Promise<number>((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
const close = (server: http.Server) => new Promise((r) => (server.closeAllConnections(), server.close(r)));

/** Counts the tries, and can do something before each one. */
function tries(t: TestContext, before: (n: number) => void | Promise<unknown> = () => {}) {
  const real = globalThis.fetch;
  let n = 0;
  t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    await before(++n);
    return real(...args);
  });
  return () => n;
}

test("without a connection it tries again, and the request arrives once", async (t) => {
  const got: string[] = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    got.push(body);
    res.end("ok");
  });
  const port = await listen(server);
  await close(server);
  const count = tries(t, (n) => (n === 2 ? listen(server, port) : undefined));
  try {
    const response = await reach(`http://127.0.0.1:${port}/`, { method: "POST", body: "hello" });
    assert.deepEqual([await response.text(), got, count()], ["ok", ["hello"], 2]);
  } finally {
    await close(server);
  }
});

test("it gives up after a few tries, and says what's behind it", async (t) => {
  const server = http.createServer();
  const port = await listen(server);
  await close(server);
  const count = tries(t);
  await assert.rejects(reach(`http://127.0.0.1:${port}/`), (e) => neverArrived(e) && inWords(e) === "fetch failed (ECONNREFUSED)");
  assert.equal(count(), 3);
});

test("the app keeps a connection open for longer than it promises, so a request can't cross with it closing", { timeout: 60_000 }, async () => {
  const app = await startApp(path.join(tempDir(), "data"));
  const { port, host } = new URL(app.url);
  const socket = net.connect(Number(port), "127.0.0.1");
  try {
    let said = "";
    let closed = false;
    socket.on("data", (d) => (said += d)).on("error", () => {}).on("close", () => (closed = true));
    const ask = () => socket.write(`GET / HTTP/1.1\r\nHost: ${host}\r\n\r\n`);
    const answers = () => said.split("HTTP/1.1 ").length - 1;
    ask();
    await until("the first answer", () => answers() === 1);
    assert.match(said, /keep-alive: timeout=5\b/i, "what it promises");
    await new Promise((r) => setTimeout(r, 8_000));
    assert.equal(closed, false);
    ask();
    await until("the second answer", () => answers() === 2, 10_000);
  } finally {
    socket.destroy();
    app.child.kill();
  }
});

test("a request that arrived is never sent again", async (t) => {
  let arrived = 0;
  const server = http.createServer((req) => (arrived++, req.socket.destroy()));
  const port = await listen(server);
  const count = tries(t);
  try {
    await assert.rejects(reach(`http://127.0.0.1:${port}/`, { method: "POST", body: "pay" }), (e) => !neverArrived(e) && /^fetch failed \(.+\)$/.test(inWords(e)));
    assert.deepEqual([arrived, count()], [1, 1]);
  } finally {
    await close(server);
  }
});
