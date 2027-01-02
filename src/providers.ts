// Who does the work: Claude through its CLI, OpenAI through Codex, or Google through Antigravity or its paid API. Each
// routine can pick one, leave it to Settings, or have Automatic choose by the kind of work and by how much of each
// limit is left. What a routine may do doesn't depend on it.
import fs from "node:fs";
import { inFull, inShort, levelOf } from "./difficulty.ts";
import { abilities } from "./policy.ts";
import type { Db } from "./store/db.ts";
import type { Reader } from "./store/validate.ts";
import { type Difficulty, PROVIDER_CHOICES, type Provider, type ProviderChoice, type Rating, type Routine } from "./types.ts";

export const NAMES: Record<Provider, string> = { claude: "Claude", codex: "Codex", gemini: "Gemini", antigravity: "Antigravity" };

export const DEFAULT_PROVIDER_ORDER: readonly Provider[] = ["claude", "codex", "antigravity", "gemini"];

export interface ProviderSettings {
  provider: ProviderChoice;
  /** The model Codex uses, or null for its own default. */
  codexModel: string | null;
  /** User preference order for automatic selection and fallback across all four providers. */
  order: Provider[];
}

const DEFAULTS: ProviderSettings = { provider: "claude", codexModel: null, order: [...DEFAULT_PROVIDER_ORDER] };

function normalizeOrder(value: unknown): Provider[] {
  if (!Array.isArray(value) || value.length !== DEFAULT_PROVIDER_ORDER.length) return [...DEFAULT_PROVIDER_ORDER];
  const seen = new Set(value);
  return DEFAULT_PROVIDER_ORDER.every((p) => seen.has(p)) ? (value as Provider[]) : [...DEFAULT_PROVIDER_ORDER];
}

export const providerSettings = (db: Db): ProviderSettings => {
  const saved = JSON.parse(db.setting("providers") ?? "{}");
  return { ...DEFAULTS, ...saved, order: normalizeOrder(saved.order) };
};

/** Without an order in it, the result has none either, so the saved one can stay. */
export function parseProviderSettings(r: Reader): Omit<ProviderSettings, "order"> & Partial<Pick<ProviderSettings, "order">> {
  r.known("provider", "codexModel", "order");
  const provider = r.oneOf("provider", PROVIDER_CHOICES, "claude");
  const codexModel = r.optional("codexModel");
  if (codexModel && (isClaudeModel(codexModel) || /^gemini-/i.test(codexModel))) r.fail("codexModel", "must be an OpenAI model");
  const rawOrder = r.list("order");
  let order: Provider[] | undefined;
  if (rawOrder.length) {
    const seen = new Set(rawOrder);
    if (rawOrder.length !== DEFAULT_PROVIDER_ORDER.length || !DEFAULT_PROVIDER_ORDER.every((p) => seen.has(p))) {
      r.fail("order", "must list all four providers once each");
    } else order = [...rawOrder] as Provider[];
  }
  r.done();
  return { provider, codexModel, ...(order && { order }) };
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
  plan: { windows: { name: string; used: number; resetsAt: number | null }[]; blockedUntil: number | null } | null;
  /** Why it isn't known how much is left, if there's more to say than that. */
  unknown?: string;
  /** The one of its two limits that its report leaves out, such as "5-hour limit". */
  lacks?: string;
  /** The start of a report that couldn't be read, or only in part, so the log shows what it really looks like. */
  report?: string;
}

/** The ones that work on a plan. The Gemini API is paid for separately, so it isn't compared with them. */
const PLANS = ["claude", "codex", "antigravity"] as const; // in the order they're preferred
type OnPlan = (typeof PLANS)[number];
type Standings = Record<"claude" | "codex", Standing> & Partial<Record<"antigravity" | "gemini", Standing>>;

/** With more than this left of its tightest limit, so less than 80% used, Claude goes first, however much the others have. */
const CLAUDE_FIRST = 0.2;
/** With this much or less left, it's spared as long as someone else can do the work. */
const NEARLY_OUT = 0.1;
/** With no more than this between them, the order of PLANS decides. */
const COMPARABLE = 0.1;
/** How much less room someone counts as having for work that suits another one better. */
const WEAKER_FIT = 0.2;
/** Antigravity only takes a small task from Claude with more than this left, so it won't run out halfway. */
const ROOM_FOR_SMALL = 0.3;
/** 0.3 - 0.2 is a little more than 0.1 to a computer. */
const ROUNDING = 1e-9;

/** How much of the tightest limit is left, from 0 to 1. Below 0 if it's blocked, and null if that isn't known. */
export function roomLeft(standing: Standing): number | null {
  const { plan } = standing;
  if (plan?.blockedUntil) return -1;
  return plan?.windows.length ? Math.max(0, 1 - Math.max(...plan.windows.map((w) => w.used))) : null;
}

const available = (standing: Standing | undefined): standing is Standing => !!standing?.ready && roomLeft(standing) !== -1;

/** What kind of work a routine is, going by its settings only, as its instructions could say anything. And how hard a run's task is, if that's known. */
export interface Task {
  about: string;
  /** Who suits it less, and why. */
  weaker: Partial<Record<OnPlan, string>>;
  /** The routine has a model of its own, which decides before any rating does. */
  ownModel?: true;
  rating?: Rating;
}

const ANY_TASK: Task = { about: "Any kind of work", weaker: {} };

type ForTask = Pick<Routine, "model" | "permissions" | "connections" | "createRoutines" | "updates" | "starts">;

export const taskOf = (routine: ForTask, rating: Rating | null = null): Task => ({ ...kindOf(routine), ...(rating && { rating }) });

function kindOf(routine: ForTask): Task {
  const { model } = routine;
  const maker: OnPlan | null = !model ? null : isClaudeModel(model) ? "claude" : isOpenAiModel(model) ? "codex" : model.startsWith("gemini-") ? "antigravity" : null;
  if (maker) return { about: `Work for the model ${model}`, ownModel: true, weaker: Object.fromEntries(PLANS.filter((p) => p !== maker).map((p) => [p, `it doesn't have the model ${model}`])) };
  if (routine.connections.includes("control") || routine.createRoutines !== "refuse" || routine.updates !== "refuse" || routine.starts.length) {
    const why = "Claude suits work that manages Nightshift better";
    return { about: "Managing Nightshift or other routines", weaker: { codex: why, antigravity: why } };
  }
  const can = abilities(routine.permissions);
  if (can.change || can.command) return { about: "Changing files or running commands", weaker: { antigravity: "Claude and Codex suit work on files and commands better" } };
  return { about: "Reading and reporting", weaker: {} };
}

/** Just above the line where Claude stops going first, it isn't rounded to that line, or the reason would seem wrong. */
const percent = (room: number) => {
  const rounded = Math.round(room * 100);
  return `${rounded === CLAUDE_FIRST * 100 && room > CLAUDE_FIRST + ROUNDING ? "just over " : ""}${rounded}%`;
};

interface Choice {
  provider: Provider;
  /** In half a sentence. */
  why: string;
}

/** Whether Claude does this work whatever the others have left. A routine with a model of another maker isn't Claude's to take first. */
export function claudeGoesFirst(claude: Standing, task: Task): boolean {
  return !task.weaker.claude && available(claude) && (roomLeft(claude) ?? 0) > CLAUDE_FIRST + ROUNDING;
}

/** How hard a task is as far as that counts here. */
const sizeOf = ({ rating, ownModel }: Task): Difficulty | null => (rating && !ownModel ? levelOf(rating) : null);

/** Whether Antigravity goes before Claude if it has the room, so what it says about its limits decides. */
export const suitsAntigravity = (task: Task): boolean => sizeOf(task) === "small";

/** Whether it's known to have clearly enough left. If its report leaves out one of its limits, that may be the tighter one. */
const hasRoomForSmall = (agy: Standing | undefined): boolean => available(agy) && !agy.lacks && (roomLeft(agy) ?? 0) > ROOM_FOR_SMALL + ROUNDING;

/** Who can work right now and suits it best. The Gemini API only if nobody on a plan can, and if you turned that on. */
function choose(now: Standings, task: Task, except?: Provider, order: readonly Provider[] = DEFAULT_PROVIDER_ORDER): Choice | null {
  const plans = order.filter((p): p is OnPlan => p !== "gemini");
  const all = plans.flatMap((provider) => {
    const standing = now[provider];
    if (provider === except || !available(standing)) return [];
    const room = roomLeft(standing);
    return [{ provider, room, worth: (room ?? 0) - (task.weaker[provider] ? WEAKER_FIT : 0) }];
  });
  if (!all.length) return except !== "gemini" && available(now.gemini) ? { provider: "gemini", why: "nobody else can work right now, and you allowed the paid API for that" } : null;
  if (all.length === 1) return { provider: all[0].provider, why: "nobody else can work right now" };
  if (except !== "antigravity" && suitsAntigravity(task) && hasRoomForSmall(now.antigravity)) return { provider: "antigravity", why: `it goes first with a small task while it has more than ${percent(ROOM_FOR_SMALL)} left` };

  const can = sizeOf(task) === "large" ? all.filter((c) => c.provider !== "antigravity") : all;
  if (can.length === 1) return { provider: can[0].provider, why: "only Antigravity could work too, and it doesn't get large tasks then" };

  const claude = task.weaker.claude ? undefined : can.find((c) => c.provider === "claude" && c.room !== null);
  if (claude && claudeGoesFirst(now.claude, task)) return { provider: "claude", why: "it goes first while less than 80% of its tightest limit is used" };

  const healthy = can.filter((c) => c.room !== null && c.room > NEARLY_OUT + ROUNDING);
  if (healthy.length) {
    const best = Math.max(...healthy.map((c) => c.worth));
    const close = healthy.filter((c) => best - c.worth <= COMPARABLE + ROUNDING);
    const chosen = close.find((c) => !task.weaker[c.provider]) ?? close[0];
    const roomier = healthy.filter((c) => c.room! > chosen.room!);
    const fits = !task.weaker[chosen.provider] && roomier.every((c) => task.weaker[c.provider]);
    const why = !roomier.length ? "nobody is known to have more room" : fits ? "it suits this work better" : "there's little between them, and it goes first then";
    return { provider: chosen.provider, why: claude ? `${why}, which counts now that Claude has used 80% or more of a limit` : why };
  }
  const unknown = can.filter((c) => c.room === null);
  if (unknown.length) {
    const chosen = unknown.find((c) => !task.weaker[c.provider]) ?? unknown[0];
    return { provider: chosen.provider, why: can.length > unknown.length ? "its room is unknown, but the rest is nearly out" : "it isn't known how much room anyone has" };
  }
  // All that's left is what was being spared, so the one that lasts longest goes first.
  return { provider: can.reduce((a, b) => (b.room! > a.room! ? b : a)).provider, why: "everyone is nearly out, and it has the most left" };
}

export interface Route {
  provider: Provider;
  /** One line for the log about who it is and why, and what was known about each of them. Null if you chose it yourself. */
  note: string | null;
  detail: string | null;
}

const LIMITS: Record<string, string> = { five_hour: "5-hour limit", seven_day: "weekly limit" };

/** What's known about everyone, for who wants to know why. */
function describe(now: Standings, task: Task): string {
  const room = (standing: Standing): string => {
    const left = roomLeft(standing);
    if (left === -1) return `used up until ${new Date(standing.plan!.blockedUntil!).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}`;
    if (left === null) return `room unknown${standing.unknown ? `, because ${standing.unknown}` : ""}`;
    const tightest = standing.plan!.windows.reduce((a, b) => (b.used > a.used ? b : a));
    return `${percent(left)} left of its ${LIMITS[tightest.name] ?? tightest.name.replaceAll("_", " ")}${standing.lacks ? `, but its report doesn't say how much of its ${standing.lacks} is left` : ""}`;
  };
  const lines = PLANS.map((provider) => {
    const standing = now[provider];
    const fit = task.weaker[provider] ? `counts as ${percent(WEAKER_FIT)} less, because ${task.weaker[provider]}` : "suits it";
    return `${NAMES[provider]}: ${standing?.ready ? `${room(standing)}; ${fit}` : "can't be used right now"}`;
  });
  const { gemini } = now;
  return [`${task.about}.`, ...(task.rating ? [`Rated ${inFull(task.rating, "you")}`] : []), ...lines, `Gemini API: ${!gemini?.ready ? "off for Automatic" : gemini.plan?.blockedUntil ? room(gemini) : "only if none of these can work, because it's paid for separately"}`, ...(now.antigravity?.ready && now.antigravity.report ? [`\nWhat Antigravity said about its limits:\n${now.antigravity.report}`] : [])].join("\n");
}

/** Who rated the task and what that did to the choice, as the next sentence. Empty without a rating. */
function ratingNote(now: Standings, task: Task, chosen: Provider, order: readonly Provider[] = DEFAULT_PROVIDER_ORDER): string {
  if (!task.rating) return "";
  const rated = `. Rated ${inShort(task.rating, "you")}`;
  if (task.ownModel) return `${rated}, which doesn't count because the routine has its own model`;
  const without = choose(now, { ...task, rating: undefined }, undefined, order)?.provider ?? whoWaits(now, order);
  if (without !== chosen) return `${rated}. Without that, it would be ${NAMES[without]}`;
  const stays = sizeOf(task) !== "small" || chosen === "antigravity" ? "" : available(now.antigravity) ? `, but Antigravity isn't known to have more than ${percent(ROOM_FOR_SMALL)} left` : ", but Antigravity can't work right now";
  return `${rated}${stays || ", which made no difference"}`;
}

/** Who does a run right now, and why. */
export function routeProvider(choice: ProviderChoice, now: Standings, task: Task = ANY_TASK, order: readonly Provider[] = DEFAULT_PROVIDER_ORDER): Route {
  if (choice !== "auto") return { provider: choice, note: null, detail: null };
  const plans = order.filter((p): p is OnPlan => p !== "gemini");
  const { provider, why } = choose(now, task, undefined, order) ?? { provider: whoWaits(now, order), why: "nobody can work right now" };
  const rooms = plans.flatMap((p) => {
    const standing = now[p];
    if (!standing?.ready) return [];
    const room = roomLeft(standing);
    return [`${NAMES[p]} ${room === null ? "unknown" : room < 0 ? "used up" : percent(room)}`];
  });
  return { provider, note: `Runs on ${NAMES[provider]}, chosen automatically: ${why}${ratingNote(now, task, provider, order)}${rooms.length ? `. Room left: ${rooms.join(", ")}` : ""}`, detail: describe(now, task) };
}

/** Whose limit a run waits for, or who it's tried on anyway, if nobody can work. */
function whoWaits(now: Standings, order: readonly Provider[] = DEFAULT_PROVIDER_ORDER): Provider {
  if (!now.claude.ready && !now.codex.ready) {
    if (now.antigravity?.ready && now.antigravity.plan?.blockedUntil) return "antigravity";
    if (now.gemini?.ready && now.gemini.plan?.blockedUntil) return "gemini";
  }
  const plans = order.filter((p): p is OnPlan => p !== "gemini");
  return plans.find((p) => now[p]?.ready) ?? (!now.claude.ready && now.codex.ready ? "codex" : "claude");
}

export const pickProvider = (choice: ProviderChoice, now: Standings, task?: Task, order: readonly Provider[] = DEFAULT_PROVIDER_ORDER): Provider => routeProvider(choice, now, task, order).provider;

/** Where an Auto run that was turned away before doing any work can go. */
export function goToOther(from: Provider, why: "limit" | "signin", now: Standings, task: Task = ANY_TASK, order: readonly Provider[] = DEFAULT_PROVIDER_ORDER): { to: Provider; until: number | null } | null {
  // API access has no saved sign-in refusal, so a rejected key cannot safely be retried by switching.
  if (from === "gemini" && why === "signin") return null;
  const ready = choose(now, task, from, order);
  if (ready) return { to: ready.provider, until: null };
  // With every available account limited, keep the existing quota wait. For a refused sign-in,
  // a known reset on a signed-in account gives the run somewhere to go.
  if (why === "limit") return null;
  for (const to of order.filter((p): p is OnPlan => p !== "gemini")) {
    const standing = now[to];
    const until = standing?.plan?.blockedUntil;
    if (to !== from && standing?.ready && until) return { to, until };
  }
  return null;
}

// What Antigravity says about its limits. It's text for people, so anything that isn't clear counts as unknown.

/** How old its report may be to go by. */
export const AGY_REPORT_FRESH = 30 * 60_000;
const REPORT_SHOWN = 500;
const SHARE =/(\d+(?:\.\d+)?)\s*%\s*(left|remaining|available|used)\b/gi;
/** In its table, the word comes before the number: "Weekly Limit Remaining  97%". Not in "80% left 10% used", where it belongs to the one before. */
const SHARE_AFTER = /(?<!%\s*)\b(left|remaining|available|used)[\s:|]+(\d+(?:\.\d+)?)\s*%(?!\s*(?:left|remaining|available|used)\b)/gi;
const RESET_AT = /\b\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)/;
const RESET = /\bresets? (?:in|after) (?=\d)(?:(\d+) ?d[a-z]*[ ,]*)?(?:(\d+) ?h[a-z]*[ ,]*)?(?:(\d+) ?m[a-z]*[ ,]*)?(?:(\d+) ?s[a-z]*)?/i;
const FIVE_HOUR = /\b(5|five)[- ]?h(ou)?rs?\b/i;
const WEEKLY = /\b(weekly|week|7[- ]?days?|seven[- ]days?)\b/i;
/** The makers and names of models there. A limit that has one of these in front is only about those models. */
const MODEL_WORDS = ["gemini", "claude", "gpt", "opus", "sonnet", "haiku", "flash", "pro", "oss"];
const NO_MODEL = new Set(["model", "models", "limit", "limits", "quota", "quotas", "usage", "plan", "tier", "your", "the", "for"]);

const wordsOf = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Which model a piece of its report is about, in words. Empty if it's about everything. */
function modelIn(text: string): string[] {
  const words = wordsOf(text.replace(RESET, " ").replace(FIVE_HOUR, " ").replace(WEEKLY, " ")).filter((w) => !NO_MODEL.has(w));
  // "Pro plan" is what you pay for, and "Gemini 3 Pro" is a model.
  return words.some((w) => MODEL_WORDS.includes(w)) && !/\b(plan|tier)\b/i.test(text) ? words : [];
}

function resetAfter(text: string, from: number): number | null {
  const [, d, h, m, s] = RESET.exec(text) ?? [];
  const at = RESET_AT.exec(text)?.[0];
  const ms = at ? Date.parse(at) - from : ((Number(d ?? 0) * 24 + Number(h ?? 0)) * 60 + Number(m ?? 0)) * 60_000 + Number(s ?? 0) * 1_000;
  return ms > 0 && ms <= 8 * 86_400_000 ? from + ms : null;
}

/** What its report says about the limits of the model that would run, or null for its own default. */
export function agyStanding(report: string | null, checkedAt: number | null, model: string | null, now = Date.now(), oldest = AGY_REPORT_FRESH): Pick<Standing, "plan" | "unknown" | "lacks" | "report"> {
  const unknown = (why: string) => ({ plan: null, unknown: why });
  if (!report?.trim()) return unknown("it gave no report");
  const shown = report.trim().slice(0, REPORT_SHOWN);
  const unreadable = { ...unknown("its report couldn't be read"), report: shown };
  if (checkedAt === null || !Number.isFinite(checkedAt) || checkedAt > now + 60_000) return unknown("its report has no usable time");
  if (now - checkedAt > oldest) return unknown("its report is too old");

  const limits: { name: string; used: number; resetsAt: number | null; model: string[] }[] = [];
  let heading = "";
  for (const written of report.split(/\r?\n/)) {
    const line = written.replace(SHARE_AFTER, "$2% $1");
    const shares = [...line.matchAll(SHARE)];
    if (!shares.length) {
      const reset = resetAfter(line, checkedAt);
      // "Resets in 2h" can have a line of its own, below the limit it's about.
      if (reset !== null && limits.length) limits.at(-1)!.resetsAt ??= reset;
      else if (line.trim() && !/^\W*resets?\b/i.test(line)) heading = line;
      continue;
    }
    for (const [i, share] of shares.entries()) {
      const label = line.slice(i ? shares[i - 1].index + shares[i - 1][0].length : 0, share.index);
      const number = Number(share[1]) / 100;
      if (number > 1) return unreadable;
      const about = [label, heading].find((t) => FIVE_HOUR.test(t) || WEEKLY.test(t)) ?? "";
      limits.push({
        name: FIVE_HOUR.test(about) ? "five_hour" : WEEKLY.test(about) ? "seven_day" : "limit",
        used: share[2].toLowerCase() === "used" ? number : 1 - number,
        resetsAt: resetAfter(line.slice(share.index, shares[i + 1]?.index), checkedAt),
        model: [modelIn(label), modelIn(heading)].find((m) => m.length) ?? [],
      });
    }
  }
  if (!limits.length) return unreadable;

  // "Gemini models" is about gemini-3-pro too. Without a model, only what goes for all of Gemini is certain to count.
  const own = new Set(wordsOf(model ?? "gemini"));
  const mine = limits.filter((l) => l.model.every((w) => own.has(w)));
  if (!mine.length) return unknown(`its report says nothing about ${model ?? "its default model"}`);
  const windows = mine.filter((l) => l.resetsAt === null || l.resetsAt > now).map(({ name, used, resetsAt }) => ({ name, used, resetsAt }));
  if (!windows.length) return unknown("its limit has started again since its report");
  // It's blocked until the last of its full limits is over. If one of them doesn't say when, nobody knows.
  const full = windows.filter((w) => w.used >= 1).map((w) => w.resetsAt);
  const plan = { windows, blockedUntil: full.length && !full.includes(null) ? Math.max(...(full as number[])) : null };
  // It normally gives both. One that's missing may be the tighter one, so that has to be visible.
  const [five, week] = ["five_hour", "seven_day"].map((name) => mine.some((l) => l.name === name));
  return five === week ? { plan } : { plan, lacks: five ? "weekly limit" : "5-hour limit", report: shown };
}

/** What's known about a plan's limits, for you to look at. */
export interface ShownLimits {
  windows: { name: string; used: number; resetsAt: number | null }[];
  blockedUntil: number | null;
  /** When that was heard. */
  at: number | null;
  /** It was so long ago that Automatic doesn't go by it any more. */
  old: boolean;
  /** What isn't known and why, in a sentence. */
  note: string | null;
}

/**
 * The same reading for you to look at. An old report still says what it was then, like the last answer from Claude or
 * Codex. A limit in it that doesn't say when it starts again may have done so since, so that one is left out.
 */
export function agyShown(report: string | null, checkedAt: number | null, model: string | null, now = Date.now()): ShownLimits {
  const old = checkedAt !== null && now - checkedAt > AGY_REPORT_FRESH;
  const { plan, unknown, lacks } = agyStanding(report, checkedAt, model, now, old ? Infinity : undefined);
  const windows = (plan?.windows ?? []).filter((w) => !old || w.resetsAt !== null);
  const shown = { windows, blockedUntil: plan?.blockedUntil ?? null, at: report?.trim() ? checkedAt : null, old };
  if (!windows.length) return { ...shown, note: `Its limits aren't known right now, because ${unknown ?? "its report is too old"}.` };
  if (lacks) return { ...shown, note: `Its report doesn't say how much of its ${lacks} is left.` };
  const [five, week] = ["five_hour", "seven_day"].map((name) => windows.some((w) => w.name === name));
  return { ...shown, note: five === week ? null : `How much of its ${five ? "weekly limit" : "5-hour limit"} is used isn't known any more.` };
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
