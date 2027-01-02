// Turns the schedule form into a cron expression and back into words.
export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const two = (n) => String(n).padStart(2, "0");
/** "07:45" the way this PC writes times. */
const clock = (time) => new Date(2026, 0, 1, ...time.split(":").map(Number)).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** Works out which form option a cron expression came from. Anything else is "custom". */
export function parseSchedule(cron) {
  const base = { kind: "manual", time: "09:00", day: "1", every: "60", cron: cron ?? "" };
  if (!cron) return base;
  // Agents tend to write MON or 7 where the form writes 1 or 0.
  const [days, ...rest] = cron.trim().split(/\s+/).reverse();
  cron = [...rest.reverse(), days.replace(/[a-z]{3}/gi, (d) => { const n = DAYS.findIndex((day) => day.slice(0, 3).toLowerCase() === d.toLowerCase()); return n < 0 ? d : n; }).replace(/^7$/, "0")].join(" ");
  let m;
  if ((m = /^\*\/(5|10|15|30) \* \* \* \*$/.exec(cron))) return { ...base, kind: "often", every: m[1] };
  if (cron === "0 * * * *") return { ...base, kind: "often", every: "60" };
  if ((m = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6])$/.exec(cron))) {
    const time = `${two(m[2])}:${two(m[1])}`;
    if (m[3] === "*") return { ...base, kind: "daily", time };
    if (m[3] === "1-5") return { ...base, kind: "weekdays", time };
    return { ...base, kind: "weekly", time, day: m[3] };
  }
  return { ...base, kind: "custom" };
}

export function toCron(s) {
  const [hour, minute] = s.time.split(":").map(Number);
  switch (s.kind) {
    case "manual": return null;
    case "often": return s.every === "60" ? "0 * * * *" : `*/${s.every} * * * *`;
    case "daily": return `${minute} ${hour} * * *`;
    case "weekdays": return `${minute} ${hour} * * 1-5`;
    case "weekly": return `${minute} ${hour} * * ${s.day}`;
    default: return s.cron.trim() || null;
  }
}

/** Everything that starts a routine, in one line. */
const AFTER = { finished: "finishes", needed: "needs you", failed: "fails" };
const NEWS = { issues: "a new issue", pulls: "a new pull request", updates: "news on an open pull request", failures: "a failed build" };
const onGitHub = ({ repo, events, from, people = [] }) => {
  const by = { named: `, by people who work on it or by ${people.join(", ") || "accounts you name"}`, anyone: ", by anyone" }[from] ?? "";
  return `on ${events.map((e) => NEWS[e]).join(" or ")} in ${repo || "a GitHub repository"}${by}`;
};
const onPc = (pc) => ({ idle: `when nobody has used this PC for ${pc.idleMinutes} minutes`, unlock: "when you unlock this PC", close: `when ${pc.program} closes`, crash: `when ${pc.program ?? "a program"} crashes` })[pc.event];

export function describeStart({ schedule, after, afterName, afterWhen, watch, pc, github, spare, web }) {
  const parts = [
    schedule && describeSchedule(schedule),
    after && `after ${afterName ?? "a routine that's gone"} ${AFTER[afterWhen ?? "finished"]}`,
    watch && `when ${watch.files ? `${watch.files} files` : "files"} change in ${watch.folder ?? "its own folder"}`,
    pc && onPc(pc),
    github && onGitHub(github),
    spare && "when there's plan left over",
    web && "when another program asks",
  ].filter(Boolean);
  const line = parts.join(", and ") || describeSchedule(null);
  return line[0].toUpperCase() + line.slice(1);
}

export function describeSchedule(cron) {
  const s = parseSchedule(cron);
  switch (s.kind) {
    case "manual": return "Only when you start it";
    case "often": return s.every === "60" ? "Every hour" : `Every ${s.every} minutes`;
    case "daily": return `Every day at ${clock(s.time)}`;
    case "weekdays": return `Weekdays at ${clock(s.time)}`;
    case "weekly": return `${DAYS[s.day]}s at ${clock(s.time)}`;
    default: return `Custom: ${cron}`;
  }
}
