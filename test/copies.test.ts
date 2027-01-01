// Copies of a project for a run to work in, and applying what it changed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { Copies } from "../src/copies.ts";
import { lineDiff } from "../src/diff.ts";
import { moveRules, type PolicyContext } from "../src/policy.ts";
import type { FileChange } from "../src/types.ts";
import { skip, startApp, type TestApp } from "./app.ts";
import { allowing, EDIT, only, permissions, tempDir, tempPaths, until } from "./helpers.ts";
import { type MockApi, startMockApi } from "./mock-api.ts";

const git = (at: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false", ...args], { cwd: at, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const put = (root: string, files: Record<string, string | Buffer>) => {
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
};
const text = (root: string, name: string) => (fs.existsSync(path.join(root, name)) ? fs.readFileSync(path.join(root, name), "utf8") : null);
const kinds = (changes: FileChange[]) => changes.map((c) => `${c.kind} ${c.path}`);

/** A project with a bit of everything, and a set of copies to go with it. */
function project(repo = true) {
  const root = path.join(tempDir(), "My app");
  put(root, { "a.txt": "one\ntwo\nthree\n", "src/b.ts": "b\n", "src/gone.ts": "gone\n", "old/only.txt": "x\n", "secret/s.txt": "s\n", ".gitignore": "node_modules/\ndist/\n.env\n*.log\n" });
  if (repo) {
    git(root, "init", "-q", "-b", "main");
    git(root, "add", ".");
    git(root, "commit", "-qm", "first");
  }
  put(root, { "a.txt": "one\ntwo changed\nthree\n", "new.txt": "not added yet\n", ".env": "KEY=1", "server.pem": "PRIVATE", ".env.example": "KEY=", "node_modules/x/index.js": "x", "x.log": "log" });
  const paths = tempPaths();
  const copies = new Copies(paths);
  const rules = (change = {}): PolicyContext => ({ permissions: permissions({ ...EDIT, files: [{ path: "secret", read: "refuse", change: "refuse" }], ...change }), folder: root, forbidden: [paths.data], locked: [] });
  return { root, paths, copies, rules, at: copies.folder("k1", root) };
}

test("differences between lines", () => {
  assert.equal(lineDiff("a\nb\nc\n", "a\nB\nc\n"), "@@ line 1 @@\n a\n-b\n+B\n c");
  assert.deepEqual([lineDiff("same\n", "same\n"), lineDiff("", "x\n"), lineDiff("x\r\n", "")], ["", "@@ line 1 @@\n+x", "@@ line 1 @@\n-x"]);
});

test("rules move along with the folder", () => {
  const p = permissions({ files: ["C:\\work\\app\\src", "docs", "..\\shared", ".env*", "C:\\other"].map((at) => ({ path: at, ...only("allow") })) });
  const moved = moveRules(p, "C:\\work\\app", "D:\\copies\\1\\app");
  assert.deepEqual(moved.files.map((f) => f.path), ["D:\\copies\\1\\app\\src", "docs", "C:\\work\\shared", ".env*", "C:\\other"]);
  assert.equal(moveRules(moved, "D:\\copies\\1\\app", "C:\\work\\app").files[0].path, "C:\\work\\app\\src");
});

describe("copies", { skip: process.platform !== "win32", concurrency: true, timeout: 60_000 }, () => {
  test("a git project: what's in the copy, and a history of its own", async () => {
    const { root, copies, rules, at } = project();
    git(root, "remote", "add", "origin", "https://example.com/secret-token.git");
    const notes = await copies.make("k1", rules());
    assert.deepEqual(fs.readdirSync(at).sort(), [".env.example", ".git", ".gitignore", "a.txt", "new.txt", "old", "src"]);
    assert.equal(text(at, "a.txt"), "one\ntwo changed\nthree\n", "as it is on disk, not as committed");
    assert.match(notes.join("\n"), /6 files|7 files/);
    assert.match(notes.join("\n"), /hold secrets: server\.pem/);
    assert.match(git(at, "log", "--oneline"), /first/);
    assert.match(git(at, "status", "--porcelain"), / M a\.txt/);
    assert.equal(git(at, "remote"), "");
    assert.ok(!text(at, ".git/config")!.includes(root) && !text(at, ".git/config")!.includes("example.com"));
    assert.deepEqual(await copies.compare("k1", rules()), [], "nothing has changed yet");

    // Commits, branches and even breaking its .git leave yours alone, and don't hide what changed.
    git(at, "add", "."); git(at, "commit", "-qm", "in the copy"); git(at, "config", "core.fsmonitor", "echo bad > pwned.txt");
    fs.writeFileSync(path.join(at, "a.txt"), "mine\n");
    assert.deepEqual(kinds(await copies.compare("k1", rules())), ["changed a.txt"]);
    assert.ok(!git(root, "log", "--all", "--oneline").includes("in the copy") && !fs.existsSync(path.join(at, "pwned.txt")));

    // One secret that you open by name comes along, though git ignores it.
    await copies.make("k1", rules({ files: [{ path: path.join(root, ".env"), ...only("allow") }] }));
    assert.deepEqual([text(at, ".env"), text(at, "server.pem"), text(at, "secret/s.txt")], ["KEY=1", null, "s\n"]);
    await copies.remove("k1");
    assert.deepEqual(fs.readdirSync(path.dirname(path.dirname(at))), []);
  });

  test("applies new, changed and deleted files, and keeps the old ones", async () => {
    const { root, copies, rules, at, paths } = project();
    await copies.make("k1", rules());
    put(at, { "a.txt": "one\nTWO\nthree\n", "src/deep/er/c.ts": "c\n", "node_modules/y/index.js": "y", "dist/out.js": "built", "z.log": "noise", ".vscode/tasks.json": "{}", "pic.bin": Buffer.from([1, 0, 2]) });
    fs.rmSync(path.join(at, "src/gone.ts"));
    fs.rmSync(path.join(at, "old"), { recursive: true });
    fs.utimesSync(path.join(at, "src/b.ts"), new Date(), new Date());
    const changes = await copies.compare("k1", rules());
    assert.deepEqual(kinds(changes), ["added .vscode/tasks.json", "changed a.txt", "deleted old/only.txt", "added pic.bin", "added src/deep/er/c.ts", "deleted src/gone.ts"]);
    assert.equal(changes[1].diff, "@@ line 1 @@\n one\n-two changed\n+TWO\n three");
    assert.match(changes[0].flag!, /run code/);
    assert.deepEqual([changes[1].flag, changes[3].diff], [null, null]);

    const backup = copies.apply("k1", changes, false)!;
    assert.deepEqual([text(root, "a.txt"), text(root, "src/deep/er/c.ts"), text(root, "src/gone.ts"), fs.existsSync(path.join(root, "old")), text(root, "dist/out.js")], ["one\nTWO\nthree\n", "c\n", null, false, null]);
    assert.ok(backup.startsWith(paths.trash));
    assert.deepEqual([text(backup, "a.txt"), text(backup, "src/gone.ts")], ["one\ntwo changed\nthree\n", "gone\n"]);
    assert.equal(git(root, "log", "--oneline").trim().split("\n").length, 1);
  });

  test("your own changes since then aren't lost", async () => {
    const { root, copies, rules, at } = project();
    await copies.make("k1", rules());
    put(at, { "a.txt": "its\n", "src/b.ts": "its\n", "both.txt": "its\n", "same.txt": "same\n" });
    put(root, { "a.txt": "yours, before it finished\n", "same.txt": "same\n" });
    const changes = await copies.compare("k1", rules());
    assert.deepEqual(kinds(changes), ["changed a.txt", "added both.txt", "changed src/b.ts"], "what you both did the same way isn't a change");
    put(root, { "both.txt": "yours, afterwards\n" });
    assert.deepEqual(copies.conflicts(root, changes), ["a.txt", "both.txt"]);
    assert.throws(() => copies.apply("k1", changes, false), /You've changed a\.txt, both\.txt/);
    assert.deepEqual([text(root, "a.txt"), text(root, "src/b.ts")], ["yours, before it finished\n", "b\n"]);
    const backup = copies.apply("k1", changes, true)!;
    assert.deepEqual([text(root, "a.txt"), text(backup, "both.txt")], ["its\n", "yours, afterwards\n"]);
  });

  test("all or nothing, exactly what you looked at, and never outside the folder", async () => {
    const { root, copies, rules, at } = project();
    const outside = tempDir();
    await copies.make("k1", rules());
    put(at, { "a.txt": "its\n", "z/evil.txt": "evil\n" });
    const changes = await copies.compare("k1", rules());
    fs.symlinkSync(outside, path.join(root, "z"), "junction");
    assert.throws(() => copies.apply("k1", changes, true), /leads out of the folder/);
    assert.deepEqual([text(root, "a.txt"), fs.readdirSync(outside)], ["one\ntwo changed\nthree\n", []]);
    fs.rmdirSync(path.join(root, "z"));
    put(at, { "z/evil.txt": "swapped\n" });
    assert.throws(() => copies.apply("k1", changes, true), /isn't what you looked at/);
    assert.equal(text(root, "a.txt"), "one\ntwo changed\nthree\n");

    // A link in the copy isn't followed, so it can't bring in files from elsewhere.
    put(outside, { "private.txt": "private" });
    fs.symlinkSync(outside, path.join(at, "link"), "junction");
    assert.deepEqual(kinds(await copies.compare("k1", rules())), ["changed a.txt", "added z/evil.txt"]);
    await copies.remove("k1");
    assert.equal(text(outside, "private.txt"), "private", "deleting the copy leaves what a link points to");
  });

  test("a folder without git, one inside a repository, and one it ignores", async () => {
    const plain = project(false);
    await plain.copies.make("k1", plain.rules());
    assert.deepEqual(fs.readdirSync(plain.at).sort(), [".env.example", ".gitignore", "a.txt", "new.txt", "old", "src", "x.log"]);
    put(plain.at, { "node_modules/y.js": "y", "src/node_modules/z.js": "z", "src/new.ts": "n" });
    assert.deepEqual(kinds(await plain.copies.compare("k1", plain.rules())), ["added src/new.ts"]);

    const { root, copies, rules } = project();
    const inside = { ...rules(), folder: path.join(root, "src") };
    await copies.make("k2", inside);
    const at = copies.folder("k2", inside.folder);
    assert.deepEqual(fs.readdirSync(at).sort(), ["b.ts", "gone.ts"]);
    put(at, { "node_modules/y.js": "y", "c.log": "x", "d.ts": "d" });
    assert.deepEqual(kinds(await copies.compare("k2", inside)), ["added d.ts"], "the repository's own ignore rules count");

    put(root, { "dist/site/index.html": "hi" });
    await copies.make("k3", { ...rules(), folder: path.join(root, "dist", "site") });
    assert.equal(text(copies.folder("k3", path.join(root, "dist", "site")), "index.html"), "hi");
  });
});

describe("runs in a copy", { skip, concurrency: 4, timeout: 300_000 }, () => {
  let app: TestApp, api: MockApi;
  const tool = (name: string, input: object) => `[[tool:${name} ${JSON.stringify(input)}]]`;
  const write = (file: string, content: string) => tool("Write", { file_path: file, content });
  const create = async (name: string, folder: string, instructions: string, more: object = {}) =>
    (await app.api("POST", "/routines", { name, instructions, folder, changes: "ask", permissions: permissions({ ...EDIT, commands: allowing("Set-Content *", "Get-Content *") }), notify: "never", ...more })).id as string;
  const inbox = async (id: string) => (await app.api("GET", "/state")).inbox.filter((i: any) => i.routineId === id);
  const fresh = () => {
    const root = path.join(tempDir(), "app");
    put(root, { "a.txt": "original\n", "keep.txt": "keep\n" });
    git(root, "init", "-q");
    git(root, "add", ".");
    git(root, "commit", "-qm", "first");
    return root;
  };
  const data = path.join(tempDir(), "data");
  const copiesLeft = () => fs.readdirSync(path.join(data, "copies"));

  before(async () => {
    if (skip) return;
    api = await startMockApi();
    app = await startApp(data, api.url);
    await app.api("PUT", "/claude", { model: null, runsAtOnce: 5, dailyTokens: 0 });
  });
  after(async () => {
    app?.child.kill();
    await api?.close();
  });

  test("you look at the changes and apply them", async () => {
    const root = fresh();
    const id = await create("Copier", root, `${write("new.txt", "made\n")} ${tool("PowerShell", { command: "Set-Content a.txt changed" })} ${tool("Read", { file_path: path.join(root, "a.txt") })} [[say:did it]]`);
    const run = await app.run(id);
    assert.deepEqual([run.status, run.changes, run.blocked, run.project], ["succeeded", "pending", 1, root], JSON.stringify(run));
    assert.deepEqual([text(root, "a.txt"), text(root, "new.txt")], ["original\n", null], "yours are as they were");
    assert.ok(run.events.some((e: any) => e.kind === "blocked" && /original folder/.test(e.text)));
    const prompt = api.requests.find((r) => r.userText.includes("Routine: Copier"))!.userText;
    assert.ok(prompt.includes(`copy of \`${root}\``) && prompt.includes(run.folder));

    const [item] = await inbox(id);
    assert.deepEqual([item.kind, item.title, item.answer], ["changes", "did it", "pending"]);
    const { files } = await app.api("GET", `/runs/${run.id}/changes`);
    assert.deepEqual(files.map((f: any) => [f.kind, f.path, f.conflict]), [["changed", "a.txt", false], ["added", "new.txt", false]]);
    await app.api("POST", `/runs/${run.id}/changes`, { apply: true });
    assert.deepEqual([text(root, "a.txt")!.trim(), text(root, "new.txt")], ["changed", "made\n"]);
    assert.equal((await inbox(id))[0].answer, "allowed");
    assert.ok(!copiesLeft().some((name) => name.startsWith(run.copy)));
    await assert.rejects(app.api("POST", `/runs/${run.id}/changes`, { apply: false }), /already decided/);
    assert.equal((await app.api("GET", `/runs/${run.id}/changes`)).files.length, 2, "you can still see what they were");

    // The conversation goes on in the same place, in a copy of how things are now.
    const next = await app.ended((await app.api("POST", `/runs/${run.id}/reply`, { text: `${tool("Read", { file_path: "a.txt" })} [[say:seen]]` })).id);
    assert.deepEqual([next.sessionId, next.folder, next.changes], [run.sessionId, run.folder, null]);
    assert.ok(api.requests.at(-1)!.lastText.includes("changed") || api.requests.some((r) => r.lastText.includes("changed")));
  });

  test("a reply goes on with changes you haven't decided about", async () => {
    const root = fresh();
    const id = await create("Replier", root, `${write("one.txt", "1\n")} [[say:first]]`);
    const run = await app.run(id);
    const next = await app.ended((await app.api("POST", `/runs/${run.id}/reply`, { text: `${write("two.txt", "2\n")} [[say:second]]` })).id);
    assert.deepEqual((await app.api("GET", `/runs/${next.id}/changes`)).files.map((f: any) => f.path), ["one.txt", "two.txt"]);
    assert.equal((await app.api("GET", `/runs/${run.id}`)).changes, "replaced");
    assert.deepEqual((await inbox(id)).map((i: any) => i.answer), ["pending", "expired"]);
    const [item] = await inbox(id);
    await app.api("POST", `/inbox/${item.id}/answer`, { allow: false });
    assert.deepEqual([(await app.api("GET", `/runs/${next.id}`)).changes, text(root, "one.txt")], ["discarded", null]);
  });

  test("by itself, never, directly, and not at all", async () => {
    const root = fresh();
    const auto = await app.run(await create("Auto", root, `${write("auto.txt", "auto\n")} [[say:ok]]`, { changes: "apply" }));
    assert.deepEqual([auto.changes, text(root, "auto.txt")], ["applied", "auto\n"]);
    // A command got round a rule, so this one has to be looked at.
    const closed = permissions({ commands: allowing("Set-Content *") });
    const sly = await app.run(await create("Sly", root, `${tool("PowerShell", { command: "Set-Content a.txt sly" })} [[say:ok]]`, { changes: "apply", permissions: closed }));
    assert.deepEqual([sly.changes, text(root, "a.txt")], ["pending", "original\n"]);
    assert.match((await app.api("GET", `/runs/${sly.id}/changes`)).files[0].flag, /a command did/);
    const never = await app.run(await create("Never", root, `${write("never.txt", "x")} [[say:ok]]`, { changes: "never" }));
    assert.deepEqual([never.changes, text(root, "never.txt")], ["discarded", null]);
    const direct = await app.run(await create("Direct", root, `${write("direct.txt", "x")} [[say:ok]]`, { changes: "direct" }));
    assert.deepEqual([direct.changes, direct.copy, text(root, "direct.txt")], [null, null, "x"]);
    const reader = await app.run(await create("Reader", root, "[[say:ok]]", { permissions: permissions() }));
    assert.deepEqual([reader.copy, reader.folder], [null, root], "nothing to change, so no copy");
  });

  test("a run that fails still shows what it left, and Always allow is saved for your folder", async () => {
    const root = fresh();
    const id = await create("Failing", root, `${write("half.txt", "half\n")} ${tool("Read", { file_path: "a.txt" })} ${tool("Edit", { file_path: "a.txt", old_string: "original", new_string: "x" })} ${tool("Read", { file_path: "keep.txt" }).repeat(5)}`, {
      permissions: permissions({ ownFolder: only("allow", "ask") }), limits: { toolCalls: 5 },
    });
    const { id: runId } = await app.api("POST", `/routines/${id}/run`);
    for (const always of [false, true]) {
      const item = await until("a request", async () => (await inbox(id)).find((i: any) => i.answer === "pending"));
      if (always) assert.equal(item.always, path.join(root, "a.txt"));
      await app.api("POST", `/inbox/${item.id}/answer`, { allow: true, always });
    }
    const run = await app.ended(runId);
    assert.deepEqual([run.status, run.changes], ["limit", "pending"], JSON.stringify(run));
    assert.deepEqual((await inbox(id)).filter((i: any) => i.kind !== "approval").map((i: any) => i.title).sort(), ["Failing hit a limit", "Failing left changes to 2 files"]);
    assert.deepEqual((await app.api("GET", `/routines/${id}`)).permissions.files.map((f: any) => f.path), [path.join(root, "a.txt")]);
  });
});
