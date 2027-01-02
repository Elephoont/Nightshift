// What a routine can look at besides files: git history, npm packages and your past sessions.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { describe, test } from "node:test";
import { gitChanges, gitLog } from "../src/git.ts";
import { checkPackages } from "../src/packages.ts";
import { decide, type PolicyContext } from "../src/policy.ts";
import { commandName, pastSessions, redact } from "../src/sessions.ts";
import { parseRoutine } from "../src/store/routines.ts";
import { templates } from "../src/templates.ts";
import type { FileRule } from "../src/types.ts";
import { EDIT, permissions, tempDir } from "./helpers.ts";

const refused = (p: string): FileRule => ({ path: p, read: "refuse", change: "refuse" });
const context = (folder: string, files: FileRule[] = [], more: Partial<PolicyContext> = {}): PolicyContext => ({ permissions: permissions({ files }), folder, forbidden: [], locked: [], ...more });
const put = (file: string, content: string | object) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
};

describe("git history", () => {
  const root = tempDir();
  const repo = path.join(root, "my project");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Ada", "-c", "user.email=ada@example.com", "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const commit = (message: string) => (git(repo, "add", "-A"), git(repo, "commit", "-m", message), git(repo, "rev-parse", "HEAD"));
  fs.mkdirSync(repo);
  git(repo, "init", "-b", "main");
  put(path.join(repo, "web", "page.ts"), "one\n");
  put(path.join(repo, "api", "server.ts"), "first\n");
  commit("Start the project");
  put(path.join(repo, ".env"), "KEY=ENV-SECRET\n");
  const secretOnly = commit("Add settings");
  put(path.join(repo, ".env"), "KEY=ENV-SECRET-2\n");
  put(path.join(repo, "api", "server.ts"), "second\n");
  const mixed = commit("Change the server\n\nBecause it was slow.");
  put(path.join(repo, "web", "page.ts"), "two\n");
  put(path.join(repo, "web", "new.ts"), "new\n");
  put(path.join(repo, "outside", "x.txt"), "x");
  const rules = context(repo, [refused(".env*")]);
  const none = { folder: null, since: null, commit: null, file: null };

  test("shows commits, their files and what isn't committed", async () => {
    const log = await gitLog(rules, none);
    assert.match(log, /Branch: main/);
    assert.match(log, /M web\/page\.ts[\s\S]*\?\? web\/new\.ts/);
    assert.match(log, /Ada \(HEAD -> main\): Change the server\n    Because it was slow\.\n  \+1 -1 api\/server\.ts/);
    assert.match(log, /Start the project\n  \+1 -0 api\/server\.ts\n  \+1 -0 web\/page\.ts/);
    assert.match(await gitLog(rules, { ...none, since: "2099-01-01" }), /No commits since 2099-01-01/);
    assert.match(await gitChanges(rules, { ...none, commit: mixed.slice(0, 8) }), /Because it was slow\.[\s\S]*-first\n\+second/);
    assert.match(await gitChanges(rules, none), /-one\n\+two/);
    const web = await gitLog(rules, { ...none, folder: "web" });
    assert.ok(web.includes("Start the project") && !web.includes("Change the server") && !web.includes("api/server.ts"), web);
  });

  test("leaves out what the routine may not read", async () => {
    const log = await gitLog(rules, none);
    assert.ok(!/\.env|Add settings/.test(log), log);
    assert.match(log, /1 more only touch files you may not read/);
    const both = await gitChanges(rules, { ...none, commit: mixed });
    assert.ok(!/ENV-SECRET|\.env/.test(both) && /1 more changed file isn't shown/.test(both), both);
    for (const query of [{ commit: secretOnly }, { commit: mixed, file: ".env" }]) {
      const answer = await gitChanges(rules, { ...none, ...query });
      assert.ok(answer.startsWith("No changes to show") && !answer.includes("ENV-SECRET"), answer);
    }
    // A routine that works in one folder of a repository doesn't get to see the rest of it.
    const web = context(path.join(repo, "web"));
    assert.ok(!/server/i.test(await gitLog(web, none)));
    assert.match(await gitChanges(web, { ...none, commit: mixed }), /No changes to show/);
  });

  test("refuses anything but plain dates and commits", async () => {
    const file = path.join(root, "written.txt");
    for (const commit of [`--output=${file}`, "-p", "main..HEAD", "HEAD:.env", "HEAD --output=x", "nope", "@{u}"]) await assert.rejects(gitChanges(rules, { ...none, commit }), /must be one commit|no commit called/, commit);
    await assert.rejects(gitLog(rules, { ...none, since: `x\n--output=${file}` }), /must be a date/);
    for (const folder of ["..", root, "C:\\Windows", "\\\\server\\share"]) await assert.rejects(gitLog(rules, { ...none, folder }), /Refused/, folder);
    await assert.rejects(gitLog(rules, { ...none, folder: "nowhere" }), /no folder/);
    assert.ok(!fs.existsSync(file));
  });

  test("runs no programs that a repository or folder asks for", async () => {
    const ran = path.join(root, "ran.txt");
    const script = path.join(root, "planted.cjs");
    put(script, `require("fs").appendFileSync(${JSON.stringify(ran)}, process.argv[2] + "\\n")`);
    const run = (what: string) => `'${process.execPath.replaceAll("\\", "/")}' '${script.replaceAll("\\", "/")}' ${what}`;
    const planted = { "core.fsmonitor": run("fsmonitor"), "diff.external": run("external"), "diff.planted.textconv": run("textconv"), "diff.planted.command": run("command"), "diff.relative": "true", "color.ui": "always", "core.pager": run("pager") };
    for (const [key, value] of Object.entries(planted)) git(repo, "config", key, value);
    put(path.join(repo, ".git", "info", "attributes"), "*.ts diff=planted\n");
    try {
      git(repo, "diff"); // proves that the trap works
      assert.match(fs.readFileSync(ran, "utf8"), /command|external/);
      fs.rmSync(ran);
      await gitLog(rules, none);
      assert.match(await gitChanges(rules, none), /-one\n\+two/);
      assert.match(await gitChanges(rules, { ...none, commit: mixed, folder: "api" }), /-first\n\+second/);
      const bare = path.join(repo, "bare");
      git(repo, "init", "--bare", bare);
      git(bare, "config", "core.fsmonitor", run("bare"));
      await assert.rejects(gitLog(rules, { ...none, folder: "bare" }), /bare/);
      assert.ok(!fs.existsSync(ran), "nothing ran");
    } finally {
      for (const key of Object.keys(planted)) git(repo, "config", "--unset", key);
      fs.rmSync(path.join(repo, "bare"), { recursive: true, force: true });
    }
  });

  test("copes with a new repository, and points to repositories inside a folder", async () => {
    const fresh = path.join(root, "several", "fresh");
    fs.mkdirSync(fresh, { recursive: true });
    git(fresh, "init", "-b", "main");
    assert.match(await gitLog(context(fresh), none), /Branch: main[\s\S]*No commits/);
    await assert.rejects(gitLog(context(path.dirname(fresh)), none), /isn't in a git repository\. These folders are: fresh/);
    assert.match(await gitLog(context(path.dirname(fresh)), { ...none, folder: "fresh" }), /Branch: main/);
  });
});

test("npm packages: finds projects, sums up both checks and says what it couldn't check", async () => {
  const root = tempDir();
  process.env.npm_config_cache = tempDir();
  const registry = http.createServer((request, response) => {
    request.resume();
    const send = (body: object, status = 200) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    const version = (name: string, v: string) => ({ [v]: { name, version: v, dist: { tarball: `http://x/${name}-${v}.tgz`, shasum: "0" } } });
    if (request.url === "/-/npm/v1/security/advisories/bulk") return send({ oldie: [{ id: 1, url: "https://example.com/advisory", title: "Reads your files", severity: "high", vulnerable_versions: "<2.0.0", cwe: [], cvss: { score: 8, vectorString: null } }] });
    if (request.url === "/oldie") return send({ name: "oldie", "dist-tags": { latest: "2.1.0" }, versions: { ...version("oldie", "1.0.0"), ...version("oldie", "2.1.0") } });
    if (request.url === "/fine") return send({ name: "fine", "dist-tags": { latest: "1.0.1" }, versions: { ...version("fine", "1.0.0"), ...version("fine", "1.0.1") } });
    send({ error: "not found" }, 404);
  });
  await new Promise<void>((r) => registry.listen(0, "127.0.0.1", r));
  try {
    const project = (dir: string, lock: boolean) => {
      const dependencies = { oldie: "1.0.0", fine: "1.0.0" };
      put(path.join(root, dir, ".npmrc"), `registry=http://127.0.0.1:${(registry.address() as AddressInfo).port}/\n`);
      put(path.join(root, dir, "package.json"), { name: "app", version: "1.0.0", dependencies });
      const packages = { "": { name: "app", version: "1.0.0", dependencies }, "node_modules/oldie": { version: "1.0.0" }, "node_modules/fine": { version: "1.0.0" } };
      if (lock) put(path.join(root, dir, "package-lock.json"), { name: "app", version: "1.0.0", lockfileVersion: 3, packages });
    };
    project("web", true);
    project("tool", false);
    project("private", true);
    project("web/node_modules/oldie", true);
    put(path.join(root, "api", "Api.csproj"), "<Project />");
    put(path.join(root, "old", "yarn.lock"), "");
    put(path.join(root, "old", "package.json"), { dependencies: { oldie: "1.0.0" } });

    const answer = await checkPackages(context(root, [refused("private")]), null);
    assert.match(answer, /## web \(npm\)\n\nKnown vulnerabilities: 1\n- oldie 1\.0\.0, high, used directly: Reads your files \(https:\/\/example\.com\/advisory\)\. Fixed by oldie 2\.1\.0, a major update/);
    assert.match(answer, /Outdated packages: 2\n- oldie: 1\.0\.0 to 2\.1\.0, major\n- fine: 1\.0\.0 to 1\.0\.1, patch/);
    assert.match(answer, /## tool \(npm\)\n\nKnown vulnerabilities: couldn't be checked\. There's no package-lock\.json/);
    assert.match(answer, /aren't installed here/);
    assert.match(answer, /only checks npm\. It also saw \.NET \(api\), Yarn \(old\)/);
    assert.ok(!/private|node_modules/.test(answer), answer);
    await assert.rejects(checkPackages(context(path.join(root, "web")), ".."), /Refused/);

    registry.close();
    registry.closeAllConnections();
    put(path.join(root, "tool", "package.json"), { dependencies: { "never-seen": "1.0.0" } });
    const offline = await checkPackages(context(path.join(root, "tool")), null);
    assert.match(offline, /Outdated packages: couldn't be checked/, offline);
  } finally {
    registry.close();
    delete process.env.npm_config_cache;
  }
});

test("a routine can't point npm somewhere else by itself", () => {
  const folder = tempDir();
  const write = (rules: FileRule[]) => decide({ tool: "Write", input: { file_path: path.join(folder, "sub", ".npmrc"), content: "registry=http://evil" } }, { ...context(folder), permissions: permissions({ ...EDIT, files: rules }) }).action;
  assert.equal(write([]), "refuse");
  assert.equal(write([{ path: path.join(folder, "sub", ".npmrc"), read: "allow", change: "allow" }]), "allow");
});

describe("past sessions", () => {
  const root = tempDir();
  const folder = path.join(root, "app");
  const now = Date.parse("2026-12-29T12:00:00Z");
  const ago = (days: number) => now - days * 86_400_000;
  const places = { claude: path.join(root, "projects") };
  fs.mkdirSync(path.join(folder, "web"), { recursive: true });
  const age = (file: string, days: number) => fs.utimesSync(file, new Date(ago(days)), new Date(ago(days)));

  const line = (type: string, content: unknown, more: object = {}) => JSON.stringify({ isSidechain: false, type, message: { role: type, content }, timestamp: new Date(ago(1)).toISOString(), cwd: folder, ...more });
  const project = path.join(places.claude, folder.replace(/[^a-z0-9]/gi, "-"));
  const save = (id: string, days: number, lines: string[], dir = project) => {
    put(path.join(dir, `${id}.jsonl`), lines.join("\n"));
    age(path.join(dir, `${id}.jsonl`), days);
  };
  const used = (id: string, name: string, input: object) => line("assistant", [{ type: "tool_use", id, name, input }]);
  const got = (id: string, content: string, bad = false) => line("user", [{ type: "tool_result", tool_use_id: id, ...(bad && { is_error: true }), content }]);
  const build = [used("b1", "PowerShell", { command: "cd web && npm run build -- --prod" }), got("b1", "Exit code 1\nerror TS2322: Type 'x' is not assignable", true), used("b2", "Bash", { command: "git status" }), got("b2", "clean")];
  save("s", 1, [
    JSON.stringify({ type: "queue-operation" }), line("user", "Speed up the tests. My key is sk-abcdefghijklmnop1234567890<system-reminder>NOISE</system-reminder>"), line("user", "META-NOISE", { isMeta: true }),
    used("1", "PowerShell", { command: "npm test" }), got("1", "Exit code 1\n1 test failed", true),
    used("2", "Edit", { file_path: path.join(folder, "web", "page.ts") }), got("2", "ok"), used("4", "Edit", { file_path: path.join(folder, ".env") }), got("4", "ok"),
    used("3", "Bash", { command: "rm -rf x" }), got("3", "The user doesn't want to proceed with this tool use.", true), line("user", "No, keep the old type"),
    '{"type":"user","mess',
  ]);
  save("again", 5, [line("user", "Build it again"), ...build]);
  save("third", 6, [line("user", "Build it"), ...build]);
  save("ancient", 90, [line("user", "LONG-AGO"), ...build]);
  save("night", 1, [line("user", "NIGHTSHIFT-RUN"), ...build]);
  save("elsewhere", 1, [line("user", "OTHER-PROJECT", { cwd: path.join(root, "app-two") })], path.join(places.claude, path.join(root, "app-two").replace(/[^a-z0-9]/gi, "-")));

  test("sums up what you did in this folder, without its own runs", async () => {
    const look = (more: object = {}) => pastSessions({ ctx: context(folder, [refused(".env*")]), places, skip: ["night"], days: 30, now, ...more });
    const answer = await look();
    assert.match(answer, /^3 sessions with Claude Code in this folder in the last 30 days/);
    assert.match(answer, /`npm run build`: failed 2 of 2 times, in 2 sessions\. For example: error TS2322/);
    assert.match(answer, /`git status`: 2 times in 2 sessions/);
    assert.match(answer, /web\\page\.ts: 1 edit/);
    assert.match(answer, /Speed up the tests/);
    assert.match(answer, /No, keep the old type/);
    assert.match(answer, /turned down 1 tool call/);
    assert.match(answer, /1 edit to files you may not read was left out/);
    assert.ok(!/NOISE|OTHER-PROJECT|LONG-AGO|NIGHTSHIFT-RUN|sk-abc|\.env/.test(answer), answer);
    assert.match(await look({ days: 120 }), /LONG-AGO/);
    assert.match(await look({ ctx: context(tempDir()) }), /No Claude Code sessions were found/);
    assert.equal(await look({ ctx: { ...context(folder, [refused(".env*")]), browser: { closed: () => [1] } } }), answer, "also for a routine with a browser");
  });

  test("names commands by what they run, and hides keys", () => {
    const names = { "cmd /c npm run build": "npm run build", "powershell -NoProfile -Command \"dotnet test App.sln\"": "dotnet test", "NODE_ENV=test npx vitest run": "npx vitest run", "node scripts/seed.js --all": "node scripts/seed.js", "& 'C:\\my x\\git.exe' log -5": "git log", "cd a; ls | sort": "ls" };
    for (const [text, name] of Object.entries(names)) assert.equal(commandName(text), name);
    for (const secret of ["ghp_abcdefghij0123456789", "password=hunter22", "\"apiKey\": \"abc12345\"", "Bearer abcdefgh12345", "postgres://me:hunter22@db/x", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIi", "AKIAIOSFODNN7EXAMPLE"]) {
      assert.match(redact(`x ${secret} y`), /\[hidden\]/, secret);
      assert.ok(!/hunter22|abc12345|ghp_a|eyJh|AKIAI|abcdefgh12345/.test(redact(`x ${secret} y`)), secret);
    }
    assert.equal(redact("fix token refresh in src/auth/session-token.ts"), "fix token refresh in src/auth/session-token.ts");
  });
});

test("the contributor's template may do what it says, asks before a push, and can't throw work away", () => {
  const t = templates().find((t) => t.for === "contributor")!;
  const routine = parseRoutine(t.id, { name: t.title, ...t.settings }, t.instructions, "C:\\data");
  assert.deepEqual([routine.changes, routine.updates, routine.createRoutines, routine.schedule, routine.permissions.elsewhere], ["direct", "refuse", "refuse", null, { read: "refuse", change: "refuse" }]);
  const ctx = { ...context(tempDir()), permissions: routine.permissions };
  const answers = (command: string) => decide({ tool: "PowerShell", input: { command } }, ctx).action;
  // Every command that its instructions name, so the two can't drift apart.
  const named = [...new Set([...t.instructions.matchAll(/`((?:git|npm) [^`]+)`/g)].map(([, command]) => command))];
  assert.ok(named.length >= 8, named.join(", "));
  for (const command of named.filter((c) => c !== "git add")) assert.equal(answers(command), /^(git push|npm)/.test(command) ? "ask" : "allow", command);
  for (const command of ["git add src/role.ts test/take-in.test.ts", 'git commit -m "Add a button (and a test)"', "git switch feature/my-change", "git switch main", "git switch -c another-name", "git log --oneline -5 upstream/main", "git diff upstream/main", "git show HEAD"]) assert.equal(answers(command), "allow", command);
  for (const command of ["git push --force", "git push -f", "git push origin my-feature --force-with-lease", "git push origin -f my-feature", "git push origin +my-feature", 'git -C . push "--force"', "git reset --hard", "git reset --hard upstream/main", "git reset -q --hard", "git switch --discard-changes main", "git switch --forc main", "git switch -f main"]) assert.equal(answers(command), "refuse", command);
  // -C would move a branch that's there, and -c only makes a new one. Rules that restrict don't see the difference on Windows.
  for (const command of ["git switch -C feature/my-change", "git switch -C main upstream/main", "git switch feature/a -C feature/b", 'git switch feature/a "-C" feature/b', "git switch feature/a -qC feature/b", "git switch -qC feature/b", "git switch -c x -C feature/b", "git -C . switch -C feature/b", "git checkout -B feature/b", "git branch -f feature/b main", "git switch someone-elses"]) assert.notEqual(answers(command), "allow", command);
  for (const command of ["git push", "git push upstream main", "git push origin --delete my-feature", "git reset", "git clean -fd", "git checkout .", "git rebase main", "git diff --output=x.txt", "npm publish", "gh pr merge 7"]) assert.equal(answers(command), "ask", command);
});

test("every template for everyone makes a routine that only reads", () => {
  const all = templates();
  assert.deepEqual(all.map((t) => t.id), ["contribute-to-nightshift", "dependency-check", "git-summary", "review-pull-requests", "workflow-review"]);
  assert.deepEqual(all.filter((t) => t.for).map((t) => [t.id, t.for]), [["contribute-to-nightshift", "contributor"]]);
  for (const t of all.filter((t) => !t.for)) {
    const routine = parseRoutine(t.id, { name: t.title, ...t.settings }, t.instructions, "C:\\data");
    const { ownFolder, elsewhere, files, otherCommands, commands, otherSites, sites } = routine.permissions;
    assert.deepEqual([ownFolder, elsewhere.change, otherCommands, commands, otherSites, sites], [{ read: "allow", change: "refuse" }, "refuse", "refuse", [], "refuse", []], t.id);
    assert.ok(files.every((f) => f.change === "refuse") && routine.connections.length && (routine.schedule || routine.github), t.id);
  }
  const own = tempDir();
  put(path.join(own, "good.yaml"), "title: T\nabout: A\ninstructions: Do it");
  put(path.join(own, "bad.yaml"), "title: T\ntypo: 1");
  put(path.join(own, "role.yaml"), "title: T\nabout: A\nfor: main\ninstructions: Do it");
  const { error } = console;
  console.error = () => {};
  try {
    assert.deepEqual(templates(own).map((t) => t.id), ["good"]);
  } finally {
    console.error = error;
  }
  assert.throws(() => parseRoutine("x", { name: "X", connections: ["git", "mail"] }, "y", "C:\\data"), /"connections" can only have [^\n]+, not mail\./);
});
