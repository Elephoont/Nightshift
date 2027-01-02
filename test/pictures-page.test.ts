// Adding, sending and looking at pictures on the page itself, in a real browser, wide and as narrow as a phone.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { skip as noClaude, startApp } from "./app.ts";
import { exe, skip as noBrowser } from "./browser-site.ts";
import { png, tempDir, until } from "./helpers.ts";
import { startMockApi } from "./mock-api.ts";
import { killTree } from "../src/claude.ts";

/** A browser without a window, and what it takes to try things in its page. */
async function openPage(t: TestContext, url: string) {
  const child: ChildProcess = spawn(exe!, ["--headless=new", "--disable-gpu", "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${path.join(tempDir(), "profile")}`, "about:blank"], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  let bye = async () => {};
  // Also if it only got halfway. Without a limit, something that never ends here would hold up every other test file.
  t.after(async () => {
    await bye();
    killTree(child);
    child.stderr!.destroy();
  }, { timeout: 60_000 });
  let said = "";
  child.stderr!.on("data", (d) => (said += d));
  const [, host] = await until("the browser", () => /ws:\/\/([\d.]+:\d+)\//.exec(said), 60_000);
  const target = await until("its page", async () => ((await (await fetch(`http://${host}/json/list`)).json()) as any[]).find((x) => x.type === "page"), 60_000);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, failed) => ((socket.onopen = done), (socket.onerror = failed)));
  const waiting = new Map<number, (answer: any) => void>();
  socket.onmessage = ({ data }) => {
    const answer = JSON.parse(String(data));
    waiting.get(answer.id)?.(answer);
    waiting.delete(answer.id);
  };
  const GONE = { error: { message: "The browser is gone" } };
  socket.onclose = () => {
    for (const answer of waiting.values()) answer(GONE);
    waiting.clear();
  };
  let last = 0;
  const send = (method: string, params: object = {}): Promise<any> =>
    new Promise((done, failed) => {
      const answer = ({ result, error }: any) => (error ? failed(new Error(`${method}: ${error.message}`)) : done(result));
      if (socket.readyState !== WebSocket.OPEN) return answer(GONE);
      waiting.set(++last, answer);
      socket.send(JSON.stringify({ id: last, method, params }));
    });
  /** Asks it to close, which also ends its other programs. It may be gone before it answers, or not answer at all. */
  bye = async () => {
    let timer: NodeJS.Timeout;
    await Promise.race([send("Browser.close").catch(() => {}), new Promise((r) => (timer = setTimeout(r, 10_000)))]);
    clearTimeout(timer!);
    socket.close();
  };
  /** What an expression in the page gives. It may be a promise. */
  const look = async (expression: string): Promise<any> => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const size = (width: number, height: number) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  const key = async (name: string) => {
    for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: { Escape: 27, Enter: 13 }[name], ...(type === "keyDown" && name === "Enter" && { text: "\r" }) });
  };
  await size(1280, 900);
  await send("Page.navigate", { url });
  return { look, size, key, child, close: bye };
}

// A browser that closes may be gone before it answers. Waiting for that answer once held up all tests until they were stopped.
test("a browser that's gone doesn't keep the test waiting", { skip: noBrowser, timeout: 180_000 }, async (t) => {
  const page = await openPage(t, "about:blank");
  const asked = assert.rejects(page.look("new Promise(() => {})"), /The browser is gone/);
  killTree(page.child);
  await asked;
  await assert.rejects(page.look("1"), /The browser is gone/);
  await page.close();
});

test("pictures can be picked, pasted and dropped, sent without words, and looked at, also on a narrow page", { skip: noClaude || noBrowser, timeout: 180_000 }, async (t) => {
  const model = await startMockApi();
  t.after(() => model.close());
  const app = await startApp(path.join(tempDir(), "data"), model.url);
  t.after(() => void app.child.kill());
  const page = await openPage(t, `${app.url}/?token=${app.cookie.split("=")[1]}&page=/chat`);
  const has = (what: string, expression: string) => until(what, () => page.look(expression).catch(() => null), 30_000);
  await has("the page", "!!document.querySelector('textarea')");

  /** Gives the page files as if they came from you. */
  const give = (how: "pick" | "paste" | "drop", ...files: [string, string, Buffer][]) => page.look(`(() => {
    const all = new DataTransfer();
    for (const [name, type, data] of ${JSON.stringify(files.map(([name, type, data]) => [name, type, data.toString("base64")]))}) all.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], name, { type }));
    const box = document.querySelector("textarea"), input = document.querySelector("input[type=file]");
    if ("${how}" === "pick") { input.files = all.files; input.dispatchEvent(new Event("change", { bubbles: true })); }
    else if ("${how}" === "paste") box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: all, bubbles: true, cancelable: true }));
    else box.dispatchEvent(new DragEvent("drop", { dataTransfer: all, bubbles: true, cancelable: true }));
  })()`);
  const previews = (n: number) => has(`${n} previews`, `document.querySelectorAll(".previews img").length === ${n} && [...document.querySelectorAll(".previews img")].every((i) => i.naturalWidth)`);
  const button = (words: string) => `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(words)})`;

  assert.equal(await page.look(`${button("Send")}.disabled`), true);
  await give("pick", ["one.png", "image/png", png(40, { width: 900, height: 500 })]);
  await previews(1);
  await give("paste", ["two.png", "image/png", png(120, { width: 300, height: 700 })]);
  await previews(2);
  await give("drop", ["big.png", "image/png", png(200, { width: 4_000, height: 1_000 })], ["bad.svg", "image/svg+xml", Buffer.from("<svg/>")]);
  await previews(3);
  await has("the reason", `document.body.textContent.includes("bad.svg isn't a PNG, JPEG or WebP picture")`);
  // One is taken out, and the others are still there when the page is loaded again.
  await page.look(`document.querySelector('.previews button[aria-label="Remove two.png"]').click()`);
  await previews(2);
  await page.look("location.reload()");
  await previews(2);
  assert.equal(await page.look(`${button("Send")}.disabled`), false, "without words");
  await page.look(`${button("Send")}.click()`);

  await has("the conversation", `document.querySelectorAll(".sent .picture img").length === 2 && !document.querySelector(".previews")`);
  await has("the answer", `document.body.textContent.includes("mock reply")`);
  // What stands in for words is the chat's title, and isn't shown as something you said.
  assert.equal(await page.look(`document.querySelectorAll(".said").length`), 0);
  const sent = model.requests.at(-1)!.sent;
  assert.deepEqual(sent.map((data) => Buffer.from(data, "base64").toString("latin1", 0, 4)), ["\x89PNG", "RIFF"], "a large one is made smaller");
  assert.equal(await page.look(`Math.max(...[...document.querySelectorAll(".sent .picture img")].map((i) => i.naturalWidth))`), 2_576);

  for (const width of [1_280, 390]) {
    await page.size(width, 800);
    const wide = () => page.look("document.documentElement.scrollWidth - innerWidth");
    await has("it to be drawn", `[...document.querySelectorAll(".sent .picture img")].every((i) => i.naturalWidth)`);
    assert.ok((await wide()) <= 0, `nothing sticks out at ${width}`);
    assert.deepEqual(await page.look(`[...document.querySelectorAll(".sent .picture img")].map((i) => i.alt)`), ["one.png", "big.png"]);
    // With the keyboard: Enter opens it, Esc closes it, and the focus is back where it was.
    await page.look(`document.querySelectorAll(".sent .picture")[1].focus()`);
    await page.key("Enter");
    await has("the larger one", `document.querySelector("dialog.viewer[open] img")?.naturalWidth === 2576`);
    assert.ok((await wide()) <= 0);
    const box = await page.look(`(({ left, right, top, bottom }) => ({ left, right, top, bottom }))(document.querySelector("dialog.viewer").getBoundingClientRect())`);
    assert.ok(box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= 800, JSON.stringify(box));
    const save = await page.look(`(({ href, download }) => ({ href, download }))(document.querySelector("dialog.viewer a[download]"))`);
    assert.match(save.href, /\/api\/pictures\/[0-9a-f]{24}$/);
    assert.equal(save.download, "big.webp");
    await page.key("Escape");
    await has("it to close", `!document.querySelector("dialog.viewer")`);
    assert.equal(await page.look(`document.activeElement === document.querySelectorAll(".sent .picture")[1]`), true);
    await give("pick", ["next.png", "image/png", png(90)]);
    await previews(1);
    await page.look(`document.querySelector(".previews button").click()`);
    await has("no preview", `!document.querySelector(".previews")`);
  }

  // The run's own page has them too.
  const { chats } = await app.api("GET", "/chats");
  const { turns } = await app.api("GET", `/chats/${chats[0].id}`);
  await page.look(`location.hash = "#/runs/${turns[0].id}"`);
  await has("the run's page", `document.querySelectorAll(".picture img").length === 2`);
  assert.ok((await page.look("document.documentElement.scrollWidth - innerWidth")) <= 0);
});
