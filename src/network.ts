// What other programs may ask of Nightshift: starting a routine through its own address and, from other
// PCs, telling how things are there. On this PC that goes through the usual port. Other devices only get
// in if you turn that on, through a port of its own that can do nothing else.
import { createHmac, timingSafeEqual } from "node:crypto";
import http from "node:http";
import type { Runner } from "./runner.ts";
import type { Servers } from "./servers.ts";
import type { Db } from "./store/db.ts";
import type { Routines } from "./store/routines.ts";
import { ValidationError } from "./store/validate.ts";

export const LAN_PORT = Number(process.env.NIGHTSHIFT_LAN_PORT ?? 4849);
const LONGEST = 64 * 1024;
const TEXT = 10_000;

/** A key that only fits one purpose, made from the token of this installation. */
export const keyFor = (uiToken: string, purpose: string): string => createHmac("sha256", uiToken).update(purpose).digest("hex").slice(0, 32);
export const fits = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export interface Answer {
  status: number;
  text: string;
}

export interface OutsideDeps {
  db: Db;
  routines: Routines;
  runner: Runner;
  servers: Servers;
  uiToken: string;
}

export class Outside {
  readonly #d: OutsideDeps;
  #server: http.Server | null = null;
  problem: string | null = null;

  constructor(deps: OutsideDeps) {
    this.#d = deps;
  }

  startKey(id: string): string {
    return keyFor(this.#d.uiToken, `start:${id}`);
  }

  get enabled(): boolean {
    return this.#d.db.setting("lan") === "yes";
  }

  /** Starts a routine. The same answer for a wrong key and a routine that doesn't exist, so nobody can find out names. */
  start(id: string, key: string, text: string | null, from: string): Answer {
    const { routines, runner, db } = this.#d;
    const no = { status: 403, text: "Wrong address or key." };
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id) || !fits(key, this.startKey(id))) return no;
    const loaded = routines.load(id);
    if (!loaded?.ok || !loaded.routine.web || !loaded.routine.approved) return no;
    if (!loaded.routine.enabled || db.pauseOf(id) || runner.paused) return { status: 409, text: "It's paused or turned off." };
    try {
      const run = runner.queue(id, "web", { cause: `A program ${from} asked for it.${text?.trim() ? ` It said:\n\n${text.trim().slice(0, TEXT)}` : ""}` });
      return run ? { status: 202, text: "Started." } : { status: 409, text: "It's still busy with another run." };
    } catch (e) {
      return { status: 500, text: e instanceof ValidationError ? e.message : "It couldn't be started." };
    }
  }

  /** Opens or closes the port for other devices, as you've set it. */
  async sync(): Promise<void> {
    if (!this.enabled) return this.close();
    if (this.#server) return;
    const server = (this.#server = http.createServer((req, res) => void this.#answer(req, res)));
    server.requestTimeout = 10_000;
    server.maxConnections = 50;
    await new Promise<void>((resolve) => {
      server.once("error", (e: NodeJS.ErrnoException) => {
        this.#server = null;
        this.problem = e.code === "EADDRINUSE" ? `Another program is using port ${LAN_PORT}.` : e.message;
        resolve();
      });
      // The tests use port 0. They stay on this PC, so Windows has no reason to ask about the firewall.
      server.listen(LAN_PORT, LAN_PORT ? "0.0.0.0" : "127.0.0.1", () => ((this.problem = null), resolve()));
    });
  }

  get port(): number | null {
    const address = this.#server?.address();
    return typeof address === "object" && address ? address.port : null;
  }

  async #answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const reply = ({ status, text }: Answer) => res.writeHead(status, { "content-type": "text/plain; charset=utf-8", connection: "close" }).end(text);
    try {
      let body = "";
      for await (const chunk of req.setEncoding("utf8")) if ((body += chunk).length > LONGEST) return void reply({ status: 413, text: "Too long." });
      const url = new URL(req.url ?? "/", "http://nightshift");
      const start = /^\/start\/([\w-]+)$/.exec(url.pathname);
      if (start && ["GET", "POST"].includes(req.method ?? "")) return void reply(this.start(start[1], url.searchParams.get("key") ?? "", body || url.searchParams.get("text"), "on the user's network"));
      if (url.pathname === "/report" && req.method === "POST") return void reply(this.#d.servers.receive(body, String(req.headers["x-nightshift-signature"] ?? "")));
      reply({ status: 404, text: "Not found." });
    } catch {
      if (!res.headersSent) reply({ status: 400, text: "That request can't be read." });
    }
  }

  async close(): Promise<void> {
    const server = this.#server;
    this.#server = null;
    this.problem = null;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
