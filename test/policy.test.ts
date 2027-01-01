import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { abilities, alwaysAllow, decide, type PolicyContext, readOnly } from "../src/policy.ts";
import { globToRegExp, search } from "../src/search.ts";
import type { Answer, FileRule, Permissions } from "../src/types.ts";
import { allowing, ASK, EDIT, only, permissions, tempDir } from "./helpers.ts";

const root = tempDir();
const folder = path.join(root, "work");
const other = path.join(root, "other");
const data = path.join(root, "data");
const app = path.join(root, "app");
for (const d of [folder, other, data, app, path.join(folder, ".git"), path.join(folder, "sub"), path.join(folder, "secrets"), path.join(folder, "node_modules"), path.join(root, "work-secret")]) fs.mkdirSync(d, { recursive: true });
const put = (file: string, text: string) => fs.writeFileSync(path.join(root, file), text);
put("work/a.txt", "needle a");
put("work/.env.local", "needle env");
put("work/sub/b.ts", "x\nNEEDLE b");
put("work/secrets/c.txt", "needle c");
put("work/node_modules/m.js", "needle m");
put("other/b.txt", "needle other");
fs.symlinkSync(other, path.join(folder, "link"), "junction");
fs.symlinkSync(path.join(root, "not-yet"), path.join(folder, "dangling"), "junction");

const ctx = (p: Partial<Permissions> = {}, more: Partial<PolicyContext> = {}): PolicyContext => ({
  permissions: permissions(p), folder, forbidden: [data], locked: [app], ...more,
});
const files = (...rules: [string, Answer, Answer?][]): FileRule[] => rules.map(([p, read, change = "refuse"]) => ({ path: p, read, change }));
const at = (p: string) => (p.startsWith("C:") || path.isAbsolute(p) || /^~/.test(p) ? p : `${folder}\\${p}`);
const read = (p: string) => ({ tool: "Read", input: { file_path: at(p) } });
const edit = (p: string) => ({ tool: "Write", input: { file_path: at(p), content: "x" } });
const run = (command: string) => ({ tool: "PowerShell", input: { command } });
const web = (url: string) => ({ tool: "WebFetch", input: { url, prompt: "p" } });
const is = (expected: Answer, call: any, c: PolicyContext) => assert.equal(decide(call, c).action, expected, `${JSON.stringify(call)} -> ${decide(call, c).reason}`);
const ANYTHING: Partial<Permissions> = { ownFolder: only("allow", "allow"), elsewhere: only("allow", "allow"), otherCommands: "allow", otherSites: "allow" };

test("reads stay inside the folder", () => {
  for (const p of ["a.txt", "./a.txt", path.join(folder, "a.txt"), folder.toUpperCase() + "\\A.TXT", "new/file.txt", "sub/../a.txt"]) is("allow", read(p), ctx());
  for (const p of ["../other/b.txt", path.join(other, "b.txt"), "link/b.txt", "dangling/x.txt", path.join(root, "work-secret", "x"), "C:\\Windows\\win.ini", "/Windows/win.ini", "C:a.txt"]) is("refuse", read(p), ctx());
  is("ask", read("../other/b.txt"), ctx(ASK));
});

test("special and unlisted network paths are refused even when everything is allowed", () => {
  for (const p of ["\\\\server\\share\\x", "//server/share/x", "\\\\?\\C:\\x", "\\\\.\\C:", "~/x", "a.txt:hidden", "a.txt\0"]) is("refuse", read(p), ctx(ANYTHING));
  const network = ctx({ files: files(["\\\\server\\share\\team", "allow"]) });
  is("refuse", read("\\\\server\\share\\other\\x"), network);
  is("refuse", read("\\\\server\\share\\team\\..\\other\\x"), network);
  is("refuse", read("\\\\server\\share\\teams\\x"), network);
});

test("the closest folder rule wins", () => {
  const c = ctx({ files: files([other, "allow", "ask"], [path.join(other, "closed"), "refuse"], [path.join(other, "closed", "open"), "allow", "allow"], ["sub", "ask", "refuse"]), ownFolder: only("allow", "allow") });
  is("allow", read(path.join(other, "b.txt")), c);
  is("allow", read("link/b.txt"), c); // a link counts as the place it leads to
  is("ask", edit(path.join(other, "b.txt")), c);
  is("refuse", read(path.join(other, "closed", "x")), c);
  is("allow", edit(path.join(other, "closed", "open", "x")), c);
  is("ask", read("sub/b.ts"), c);
  is("refuse", edit("SUB\\b.ts"), c);
  // Two rules for the same place: the stricter one counts.
  is("refuse", read("a.txt"), ctx({ files: files([folder, "refuse"]) }));
});

test("file name rules apply everywhere and only tighten", () => {
  const c = ctx({ ...ANYTHING, files: files([".env*", "refuse"], ["*.pem", "ask", "refuse"], ["secrets", "refuse"], [path.join(other, "keys"), "allow", "allow"]) });
  for (const p of [".env", ".ENV.local", "sub/.env", path.join(other, ".env"), "secrets/c.txt", ".env.", "secrets./c.txt", path.join(other, "keys", ".env")]) is("refuse", read(p), c);
  is("ask", read(path.join(other, "keys", "x.pem")), c);
  is("refuse", edit("x.pem"), c);
  for (const p of ["env", "my.env", "x.pems", "secrets.txt"]) is("allow", read(p), c);
  // The name of a folder above the routine's own doesn't count, or everything would be refused.
  is("allow", read("a.txt"), ctx({ files: files(["work", "refuse"]) }));
});

test("changes follow the rules", () => {
  is("refuse", edit("a.txt"), ctx());
  is("allow", edit("a.txt"), ctx(EDIT));
  is("refuse", edit(path.join(other, "b.txt")), ctx({ ...EDIT, files: files([other, "allow"]) }));
  is("refuse", edit("link/b.txt"), ctx(EDIT));
  is("allow", edit(path.join(other, "b.txt")), ctx({ files: files([other, "allow", "allow"]) }));
});

test("files that can run code need a rule of their own", () => {
  for (const p of [".git/hooks/pre-commit", ".GIT/config", ".vscode/tasks.json", "sub/.claude/settings.json", ".git./config", path.join(other, ".git", "x")]) is("refuse", edit(p), ctx(ANYTHING));
  is("allow", edit(".gitignore"), ctx(EDIT));
  is("allow", read(".git/config"), ctx());
  const c = ctx({ ...EDIT, files: files([".vscode/", "allow", "allow"]) });
  is("allow", edit(".vscode/tasks.json"), c);
  is("refuse", edit(".vscode/.git/config"), c);
  is("refuse", edit(".git/config"), c);
});

test("inputs it doesn't recognise are never allowed", () => {
  const strange = [null, {}, [], { file_path: 5 }, { file_path: ["a.txt"] }, { path: "a.txt" }, { file_path: path.join(folder, "a.txt"), also: "C:\\x" }];
  for (const input of strange) {
    is("refuse", { tool: "Read", input }, ctx());
    for (const tool of ["Read", "Edit", "Write", "PowerShell", "WebFetch"]) is("ask", { tool, input: input ?? [] }, ctx(ANYTHING));
  }
  for (const tool of ["brand_new_tool", "spawn_agent", "team_task", "ask_question", "search_codebase", "web_search", "other__add_memory"]) is("refuse", { tool, input: {} }, ctx(ANYTHING));
  is("allow", { tool: "nightshift__add_memory", input: {} }, ctx());
});

test("commands: exact, alone, and the strictest rule wins", () => {
  const c = ctx({ commands: allowing("git log *", "npm test", "dotnet * --no-restore") });
  for (const x of ["git log", "git log --oneline -5", "npm test", "npm  test", "dotnet build --no-restore"]) is("allow", run(x), c);
  for (const x of ["git logs", "git push", "npm test --x", "git log; del x", "git log && del x", "git log | sh", "git log > x", "git log $(x)", "git log `x`", "git log\ndel x", "git log $env:KEY", "xgit log"]) is("refuse", run(x), c);
  is("ask", run("git push"), ctx({ commands: allowing("git log *"), otherCommands: "ask" }));

  const mixed = ctx({ commands: [...allowing("git *"), { match: "git push *", answer: "ask" }, { match: "git * --force", answer: "refuse" }], otherCommands: "allow" });
  is("allow", run("git status"), mixed);
  is("ask", run("git push origin"), mixed);
  is("ask", run("git  push"), mixed);
  is("refuse", run("git push origin --force"), mixed);
  is("allow", run("whoami"), mixed);
  // Chaining could hide a restricted command, so "allow the rest" isn't enough.
  is("ask", run("whoami; git push --force"), mixed);
  is("allow", run("whoami; hostname"), ctx({ otherCommands: "allow" }));
});

test("websites: subdomains count, lookalikes don't", () => {
  const c = ctx({ sites: [...allowing("microsoft.com", "docs.*.dev"), { match: "ads.microsoft.com", answer: "refuse" }] });
  for (const u of ["https://microsoft.com/x", "https://learn.microsoft.com/a?b", "https://LEARN.Microsoft.com", "https://docs.example.dev"]) is("allow", web(u), c);
  for (const u of ["https://notmicrosoft.com", "https://microsoft.com.evil.io", "https://microsoft.com@evil.io/", "https://evil.io/#microsoft.com", "https://ads.microsoft.com", "file:///c:/x", "nonsense"]) is("refuse", web(u), c);
  is("ask", web("https://evil.io"), ctx({ otherSites: "ask" }));
});

test("Nightshift's own data and code are off limits, except the routine's sandbox", () => {
  const box = path.join(data, "sandboxes", "r1");
  fs.mkdirSync(box, { recursive: true });
  const wide = ctx({ ...ANYTHING, files: files([root, "allow", "allow"], [data, "allow", "allow"], [app, "allow", "allow"]) });
  is("refuse", read(path.join(data, "keys", "x.key")), wide);
  is("refuse", edit(path.join(data, "routines", "r", "routine.yaml")), wide);
  is("allow", read(path.join(app, "src", "policy.ts")), wide);
  is("refuse", edit(path.join(app, "src", "policy.ts")), wide);
  const boxed = { folder: box, locked: [root] };
  is("allow", edit(path.join(box, "x.txt")), ctx(EDIT, boxed));
  is("refuse", read(path.join(box, "..", "r2", "x.txt")), ctx(ANYTHING, boxed));
});

test("tools that could never be allowed aren't offered", () => {
  assert.deepEqual(abilities(permissions()), { change: false, command: false, site: false });
  assert.deepEqual(abilities(permissions(ASK)), { change: true, command: true, site: true });
  assert.equal(abilities(permissions({ files: files([other, "allow", "ask"]) })).change, true);
  assert.equal(abilities(permissions({ commands: allowing("git log *") })).command, true);
});

test("the Claude CLI's tools are held to the same rules", () => {
  const c = ctx({ ownFolder: only("allow", "ask"), files: files(["*.env*", "refuse"]), commands: allowing("git log *"), sites: allowing("example.com") });
  is("allow", { tool: "Read", input: { file_path: path.join(folder, "a.txt"), offset: 1, limit: 5 } }, c);
  is("refuse", { tool: "Read", input: { file_path: path.join(folder, ".env.local") } }, c);
  is("refuse", { tool: "Read", input: { file_path: path.join(other, "b.txt") } }, c);
  is("ask", { tool: "Edit", input: { file_path: path.join(folder, "a.txt"), old_string: "a", new_string: "b", replace_all: false } }, c);
  is("refuse", { tool: "Write", input: { file_path: path.join(other, "new.txt"), content: "x" } }, c);
  is("allow", { tool: "PowerShell", input: { command: "git log -3", description: "History" } }, c);
  is("refuse", { tool: "PowerShell", input: { command: "git log; whoami" } }, c);
  is("allow", { tool: "WebFetch", input: { url: "https://docs.example.com/x", prompt: "p" } }, c);
  is("refuse", { tool: "WebFetch", input: { url: "https://example.org", prompt: "p" } }, c);
  // Newer fields that only say how much to read don't cause a question, and don't loosen anything either.
  is("allow", { tool: "Read", input: { file_path: path.join(folder, "a.txt"), allow_large: true } }, c);
  is("refuse", { tool: "Read", input: { file_path: path.join(folder, ".env.local"), allow_large: true } }, c);
  is("allow", { tool: "WebFetch", input: { url: "https://example.com/x", prompt: "p", offset: 5000 } }, c);
  is("refuse", { tool: "WebFetch", input: { url: "https://example.org", prompt: "p", offset: 5000 } }, c);
  is("ask", { tool: "PowerShell", input: { command: "ls", dangerouslyDisableSandbox: true } }, ctx(ANYTHING));
  // Unknown fields and tools are never waved through, even when everything is allowed.
  is("ask", { tool: "PowerShell", input: { command: "ls", run_in_background: true } }, ctx(ANYTHING));
  is("ask", { tool: "Read", input: { file_path: "a.txt", also: "b.txt" } }, ctx(ANYTHING));
  for (const tool of ["Bash", "Glob", "Grep", "Task", "WebSearch", "NotebookEdit", "nightshift__approve"]) is("refuse", { tool, input: {} }, ctx(ANYTHING));
  const offer = alwaysAllow({ tool: "Edit", input: { file_path: path.join(folder, "a.txt"), old_string: "a", new_string: "b" } }, c);
  assert.equal(offer?.label, path.join(folder, "a.txt"));
});

test("allowing a command is exact about upper and lower case, refusing one isn't", () => {
  is("allow", run("git branch -d old"), ctx({ commands: allowing("git branch -d *") }));
  is("refuse", run("git branch -D old"), ctx({ commands: allowing("git branch -d *") }));
  is("refuse", run("GIT PUSH"), ctx({ commands: [{ match: "git push *", answer: "refuse" }], otherCommands: "allow" }));
});

test("read-only rules keep what may be read and drop everything else", () => {
  const c = ctx(readOnly(permissions({ ...ANYTHING, files: files([other, "allow", "allow"]), commands: allowing("npm test") })));
  for (const call of [read("a.txt"), read(path.join(other, "b.txt")), web("https://example.com")]) is("allow", call, c);
  for (const call of [edit("a.txt"), edit(path.join(other, "b.txt")), edit("C:\\x.txt"), run("npm test"), run("whoami")]) is("refuse", call, c);
});

test("Always allow adds exactly one narrow rule, and only when it would work", () => {
  const c = ctx(ASK);
  const after = (call: any, from = c) => {
    const offer = alwaysAllow(call, from);
    assert.ok(offer, JSON.stringify(call));
    return { ...from, permissions: offer.permissions };
  };
  const cmd = after(run("git push origin"));
  is("allow", run("git push origin"), cmd);
  is("ask", run("git push origin --force"), cmd);
  const file = after(read(path.join(other, "b.txt")));
  is("allow", read(path.join(other, "b.txt")), file);
  is("ask", edit(path.join(other, "b.txt")), file);
  is("ask", read(path.join(other, "c.txt")), file);
  const change = after(edit("new.txt"));
  is("allow", edit("new.txt"), change);
  is("ask", edit("a.txt"), change);
  is("ask", web("https://evil.io"), after(web("https://good.io/page")));
  // Replaces an "ask" rule for the same thing, but never overrides a broader or stricter one.
  assert.deepEqual(after(run("npm test"), ctx({ commands: [{ match: "npm test", answer: "ask" }] })).permissions.commands, allowing("npm test"));
  assert.equal(alwaysAllow(run("git push"), ctx({ commands: [{ match: "git *", answer: "ask" }] })), null);
  // A file name rule gives way to a rule for that one file, and nothing more than that file.
  const pem = after(read("x.pem"), ctx({ files: files(["*.pem", "ask"]) }));
  is("allow", read("x.pem"), pem);
  is("refuse", edit("x.pem"), pem);
  is("ask", read("y.pem"), pem);
  assert.equal(alwaysAllow(read("x.pem"), ctx({ files: files(["*.pem", "refuse"]) })), null);
  assert.equal(alwaysAllow(run("a; b"), c), null);
  assert.equal(alwaysAllow(run("del *"), c), null);
});

test("listing and searching show only what the rules allow", async () => {
  const c = ctx({ files: files([".env*", "refuse"], ["secrets", "ask"], [other, "allow"]) });
  const find = (text: string | null, where: string | null = null, pattern: string | null = null, from = c) => search({ ctx: from, folder: where, pattern, text });
  const [listed, found, ts, elsewhere, outside, server, bad, slow] = await Promise.all([
    find(null), find("needle"), find("needle", null, "sub/**/*.ts"), find("needle", other), find("needle", root), find("x", "\\\\server\\share"), find("("), find("(a+)+$", other),
  ]);
  assert.match(listed, /^a\.txt\nsub\\b\.ts$/m);
  assert.match(listed, /1 more need the user's approval/);
  assert.match(listed, /Didn't look inside: .*node_modules/);
  assert.match(found, /a\.txt:1: needle a/);
  assert.match(found, /sub\\b\.ts:2: NEEDLE b/);
  for (const t of [listed, found]) assert.doesNotMatch(t, /\.env|needle (env|c|m|other)/);
  assert.match(ts, /^sub\\b\.ts:2: NEEDLE b$/m);
  assert.doesNotMatch(ts, /a\.txt/);
  assert.match(elsewhere, /other\\b\.txt:1: needle other/);
  assert.match(outside, /needle other/); // a wider folder shows only the parts it may read
  assert.doesNotMatch(outside, /data|needle env/);
  assert.match(server, /^Refused: .*network location/);
  assert.match(bad, /valid regular expression/);
  assert.match(slow, /No matches/);
  assert.match(await find("needle", "C:\\Windows", null, ctx()), /^Refused/);
  assert.match(listed, /left out, because your rules/, "says that .env.local is missing, without naming it");
  assert.doesNotMatch(elsewhere, /left out, because your rules/);
});

test("file name patterns", () => {
  const fits = (glob: string, name: string) => globToRegExp(glob).test(name);
  for (const [glob, name] of [["*.ts", "a.ts"], ["src/**/*.ts", "src/x/y/a.ts"], ["src/**/*.ts", "src/a.ts"], ["*.{ts,js}", "a.js"], ["{a*,b?}.txt", "abc.txt"], ["{a}.txt", "{a}.txt"], ["a+(b).txt", "a+(b).txt"]]) assert.ok(fits(glob, name), `${glob} ${name}`);
  for (const [glob, name] of [["*.ts", "a.tsx"], ["*.ts", "x/a.ts"], ["*.{ts,js}", "a.css"], ["{a*,b?}.txt", "b.txt"], ["a.txt", "axtxt"]]) assert.ok(!fits(glob, name), `${glob} ${name}`);
});
