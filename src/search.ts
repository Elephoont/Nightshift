// Lists and searches files for agents, showing only what their rules let them read.
// It runs in a worker thread, so a huge folder or a slow pattern can't hold up the app.
import fs from "node:fs";
import path from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { FilePolicy, type PolicyContext, realPath } from "./policy.ts";

const TIME_LIMIT = 20_000;
const MAX_LISTED = 400;
const MAX_MATCHES = 100;
const MAX_FILES = 50_000;
const MAX_SIZE = 1_000_000;
/** Folders full of files that programs write for themselves. */
export const SKIPPED = new Set(["node_modules", ".git", ".vs", ".next", ".venv", "venv", "__pycache__", "obj", "coverage"]);

export interface SearchRequest {
  ctx: PolicyContext;
  /** Relative to the working folder. Null means the working folder. */
  folder: string | null;
  /** A file name pattern, such as *.ts or src/**\/*.ts. */
  pattern: string | null;
  /** A regular expression to look for. Null lists the files instead. */
  text: string | null;
}

export function search(request: SearchRequest): Promise<string> {
  return new Promise((resolve, reject) => {
    // What a browser may open says nothing about files, and a function in it can't be copied to a worker.
    const { browser: _, ...ctx } = request.ctx;
    const worker = new Worker(new URL(import.meta.url), { workerData: { ...request, ctx } satisfies SearchRequest });
    const timer = setTimeout(() => {
      resolve("That took too long and was stopped. Try a smaller folder or a simpler pattern.");
      void worker.terminate();
    }, TIME_LIMIT);
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", () => (clearTimeout(timer), resolve("The search ended without an answer.")));
  });
}

const WILDCARDS: Record<string, string> = { "**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]" };

/** Handles *, **, ? and a choice such as {ts,js}. A choice inside another one isn't supported. */
function translate(glob: string): string {
  return glob.replace(/\{[^{}]*,[^{}]*\}|\*\*\/|\*\*|\*|\?|[.+^${}()|[\]]/g, (m) =>
    m.length > 1 && m[0] === "{" ? `(?:${m.slice(1, -1).split(",").map(translate).join("|")})` : (WILDCARDS[m] ?? `\\${m}`),
  );
}

export const globToRegExp = (glob: string): RegExp => new RegExp(`^${translate(glob)}$`, "i");

function run({ ctx, folder, pattern, text }: SearchRequest): string {
  const policy = new FilePolicy(ctx);
  const start = path.resolve(ctx.folder, folder ?? ".");
  const bad = policy.precheck(folder ?? ".");
  if (bad) return `Refused: ${bad.reason}.`;
  if (policy.canSkip(realPath(start))) return `Refused: ${policy.check(folder ?? ".", "read").reason}.`;
  let looksFor: RegExp | null = null;
  try {
    looksFor = text === null ? null : new RegExp(text, "i");
  } catch (e) {
    return `That isn't a valid regular expression: ${(e as Error).message}`;
  }
  const glob = pattern ? globToRegExp(pattern.replaceAll("\\", "/")) : null;
  const byPath = pattern?.includes("/") || pattern?.includes("\\");

  const own = realPath(ctx.folder);
  const root = realPath(start);
  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) return `There's no folder at ${folder ?? ctx.folder}.`;
  const show = (file: string) => {
    const rel = path.relative(own, file);
    return rel.startsWith("..") || path.isAbsolute(rel) ? file : rel;
  };

  const lines: string[] = [];
  let seen = 0;
  let more = 0;
  let needsAsking = 0;
  let closed = false;
  const skipped = new Set<string>();
  const limit = looksFor ? MAX_MATCHES : MAX_LISTED;
  const folders = [root];
  while (folders.length && seen < MAX_FILES) {
    const dir = folders.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      continue; // Windows won't let us look in here
    }
    const inside: string[] = [];
    for (const entry of entries) {
      const at = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIPPED.has(entry.name.toLowerCase())) skipped.add(entry.name);
        else if (policy.canSkip(at)) closed = true;
        else inside.push(at);
        continue;
      }
      if (!entry.isFile()) continue; // links could lead anywhere, so they aren't followed
      seen++;
      if (glob && !glob.test(byPath ? path.relative(root, at).replaceAll("\\", "/") : entry.name)) continue;
      const { action } = policy.checkReal(at, "read");
      if (action === "ask") needsAsking++;
      if (action === "refuse") closed = true;
      if (action !== "allow") continue;
      if (!looksFor) {
        if (lines.length < limit) lines.push(show(at));
        else more++;
        continue;
      }
      let content: string;
      try {
        if (fs.statSync(at).size > MAX_SIZE) continue;
        content = fs.readFileSync(at, "utf8");
      } catch {
        continue;
      }
      if (content.slice(0, 8_000).includes("\0")) continue; // not a text file
      content.split("\n").forEach((line, i) => {
        if (!looksFor.test(line)) return;
        if (lines.length < limit) lines.push(`${show(at)}:${i + 1}: ${line.trim().slice(0, 240)}`);
        else more++;
      });
    }
    folders.push(...inside.reverse());
  }

  const notes = [
    more && `${more} more not shown. Narrow it down to see them.`,
    seen >= MAX_FILES && `Stopped after looking at ${MAX_FILES} files.`,
    needsAsking && `${needsAsking} more need the user's approval, so they aren't included. Open one with Read to ask.`,
    // Without this, a folder you may not see into looks empty.
    closed && "Some files or folders were left out, because your rules don't let you read them.",
    skipped.size && `Didn't look inside: ${[...skipped].join(", ")}.`,
  ].filter(Boolean);
  return [lines.length ? lines.join("\n") : looksFor ? "No matches." : "No files.", ...(notes.length ? ["", ...notes] : [])].join("\n");
}

if (!isMainThread && workerData?.ctx) parentPort!.postMessage(run(workerData));
