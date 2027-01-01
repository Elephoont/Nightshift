// The overview that stays pinned in the log's channel on Discord: what's running, what waits for you, what
// comes next, how the last runs went and how much of your plan is used. Nightshift writes it itself, so it
// costs no tokens. Times are written in Discord's own way, which keeps counting on your phone, so the
// message only has to change when something has happened.
import { nextRun } from "./scheduler.ts";
import { currentPlan } from "./settings.ts";
import type { Db } from "./store/db.ts";
import type { LoadedRoutine } from "./store/routines.ts";
import type { ActiveRun, Provider, Run, Wait } from "./types.ts";

/** Few enough of each to fit in one message, however long the names are. */
const MOST = { now: 5, waiting: 3, next: 3, last: 4 };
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

export function boardText(db: Db, routines: LoadedRoutine[], paused: boolean, active: ActiveRun[]): string {
  const section = (title: string, lines: string[], most: number) => (lines.length ? `**${title}**\n${[...lines.slice(0, most), ...(lines.length > most ? [`- and ${lines.length - most} more`] : [])].join("\n")}` : "");
  const name = (r: Run) => `**${cut(r.routineName, 40)}**`;

  const now = active.map(({ run, wait }) => `- ${name(run)}: ${wait ? waitLine(wait) : `started ${at(run.startedAt ?? run.createdAt)}`}`);
  const waiting = db.inbox(1_000).filter((i) => i.answer === "pending").map((i) => `- ${cut(i.title, 80)}`);
  const ok = routines.flatMap((r) => (r.ok ? [r.routine] : []));
  const stuck = ok.filter((r) => db.pauseOf(r.id)).map((r) => `- **${cut(r.name, 40)}** is paused after failures`);
  const next = ok
    .flatMap((r) => {
      const time = db.pauseOf(r.id) ? null : nextRun(r);
      return time === null ? [] : [{ name: r.name, time }];
    })
    .sort((a, b) => a.time - b.time)
    .slice(0, MOST.next)
    .map((r) => `- **${cut(r.name, 40)}** ${at(r.time)}`);
  const last = db.recentRuns(20).filter((r) => r.endedAt).slice(0, MOST.last).map((r) => `- ${r.status === "succeeded" && r.needsUser ? "⚠️" : (MARKS[r.status] ?? "❌")} ${cut((r.status === "succeeded" ? r.headline : r.error) ?? r.status, 80)} (${cut(r.routineName, 40)}, ${at(r.endedAt!)})`);
  const limitsOf = (provider: Provider, who: string) => (currentPlan(db, Date.now(), provider)?.windows ?? []).filter((w) => LIMITS[w.name]).map((w) => `${bar(w.used)} ${who}${LIMITS[w.name]}: ${Math.round(w.used * 100)}% used, starts again ${at(w.resetsAt)}`);

  return [
    "🌙 **Nightshift, live**",
    paused ? "⏸️ Everything is paused." : "",
    section("Now", now, MOST.now) || "Nothing is running.",
    section("Waiting for you", [...waiting, ...stuck], MOST.waiting),
    section("Next", next, MOST.next),
    section("Latest", last, MOST.last),
    section("Your plan", [...limitsOf("claude", ""), ...limitsOf("codex", "Codex, ")], 4),
  ].filter(Boolean).join("\n\n");
}
