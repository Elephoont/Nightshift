// Starts routines when something happens on this PC: you leave, you come back, or a program closes or crashes.
// It also knows whether you're at the PC, for what only has to reach you elsewhere while you're away (see discord.ts).
import { type ChildProcess, spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import { APP_ROOT } from "./config.ts";
import type { PcTrigger } from "./types.ts";

const SCRIPT = ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(APP_ROOT, "src", "events.ps1")];
const RESTART = 60_000;
/** It looks every few seconds. A look that's older than this says nothing about now. */
const STALE = 60_000;
/** How long the first look may take, because starting PowerShell does. */
const FIRST_LOOK = 30_000;

export interface Snapshot {
  /** Seconds since you last touched the keyboard or mouse. */
  idle: number;
  locked: boolean;
  running: string[];
  crashes: { program: string; hang: boolean; version: string; module: string | null; at: string }[];
}

/** The last look at whether you're there. "soon" if the first one is on its way, and null if it can't tell. */
export type Seen = Pick<Snapshot, "idle" | "locked"> | "soon" | null;
export type Presence = "here" | "away" | "soon" | "unknown";

/** A locked PC counts as away at once, and one that isn't after this many minutes without keyboard or mouse. */
export function presenceOf(seen: Seen, minutes: number): Presence {
  if (seen === "soon") return "soon";
  if (!seen) return "unknown";
  return seen.locked || seen.idle >= minutes * 60 ? "away" : "here";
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
  #look: { at: number; idle: number; locked: boolean } | null = null;
  /** Until then, the first look may still be on its way. */
  #soonUntil = Date.now() + FIRST_LOOK;
  /** Why it can't watch right now, if it can't. */
  problem: string | null = null;
  /** Called after every look, and when it stops. */
  onLook: () => void = () => {};

  constructor(fire: (id: string, what: string, t: PcTrigger) => void, command = SCRIPT) {
    this.#fire = fire;
    this.#command = command;
  }

  /** Whether you were there at the last look. */
  get seen(): Seen {
    const now = Date.now();
    if (this.#look && now - this.#look.at < STALE) return { idle: this.#look.idle, locked: this.#look.locked };
    return now < this.#soonUntil ? "soon" : null;
  }

  /** Watches for exactly these from now on. "presence" keeps it looking without any, to know whether you're there. */
  sync(wanted: Map<string, PcTrigger>, presence = false): void {
    this.#wanted = wanted;
    if (!wanted.size && !presence) return this.close();
    if (!this.#child && Date.now() >= this.#retryAt) this.#start();
    const programs = JSON.stringify({ programs: [...new Set([...wanted.values()].flatMap((t) => (t.event === "close" ? [t.program!] : [])))] });
    if (this.#child && programs !== this.#programs) this.#child.stdin!.write(`${(this.#programs = programs)}\n`);
  }

  #start(): void {
    const [exe, ...args] = this.#command;
    const child = (this.#child = spawn(exe, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }));
    this.#changes = new PcChanges();
    this.#programs = "";
    this.#soonUntil = Date.now() + FIRST_LOOK;
    let problem = "";
    child.stderr!.on("data", (d) => (problem = (problem + d).slice(-2_000)));
    child.stdin!.on("error", () => {});
    child.once("error", (e) => (problem = e.message));
    child.once("close", () => {
      if (this.#child !== child) return;
      this.#child = null;
      this.#retryAt = Date.now() + RESTART;
      this.problem = problem.trim().split("\n")[0] || "The program that watches this PC stopped.";
      this.#look = null;
      this.#soonUntil = 0;
      this.onLook();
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
      this.#look = { at: Date.now(), idle: now.idle, locked: now.locked };
      for (const { id, what } of this.#changes.step(now, this.#wanted)) this.#fire(id, what, this.#wanted.get(id)!);
      this.onLook();
    });
  }

  close(): void {
    const child = this.#child;
    this.#child = this.#look = null;
    child?.stdin?.end();
  }
}
