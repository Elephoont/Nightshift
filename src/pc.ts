// Starts routines when something happens on this PC: you leave, you come back, or a program closes or crashes.
import { type ChildProcess, spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import { APP_ROOT } from "./config.ts";
import type { PcTrigger } from "./types.ts";

const SCRIPT = ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(APP_ROOT, "src", "events.ps1")];
const RESTART = 60_000;

export interface Snapshot {
  /** Seconds since you last touched the keyboard or mouse. */
  idle: number;
  locked: boolean;
  running: string[];
  crashes: { program: string; hang: boolean; version: string; module: string | null; at: string }[];
}

const same = (a: string, b: string) => a.toLowerCase().replace(/\.exe$/, "") === b.toLowerCase().replace(/\.exe$/, "");

/** Compares each look at the PC with the one before. */
export class PcChanges {
  #last: Snapshot | null = null;
  /** Routines that already started since you left. */
  readonly #away = new Set<string>();

  step(now: Snapshot, wanted: Map<string, PcTrigger>): { id: string; what: string }[] {
    const last = this.#last;
    this.#last = now;
    const found: { id: string; what: string }[] = [];
    for (const [id, t] of wanted) {
      const say = (what: string) => found.push({ id, what });
      if (t.event === "idle") {
        if (now.idle < t.idleMinutes * 60) this.#away.delete(id);
        else if (!this.#away.has(id)) this.#away.add(id), say(`Nobody has used this PC for ${t.idleMinutes} minute${t.idleMinutes === 1 ? "" : "s"}.`);
      } else if (t.event === "unlock") {
        if (last?.locked && !now.locked) say("The user unlocked this PC.");
      } else if (t.event === "close") {
        if (last?.running.some((p) => same(p, t.program!)) && !now.running.some((p) => same(p, t.program!))) say(`${t.program} was closed.`);
      } else {
        const crashes = now.crashes.filter((c) => !t.program || same(c.program, t.program));
        if (crashes.length) say(crashes.map((c) => `${c.program}${c.version ? ` ${c.version}` : ""} ${c.hang ? "stopped responding and was closed" : `crashed${c.module ? ` in ${c.module}` : ""}`} at ${c.at}.`).join("\n"));
      }
    }
    for (const id of this.#away) if (!wanted.has(id)) this.#away.delete(id);
    return found;
  }
}

export class PcEvents {
  readonly #fire: (id: string, what: string, t: PcTrigger) => void;
  readonly #command: string[];
  #wanted = new Map<string, PcTrigger>();
  #changes = new PcChanges();
  #child: ChildProcess | null = null;
  #programs = "";
  #retryAt = 0;
  /** Why it can't watch right now, if it can't. */
  problem: string | null = null;

  constructor(fire: (id: string, what: string, t: PcTrigger) => void, command = SCRIPT) {
    this.#fire = fire;
    this.#command = command;
  }

  /** Watches for exactly these from now on. */
  sync(wanted: Map<string, PcTrigger>): void {
    this.#wanted = wanted;
    if (!wanted.size) return this.close();
    if (!this.#child && Date.now() >= this.#retryAt) this.#start();
    const programs = JSON.stringify({ programs: [...new Set([...wanted.values()].flatMap((t) => (t.event === "close" ? [t.program!] : [])))] });
    if (this.#child && programs !== this.#programs) this.#child.stdin!.write(`${(this.#programs = programs)}\n`);
  }

  #start(): void {
    const [exe, ...args] = this.#command;
    const child = (this.#child = spawn(exe, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }));
    this.#changes = new PcChanges();
    this.#programs = "";
    let problem = "";
    child.stderr!.on("data", (d) => (problem = (problem + d).slice(-2_000)));
    child.stdin!.on("error", () => {});
    child.once("error", (e) => (problem = e.message));
    child.once("close", () => {
      if (this.#child !== child) return;
      this.#child = null;
      this.#retryAt = Date.now() + RESTART;
      this.problem = problem.trim().split("\n")[0] || "The program that watches this PC stopped.";
    });
    readline.createInterface({ input: child.stdout! }).on("line", (line) => {
      if (this.#child !== child) return;
      let now: Snapshot;
      try {
        now = JSON.parse(line);
      } catch {
        return;
      }
      this.problem = null;
      for (const { id, what } of this.#changes.step(now, this.#wanted)) this.#fire(id, what, this.#wanted.get(id)!);
    });
  }

  close(): void {
    const child = this.#child;
    this.#child = null;
    child?.stdin?.end();
  }
}
