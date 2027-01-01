// Who does the work: Claude through its CLI, or OpenAI through Codex. Each routine can pick one, leave it to
// Settings, or take whichever has more of its limits left. What a routine may do doesn't depend on it.
import fs from "node:fs";
import type { Db } from "./store/db.ts";
import type { Reader } from "./store/validate.ts";
import { PROVIDER_CHOICES, type Plan, type Provider, type ProviderChoice } from "./types.ts";

export const NAMES: Record<Provider, string> = { claude: "Claude", codex: "Codex", gemini: "Gemini", antigravity: "Antigravity" };

export interface ProviderSettings {
  provider: ProviderChoice;
  /** The model Codex uses, or null for its own default. */
  codexModel: string | null;
}

const DEFAULTS: ProviderSettings = { provider: "claude", codexModel: null };

export const providerSettings = (db: Db): ProviderSettings => ({ ...DEFAULTS, ...JSON.parse(db.setting("providers") ?? "{}") });

export function parseProviderSettings(r: Reader): ProviderSettings {
  r.known("provider", "codexModel");
  const settings = { provider: r.oneOf("provider", PROVIDER_CHOICES, "claude"), codexModel: r.optional("codexModel") };
  if (settings.codexModel && (isClaudeModel(settings.codexModel) || /^gemini-/i.test(settings.codexModel))) r.fail("codexModel", "must be an OpenAI model");
  r.done();
  return settings;
}

const isClaudeModel = (model: string) => /^(claude|fable|opus|sonnet|haiku)/i.test(model);
const isOpenAiModel = (model: string) => /^(gpt|codex|o\d)/i.test(model);

/** The model for a run. A routine's own one only counts with the provider that has it. */
export function modelFor(provider: Provider, own: string | null, defaults: { claude: string | null; codex: string | null; gemini?: string | null; antigravity?: string | null }): string | null {
  if (provider === "gemini" || provider === "antigravity") return own?.startsWith("gemini-") ? own : defaults[provider] ?? null;
  if (own?.startsWith("gemini-")) return defaults[provider];
  if (!own || (provider === "codex" ? !isOpenAiModel(own) : isOpenAiModel(own))) return defaults[provider];
  return own;
}

export interface Standing {
  /** It's here and signed in. */
  ready: boolean;
  plan: (Pick<Plan, "windows"> & { blockedUntil: number | null }) | null;
}

/** How much of the tightest limit is left, from 0 to 1. Below 0 if it's used up. Nothing known counts as all of it. */
function left({ plan }: Standing): number {
  if (plan?.blockedUntil) return -1;
  return 1 - Math.max(0, ...(plan?.windows ?? []).map((w) => w.used));
}

/** Who does a run right now. Claude does if there's nothing to choose between them. */
export function pickProvider(choice: ProviderChoice, now: Record<"claude" | "codex", Standing> & { gemini?: Standing }): Provider {
  if (choice !== "auto") return choice;
  // Google bills separately. Only use it as an explicitly enabled fallback.
  if (now.gemini?.ready && !now.gemini.plan?.blockedUntil &&
      (!now.codex.ready || left(now.codex) < 0) && (!now.claude.ready || left(now.claude) < 0)) return "gemini";
  if (!now.codex.ready) return "claude";
  if (!now.claude.ready) return "codex";
  return left(now.codex) > left(now.claude) ? "codex" : "claude";
}

/**
 * Where a run that hasn't done anything yet can go if the one it began on turned it away: to the other one, now or
 * once its limit is over. Null if that can't help. Someone whose sign-in was refused isn't ready, so a run can't go
 * back and forth between two of those.
 */
export function goToOther(from: Provider, why: "limit" | "signin", now: Record<"claude" | "codex", Standing> & { gemini?: Standing }): { to: Provider; until: number | null } | null {
  if (from === "gemini" || from === "antigravity") return null;
  const to = from === "claude" ? "codex" : "claude";
  if ((!now[to].ready || now[to].plan?.blockedUntil) && now.gemini?.ready && !now.gemini.plan?.blockedUntil)
    return { to: "gemini", until: null };
  if (!now[to].ready) return null;
  const until = now[to].plan?.blockedUntil ?? null;
  // With both limits used up, it waits for the one it began on.
  return until && why === "limit" ? null : { to, until };
}

/** After this long a refusal is tried again, in case it was a fault on the other side. A try that's refused costs nothing. */
const REFUSED_FOR = 6 * 3_600_000;

/**
 * Remembers that a sign-in was refused. The programs themselves go on saying that they're signed in, because they
 * only look at what they've saved. It's over when that file changes, such as after signing in again.
 */
export class Refusal {
  readonly #file: string;
  #last: { at: number; saved: number } | null = null;

  constructor(file: string) {
    this.#file = file;
  }

  #saved(): number {
    return fs.statSync(this.#file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  }

  set(now = Date.now()): void {
    this.#last = { at: now, saved: this.#saved() };
  }

  /** Returns whether there was anything to clear. */
  clear(): boolean {
    const had = !!this.#last;
    this.#last = null;
    return had;
  }

  counts(now = Date.now()): boolean {
    if (this.#last && (now - this.#last.at > REFUSED_FOR || this.#saved() !== this.#last.saved)) this.#last = null;
    return !!this.#last;
  }
}
