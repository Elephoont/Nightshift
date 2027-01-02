import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { abilities, alwaysAllow, commandWords, decide, describe, type PolicyContext, readOnly } from "../src/policy.ts";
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

const GIT_LOG = `git -C "C:\\path" log origin/main..HEAD --format="%H %an <%ae> | %cn <%ce> | %s"`;

test("quotes don't hide a command from a rule that asks or refuses", () => {
  const hidden = ['git "push" origin', "git 'push' origin", "git pu''sh origin", 'git p"us"h origin', "gi't' push origin", "git \u2018push\u2019 origin", "git \u201cpush\u201d origin", "git '' push origin", `git '"push"' origin`, "GIT 'PUSH'", `git "push" "a;b"`];
  for (const expected of ["ask", "refuse"] as const) {
    const rule = { match: "git push *", answer: expected };
    for (const c of [ctx({ commands: [...allowing("git *"), rule] }), ctx({ commands: [rule], otherCommands: "allow" }), ctx({ commands: [...allowing("git *"), rule], otherCommands: "allow" })]) {
      is(expected, run("git push origin"), c);
      for (const x of hidden) if (c.permissions.otherCommands === "allow" || !/GIT|gi't|;/.test(x)) is(expected, run(x), c);
      is("allow", run('git "status"'), ctx({ commands: [...allowing("git *"), rule] }));
    }
  }
  // Quotes in the rule don't matter either, whichever side has them.
  const quoted = ctx({ commands: [...allowing("git *"), { match: 'git -C "C:\\path" push *', answer: "refuse" }] });
  for (const x of ['git -C "C:\\path" push origin', "git -C C:\\path push", "git -C 'C:\\path' 'push' x"]) is("refuse", run(x), quoted);
  is("allow", run('git -C "C:\\path" log'), quoted);
  // A quoted star in a rule doesn't turn into "anything at all".
  is("allow", run("git add a.txt"), ctx({ commands: [...allowing("git *"), { match: 'git add "*"', answer: "refuse" }] }));
  // Where it can't be sure what runs, a stricter rule could be meant, so "allow" isn't enough.
  const c = ctx({ commands: [...allowing("git *"), { match: "git push", answer: "refuse" }], otherCommands: "allow" });
  for (const x of ["git --% push", "git @nothing push", "git push # a comment", 'git "push"origin', 'git "push', ". git push", "git\u0085push"]) is("ask", run(x), c);
  // An unquoted reading never makes an allow rule fit.
  for (const x of ['git "log"', "git lo''g", `git '"log"'`, `"git" log`]) is("refuse", run(x), ctx({ commands: allowing("git log *") }));
});

test("git's own options don't hide a command from a rule that asks or refuses", () => {
  const hidden = [
    'git -C "C:\\repo" push origin', "git -C C:\\repo push", "git --no-pager push", "git -c x.y=z push", "git -p push", "git -P push origin", "git --paginate push", "git --bare push",
    "git --git-dir=C:\\r\\.git push", "git --git-dir C:\\r\\.git push", "git --work-tree=C:\\r push", 'git --work-tree "C:\\my repo" push', "git --namespace=n push", "git --namespace n push",
    'git -C "C:\\my repo" --no-pager -c a.b=c "push" origin', "git --no-optional-locks push", "git --literal-pathspecs push", "git --config-env=a.b=C push", "git --config-env a.b=C push", "git -C push push",
    "git.exe push", "GIT.EXE -C x push", "C:\\Git\\cmd\\git.exe push origin", "C:/Git/cmd/git -C x push",
  ];
  for (const expected of ["ask", "refuse"] as const) {
    for (const match of ["git push *", "git.exe push *"]) {
      const rule = { match, answer: expected };
      for (const x of hidden) {
        is(expected, run(x), ctx({ commands: [...allowing("*"), rule] }));
        is(expected, run(x), ctx({ commands: [rule], otherCommands: "allow" }));
      }
    }
  }
  const c = ctx({ commands: [...allowing("git *"), { match: "git push *", answer: "refuse" }] });
  for (const x of ['git -C "C:\\repo" log', "git --no-pager log --grep push", "git -c x.y=z status", "git -C push log", "git -C x", "git"]) is("allow", run(x), c);
  // It can't be sure what these run.
  for (const x of ["git --new-option push", "git --new-option log", "git -c alias.p=push p", "git -c Alias.p=push p", "git -c include.path=x p", "git -c includeIf.onbranch:x.path=y p", "git --config-env=alias.p=X p", "git --config-env alias.p=X p", "git --exec-path=x p", 'git -C "C:\\a b\\" log', `git -C 'a" push "b' log`, 'git -C "" push']) {
    is("ask", run(x), c);
    is("ask", run(x), ctx({ commands: [...allowing("git *"), { match: "*", answer: "ask" }] }));
    is("allow", run(x), ctx({ commands: [...allowing("git *"), { match: "npm *", answer: "refuse" }] }));
  }
  // Leaving them out never makes an allow rule fit.
  for (const x of ["git -C x log", "git --no-pager log", "git.exe log", "C:\\Git\\git.exe log"]) is("refuse", run(x), ctx({ commands: allowing("git log *") }));
  assert.equal(alwaysAllow(run("git -C x push"), ctx({ commands: [{ match: "git push *", answer: "ask" }], otherCommands: "ask" })), null);
});

test("a rule with git options of its own isn't missed when a command writes them differently", () => {
  const others = ['git --no-pager -C "C:\\path" push', "git -C C:/path push origin", "git push", "git push origin", 'git -C "C:\\path" --no-pager "push"', "git -C C:\\ -C path push", "git --git-dir=C:\\path\\.git push", "git.exe -C C:/path push"];
  for (const expected of ["ask", "refuse"] as const) {
    for (const match of ['git -C "C:\\path" push *', 'git.exe -C "C:\\path" push *', "git --no-optional-locks -C C:\\path push *"]) {
      const rule = { match, answer: expected };
      const c = ctx({ commands: [...allowing("git *", "git.exe *"), rule] });
      is(expected, run(match.replace(" *", " origin")), c);
      // It may be about another folder, so it asks and doesn't refuse.
      for (const x of others) is("ask", run(x), c);
      for (const x of ['git -C "C:\\path" log', "git log", "git --no-pager status", "git log --grep push"]) is("allow", run(x), c);
      is("ask", run("git push"), ctx({ commands: [rule], otherCommands: "allow" }));
      is("refuse", run("git push"), ctx({ commands: [rule] }));
    }
    // Any use of an option: only a command that has options can be meant.
    const any = ctx({ commands: [...allowing("git *"), { match: "git -C *", answer: expected }] });
    is(expected, run("git -C x log"), any);
    is("ask", run("git --no-pager -C x log"), any);
    is("allow", run("git log"), any);
    // Everything in one folder, which can be the one it's in already.
    is("ask", run("git log"), ctx({ commands: [...allowing("git *"), { match: "git -C C:\\path *", answer: expected }] }));
    // Options in the rule that can't be read could be about any git command.
    const unclear = ctx({ commands: [...allowing("*"), { match: "git --new-option push *", answer: expected }] });
    is("ask", run("git log"), unclear);
    is("allow", run("npm test"), unclear);
  }
  // None of this makes an allow rule fit.
  for (const x of others) is("refuse", run(x), ctx({ commands: allowing('git -C "C:\\path" push *') }));
});

test("characters that are literal inside quotes don't make an allowed git command ask", () => {
  const c = ctx({ commands: allowing("git *"), otherCommands: "ask" });
  const fine = [
    GIT_LOG, `git branch -vv --format="%(refname:short) %(objectname:short)"`, `git commit -m "Name failing tests (1.18.38); retry & go" -m 'It costs $5, and {this} is a \`tick\`'`,
    `git log "HEAD@{1}" -- 'a b.txt'`, `git --no-pager -C "C:\\Program Files (x86)\\x" diff --stat`, `git log --grep='it''s (done)'`, `git show "stash@{0}"`,
  ];
  for (const x of fine) {
    is("allow", run(x), c);
    is("ask", run(x), ctx({ commands: allowing("npm *"), otherCommands: "ask" }));
    is("refuse", run(x), ctx({ commands: allowing("npm *") }));
  }
  is("allow", run(GIT_LOG), ctx({ commands: allowing('git -C "C:\\path" log *') }));
  is("refuse", run(GIT_LOG), ctx({ commands: [...allowing("git *"), { match: 'git -C "C:\\path" log *', answer: "refuse" }] }));
});

test("anything that could run something else still asks, also with a rule that fits", () => {
  const c = ctx({ commands: allowing("*"), otherCommands: "ask" });
  is("allow", run("git log"), c);
  const risky = [
    // Outside quotes
    ...[";", "&", "|", "<", ">", "(", ")", "{", "}", "\n", "\r\n", "$", "`"].map((s) => `git log "a|b" ${s} whoami`),
    ...[";", "&", "|", ">", "$x", "`"].map((s) => `git log "a|b"${s}whoami`),
    // What expands inside double quotes
    'git log "$(whoami)"', 'git log "$env:KEY"', 'git log "a`"; whoami"', 'git log "a|b`n"',
    // Quotes that don't end, or end early
    'git log "a|b', "git log 'a|b", "git log \"a|b\" 'c", "git log \"a\u201d; whoami; \u201cb\"", "git log 'a\u2019; whoami; \u2018b'", "git log \"it\u2019s a|b\"", "git log \"a|b \u201f\"",
    // A double quote, an empty text or a last backslash changes where the program's arguments begin
    `git log 'a" --x "b|c'`, `git log 'a "b|c d" e'`,'git log "a"" --x ""b|c"', `git log "" "a|b"`, `git -C "C:\\a b\\" log "; x"`,
    // PowerShell's own signs
    'git --% log "a|b"', 'git log --% "a|b"', 'git log @x "a|b"', 'git log "a|b" # c', 'git log "a|b"c', "git log a, 'b|c'", `git log -x.y "a|b"`, `git log -x:"a|b"`, 'git log "a|b\nc"',
    // The program
    `"git" log "a|b"`, `'git' log "a|b"`, `gi"t" log "a|b"`, `& "git" log "a|b"`, `. git log "a|b"`, `$git log "a|b"`, `.\\git log "a|b"`, `git.cmd log "a|b"`,
    ...["cmd /c", "powershell -Command", "powershell.exe -c", "pwsh -c", "node -e", "ssh host", "Invoke-Expression", "iex", "Start-Process", "npm run", "npx", "x.cmd", "x.bat", "gh pr create -t", "echo"].map((p) => `${p} "a&calc"`),
    // What git runs itself
    `git -c "alias.x=!a;b" x`, `git -c "core.pager=a|b" log`, `git --exec-path="a;b" log`, `git --config-env="a=b;c" log`, `git rebase --exec "a;b" main`, `git fetch --upload-pack "a;b" origin`, `git push --receive-pack="a;b" origin`, `git clone "ext::sh -c a|b"`,
    `git ls-remote "ext::a;b"`, `git grep -O"a;b" x`, `git log --exec="a;b"`, `git diff --ext-diff "a|b"`, `git log "ext::a|b"`, `git submodule foreach "a;b"`, `git bisect run "a;b"`, `git config alias.x "!a;b"`, `git my-alias "a;b"`, `git "log" "a|b"`, `git -C "a|b"`,
  ];
  for (const x of risky) {
    is("ask", run(x), c);
    is("refuse", run(x), ctx({ commands: allowing("*") }));
    assert.equal(alwaysAllow(run(x), c), null, x);
  }
});

test("Always allow offers a quoted git command only when that then works", () => {
  const c = ctx({ otherCommands: "ask" });
  const offer = alwaysAllow(run(GIT_LOG), c);
  assert.equal(offer?.label, GIT_LOG);
  const after = { ...c, permissions: offer!.permissions };
  is("allow", run(GIT_LOG), after);
  is("ask", run(GIT_LOG.replace("%s", "%b")), after);
  assert.equal(alwaysAllow(run('git log "*|x"'), c), null);
  assert.equal(alwaysAllow(run('git "push" origin'), ctx({ commands: [{ match: "git push *", answer: "ask" }], otherCommands: "ask" })), null);
});

test("commands are split up the way Windows PowerShell really does it", { skip: process.platform !== "win32" }, () => {
  const box = path.join(root, "parity");
  fs.mkdirSync(box);
  fs.writeFileSync(path.join(box, "echo.mjs"), "console.log(JSON.stringify(process.argv.slice(2)))");
  const ask = (all: string[]): string[][] => {
    const script = all.map((a) => `node echo.mjs ${a}`).join("\n");
    const done = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { cwd: box, encoding: "utf8", windowsHide: true, env: { ...process.env, PATH: `${path.dirname(process.execPath)};${process.env.PATH}` } });
    const lines = done.stdout.trim().split(/\r?\n/);
    assert.equal(lines.length, all.length, done.stderr + done.stdout);
    return lines.map((l) => JSON.parse(l));
  };
  const same = [
    `--format="%H %an <%ae> | %cn <%ce> | %s"`, `-m "a; b & c (d) {e}" -m 'costs $5 \`x\`'`, `"push" 'origin'`, `pu''sh p"us"h`, "\u2018push\u2019 \u201corigin\u201d", `"it\u2019s a|b"`, `--grep='it''s'`, `-S"a b" "HEAD@{1}" HEAD~2 HEAD^ a..b x:y`, `-C "C:\\a b\\c" %H -5 --since=1.2 a#b a@b`,
  ];
  assert.deepEqual(ask(same), same.map((a) => commandWords(a)));
  // Why these aren't trusted: the program gets something else than the text suggests.
  const [inner, empty, slash] = ask([`'a "b c" d'`, `'' push`, `-C "C:\\a b\\" log "; x"`]);
  assert.deepEqual(inner, ["a b", "c d"]);
  assert.deepEqual(empty, ["push"]);
  assert.deepEqual(slash, ["-C", 'C:\\a b" log ;', "x"]);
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
  // A routine with a browser has a function among its rules, which can't go to the worker.
  const browsing = { ...c, browser: { closed: () => [1] } };
  assert.deepEqual([await find(null, null, null, browsing), await find("needle", null, null, browsing)], [listed, found]);
});

test("file name patterns", () => {
  const fits = (glob: string, name: string) => globToRegExp(glob).test(name);
  for (const [glob, name] of [["*.ts", "a.ts"], ["src/**/*.ts", "src/x/y/a.ts"], ["src/**/*.ts", "src/a.ts"], ["*.{ts,js}", "a.js"], ["{a*,b?}.txt", "abc.txt"], ["{a}.txt", "{a}.txt"], ["a+(b).txt", "a+(b).txt"]]) assert.ok(fits(glob, name), `${glob} ${name}`);
  for (const [glob, name] of [["*.ts", "a.tsx"], ["*.ts", "x/a.ts"], ["*.{ts,js}", "a.css"], ["{a*,b?}.txt", "b.txt"], ["a.txt", "axtxt"]]) assert.ok(!fits(glob, name), `${glob} ${name}`);
});

test("a folder that's too large for Claude's own search is refused in a full sentence, and the prompt says so up front", (t) => {
  const large = path.join(root, "large-search");
  fs.mkdirSync(large);
  fs.writeFileSync(path.join(large, "a.txt"), "x");
  const c = ctx(ANYTHING, { cliTools: true });
  let now = 0;
  const clock = t.mock.method(Date, "now", () => (now += 1_000)); // as if every look took a second
  const { action, reason } = decide({ tool: "Grep", input: { pattern: "x", path: large } }, c);
  clock.mock.restore();
  assert.deepEqual([action, reason], ["refuse", `${large} is too large to check every file in it against your rules. Search a smaller folder, or use \`mcp__nightshift__search_files\` instead`]);

  for (const otherSites of ["allow", "refuse"] as const) {
    assert.match(describe({ ...c, permissions: permissions({ otherSites }) }), /are refused for .*large folders, such as a project with `node_modules`/);
  }
  assert.doesNotMatch(describe(ctx(ANYTHING)), /node_modules|`Grep`/);
});

test("native Claude search tools respect read rules, protected places, links, name rules and website rules", () => {
  const clean = path.join(root, "clean-search");
  const cleanSub = path.join(clean, "sub");
  const withEnv = path.join(root, "env-search");
  const withLink = path.join(root, "link-search");
  const allowedLink = path.join(root, "allowed-link-search");
  const linkedTarget = path.join(root, "linked-target");
  for (const d of [cleanSub, withEnv, withLink, allowedLink, linkedTarget]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(cleanSub, "ok.ts"), "hello");
  fs.writeFileSync(path.join(withEnv, "ok.txt"), "hi");
  fs.writeFileSync(path.join(withEnv, ".env"), "SECRET");
  fs.writeFileSync(path.join(withLink, "ok.txt"), "hi");
  fs.symlinkSync(other, path.join(withLink, "escape"), "junction");
  fs.writeFileSync(path.join(linkedTarget, ".env"), "SECRET");
  fs.symlinkSync(linkedTarget, path.join(allowedLink, "inside"), "junction");
  const fakeSignIn = path.join(root, "home", ".gemini");
  fs.mkdirSync(fakeSignIn, { recursive: true });

  const c = ctx(
    { files: files([clean, "allow"], [withEnv, "allow"], [withLink, "allow"], [allowedLink, "allow"], [linkedTarget, "allow"], [".env*", "refuse"], ["secrets", "refuse"]), sites: allowing("docs.example.com"), otherSites: "refuse" },
    { cliTools: true, forbidden: [data, fakeSignIn] },
  );
  // Allowed folder and single file with no hidden entries
  is("allow", { tool: "Glob", input: { pattern: "**/*.ts", path: clean } }, c);
  is("allow", { tool: "Grep", input: { pattern: "hello", path: cleanSub, glob: "*.ts", output_mode: "content", "-n": true, "-i": true, "-o": true, head_limit: 10 } }, c);
  is("allow", { tool: "Grep", input: { pattern: "hello", path: path.join(cleanSub, "ok.ts") } }, c);
  // Refused folder, parent of protected data/sign-in, original copy parent, link, name rule, escaping pattern, and hidden subfolder
  for (const bad of [
    { tool: "Grep", input: { pattern: "x", path: other } },
    { tool: "Glob", input: { pattern: "*", path: path.dirname(fakeSignIn) } },
    { tool: "Grep", input: { pattern: "x", path: root } },
    { tool: "Glob", input: { pattern: "*", path: path.join(folder, "link") } },
    { tool: "Grep", input: { pattern: "x", path: withLink } },
    { tool: "Grep", input: { pattern: "x", path: allowedLink } },
    { tool: "Grep", input: { pattern: "x", path: withEnv } },
    { tool: "Glob", input: { pattern: "*", path: folder } },
    { tool: "Glob", input: { pattern: "../other/*.txt", path: clean } },
    { tool: "Glob", input: { pattern: path.join(clean, "*.ts") } },
    { tool: "Glob", input: { pattern: "{../other,sub}/*.ts", path: clean } },
    { tool: "Grep", input: { pattern: "x", path: clean, glob: "../other/*.txt" } },
    { tool: "Grep", input: { pattern: "x", path: withEnv } },
  ]) is("refuse", bad, c);
  const envReason = decide({ tool: "Grep", input: { pattern: "x", path: withEnv } }, c).reason;
  assert.match(envReason, /search_files/);
  assert.doesNotMatch(envReason, /\.env|SECRET/);
  // Protected parent stays refused even when elsewhere.read is ask or allow
  is("refuse", { tool: "Grep", input: { pattern: "x", path: path.dirname(fakeSignIn) } }, ctx(ANYTHING, { cliTools: true, forbidden: [data, fakeSignIn] }));
  is("refuse", { tool: "Grep", input: { pattern: "x", path: path.dirname(fakeSignIn) } }, ctx(ASK, { cliTools: true, forbidden: [data, fakeSignIn] }));
  // Copy original folder is also protected
  is("refuse", { tool: "Grep", input: { pattern: "x", path: root } }, ctx({ ...ANYTHING }, { cliTools: true, original: other }));
  // Single file with full-path exception works even when name rule exists
  const withException = ctx({ files: files([withEnv, "allow"], [".env*", "refuse"], [path.join(withEnv, ".env"), "allow"]) }, { cliTools: true });
  is("allow", { tool: "Grep", input: { pattern: "SECRET", path: withEnv } }, withException);
  // Ask rule on a clean folder asks; subfolder ask rule refuses above and asks directly; name rule inside ask folder refuses
  const askClean = ctx({ files: files([clean, "ask"], [cleanSub, "ask"]) }, { cliTools: true });
  is("ask", { tool: "Glob", input: { pattern: "*", path: cleanSub } }, askClean);
  is("refuse", { tool: "Grep", input: { pattern: "x", path: folder } }, ctx({ files: files(["sub", "ask"]) }, { cliTools: true }));
  is("refuse", { tool: "Grep", input: { pattern: "x", path: withEnv } }, ctx({ files: files([withEnv, "ask"], [".env*", "ask"]) }, { cliTools: true }));
  // Unknown input field fails closed
  is("ask", { tool: "Grep", input: { pattern: "x", path: clean, unknown_opt: true } }, ctx(ANYTHING, { cliTools: true }));
  is("ask", { tool: "Glob", input: { pattern: "*", path: clean, follow: true } }, ctx(ANYTHING, { cliTools: true }));
  // WebSearch follows website rules
  is("refuse", { tool: "WebSearch", input: { query: "test" } }, c);
  is("allow", { tool: "WebSearch", input: { query: "test", allowed_domains: ["docs.example.com"] } }, c);
  is("refuse", { tool: "WebSearch", input: { query: "test", allowed_domains: ["evil.example"] } }, c);
  is("refuse", { tool: "WebSearch", input: { query: "test", allowed_domains: ["docs.example.com"], blocked_domains: ["evil.example"] } }, c);
  is("refuse", { tool: "WebSearch", input: { query: "test", allowed_domains: ["https://docs.example.com"] } }, c);
  is("ask", { tool: "WebSearch", input: { query: "test" } }, ctx({ otherSites: "ask" }, { cliTools: true }));
  is("allow", { tool: "WebSearch", input: { query: "test" } }, ctx({ otherSites: "allow" }, { cliTools: true }));
  // Stricter site rules still apply when other websites are allowed or a parent domain is passed
  const withRefused = ctx({ otherSites: "allow", sites: [{ match: "secret.example.com", answer: "refuse" }] }, { cliTools: true });
  const unblocked = decide({ tool: "WebSearch", input: { query: "test" } }, withRefused);
  assert.equal(unblocked.action, "refuse");
  assert.match(unblocked.reason, /secret\.example\.com/);
  assert.match(unblocked.reason, /blocked_domains/);
  is("allow", { tool: "WebSearch", input: { query: "test", blocked_domains: ["secret.example.com"] } }, withRefused);
  is("allow", { tool: "WebSearch", input: { query: "test", blocked_domains: ["example.com"] } }, withRefused);
  is("refuse", { tool: "WebSearch", input: { query: "test", blocked_domains: ["sub.secret.example.com"] } }, withRefused);
  is("refuse", { tool: "WebSearch", input: { query: "test", blocked_domains: ["https://secret.example.com"] } }, withRefused);
  is("refuse", { tool: "WebSearch", input: { query: "test", blocked_domains: ["secret.example.com:443"] } }, withRefused);
  is("refuse", { tool: "WebSearch", input: { query: "test", allowed_domains: ["example.com"] } }, withRefused);
  is("allow", { tool: "WebSearch", input: { query: "test", allowed_domains: ["docs.example.com"] } }, withRefused);
  is("refuse", { tool: "WebSearch", input: { query: "test", allowed_domains: ["secret.example.com"] } }, withRefused);
  const withAsked = ctx({ otherSites: "allow", sites: [{ match: "mail.example.com", answer: "ask" }] }, { cliTools: true });
  assert.equal(decide({ tool: "WebSearch", input: { query: "test" } }, withAsked).action, "ask");
  assert.match(decide({ tool: "WebSearch", input: { query: "test" } }, withAsked).reason, /mail\.example\.com/);
  is("allow", { tool: "WebSearch", input: { query: "test", blocked_domains: ["mail.example.com"] } }, withAsked);
  is("ask", { tool: "WebSearch", input: { query: "test", allowed_domains: ["example.com"] } }, withAsked);
  is("allow", { tool: "WebSearch", input: { query: "test", allowed_domains: ["docs.example.com"] } }, withAsked);
  // Multiple stricter rules, wildcards and otherSites: "ask" with a refused site
  const mixed = ctx({ otherSites: "allow", sites: [{ match: "mail.example.com", answer: "ask" }, { match: "*.private.example", answer: "refuse" }] }, { cliTools: true });
  const mixedOpen = decide({ tool: "WebSearch", input: { query: "test" } }, mixed);
  assert.equal(mixedOpen.action, "refuse");
  assert.match(mixedOpen.reason, /mail\.example\.com/);
  assert.match(mixedOpen.reason, /private\.example/);
  is("ask", { tool: "WebSearch", input: { query: "test", blocked_domains: ["private.example"] } }, mixed);
  is("allow", { tool: "WebSearch", input: { query: "test", blocked_domains: ["private.example", "mail.example.com"] } }, mixed);
  is("refuse", { tool: "WebSearch", input: { query: "test", allowed_domains: ["example"] } }, mixed);
  is("allow", { tool: "WebSearch", input: { query: "test", allowed_domains: ["docs.example"] } }, mixed);
  const openWild = ctx({ otherSites: "allow", sites: [{ match: "admin.*", answer: "refuse" }] }, { cliTools: true });
  is("refuse", { tool: "WebSearch", input: { query: "test" } }, openWild);
  is("refuse", { tool: "WebSearch", input: { query: "test", blocked_domains: ["admin.example.com"] } }, openWild);
  is("refuse", { tool: "WebSearch", input: { query: "test", allowed_domains: ["example.com"] } }, openWild);
  const askPlusRefuse = ctx({ otherSites: "ask", sites: [{ match: "evil.example", answer: "refuse" }] }, { cliTools: true });
  is("refuse", { tool: "WebSearch", input: { query: "test" } }, askPlusRefuse);
  is("ask", { tool: "WebSearch", input: { query: "test", blocked_domains: ["evil.example"] } }, askPlusRefuse);
  // Off by default
  is("refuse", { tool: "Grep", input: { pattern: "x", path: clean } }, ctx(ANYTHING));
  is("refuse", { tool: "Glob", input: { pattern: "*", path: clean } }, ctx(ANYTHING));
  is("refuse", { tool: "WebSearch", input: { query: "test" } }, ctx(ANYTHING));
  // Always allow isn't offered for native search tools
  assert.equal(alwaysAllow({ tool: "Grep", input: { pattern: "x", path: cleanSub } }, askClean), null);
  assert.equal(alwaysAllow({ tool: "Glob", input: { pattern: "*", path: cleanSub } }, askClean), null);
  assert.equal(alwaysAllow({ tool: "WebSearch", input: { query: "test" } }, ctx({ otherSites: "ask" }, { cliTools: true })), null);
});
