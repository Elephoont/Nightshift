// Subagents for Codex and Antigravity. Their own ones are switched off, because those would call Nightshift's tools
// under the name of the run. Here each is another process of the same program, with a way in of its own. So it's always
// certain who makes a call, it's only offered what a subagent may use, and it can't start others.
//
// How many there can be is up to the runner, which hears about each one before it starts.
import { type AgentEvents, type AgentProcess, subagentName, type Tokens } from "./claude.ts";
import { ValidationError } from "./store/validate.ts";
import type { Hands } from "./tools.ts";

/** Gives a subagent a token of its own, which leads to these hands and nothing else. */
export type LetIn = (hands: Hands) => { token: string; leave(): void };

export const NO_TOKENS: Tokens = { tokensIn: 0, tokensOut: 0, tokensCached: 0 };
const plus = (a: Tokens, b: Tokens): Tokens => ({ tokensIn: a.tokensIn + b.tokensIn, tokensOut: a.tokensOut + b.tokensOut, tokensCached: a.tokensCached + b.tokensCached });

/** The subagents of one run. */
export class Crew {
  readonly #events: AgentEvents;
  readonly #start: (prompt: string, events: AgentEvents) => AgentProcess;
  readonly #failed: (why: Error) => void;
  /** What the run used so far, without its subagents, and what each of those used. */
  #own = NO_TOKENS;
  readonly #theirs = new Map<string, Tokens>();
  readonly #atWork = new Set<AgentProcess>();

  /** "failed" hears why one was cut off, because some of those reasons have to end the whole run. */
  constructor(events: AgentEvents, start: (prompt: string, events: AgentEvents) => AgentProcess, failed: (why: Error) => void) {
    this.#events = events;
    this.#start = start;
    this.#failed = failed;
  }

  /** What the run itself used so far. */
  used(own: Tokens): void {
    this.#own = own;
    this.#count();
  }

  #count(): void {
    this.#events.used([...this.#theirs.values()].reduce(plus, this.#own));
  }

  /** Has a subagent do a piece of the work, and waits for what it says last. */
  async delegate(args: any): Promise<string> {
    const events = this.#events;
    const by = subagentName(args?.description, this.#theirs.keys());
    this.#theirs.set(by, NO_TOKENS);
    const child = this.#start(String(args?.prompt), {
      started() {}, model() {},
      reached: () => events.reached(),
      plan: (plan) => events.plan(plan),
      used: (tokens) => {
        this.#theirs.set(by, tokens);
        this.#count();
      },
      said: (text) => events.said(text, by),
      note: (text) => events.note(text, by),
      approve: (call) => events.approve({ ...call, by }),
      toolFinished: (tool, ok, output) => events.toolFinished(tool, ok, output, by),
    });
    this.#atWork.add(child);
    try {
      return (await child.finished) || "It ended without saying anything.";
    } catch (e) {
      this.#failed(e as Error);
      throw new ValidationError([`The subagent was cut off: ${(e as Error).message}`]);
    } finally {
      this.#atWork.delete(child);
    }
  }

  /** Ends the ones that are still at work, and waits until they've cleaned up. */
  async stop(): Promise<void> {
    await Promise.all([...this.#atWork].map(async (child) => {
      await child.stop();
      await child.finished.catch(() => {});
    }));
  }
}
