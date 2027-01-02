// For the tests of taking in pull requests: a source folder with real Git, its GitHub, a friend's clone and an installed
// Nightshift, all in temporary folders.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { TestContext } from "node:test";
import type { AgentEvents } from "../src/claude.ts";
import { APP_ROOT } from "../src/config.ts";
import { setStanding } from "../src/role.ts";
import { Runner, type RunnerDeps } from "../src/runner.ts";
import { Db } from "../src/store/db.ts";
import { Routines } from "../src/store/routines.ts";
import type { PullToTake } from "../src/take-in.ts";
import type { RunTools } from "../src/tools.ts";
import { type AskedBy, Updater } from "../src/updates.ts";
import { tempDir, tempPaths } from "./helpers.ts";

export const repo = "me/app";
export const ME = { id: 1, login: "me" };
export const FRIEND = { id: 2, login: "Friend" };
export const git = (at: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", "-c", "core.safecrlf=false", "-c", "core.symlinks=false", ...args], { cwd: at, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const LINES = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
export const code = (change: Record<number, string> = {}, end = "\n") => LINES.map((line, i) => change[i + 1] ?? line).join(end) + end;
export const PASSES = 'import { test } from "node:test";\ntest("fine", () => {});\n';

/** Every file of a folder except Git's own, with what's in it. */
export function everything(root: string): Record<string, string> {
  return Object.fromEntries((fs.readdirSync(root, { recursive: true, encoding: "utf8" })).filter((n) => !/^\.git(\\|\/|$)/.test(n) && fs.statSync(path.join(root, n)).isFile()).sort().map((n) => [n.replaceAll("\\", "/"), fs.readFileSync(path.join(root, n), "latin1")]));
}

/** A source folder that's level with main and has work that isn't committed, its GitHub, and a friend's clone. */
export function world() {
  const base = tempDir();
  const [source, remote, friend] = ["source", "remote.git", "friend"].map((n) => path.join(base, n));
  const write = (root: string, name: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  };
  const setVersion = (version: string) => {
    const manifest = { name: "nightshift-personal", version };
    write(source, "package.json", `${JSON.stringify(manifest, null, 2)}\n`);
    write(source, "package-lock.json", `${JSON.stringify({ ...manifest, packages: { "": manifest } }, null, 2)}\n`);
  };
  setVersion("1.0.0");
  write(source, ".gitignore", "server-watch/watch.json\nnode_modules/\n");
  write(source, "scripts/setup.ps1", "exit 0\n");
  write(source, "test/a.test.ts", PASSES);
  write(source, "src/code.ts", code());
  write(source, "src/windows.ts", code());
  write(source, "docs/guide.md", code());
  git(source, "init", "-q", "-b", "main");
  git(source, "add", ".");
  git(source, "commit", "-qm", "First");
  const first = git(source, "rev-parse", "HEAD");
  // Main goes on, so a branch from the first commit is stale.
  write(source, "src/later.ts", "later\n");
  git(source, "add", ".");
  git(source, "commit", "-qm", "Second");
  git(base, "clone", "-q", "--bare", source, remote);
  git(base, "clone", "-q", remote, friend);
  // Work that isn't committed, a new file, a private one, and one with the line ends of Windows.
  write(source, "src/code.ts", code({ 2: "my own work" }));
  write(source, "src/new.ts", "mine\n");
  write(source, "server-watch/watch.json", "private");
  write(source, "src/windows.ts", code({ 3: "mine too" }, "\r\n"));
  return {
    base, source, remote, friend, first, write, setVersion,
    main: git(source, "rev-parse", "HEAD"),
    /** The friend's branch with these files, as pull request 7. Null deletes one. */
    pull(files: Record<string, string | null>, from = "origin/main", more?: () => void): PullToTake {
      git(friend, "checkout", "-q", "--detach", from);
      for (const [name, text] of Object.entries(files)) text === null ? fs.rmSync(path.join(friend, name)) : write(friend, name, text);
      git(friend, "add", "-A", "-f");
      more?.();
      git(friend, "commit", "-qm", "A friend's change");
      git(friend, "push", "-qf", "origin", "HEAD:refs/pull/7/head");
      return { repo, number: 7, sha: git(friend, "rev-parse", "HEAD"), title: "Add a thing", author: "Friend", authorId: 2, base: "main" };
    },
  };
}
export type World = ReturnType<typeof world>;

/** A run of a pretend model. The test decides what it does and when it's done. */
export interface Attempt {
  events: AgentEvents;
  tools: RunTools;
  finish(): void;
}

/** An installed Nightshift with that source, whose installer only notes that it was asked. With "pretend", no run reaches a real model. */
export function nightshift(t: TestContext, w: World, { role = "main", pretend = false }: { role?: string; pretend?: boolean } = {}) {
  const addApp = (name: string, version: string) => {
    const app = path.join(w.base, name);
    w.write(app, "package.json", JSON.stringify({ name: "nightshift-personal", version }));
    for (const part of ["evidence", "progress"]) w.write(app, `src/preinstall-${part}.mjs`, fs.readFileSync(path.join(APP_ROOT, "src", `preinstall-${part}.mjs`), "utf8"));
    fs.mkdirSync(path.join(app, "runtime", "node"), { recursive: true });
    fs.copyFileSync(process.execPath, path.join(app, "runtime", "node", "node.exe"));
    fs.mkdirSync(path.join(app, "node_modules"));
    return app;
  };
  const paths = tempPaths();
  const db = new Db(paths.db);
  setStanding(db, role, repo);
  const routines = new Routines(paths);
  const attempts: Attempt[] = [];
  const runGemini: RunnerDeps["runGemini"] = (_, events, tools) => {
    const { promise, resolve } = Promise.withResolvers<string>();
    events.reached();
    attempts.push({ events, tools, finish: () => resolve("Done") });
    return { finished: promise, async stop() { resolve(""); } };
  };
  const token = `secret-token-${randomUUID()}`;
  const githubToken = () => token;
  const runner = new Runner({ paths, db, routines, githubToken, geminiKey: () => "mock-gemini-key", url: () => "http://127.0.0.1:9", ...(pretend && { runGemini }) } as RunnerDeps);
  const installs: { folder: string; files: Record<string, string>; fails: () => void }[] = [];
  const open: Updater[] = [];
  const start = (app: string) => {
    const updater = new Updater({
      paths, db, runner, routines, app, source: w.source, installed: true, remote: w.remote, githubToken,
      install: (folder) => new Promise((done) => installs.push({ folder, files: everything(w.source), fails: () => done(1) })),
    });
    open.push(updater);
    return (runner.updater = updater);
  };
  /** As the app does when it starts. */
  const begin = (app: string) => {
    for (const u of open) u.close();
    const updater = start(app);
    updater.started();
    updater.pulls.open();
    runner.release(); // the runner of a new process isn't held
    return updater;
  };
  const first = start(addApp("app-1", "1.0.0"));
  first.pulls.open();
  t.after(async () => {
    for (const u of open) u.close();
    await runner.shutdown();
    db.close();
  });
  const by: AskedBy = null;
  return {
    paths, db, routines, runner, installs, by, attempts, token, updater: first,
    /** As if the installer had put the new version in place of this one. */
    restartAs: (version: string, app = "app-2"): Updater => begin(addApp(app, version)),
    restart: (): Updater => begin(path.join(w.base, "app-1")),
    folders: () => (fs.existsSync(path.join(paths.data, "updates")) ? fs.readdirSync(path.join(paths.data, "updates")) : []),
  };
}

/** A pretend GitHub with pull request 7 by a friend. */
export function fakeGitHub(sha: string, main: string, change: object = {}) {
  const fake = {
    sent: [] as string[], bodies: [] as string[], pull: { number: 7, title: "Add a thing", state: "open", merged: false, mergeable: true, changed_files: 1, commits: 1, user: FRIEND as object, head: { sha, label: "Friend:thing", repo: { full_name: "Friend/app" } }, base: { ref: "main" }, ...change },
    /** What main has changed since the pull request began. */
    onMain: [] as string[], files: ["src/a.ts"],
    send: (async (url, init) => {
      const at = decodeURIComponent(new URL(String(url)).pathname).replace(`/repos/${repo}`, "");
      if ((init?.method ?? "GET") !== "GET") return fake.sent.push(at), fake.bodies.push(String(init?.body)), Response.json({ merged: true, id: fake.sent.length });
      const named = (names: string[]) => names.map((filename) => ({ filename, status: "modified", additions: 3, deletions: 1 }));
      const answers: Record<string, unknown> = { "": { default_branch: "main" }, "/user": ME, "/branches/main": { commit: { sha: main } }, "/pulls/7": fake.pull, "/pulls/7/files": named(fake.files), "/pulls/7/commits": [{ sha, author: ME, commit: {} }], [`/compare/${sha}...main`]: { files: named(fake.onMain) } };
      return at in answers ? Response.json(answers[at]) : new Response("{}", { status: 404 });
    }) as typeof fetch,
  };
  return fake;
}
