import { createHash } from "node:crypto";

// Keep the cases used in update verification recognizable. Other names can
// contain runtime values, so record a stable case ID instead of their text.
const verificationCases = new Set([
  "a fresh install, an update, and taking it off again",
  "it updates itself, and undoes an update that doesn't start",
  "a fresh install updates from a GitHub release",
  "development handoffs survive an idle self-update",
  "a new version that doesn't start is undone",
  "a single-file page recovers an exact long filename and its patch",
]);

export default async function* preinstallEvidence(events) {
  const counts = { pass: 0, fail: 0, skip: 0, todo: 0 };
  const verification = [];
  const other = [];
  for await (const { type, data } of events) {
    if (type !== "test:pass" && type !== "test:fail") continue;
    const status = data.skip ? "skip" : data.todo ? "todo" : type === "test:fail" ? "fail" : "pass";
    if (data.details?.type === "suite" && status !== "skip" && status !== "todo") continue;
    counts[status]++;
    if (verificationCases.has(data.name)) {
      if (verification.length < 12) verification.push(`${status} ${data.name}`);
    } else if (other.length < 16) {
      const id = createHash("sha256").update(data.name).digest("hex").slice(0, 12);
      other.push(`${status} case ${id}`);
    }
  }
  const rows = [...verification, ...other];
  const omitted = Object.values(counts).reduce((sum, count) => sum + count, 0) - rows.length;
  yield [
    `Preinstall outcomes: ${counts.pass} passed, ${counts.fail} failed, ${counts.skip} skipped, ${counts.todo} todo.`,
    ...rows,
    ...(omitted ? [`${omitted} more outcomes omitted.`] : []),
  ].join("\n");
}
