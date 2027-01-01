// The morning brief: what happened since the last one, and what's waiting for you. It's put together
// here from reports the routines already wrote, so it costs no tokens.
import { nextRun } from "./scheduler.ts";
import type { Db } from "./store/db.ts";
import type { Server } from "./servers.ts";
import type { LoadedRoutine } from "./store/routines.ts";
import type { BriefSettings, Run } from "./types.ts";

const DEFAULTS: BriefSettings = { enabled: true, time: "08:00", days: "weekdays" };
const DAY = 86_400_000;

export function briefSettings(db: Db): BriefSettings {
  return { ...DEFAULTS, ...JSON.parse(db.setting("brief") ?? "{}") };
}

/** Whether it's time, given when the last one went out. A PC that was off gets it late, on the same day. */
export function briefDue(s: BriefSettings, last: number, now: number): boolean {
  const [hour, minute] = s.time.split(":").map(Number);
  const at = new Date(now).setHours(hour, minute, 0, 0);
  const weekend = [0, 6].includes(new Date(now).getDay());
  return s.enabled && !(s.days === "weekdays" && weekend) && now >= at && last < at;
}

const line = (text: string) => text.replace(/\s+/g, " ").trim();
const named = (r: Run) => `[${line(r.routineName)}](#/runs/${r.id})`;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Returns null when there's nothing worth interrupting you for. */
export function buildBrief(db: Db, routines: LoadedRoutine[], since: number, now: number): { title: string; body: string } | null {
  // A run you've replied to is dealt with. What came of your reply is a run of its own.
  const done = db.runsEndedSince(since).filter((r) => !db.continuationOf(r.id));
  const waiting = db.inbox(1_000).filter((i) => i.answer === "pending");
  const ok = routines.flatMap((r) => (r.ok ? [r.routine] : []));

  const newest = [...new Map([...done].reverse().map((r) => [r.routineId, r])).values()].reverse();
  const asked = done.filter((r) => r.status === "succeeded" && r.needsUser);
  const failed = newest.filter((r) => ["failed", "limit", "interrupted"].includes(r.status));
  const fine = newest.filter((r) => r.status === "succeeded" && !asked.some((a) => a.routineId === r.routineId));

  const needs = [
    ...waiting.map((i) => (i.kind === "proposal" ? `[${line(i.title)}](#/routines/${i.about})` : `[${line(i.title)}](#/inbox)`)),
    ...asked.map((r) => `${named(r)}: ${line(r.headline ?? "wants an answer")}`),
    ...ok.filter((r) => db.pauseOf(r.id)).map((r) => `[${line(r.name)}](#/routines/${r.id}) is paused after repeated failures`),
    ...routines.flatMap((r) => (r.ok ? [] : [`[${r.id}](#/routines/${r.id}) can't run until its settings are fixed`])),
  ];
  const servers: Server[] = JSON.parse(db.setting("servers") ?? "[]");
  const down = servers.flatMap((s) => (s.lost ? [`Nothing heard from ${line(s.name)}`] : s.checks.filter((c) => c.told).map((c) => `${line(c.name)}: ${line(c.text)}`)));
  const well = servers.flatMap((s) => (s.lost ? [] : s.checks.filter((c) => c.ok).map((c) => line(c.name))));
  if (!needs.length && !done.length && !down.length) return null;

  const times = (r: Run) => done.filter((d) => d.routineId === r.routineId).length;
  const report = (r: Run) => `${named(r)}${times(r) > 1 ? ` (${times(r)} runs)` : ""}: ${line(r.status === "succeeded" ? (r.headline ?? "finished without a report") : (r.error ?? "didn't finish"))}`;
  const today = ok
    .map((r) => ({ r, at: db.pauseOf(r.id) ? null : nextRun(r) }))
    .filter((x): x is typeof x & { at: number } => x.at !== null && new Date(x.at).toDateString() === new Date(now).toDateString())
    .sort((a, b) => a.at - b.at)
    .map(({ r, at }) => `${new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} ${line(r.name)}`);

  const section = (title: string, items: string[]) => (items.length ? [`## ${title}\n\n${items.map((i) => `- ${i}`).join("\n")}`] : []);
  const body = [...section("Waiting for you", needs), ...section("Didn't finish", failed.map(report)), ...section("Finished", fine.map(report)), ...section("On your other PCs", [...down, ...(well.length ? [`Fine: ${well.join(", ")}`] : [])]), ...section("Still to come today", today)].join("\n\n");
  const summary = [needs.length && `${count(needs.length, "thing")} waiting for you`, failed.length && `${failed.length} didn't finish`, down.length && `${count(down.length, "problem")} on your other PCs`, !needs.length && !failed.length && !down.length && `${count(done.length, "run")}, nothing needs you`];
  return { title: `Your brief: ${summary.filter(Boolean).join(", ")}`, body };
}

/** Called on every tick of the scheduler. Returns true if a brief went to the inbox. */
export function sendBrief(db: Db, routines: () => LoadedRoutine[], now: number): boolean {
  const last = Number(db.setting("briefed") ?? 0);
  if (!last) return db.setSetting("briefed", String(now)), false; // first start: nothing to look back on yet
  if (!briefDue(briefSettings(db), last, now)) return false;
  db.setSetting("briefed", String(now));
  const brief = buildBrief(db, routines(), Math.max(last, now - 7 * DAY), now);
  if (brief) db.addInbox(null, "brief", brief.title, brief.body);
  return brief !== null;
}
