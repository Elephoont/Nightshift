// The overview that stays pinned in the log's channel on Discord: what's running, what waits for you, what
// comes next, how the last runs went and how much of your plans is used. Nightshift writes it itself, so it
// costs no tokens. Times are written in Discord's own way, which keeps counting on your phone, so the
// message only has to change when something has happened.
import { NAMES, type ShownLimits } from "./providers.ts";
import { nextRun } from "./scheduler.ts";
import { currentPlan } from "./settings.ts";
import type { Db } from "./store/db.ts";
import type { LoadedRoutine } from "./store/routines.ts";
import type { ActiveRun, Provider, Run, Wait } from "./types.ts";

/** What Discord takes in one message is 2,000. */
const LONGEST = 1_950;
/** How many of each there are, and how long names and results may be. The next one is used if it gets too long. */
const SIZES = [
  { now: 5, waiting: 3, next: 3, last: 4, name: 40, text: 80 },
  { now: 4, waiting: 3, next: 3, last: 3, name: 30, text: 60 },
  { now: 3, waiting: 2, next: 2, last: 2, name: 24, text: 40 },
];
const MARKS: Partial<Record<Run["status"], string>> = { succeeded: "✅", stopped: "⏹️" };
const LIMITS: Record<string, string> = { five_hour: "5-hour limit", seven_day: "Weekly limit" };

export const boardOn = (db: Db): boolean => db.setting("discordBoard") === "yes";

const cut = (text: string, most: number): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > most ? `${line.slice(0, most - 3)}...` : line;
};
const at = (ms: number): string => `<t:${Math.round(ms / 1_000)}:R>`;
export function bar(used: number): string {
  const tenths = Math.max(0, Math.min(10, Math.round(used * 10)));
  return "▰".repeat(tenths) + "▱".repeat(10 - tenths);
}

/** Why a run waits and until when, the way Discord shows times. */
export const waitLine = ({ reason, until }: Wait): string => (until ? `${reason}, and can start ${at(until)}` : reason);

/** How much of a limit is used, and when it starts again if that's known. */
const usedLine = (w: ShownLimits["windows"][number]): string => `${Math.round(w.used * 100)}% used, ${w.resetsAt === null ? "no reset time known" : `starts again ${at(w.resetsAt)}`}`;

/** What's known about the limits of everyone with a plan. It asks nobody, so it's only as new as what was last heard. */
function plans(db: Db, agy: ShownLimits | null): [Provider, ShownLimits][] {
  const heard = (provider: Provider): [Provider, ShownLimits][] => {
    const plan = currentPlan(db, Date.now(), provider);
    return plan && (plan.windows.length || plan.blockedUntil) ? [[provider, { windows: plan.windows, blockedUntil: plan.blockedUntil, at: plan.at, old: false, note: null }]] : [];
  };
  return [...heard("claude"), ...heard("codex"), ...(agy ? [["antigravity", agy] as [Provider, ShownLimits]] : [])];
}

/** The answer to "limits": every limit with its bar, and how old that is. */
export function limitsText(db: Db, agy: ShownLimits | null): string {
  const all = plans(db, agy).map(([provider, p]) => {
    const who = NAMES[provider];
    return [
      ...p.windows.map((w) => `**${who}, ${LIMITS[w.name] ?? w.name.replaceAll("_", " ")}**: ${usedLine(w)}\n${bar(w.used)}`),
      p.blockedUntil && `**${who}** is used up until ${at(p.blockedUntil)}.`,
      p.note && `**${who}**: ${p.note}`,
      p.at && (provider === "antigravity" ? `Checked ${at(p.at)}${p.old ? ", so more may be used by now" : ""}.` : `As of ${at(p.at)}, for everything you do with ${who}.`),
    ].filter(Boolean).join("\n");
  });
  return all.length ? all.join("\n\n") : "Nobody has said lately how much of your limits is used. They do during a run.";
}

/** At most two limits, in their own order. The one that's used most is always one of them. */
function twoOf(windows: ShownLimits["windows"]): ShownLimits["windows"] {
  if (windows.length < 3) return windows;
  const tightest = windows.reduce((a, b) => (b.used > a.used ? b : a));
  const other = windows.find((w) => w !== tightest);
  return windows.filter((w) => w === tightest || w === other);
}

function planLines(db: Db, agy: ShownLimits | null): string[] {
  return plans(db, agy).flatMap(([provider, p]) => {
    const who = NAMES[provider];
    const known = twoOf(p.windows.filter((w) => LIMITS[w.name] || provider === "antigravity"));
    return [
      ...known.map((w) => `${bar(w.used)} ${who}, ${LIMITS[w.name] ?? cut(w.name, 60)}: ${usedLine(w)}${p.old ? `, as of ${at(p.at!)}` : ""}`),
      ...(p.blockedUntil && !known.length ? [`${who}: used up until ${at(p.blockedUntil)}`] : []),
      ...(p.note ? [`${who}: ${cut(p.note, 110)}`] : []),
    ];
  });
}

export function boardText(db: Db, routines: LoadedRoutine[], paused: boolean, active: ActiveRun[], agy: ShownLimits | null = null): string {
  const limits = planLines(db, agy);
  let text = "";
  for (const size of SIZES) {
    text = written(db, routines, paused, active, limits, size);
    if (text.length <= LONGEST) break;
  }
  return text;
}

function written(db: Db, routines: LoadedRoutine[], paused: boolean, active: ActiveRun[], limits: string[], most: (typeof SIZES)[number]): string {
  const section = (title: string, lines: string[], most: number) => (lines.length ? `**${title}**\n${[...lines.slice(0, most), ...(lines.length > most ? [`- and ${lines.length - most} more`] : [])].join("\n")}` : "");

  const now = active.map(({ run, wait }) => `- **${cut(run.routineName, most.name)}**: ${wait ? waitLine(wait) : `${run.provider ? `on ${NAMES[run.provider]}, ` : ""}started ${at(run.startedAt ?? run.createdAt)}`}`);
  const waiting = db.inbox(1_000).filter((i) => i.answer === "pending").map((i) => `- ${cut(i.title, most.text)}`);
  const ok = routines.flatMap((r) => (r.ok ? [r.routine] : []));
  const stuck = ok.filter((r) => db.pauseOf(r.id)).map((r) => `- **${cut(r.name, most.name)}** is paused after failures`);
  const next = ok
    .flatMap((r) => {
      const time = db.pauseOf(r.id) ? null : nextRun(r);
      return time === null ? [] : [{ name: r.name, time }];
    })
    .sort((a, b) => a.time - b.time)
    .slice(0, most.next)
    .map((r) => `- **${cut(r.name, most.name)}** ${at(r.time)}`);
  // Others may see this channel, so it only says how many pictures there are.
  const pictures = (r: Run) => {
    const n = db.pictures({ runs: [r.id] }).filter((p) => !p.fromUser).length;
    return n ? `, ${n} ${n === 1 ? "picture" : "pictures"}` : "";
  };
  const last = db.recentRuns(20).filter((r) => r.endedAt).slice(0, most.last).map((r) => `- ${r.status === "succeeded" && r.needsUser ? "⚠️" : (MARKS[r.status] ?? "❌")} ${cut((r.status === "succeeded" ? r.headline : r.error) ?? r.status, most.text)} (${cut(r.routineName, most.name)}, ${at(r.endedAt!)}${pictures(r)})`);

  return [
    "🌙 **Nightshift, live**",
    paused ? "⏸️ Everything is paused." : "",
    section("Now", now, most.now) || "Nothing is running.",
    section("Waiting for you", [...waiting, ...stuck], most.waiting),
    section("Next", next, most.next),
    section("Latest", last, most.last),
    section("Your plans", limits, limits.length),
  ].filter(Boolean).join("\n\n");
}
