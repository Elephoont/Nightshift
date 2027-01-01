// Keeps an eye on other PCs. A small script there (server-watch) reports every few minutes how its
// programs are doing. You hear about it when something stops working, and when the PC itself goes quiet.
import { createHmac } from "node:crypto";
import { type Answer, fits, keyFor } from "./network.ts";
import type { Db } from "./store/db.ts";
import { Reader } from "./store/validate.ts";

const MINUTE = 60_000;
/** A restart or a short hiccup isn't worth a message, so it has to be wrong this many times in a row. */
const TIMES = 2;
/** This many reports in a row can go missing. */
const MISSING = 3;
const QUIET_AT_LEAST = 15 * MINUTE;
/** If this much time passes between two looks, this PC was asleep and couldn't have heard anything. */
const ASLEEP = 2 * MINUTE;
const MOST = 20;

export interface Check {
  name: string;
  ok: boolean;
  text: string;
  /** Since when it's been this way. */
  since: number;
  bad: number;
  told: boolean;
}

export interface Server {
  name: string;
  /** By our clock, and by theirs. */
  heardAt: number;
  sentAt: number;
  everyMinutes: number;
  lost: boolean;
  checks: Check[];
}

export class Servers {
  readonly #db: Db;
  readonly #key: string;
  readonly #changed: () => void;
  #awakeSince = Date.now();
  #looked = Date.now();
  /** Why the last question to a server failed, for the ones Nightshift asks itself. */
  readonly trouble = new Map<string, string>();

  constructor(db: Db, uiToken: string, changed: () => void) {
    this.#db = db;
    this.#key = keyFor(uiToken, "report");
    this.#changed = changed;
  }

  get key(): string {
    return this.#key;
  }

  all(): Server[] {
    return JSON.parse(this.#db.setting("servers") ?? "[]");
  }

  #save(servers: Server[]): void {
    this.#db.setSetting("servers", JSON.stringify(servers));
    this.#changed();
  }

  setTrouble(name: string, problem: string | null): void {
    if ((this.trouble.get(name) ?? null) === problem) return;
    if (problem) this.trouble.set(name, problem);
    else this.trouble.delete(name);
    this.#changed();
  }

  forget(name: string): void {
    this.trouble.delete(name);
    this.#save(this.all().filter((s) => s.name !== name));
  }

  /** Takes a report, if it's signed with our key and newer than the last one. */
  receive(body: string, signature: string, now = Date.now()): Answer {
    if (!fits(signature.toLowerCase(), createHmac("sha256", this.#key).update(body).digest("hex"))) return { status: 403, text: "Wrong key." };
    return this.take(body, now);
  }

  #parse(body: string): unknown {
    try {
      return JSON.parse(body);
    } catch {
      return null;
    }
  }

  /** What the server in a report calls itself. */
  nameIn(body: string): string {
    const name = (this.#parse(body) as { name?: unknown } | null)?.name;
    if (typeof name !== "string" || !name.trim()) throw new Error("It answered with something else than a report.");
    return name.trim().slice(0, 100);
  }

  /** Takes a report from someone we know. */
  take(body: string, now = Date.now()): Answer {
    const parsed = this.#parse(body);
    if (!parsed || typeof parsed !== "object") return { status: 400, text: "That isn't a report." };
    const r = new Reader(parsed as Record<string, unknown>).known("name", "at", "everyMinutes", "checks");
    const name = r.text("name").slice(0, 100);
    const sentAt = r.number("at", 0, 0, Number.MAX_SAFE_INTEGER);
    const everyMinutes = r.number("everyMinutes", 5, 1, 1440);
    const checks = r.children("checks").slice(0, MOST).map((c) => ({ name: c.known("name", "ok", "text").text("name").slice(0, 100), ok: c.bool("ok", false), text: c.text("text", "").slice(0, 500) }));
    if (r.problems.length) return { status: 400, text: r.problems.join(" ") };

    const servers = this.all();
    const before = servers.find((s) => s.name === name);
    if (before && sentAt <= before.sentAt) return { status: 409, text: "That report is older than the last one." };
    if (!before && servers.length >= MOST) return { status: 409, text: "Too many PCs." };
    if (before?.lost) this.#tell("server", `${name} is back`, `It's reporting again, after being quiet since ${this.#when(before.heardAt)}.`);
    const server: Server = {
      name, sentAt, everyMinutes, heardAt: now, lost: false,
      checks: checks.map((c) => {
        const old = before?.checks.find((o) => o.name === c.name);
        const check: Check = { ...c, since: old?.ok === c.ok ? old.since : now, bad: c.ok ? 0 : (old?.bad ?? 0) + 1, told: old?.told ?? false };
        if (!c.ok && !check.told && check.bad >= TIMES) {
          check.told = true;
          this.#tell("problem", `${c.name} has a problem`, `${c.text}\n\nOn ${name}, since ${this.#when(check.since)}.`);
        } else if (c.ok && check.told) {
          check.told = false;
          this.#tell("server", `${c.name} works again`, `${c.text}\n\nOn ${name}. It had a problem since ${this.#when(old!.since)}.`);
        }
        return check;
      }),
    };
    this.#save([...servers.filter((s) => s.name !== name), server].sort((a, b) => a.name.localeCompare(b.name)));
    return { status: 200, text: "Thanks." };
  }

  /** Called on every tick of the scheduler. */
  look(now = Date.now()): void {
    if (now - this.#looked > ASLEEP) this.#awakeSince = now;
    this.#looked = now;
    const servers = this.all();
    let changed = false;
    for (const s of servers) {
      const quiet = now - Math.max(s.heardAt, this.#awakeSince);
      if (s.lost || quiet < Math.max(QUIET_AT_LEAST, MISSING * s.everyMinutes * MINUTE)) continue;
      s.lost = changed = true;
      this.#tell("problem", `Nothing heard from ${s.name}`, `Its last report came ${this.#when(s.heardAt)}. ${this.trouble.get(s.name) ?? "It may be off, asleep or offline, or the script there has stopped."} Until it reports again, nobody is checking ${s.checks.map((c) => c.name).join(", ") || "it"}.`);
    }
    if (changed) this.#save(servers);
  }

  #when(at: number): string {
    return new Date(at).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  }

  #tell(kind: "problem" | "server", title: string, body: string): void {
    this.#db.addInbox(null, kind, title, body);
  }
}
