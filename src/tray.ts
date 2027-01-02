// Keeps the icon next to the clock up to date, and does what you click there.
import { type ChildProcess, spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import { inApp } from "./chat.ts";
import { APP_ROOT } from "./config.ts";
import { NAMES } from "./providers.ts";
import type { Runner } from "./runner.ts";
import type { Db } from "./store/db.ts";
import type { InboxItem, NotifyMe } from "./types.ts";

const SCRIPT = ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(APP_ROOT, "src", "tray.ps1")];

/** After this long you've probably stopped watching the Chat page for an answer. */
const A_WHILE = 60_000;

export const notifyMe =(db: Db): NotifyMe => (db.setting("notifyMe") as NotifyMe | null) ?? "needed";

/** Whether an item is worth a notification. */
export function worthTelling(item: InboxItem, needsUser: boolean, when: NotifyMe): boolean {
  if (when === "off") return false;
  // An idea can wait until you look.
  return when === "all" || !["report", "idea"].includes(item.kind) || needsUser;
}

export interface TrayDeps {
  db: Db;
  runner: Runner;
  open(page: string): void;
  quit(): void;
  command?: string[];
}

export class Tray {
  readonly #d: TrayDeps;
  readonly #update = () => this.#soon();
  #child: ChildProcess | null = null;
  #timer: NodeJS.Timeout | undefined;
  #seen: number;
  #last = "";

  constructor(deps: TrayDeps) {
    this.#d = deps;
    this.#seen = Math.max(0, ...deps.db.inbox().map((i) => i.id));
  }

  get running(): boolean {
    return this.#child !== null;
  }

  start(): void {
    const [exe, ...args] = this.#d.command ?? SCRIPT;
    const child = (this.#child = spawn(exe, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }));
    let problem = "";
    child.stderr!.on("data", (d) => (problem += d));
    child.stdin!.on("error", () => {});
    child.once("error", (e) => (problem = e.message));
    child.once("close", () => {
      if (!this.#child) return;
      this.#child = null;
      console.error(`The icon next to the clock stopped working. Nightshift goes on without it. ${problem.trim()}`);
    });
    readline.createInterface({ input: child.stdout! }).on("line", (line) => this.#clicked(line.trim()));
    this.#d.runner.on("change", this.#update);
    this.#soon();
  }

  close(): void {
    clearTimeout(this.#timer);
    this.#d.runner.off("change", this.#update);
    const child = this.#child;
    this.#child = null;
    child?.stdin?.end();
  }

  #clicked(line: string): void {
    const { runner, open, quit } = this.#d;
    if (line.startsWith("open ")) open(line.slice(5));
    else if (line === "quit") quit();
    else if (line === "pause" || line === "resume") runner.setPaused(line === "pause");
  }

  /** Changes come in bursts, so wait a moment and send one update. */
  #soon(): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#send(), 300);
  }

  #send(): void {
    const { db, runner } = this.#d;
    const inbox = db.inbox();
    const fresh = inbox.filter((i) => i.id > this.#seen);
    this.#seen = Math.max(this.#seen, ...fresh.map((i) => i.id));
    const when = notifyMe(db);
    const runOf = (i: InboxItem) => (i.runId ? db.run(i.runId) : null);
    /** You read an answer in a conversation there. In the app, you may have gone on with something else if it took a while. */
    const inChat = (i: InboxItem) => {
      const run = i.kind === "report" ? runOf(i) : null;
      return !!run?.thread && !(inApp(run.thread) && i.at - run.createdAt >= A_WHILE);
    };
    const tell = fresh.filter((i) => !i.readAt && !inChat(i) && worthTelling(i, !!runOf(i)?.needsUser || ["reply", "discord", "chat"].includes(runOf(i)?.trigger ?? ""), when));
    const page = (i: InboxItem) => {
      const thread = runOf(i)?.thread;
      return inApp(thread) ? `/chat/${thread}` : "/inbox";
    };
    /** What it says below the title, with who did the run if that's known. */
    const about = (i: InboxItem) => {
      const provider = runOf(i)?.provider;
      const text = i.kind === "report" ? i.routineName : i.body.replace(/[#*`>\s]+/g, " ").trim() || i.routineName;
      return [provider && NAMES[provider], text].filter(Boolean).join(": ").slice(0, 200) || "Nightshift";
    };
    const notify =
      tell.length === 1
        ? { title: tell[0].title.slice(0, 63), text: about(tell[0]), page: page(tell[0]) }
        : tell.length ? { title: `${tell.length} new things in your inbox`, text: tell.map((i) => i.title).join("\n").slice(0, 200), page: "/inbox" } : undefined;
    const line = JSON.stringify({ waiting: inbox.filter((i) => !i.readAt).length, paused: runner.paused, notify });
    if (line === this.#last) return;
    this.#last = notify ? "" : line;
    this.#child?.stdin?.write(`${line}\n`);
  }
}
