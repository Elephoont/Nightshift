// Whether the Claude CLI is there and signed in. It keeps its own sign-in, and all we do is ask it.
import { execFile, spawn } from "node:child_process";
import { homedir } from "node:os";
import { environment, findClaude, MISSING, signInFiles } from "./claude.ts";
import { Refusal } from "./providers.ts";
import { ValidationError } from "./store/validate.ts";

export interface AccountState {
  /** It isn't on this PC. Not the same as not having looked yet. */
  missing: boolean;
  path: string | null;
  /** It's the copy inside the Claude desktop app, not one you installed. */
  desktop: boolean;
  version: string | null;
  /** Null until it's been asked, or if it can't say. */
  signedIn: boolean | null;
  email: string | null;
  /** Your subscription, such as "max". */
  plan: string | null;
}

const NOTHING: AccountState = { missing: false, path: null, desktop: false, version: null, signedIn: null, email: null, plan: null };
/** How long to keep looking after you've opened the sign-in window. */
const SIGN_IN_TIME = 10 * 60_000;

function ask(exe: string, ...args: string[]): Promise<string> {
  return new Promise((resolve) =>
    // "auth status" ends with an error code if you aren't signed in, and still says so on stdout.
    execFile(exe, args, { env: environment(), cwd: homedir(), windowsHide: true, timeout: 30_000 }, (_, stdout) => resolve(stdout.trim())),
  );
}

export class Account {
  readonly #changed: () => void;
  #state = NOTHING;
  #looking: Promise<AccountState> | null = null;
  #timer: NodeJS.Timeout | undefined;
  readonly #refusal = new Refusal(signInFiles()[0]);

  constructor(changed: () => void) {
    this.#changed = changed;
  }

  get state(): AccountState {
    return this.#refusal.counts() ? { ...this.#state, signedIn: false } : this.#state;
  }

  /** A run found out that the sign-in doesn't work any more. */
  refused(): void {
    this.#refusal.set();
    this.#changed();
    void this.look();
  }

  /** A run got an answer, so the sign-in works. */
  worked(): void {
    if (this.#refusal.clear()) this.#changed();
  }

  /** Asks the CLI again. Several calls at once share one answer. */
  look(): Promise<AccountState> {
    return (this.#looking ??= this.#look().finally(() => (this.#looking = null)));
  }

  async #look(): Promise<AccountState> {
    const found = findClaude();
    let next: AccountState = { ...NOTHING, missing: !found };
    if (found) {
      const [version, status] = await Promise.all([ask(found.exe, "--version"), ask(found.exe, "auth", "status")]);
      let says: any = {};
      try {
        says = JSON.parse(status);
      } catch {} // an older version, or one that doesn't start
      const word = (v: unknown) => (typeof v === "string" && v ? v : null);
      next = { missing: false, path: found.exe, desktop: found.desktop, version: /^[\d.]+/.exec(version)?.[0] ?? null, signedIn: typeof says.loggedIn === "boolean" ? says.loggedIn : null, email: word(says.email), plan: word(says.subscriptionType) };
    }
    const same = JSON.stringify(next) === JSON.stringify(this.#state);
    this.#state = next;
    if (!same) this.#changed();
    return this.state;
  }

  /** Opens the CLI's own sign-in in a window, because it may ask you to paste a code. */
  signIn(): void {
    const found = findClaude();
    if (!found) throw new ValidationError([MISSING]);
    const line = `start "Sign in to Claude" "${found.exe}" auth login --claudeai`;
    spawn("cmd.exe", ["/d", "/s", "/c", `"${line}"`], { env: environment(), cwd: homedir(), windowsHide: true, windowsVerbatimArguments: true, stdio: "ignore" });
    const until = Date.now() + SIGN_IN_TIME;
    clearInterval(this.#timer);
    this.#timer = setInterval(async () => {
      if ((await this.look()).signedIn || Date.now() > until) clearInterval(this.#timer);
    }, 3_000);
  }

  close(): void {
    clearInterval(this.#timer);
  }
}
