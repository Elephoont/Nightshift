// Settings about Claude that go for every routine, and what's known about your plan.
import type { Db } from "./store/db.ts";
import type { Reader } from "./store/validate.ts";
import type { ClaudeSettings, Plan, Provider } from "./types.ts";

const DEFAULTS: ClaudeSettings = { model: null, runsAtOnce: 2, dailyTokens: 0 };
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
