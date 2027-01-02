// What the tests of the browser share: websites that are all on this PC, and a browser with rules. "shop.test" and such
// stand for public websites.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, type TestContext } from "node:test";
import { promisify } from "node:util";
import { Browser, type BrowserDeps, browserTools, findBrowser } from "../src/browser.ts";
import { decideBrowse, type PolicyContext } from "../src/policy.ts";
import type { MatchRule, Permissions } from "../src/types.ts";
import { allowing, permissions, tempDir } from "./helpers.ts";

export const exe = findBrowser();
export const skip = !exe && "neither Chrome nor Edge is on this PC";
/** One of Nightshift's own ports. */
export const CLOSED = 4848;

export const context = (change: Partial<Permissions>, closed: number[] = [CLOSED]): PolicyContext => ({ permissions: permissions(change), folder: path.resolve("nowhere"), forbidden: [], locked: [], browser: { closed: () => closed } });
export const rule = (match: string, answer: MatchRule["answer"]): MatchRule => ({ match, answer });

const execute = promisify(execFile);

/**
 * How many browser programs have this text in their command line. It doesn't block, because asking Windows takes seconds on
 * a busy PC, and a browser that another test in the same file is closing meanwhile would stand still for as long.
 */
export const running = async (words: string): Promise<number> => Number((await execute("powershell.exe",["-NoProfile", "-NonInteractive", "-Command", `@(Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'chrome|edge' -and $_.CommandLine -like '*${words}*' }).Count`], { encoding: "utf8", windowsHide: true })).stdout.trim());

export const PAGE = `<!doctype html><title>The shop</title><link rel=icon href="data:,">
<h1>Welcome</h1><p id=hello>Nobody yet</p>
<label>Your name <input id=name></label><label>Password <input type=password value="page-secret"></label>
<label>Size <select id=size><option value=s>Small</option><option value=l>Large</option></select></label>
<label>When <input type=date id=when></label>
<button onclick="hello.textContent='Hello '+document.getElementById('name').value+', '+size.value+', '+document.getElementById('when').value">Greet</button>
<button onclick="if(confirm('Really delete?'))hello.textContent='Deleted'">Delete</button>
<div style="cursor:pointer" onclick="console.error('it broke');fetch('/missing')">Break it</div>
<a href="/second">Second page</a><a href="mailto:me@example.com">Mail</a><input type=file aria-label="Upload">
<p style="display:none">HIDDEN-WORDS</p><iframe src="/framed"></iframe><x-box></x-box>
<script>customElements.define('x-box',class extends HTMLElement{connectedCallback(){this.attachShadow({mode:'open'}).innerHTML='<button>In the shadow</button>'}})</script>`;

/** The websites. Every name gets the same pages. */
export class Site {
  /** What was asked for, as host and path. */
  readonly hits: string[] = [];
  readonly sockets: string[] = [];
  port = 0;
  readonly pages = new Map<string, string>([["/", PAGE], ["/second", "<title>Second</title><h1>Two</h1><a href='/'>Back</a>"], ["/framed", "<p>Words in a frame</p><button onclick=\"this.textContent='Frame clicked'\">In the frame</button>"]]);
  readonly #server = http.createServer((req, res) => {
    const url = new URL(req.url!, `http://${req.headers.host}`);
    this.hits.push(`${url.hostname}${url.pathname}`);
    if (url.pathname === "/to") return void res.writeHead(302, { location: url.searchParams.get("at")! }).end();
    if (url.pathname === "/file") return void res.writeHead(200, { "content-type": "application/zip", "content-disposition": "attachment; filename=a.zip" }).end("zip");
    if (url.pathname === "/cookie") return void res.writeHead(200, { "content-type": "text/html", "set-cookie": `who=${url.searchParams.get("who")}` }).end(`Cookie: ${req.headers.cookie ?? "none"}`);
    if (url.pathname === "/slow") return; // never answers
    const page = this.pages.get(url.pathname);
    res.writeHead(page === undefined ? 404 : 200, { "content-type": url.pathname.endsWith(".js") ? "text/javascript" : "text/html", "access-control-allow-origin": "*" }).end(page ?? "Not here");
  });

  constructor() {
    this.#server.on("upgrade", (req, socket) => {
      this.sockets.push(String(req.headers.host));
      socket.on("error", () => {});
      socket.end(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64")}\r\n\r\n`);
    });
  }

  async open(): Promise<void> {
    await new Promise<void>((r) => this.#server.listen(0, "127.0.0.1", r));
    this.port = (this.#server.address() as AddressInfo).port;
  }

  close(): void {
    this.#server.closeAllConnections();
    this.#server.close();
  }

  at = (where: string, host = "shop.test"): string => `http://${host}:${this.port}${where}`;
  visits = (host: string): string[] => this.hits.filter((h) => h.startsWith(host));
}

/** For a group of tests: the websites, and a way to start a browser with rules. */
export function setUp() {
  const site = new Site();
  const root = tempDir();
  const profiles = path.join(root, "profiles");
  before(() => site.open());
  after(() => site.close());

  /** The port after the websites' own counts as Nightshift's. */
  function start(t: TestContext, change: Partial<Permissions> = { sites: allowing("shop.test") }, more: Partial<BrowserDeps> = {}) {
    const notes: string[] = [];
    const asked: string[] = [];
    const ctx = context(change, [CLOSED, site.port + 1]);
    const pictures = path.join(root, `pictures-${Math.random()}`);
    const browser = new Browser({ profiles, pictures, decide: (a) => decideBrowse(a, ctx), ask: async (url) => (asked.push(url), false), note: (text) => notes.push(text), sees: true, resolve: async () => ["127.0.0.1"], ...more });
    t.after(() => browser.close());
    const tools = new Map(browserTools(browser).map((x) => [x.name.replace("browser_", ""), x]));
    const show = async (name: string, args: object = {}) => {
      const output = await tools.get(name)!.run(args);
      return typeof output === "string" ? { text: output } : output;
    };
    const use = async (name: string, args: object = {}) => (await show(name, args)).text;
    /** The ref of the first thing with these words. */
    const ref = async (words: string) => {
      const look = await use("snapshot");
      const line = look.split("\n").find((l) => l.startsWith("[e") && l.includes(words));
      assert.ok(line, `${words} isn't in:\n${look}`);
      return /\[(e\d+)\]/.exec(line)![1];
    };
    const click = async (words: string, args: object = {}) => use("click", { ref: await ref(words), ...args });
    return { browser, use, show, ref, click, notes, asked, pictures };
  }
  return { site, root, profiles, start };
}
