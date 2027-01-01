// Servers on the internet, such as a Linux VPS. They can't reach this PC, so Nightshift asks them over SSH.
// Its key only lets it run the script that reports how things are (server-watch/linux.mjs).
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { Paths } from "./config.ts";
import type { Servers } from "./servers.ts";
import type { Db } from "./store/db.ts";
import { ValidationError } from "./store/validate.ts";

const run = promisify(execFile);
const EVERY = 5 * 60_000;
const ADDRESS = /^([a-z_][\w.-]{0,63})@([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|[0-9a-f:]*:[0-9a-f:.]+)$/i;

export interface Remote {
  /** user@host */
  address: string;
  port: number;
  /** What the server calls itself. */
  name: string;
}

export class Remotes {
  readonly #db: Db;
  readonly #servers: Servers;
  readonly #folder: string;
  readonly #asked = new Map<string, number>();
  readonly #busy = new Set<string>();

  constructor(paths: Paths, db: Db, servers: Servers) {
    this.#db = db;
    this.#servers = servers;
    this.#folder = path.join(paths.data, "secrets");
  }

  all(): Remote[] {
    return JSON.parse(this.#db.setting("remotes") ?? "[]");
  }

  #tool(name: "ssh" | "ssh-keygen", args: string[]): Promise<{ stdout: string }> {
    const test = process.env.NIGHTSHIFT_TEST_SSH;
    const [file, all] = test && name === "ssh" ? [process.execPath, [test, ...args]] : [path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "OpenSSH", `${name}.exe`), args];
    return run(file, all, { timeout: 40_000, maxBuffer: 1 << 20, windowsHide: true });
  }

  get #key(): string {
    return path.join(this.#folder, "ssh-key");
  }

  /** What the server has to let in. Null until you've asked for it. */
  publicKey(): string | null {
    return fs.existsSync(`${this.#key}.pub`) ? fs.readFileSync(`${this.#key}.pub`, "utf8").trim().split(" ").slice(0, 2).join(" ") : null;
  }

  async makeKey(): Promise<void> {
    if (this.publicKey()) return;
    fs.mkdirSync(this.#folder, { recursive: true });
    try {
      await this.#tool("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "nightshift", "-f", this.#key]);
    } catch {
      throw new ValidationError(["Couldn't make a key. Windows needs its OpenSSH Client for this, under Optional features."]);
    }
  }

  async #ask({ address, port }: Pick<Remote, "address" | "port">): Promise<string> {
    const [, user, host] = ADDRESS.exec(address)!;
    const known = path.join(this.#folder, "ssh-servers").replaceAll("\\", "/");
    try {
      // The first time it remembers who the server is. After that, another one in its place is refused.
      const { stdout } = await this.#tool("ssh", ["-F", "none", "-T", "-i", this.#key, "-p", String(port), "-l", user, "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "ConnectTimeout=15", "-o", "StrictHostKeyChecking=accept-new", "-o", `UserKnownHostsFile="${known}"`, "--", host]);
      return stdout;
    } catch (e) {
      const said = String((e as { stderr?: string }).stderr ?? "");
      if (/REMOTE HOST IDENTIFICATION|Host key verification failed/i.test(said)) throw new Error("It isn't the same server as before. If you reinstalled it, remove it here and add it again.");
      if (/Permission denied/i.test(said)) throw new Error("It doesn't let Nightshift in. Run the command from Settings there, as the same user.");
      if (/Could not resolve|timed out|refused|unreachable/i.test(said) || (e as { killed?: boolean }).killed) throw new Error("It can't be reached. It may be off, or this PC may be offline.");
      throw new Error(`Asking it failed. ${said.trim().split("\n").at(-1)?.slice(0, 200) ?? ""}`.trim());
    }
  }

  /** Asks it once, and only keeps it if that works. */
  async add(address: string, port: number): Promise<void> {
    if (!ADDRESS.test(address)) throw new ValidationError(["Enter the address as user@server, the way you sign in with ssh."]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ValidationError(["The port must be a number from 1 to 65535."]);
    if (this.all().some((r) => r.address === address && r.port === port)) throw new ValidationError(["That one is already here."]);
    await this.makeKey();
    let name: string;
    try {
      const report = await this.#ask({ address, port });
      name = this.#servers.nameIn(report);
      if (this.#servers.all().some((s) => s.name === name)) throw new Error(`There's already one called ${name}. Forget that one first.`);
      const { status, text } = this.#servers.take(report);
      if (status !== 200) throw new Error(text);
    } catch (e) {
      throw new ValidationError([(e as Error).message]);
    }
    this.#db.setSetting("remotes", JSON.stringify([...this.all(), { address, port, name }]));
    this.#asked.set(name, Date.now());
  }

  forget(name: string): void {
    const gone = this.all().find((r) => r.name === name);
    if (!gone) return;
    this.#db.setSetting("remotes", JSON.stringify(this.all().filter((r) => r.name !== name)));
    // So a reinstalled server can be added again.
    const known = path.join(this.#folder, "ssh-servers");
    const host = ADDRESS.exec(gone.address)![2].toLowerCase();
    const entry = gone.port === 22 ? host : `[${host}]:${gone.port}`;
    if (fs.existsSync(known)) fs.writeFileSync(known, fs.readFileSync(known, "utf8").split("\n").filter((l) => l.split(" ")[0].toLowerCase() !== entry).join("\n"));
  }

  /** Called on every tick of the scheduler. */
  look(now = Date.now()): void {
    for (const r of this.all()) {
      if (this.#busy.has(r.name) || now - (this.#asked.get(r.name) ?? 0) < EVERY) continue;
      this.#asked.set(r.name, now);
      this.#busy.add(r.name);
      void this.#ask(r)
        .then((report) => {
          if (!this.all().some((o) => o.name === r.name)) return; // you've just removed it
          const { status, text } = this.#servers.nameIn(report) === r.name ? this.#servers.take(report) : { status: 400, text: "It calls itself something else now. Remove it here and add it again." };
          this.#servers.setTrouble(r.name, status === 200 ? null : text);
        })
        .catch((e) => this.#servers.setTrouble(r.name, (e as Error).message))
        .finally(() => this.#busy.delete(r.name));
    }
  }
}
