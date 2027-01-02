// Settings about Claude that go for every routine, and what's known about your plan.
import type { Db } from "./store/db.ts";
import type { Reader } from "./store/validate.ts";
import type { ClaudeSettings, Plan, Provider, ProviderLimits } from "./types.ts";

const DEFAULT_LIMITS: ProviderLimits = { runsAtOnce: 2, dailyTokens: 0 };
const DEFAULTS: ClaudeSettings = { model: null, ...DEFAULT_LIMITS };
/** Limits that hold for everything you do with Claude. Others are about a single model. */
const WHOLE_PLAN = ["five_hour", "seven_day"];

export function claudeSettings(db: Db): ClaudeSettings {
  return { ...DEFAULTS, ...JSON.parse(db.setting("claude") ?? "{}") };
}

export function parseClaudeSettings(r: Reader): ClaudeSettings {
  r.known("model", "runsAtOnce", "dailyTokens");
  const settings = { model: r.optional("model"), runsAtOnce: r.number("runsAtOnce", DEFAULTS.runsAtOnce, 1, 5), dailyTokens: r.number("dailyTokens", 0, 0, 1_000_000_000) };
  r.done();
  return settings;
}

export function providerLimits(db: Db, provider: Provider): ProviderLimits {
  if (provider === "claude") {
    const { runsAtOnce, dailyTokens } = claudeSettings(db);
    return { runsAtOnce, dailyTokens };
  }
  return { ...DEFAULT_LIMITS, ...JSON.parse(db.setting(`limits:${provider}`) ?? "{}") };
}

export function parseProviderLimits(r: Reader): ProviderLimits {
  r.known("runsAtOnce", "dailyTokens");
  const limits = { runsAtOnce: r.number("runsAtOnce", DEFAULT_LIMITS.runsAtOnce, 1, 5), dailyTokens: r.number("dailyTokens", 0, 0, 1_000_000_000) };
  r.done();
  return limits;
}

export function saveProviderLimits(db: Db, provider: Provider, limits: ProviderLimits): void {
  if (provider === "claude") {
    db.setSetting("claude", JSON.stringify({ ...claudeSettings(db), ...limits }));
    return;
  }
  db.setSetting(`limits:${provider}`, JSON.stringify(limits));
}

/**
 * The limits used to hold for all routines together. The first time each provider has its own, the others get a copy of
 * what was saved, so nobody loses a limit without being told. It happens once, so a later change to Claude's stays Claude's.
 */
export function splitLimits(db: Db): void {
  if (db.setting("limitsSplit")) return;
  db.transaction(() => {
    if (db.setting("claude")) {
      const limits = providerLimits(db, "claude");
      for (const provider of ["codex", "antigravity", "gemini"] as const) if (!db.setting(`limits:${provider}`)) saveProviderLimits(db, provider, limits);
    }
    db.setSetting("limitsSplit", "yes");
  });
}

/** Where what's known about a plan is kept. */
const PLAN: Record<Provider, string> = { claude: "plan", codex: "plan:codex", gemini: "plan:gemini", antigravity: "plan:antigravity" };

export function savePlan(db: Db, plan: Plan, provider: Provider = "claude"): void {
  // An answer that doesn't mention the limits doesn't mean they're gone.
  const windows = plan.windows.length ? plan.windows : (currentPlan(db, Date.now(), provider)?.windows ?? []);
  db.setSetting(PLAN[provider], JSON.stringify({ ...plan, windows }));
}

/** Remembers that a limit is used up, when a run found that out and the plan itself doesn't say so. */
export function markBlocked(db: Db, provider: Provider, until: number): void {
  savePlan(db, { at: Date.now(), status: "rejected", type: "five_hour", resetsAt: until, windows: [] }, provider);
}

/** What was last heard about your plan, without what's over by now. Null if nothing was. */
export function currentPlan(db: Db, now = Date.now(), provider: Provider = "claude"): (Plan & { blockedUntil: number | null }) | null {
  const plan: Plan | null = JSON.parse(db.setting(PLAN[provider]) ?? "null");
  if (!plan) return null;
  const blocked = plan.status === "rejected" && plan.type !== null && WHOLE_PLAN.includes(plan.type) && plan.resetsAt !== null && plan.resetsAt > now;
  return { ...plan, windows: plan.windows.filter((w) => w.resetsAt > now), blockedUntil: blocked ? plan.resetsAt : null };
}
