// Points out routines that waste tokens or keep getting stuck, going by their last runs.
// Nightshift works this out itself, so it uses no tokens, and it changes nothing.
import type { Db } from "./store/db.ts";
import type { LoadedRoutine } from "./store/routines.ts";
import type { Run } from "./types.ts";

const RUNS = 5;
/** Fewer questions than this in all isn't worth a rule. */
const FEWEST_ASKS = 3;

export interface Tip {
  id: string;
  name: string;
  text: string;
}

const total = (r: Run) => r.tokensIn + r.tokensOut;
const number = (n: number) => Math.round(n).toLocaleString("en-US");
const lastRuns = (n: number) => (n === 1 ? "its last run" : `its last ${n} runs`);

export function tips(routines: LoadedRoutine[], db: Db): Tip[] {
  const found: Tip[] = [];
  for (const loaded of routines) {
    if (!loaded.ok) continue;
    const { id, name, schedule } = loaded.routine;
    // One that never got to do anything, such as when the day's tokens were used up, says nothing about the routine.
    const runs = db.runsOf(id, RUNS * 3).filter((r) => r.endedAt && r.trigger !== "reply" && total(r)).slice(0, RUNS);
    if (!runs.length) continue;
    const add = (text: string) => found.push({ id, name, text });

    const cut = runs.filter((r) => r.status === "limit").length;
    if (cut) add(`${cut} of ${lastRuns(runs.length)} hit a limit before finishing. Raise that limit, or give it less to do at once.`);

    const asked = runs.flatMap((r) => db.events(r.id)).flatMap((e) => (e.kind === "asked" ? (/^Asked you about (\w+)/.exec(e.text)?.[1] ?? []) : []));
    if (asked.length >= Math.max(FEWEST_ASKS, runs.length)) {
      const times = (tool: string) => asked.filter((t) => t === tool).length;
      const most = asked.reduce((a, b) => (times(b) > times(a) ? b : a));
      add(`It stopped to ask you ${asked.length} times in ${lastRuns(runs.length)}, most often about ${most}. If you always say yes, a rule saves you the wait.`);
    }

    const [{ headline }] = runs;
    if (schedule && headline && runs.length === RUNS && runs.every((r) => r.status === "succeeded" && r.headline === headline && !r.needsUser && !r.changes)) {
      add(`${lastRuns(RUNS).replace("its", "Its")} all reported the same: "${headline}". Each took about ${number(runs.reduce((n, r) => n + total(r), 0) / RUNS)} tokens, so it may not need to run this often.`);
    }
  }
  return found;
}
