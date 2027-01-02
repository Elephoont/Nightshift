// Nightshift's own page in a real browser without a window, for tests of what you see and press there.
import { type ChildProcess, spawn } from "node:child_process";
import path from "node:path";
import type { TestContext } from "node:test";
import { killTree } from "../src/claude.ts";
import { exe } from "./browser-site.ts";
import { tempDir, until } from "./helpers.ts";

/** A browser without a window, and what it takes to try things in its page. */
export async function openPage(t: TestContext, url: string) {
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
  /** A real click in the middle of something, which opens lists too. */
  const click = async (selector: string) => {
    const [x, y] = await look(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.scrollIntoViewIfNeeded(); const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, ...(type !== "mouseMoved" && { button: "left", clickCount: 1 }) });
  };
  /** A PNG of what's in view. */
  const picture = async (): Promise<Buffer> => Buffer.from((await send("Page.captureScreenshot")).data, "base64");
  await size(1280, 900);
  await send("Page.navigate", { url });
  return { look, size, key, click, picture, child, close: bye };
}
