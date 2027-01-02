import path from "node:path";
import { describeFailure } from "./preinstall-evidence.mjs";

// The evidence is only written once everything is done. This says what began, ended and failed as it happens, one line of
// JSON each, so that something is known when the tests have to be stopped (see stoppedTests in updates.ts).
export default async function* preinstallProgress(events) {
  const begun = new Set();
  const ended = new Set();
  const files = new Map();
  /** As the updater gave it, or null if it's a case inside a file. Node says it as it was typed or in full. */
  const fileOf = (name) => {
    const full = path.resolve(name);
    if (!files.has(full)) files.set(full, /\.test\.ts$/.test(full) ? path.relative(process.cwd(), full).split(path.sep).join("/") : null);
    return files.get(full);
  };
  const line = (what, more) => `${JSON.stringify({ at: Date.now(), what, ...more })}\n`;
  for await (const { type, data } of events) {
    const own = data?.nesting === 0 && data.name ? fileOf(data.name) : null;
    if (type === "test:dequeue" && own && !begun.has(own)) {
      begun.add(own);
      yield line("begin", { file: own });
    }
    if (type === "test:complete" && data.details?.passed === false && !data.todo && !["subtestsFailed", "cancelledByParent"].includes(data.details.error?.failureType)) {
      yield line("fail", { text: describeFailure(data) });
    }
    if (type === "test:complete" && !own) {
      const status = data.skip ? "skip" : data.todo ? "todo" : data.details?.passed ? "pass" : "fail";
      if (data.details?.type !== "suite" || status === "skip" || status === "todo") {
        yield line("result", { name: data.name.slice(0, 300), status });
      }
    }
    // A file's own summary comes when it's done, and one that couldn't be loaded only has its failure.
    const done = type === "test:summary" && data.file ? fileOf(data.file) : type === "test:complete" ? own : null;
    if (done && !ended.has(done)) {
      ended.add(done);
      yield line("end", { file: done });
    }
  }
}
