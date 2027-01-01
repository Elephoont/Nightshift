// Read-only git history for agents, held to the same file rules as everything else. Allowing "git log *"
// as a command wouldn't be: it can write files with --output, and git diff can read any file on the PC.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { findProgram } from "./config.ts";
import { FilePolicy, type PolicyContext } from "./policy.ts";
import { ValidationError } from "./store/validate.ts";

/** Your own git settings mustn't change what we get back, and no outside diff programs may run. */
const PLAIN = ["--no-ext-diff", "--no-textconv", "--no-renames", "--no-relative", "--submodule=short"];
const MAX_COMMITS = 100;
const MAX_FILES = 100;
const MAX_DIFF = 30_000;
const SKIPPED = /^(node_modules|\..*|bin|obj|dist|build|venv)$/i;

const findGit = () => findProgram("NIGHTSHIFT_GIT", null, (dir) => [path.join(dir, process.platform === "win32" ? "git.exe" : "git")]);

export function git(folder: string, args: string[], { input, minutes = 1 / 3, literal = true }: { input?: string; minutes?: number; literal?: boolean } = {}): Promise<string> {
  const exe = findGit();
  if (!exe) throw new ValidationError(["Git isn't installed where Nightshift can find it. Set NIGHTSHIFT_GIT to the full path of git.exe."]);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  // Your repository is only read. An agent can't change .git, but it could lay out an ordinary folder like
  // a bare repository with settings of its own, so those don't count as repositories here.
  const settings = ["safe.bareRepository=explicit", "core.fsmonitor=false", "core.quotePath=false", "log.showSignature=false", "color.ui=false"];
  const safe = ["-C", folder, "--no-pager", ...(literal ? ["--literal-pathspecs"] : []), ...settings.flatMap((s) => ["-c", s])];
  return new Promise((resolve, reject) => {
    const child = execFile(
      exe,
      [...safe, ...args],
      { cwd: path.dirname(exe), windowsHide: true, timeout: minutes * 60_000, maxBuffer: 50_000_000, env: { ...env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" } },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout);
        reject(new ValidationError([error.killed ? "Git took too long. Ask for less." : `Git said: ${(stderr || error.message).trim().slice(0, 500)}`]));
      },
    );
    child.stdin?.on("error", () => {}); // it ended early, which is reported above
    child.stdin?.end(input ?? "");
  });
}

/** Repositories just below a folder that holds several projects. */
function reposIn(folder: string, policy: FilePolicy, depth = 2): string[] {
  if (depth === 0) return [];
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((d) => {
    const at = path.join(folder, d.name);
    if (!d.isDirectory() || SKIPPED.test(d.name) || policy.canSkip(at)) return [];
    return fs.existsSync(path.join(at, ".git")) ? [at] : reposIn(at, policy, depth - 1);
  });
}

async function open(ctx: PolicyContext, folder: string | null) {
  const policy = new FilePolicy(ctx);
  const at = path.resolve(ctx.folder, folder ?? ".");
  const { action, reason } = policy.check(folder ?? ".", "read");
  if (action !== "allow") throw new ValidationError([`Refused: ${reason}.`]);
  if (!fs.statSync(at, { throwIfNoEntry: false })?.isDirectory()) throw new ValidationError([`There's no folder at ${at}.`]);
  const top = await git(at, ["rev-parse", "--show-toplevel"]).then((t) => path.resolve(t.trim()), (e: Error) => {
    if (!/not a git repository/i.test(e.message)) throw e;
    const repos = reposIn(at, policy).map((r) => path.relative(ctx.folder, r));
    throw new ValidationError([`${at} isn't in a git repository.${repos.length ? ` These folders are: ${repos.join(", ")}. Give one as "folder".` : ""}`]);
  });
  const visible = (file: string) => policy.check(path.join(top, file), "read").action === "allow";
  return { at, top, visible };
}

/** Lines of --numstat: added, removed and path, with "-" for binary files. */
function numstat(text: string): { file: string; change: string }[] {
  return [...text.matchAll(/^(\d+|-)\t(\d+|-)\t(.+)$/gm)].map(([, added, removed, file]) => ({ file, change: added === "-" ? "binary" : `+${added} -${removed}` }));
}

export async function gitLog(ctx: PolicyContext, { folder, since }: { folder: string | null; since: string | null }): Promise<string> {
  const from = since ?? "7 days ago";
  if (!/^[\w :.,/+-]+$/.test(from)) throw new ValidationError(['"since" must be a date or a time ago, such as 2026-12-01 or 3 days ago.']);
  const { at, visible } = await open(ctx, folder);
  const [status, log] = await Promise.all([
    git(at, ["status", "--porcelain=v1", "--branch", "--ignore-submodules=dirty", "--", "."]),
    git(at, [
      "log", "HEAD", "--branches", "--no-merges", ...PLAIN, "--numstat", `--since=${from}`, `--max-count=${MAX_COMMITS + 1}`,
      "--date=format-local:%Y-%m-%d %H:%M", "--format=%x1e%h%x1f%ad%x1f%an%x1f%D%x1f%B%x1f", "--", ".",
    ]).catch((e: Error) => {
      if (/unknown revision|bad revision|does not have any commits/i.test(e.message)) return ""; // nothing committed yet
      throw e;
    }),
  ]);

  let hidden = 0;
  const [branch, ...changes] = status.split("\n").filter(Boolean);
  const uncommitted = changes.filter((l) => visible(l.slice(3).split(" -> ").at(-1)!.replace(/^"|"$/g, "")) || (hidden++, false));
  const commits = log.split("\x1e").filter(Boolean).slice(0, MAX_COMMITS).flatMap((entry) => {
    const [hash, date, author, refs, message, stats] = entry.split("\x1f");
    const all = numstat(stats);
    const files = all.filter((f) => visible(f.file));
    if (all.length && !files.length) return hidden++, [];
    const [subject, ...body] = message.trim().split("\n");
    const lines = [`${hash} ${date} ${author}${refs ? ` (${refs})` : ""}: ${subject}`, ...body.filter((l) => l.trim()).slice(0, 6).map((l) => `    ${l.trim().slice(0, 200)}`), ...files.slice(0, 12).map((f) => `  ${f.change} ${f.file}`)];
    if (files.length > 12) lines.push(`  and ${files.length - 12} more files`);
    return [lines.join("\n")];
  });
  const more = log.split("\x1e").length - 1 > MAX_COMMITS;
  return [
    `Branch: ${branch.replace(/^## (No commits yet on )?/, "")}`,
    uncommitted.length ? `Not committed yet (M changed, A added, D deleted, ?? new):\n${uncommitted.slice(0, 50).map((l) => `  ${l}`).join("\n")}${uncommitted.length > 50 ? `\n  and ${uncommitted.length - 50} more` : ""}` : "Nothing is waiting to be committed.",
    commits.length ? `${more ? `The newest ${MAX_COMMITS} commits` : `${commits.length} commit${commits.length === 1 ? "" : "s"}`} since ${from}, on all local branches:\n\n${commits.join("\n\n")}` : `No commits since ${from}.`,
    ...(hidden ? [`${hidden} more only touch files you may not read, so they aren't shown.`] : []),
  ].join("\n\n");
}

export async function gitChanges(ctx: PolicyContext, { folder, commit, file }: { folder: string | null; commit: string | null; file: string | null }): Promise<string> {
  // No ranges, and nothing git could take for an option.
  if (commit && (!/^\w[\w./~^-]*$/.test(commit) || commit.includes(".."))) throw new ValidationError(['"commit" must be one commit, such as 1a2b3c4 or main~2.']);
  const { at, top, visible } = await open(ctx, folder);
  const id = commit && (await git(at, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${commit}^{commit}`]).catch(() => Promise.reject(new ValidationError([`There's no commit called "${commit}".`])))).trim();
  const show = (...args: string[]) => git(at, id ? ["show", "--first-parent", "-m", ...PLAIN, "--format=", ...args] : ["diff", "HEAD", ...PLAIN, "--ignore-submodules=dirty", ...args]);

  const wanted = file && [at, top].map((dir) => path.resolve(dir, file).toLowerCase());
  const all = numstat(await show("--numstat", id ?? "--", ...(id ? ["--"] : []), "."));
  const files = all.filter((f) => visible(f.file) && (!wanted || wanted.includes(path.resolve(top, f.file).toLowerCase())));
  const about = id ? await git(at, ["show", "--no-patch", "--date=format-local:%Y-%m-%d %H:%M", "--format=%h %ad %an%n%B", id]) : "Changes that aren't committed yet. New files that git doesn't know about aren't included.\n";
  const hidden = all.filter((f) => !visible(f.file)).length;
  const note = hidden ? `\n\n${hidden} more changed file${hidden === 1 ? " isn't" : "s aren't"} shown, because you may not read ${hidden === 1 ? "it" : "them"}.` : "";
  if (!files.length) return `${id && !hidden ? about.trim() + "\n\n" : ""}No changes to show.${note}`;
  const paths = files.slice(0, MAX_FILES).map((f) => path.join(top, f.file));
  const diff = await show(...(id ? [id] : []), "--", ...paths);
  const cut = diff.length > MAX_DIFF ? `${diff.slice(0, MAX_DIFF)}\n[Cut short. Give "file" to see one file.]` : diff;
  return `${about.trim()}\n\n${files.map((f) => `${f.change} ${f.file}`).join("\n")}\n\n${cut.trim()}${note}`;
}
