import { createHash } from "node:crypto";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";

// Together these have to stay below EVIDENCE_LIMIT in updates.ts, also with three bytes for every character.
const FAILURES = 5;
const NAME = 160;
const ERROR = 500;
const PLACE = 100;

// Keep the cases used in update verification recognizable. Other names can
// contain runtime values, so record a stable case ID instead of their text.
// A failed case always gets its name and error, because that's what has to be fixed.
const verificationCases = new Set([
  "a fresh install, an update, and taking it off again",
  "it updates itself, and undoes an update that doesn't start",
  "a fresh install updates from a GitHub release",
  "development handoffs survive an idle self-update",
  "a new version that doesn't start is undone",
  "a single-file page recovers an exact long filename and its patch",
]);

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);

/** One failed case: its name, its file, what went wrong, and where in Nightshift's own files. */
export function describeFailure(data, printed) {
  const error = data.details?.error;
  const cause = error?.cause ?? error;
  let message = String(cause?.message ?? cause ?? "No error was given.");
  // "fetch failed" and the like only say what happened in the error behind them.
  const behind = cause?.cause?.code ?? cause?.cause?.message;
  if (behind) message += ` (${behind})`;
  let stack = String(cause?.stack ?? "");
  // A file that fails as a whole only has its error in what it printed.
  if (/^test failed$/i.test(message) && printed) {
    message = /^(?:\w*Error|Uncaught)\b.*$/m.exec(printed)?.[0] ?? printed.trim().slice(-ERROR);
    stack = printed;
  }
  const file = data.file ? path.relative(process.cwd(), data.file).split(path.sep).join("/") : "";
  const at = /[\\/]((?:test|src)[\\/][^:()\n]+:\d+)/.exec(stack)?.[1].replaceAll("\\", "/");
  const name = clip(stripVTControlCharacters(data.name).replace(/\s+/g, " ").trim(), NAME);
  const lines = clip(stripVTControlCharacters(message).trim(), ERROR).split(/\r?\n/).filter((line) => line.trim());
  return [`fail ${name}${file ? ` (${clip(file, PLACE)})` : ""}`, ...lines.map((line) => `  ${line}`), ...(at ? [`  at ${clip(at, PLACE)}`] : [])].join("\n");
}

export default async function* preinstallEvidence(events) {
  const counts = { pass: 0, fail: 0, skip: 0, todo: 0 };
  const verification = [];
  const other = [];
  const failures = [];
  const cancelled = [];
  const printed = new Map();
  for await (const { type, data } of events) {
    // Node gives this path as it was typed, and the one of a failure in full.
    if (type === "test:stderr" && data.file) {
      const file = path.resolve(data.file);
      printed.set(file, ((printed.get(file) ?? "") + data.message).slice(-4_000));
    }
    if (type !== "test:pass" && type !== "test:fail") continue;
    const status = data.skip ? "skip" : data.todo ? "todo" : type === "test:fail" ? "fail" : "pass";
    const suite = data.details?.type === "suite" && status !== "skip" && status !== "todo";
    if (!suite) counts[status]++;
    if (status === "fail") {
      const why = data.details?.error?.failureType;
      // The case inside it that failed has the cause.
      if (why === "subtestsFailed") continue;
      (why === "cancelledByParent" ? cancelled : failures).push({ data, counted: !suite });
      continue;
    }
    if (suite) continue;
    if (verificationCases.has(data.name)) {
      if (verification.length < 12) verification.push(`${status} ${data.name}`);
    } else if (other.length < 16) {
      const id = createHash("sha256").update(data.name).digest("hex").slice(0, 12);
      other.push(`${status} case ${id}`);
    }
  }
  // Cases that only ended because another one did come last.
  const shown = [...failures, ...cancelled].slice(0, FAILURES);
  const more = failures.length + cancelled.length - shown.length;
  // Next to a failure, a row without a name says nothing.
  const rows = shown.length ? verification : [...verification, ...other];
  const omitted = Object.values(counts).reduce((sum, count) => sum + count, 0) - rows.length - shown.filter((f) => f.counted).length;
  yield [
    `Preinstall outcomes: ${counts.pass} passed, ${counts.fail} failed, ${counts.skip} skipped, ${counts.todo} todo.`,
    ...shown.map(({ data }) => describeFailure(data, data.file && printed.get(path.resolve(data.file)))),
    ...(more ? [`${more} more failures not shown.`] : []),
    ...rows,
    ...(omitted ? [`${omitted} more outcomes omitted.`] : []),
  ].join("\n");
}
