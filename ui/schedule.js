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

const joinWords = (items) => (items.length <= 1 ? items[0] ?? "" : items.length === 2 ? `${items[0]} and ${items[1]}` : `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`);

function normalizeDow(part) {
  return part.replace(/[a-z]{3}/gi, (d) => {
    const n = DAYS.findIndex((day) => day.slice(0, 3).toLowerCase() === d.toLowerCase());
    return n < 0 ? d : String(n);
  }).replace(/\b7\b/g, "0");
}

function parseNums(field, min, max) {
  if (/^\d+$/.test(field)) {
    const n = Number(field);
    return n >= min && n <= max ? [n] : null;
  }
  if (/^\d+(,\d+)+$/.test(field)) {
    const nums = [...new Set(field.split(",").map(Number))].sort((a, b) => a - b);
    return nums.every((n) => n >= min && n <= max) ? nums : null;
  }
  return null;
}

function describeDow(raw) {
  if (raw === "*") return "Every day";
  const norm = normalizeDow(raw);
  if (norm === "1-5") return "Weekdays";
  if (norm === "0,6" || norm === "6,0") return "Weekends";
  if (/^[0-6]-[0-6]$/.test(norm)) {
    const [a, b] = norm.split("-").map(Number);
    return a < b ? `${DAYS[a]}s through ${DAYS[b]}s` : null;
  }
  const nums = parseNums(norm, 0, 6);
  if (!nums) return null;
  if (nums.length === 2 && nums[0] === 0 && nums[1] === 6) return "Weekends";
  if (nums.length === 5 && nums.join(",") === "1,2,3,4,5") return "Weekdays";
  return joinWords(nums.map((d) => `${DAYS[d]}s`));
}

const atMinutes = (mins) => (mins.length === 1 && mins[0] === 0 ? "" : ` at ${joinWords(mins.map((m) => `:${two(m)}`))}`);

function describeCustom(raw) {
  const parts = raw.trim().split(/\s+/);
  if (parts.length !== 5) return "Custom schedule";
  const [minRaw, hourRaw, dom, month, dowRaw] = parts;
  if (dom !== "*" || month !== "*") return "Custom schedule";
  const dayLabel = describeDow(dowRaw);
  if (!dayLabel) return "Custom schedule";
  const dayPrefix = dayLabel === "Every day" ? "" : `${dayLabel} `;
  const lowerDay = dayLabel === "Every day" ? "" : `${dayLabel[0].toLowerCase()}${dayLabel.slice(1)} `;

  let m;
  if ((m = /^\*\/(\d{1,2})$/.exec(minRaw)) && hourRaw === "*") {
    const step = Number(m[1]);
    if (step >= 1 && step <= 59) return step === 1 ? `${dayPrefix}${dayPrefix ? "e" : "E"}very minute` : `${dayPrefix}${dayPrefix ? "e" : "E"}very ${step} minutes`;
    return "Custom schedule";
  }

  const mins = parseNums(minRaw, 0, 59);
  if (!mins) return "Custom schedule";

  if (hourRaw === "*") {
    return `${dayPrefix}${dayPrefix ? "e" : "E"}very hour${atMinutes(mins)}`;
  }

  if ((m = /^\*\/(\d{1,2})$/.exec(hourRaw))) {
    const step = Number(m[1]);
    if (step >= 1 && step <= 23) return `${dayPrefix}${dayPrefix ? "e" : "E"}very ${step === 1 ? "hour" : `${step} hours`}${atMinutes(mins)}`;
    return "Custom schedule";
  }

  const hours = parseNums(hourRaw, 0, 23);
  if (hours) {
    const times = [];
    for (const h of hours) for (const min of mins) times.push(clock(`${two(h)}:${two(min)}`));
    return `${dayLabel} at ${joinWords(times)}`;
  }

  if ((m = /^(\d{1,2})-(\d{1,2})(?:\/(\d{1,2}))?$/.exec(hourRaw)) && mins.length === 1) {
    const [start, end, step] = [Number(m[1]), Number(m[2]), m[3] ? Number(m[3]) : 1];
    if (start >= 0 && start <= end && end <= 23 && step >= 1 && step <= 23) {
      const from = clock(`${two(start)}:${two(mins[0])}`);
      const to = clock(`${two(end)}:${two(mins[0])}`);
      const every = step === 1 ? "every hour" : `every ${step} hours`;
      return `${lowerDay ? `${dayLabel} ${every}` : every[0].toUpperCase() + every.slice(1)} from ${from} to ${to}`;
    }
  }

  return "Custom schedule";
}

export function describeSchedule(cron) {
  const s = parseSchedule(cron);
  switch (s.kind) {
    case "manual": return "Only when you start it";
    case "often": return s.every === "60" ? "Every hour" : `Every ${s.every} minutes`;
    case "daily": return `Every day at ${clock(s.time)}`;
    case "weekdays": return `Weekdays at ${clock(s.time)}`;
    case "weekly": return `${DAYS[s.day]}s at ${clock(s.time)}`;
    default: return describeCustom(cron);
  }
}
