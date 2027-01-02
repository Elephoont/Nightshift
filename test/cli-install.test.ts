import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { checkAndInstallClis, CLI_SPECS, type CliSpec, installClisOnce, runInstaller } from "../src/cli-install.ts";
import { tempDir } from "./helpers.ts";

const SPECS: CliSpec[] = [
  { id: "claude", label: "Claude CLI", file: "powershell.exe", args: [], command: "get claude" },
  { id: "codex", label: "Codex CLI", file: "cmd.exe", args: [], command: "get codex" },
  { id: "antigravity", label: "Antigravity CLI", file: "powershell.exe", args: [], command: "get agy" },
];

test("skips installers for CLIs already present", async () => {
  let runs = 0;
  const results = await checkAndInstallClis({
    find: { claude: () => "C:\\claude.exe", codex: () => "C:\\codex.cmd", antigravity: () => "C:\\agy.exe" },
    look: {},
    run: async () => { runs++; return { ok: true, output: "" }; },
  }, SPECS);
  assert.equal(runs, 0);
  assert.deepEqual(results.map((r) => r.status), ["already-installed", "already-installed", "already-installed"]);
});

test("installs missing CLIs, reports failures, and continues checking remaining ones", async () => {
  const paths: Record<string, string | null> = { claude: "C:\\claude.exe", codex: null, antigravity: null };
  const looked: string[] = [];
  const results = await checkAndInstallClis({
    find: { claude: () => paths.claude, codex: () => paths.codex, antigravity: () => paths.antigravity },
    look: {
      codex: async () => { looked.push("codex"); },
      antigravity: async () => { looked.push("antigravity"); },
    },
    run: async (spec) => {
      if (spec.id === "codex") return { ok: false, output: "npm ERR! permission denied" };
      paths.antigravity = "C:\\agy.exe";
      return { ok: true, output: "ok" };
    },
  }, SPECS);
  assert.deepEqual(looked, ["codex", "antigravity"]);
  assert.deepEqual(results.map((r) => [r.id, r.status]), [["claude", "already-installed"], ["codex", "failed"], ["antigravity", "installed"]]);
  assert.match(results[1].detail!, /permission denied/);
  assert.equal(results[2].path, "C:\\agy.exe");
});

const NONE = { claude: () => null, codex: () => null, antigravity: () => null };

test("an installer that can't be started counts as failed, and the next one is still tried", async () => {
  const tried: string[] = [];
  let agy: string | null = null;
  const results = await checkAndInstallClis({
    find: { claude: () => "C:\\claude.exe", codex: () => null, antigravity: () => agy },
    look: {},
    run: async (spec) => {
      tried.push(spec.id);
      if (spec.id === "codex") throw new Error("spawn EINVAL");
      agy = "C:\\agy.exe";
      return { ok: true, output: "" };
    },
  }, SPECS);
  assert.deepEqual(tried, ["codex", "antigravity"]);
  assert.deepEqual(results.map((r) => r.status), ["already-installed", "failed", "installed"]);
  assert.deepEqual([results[1].detail, results[1].command], ["spawn EINVAL", "get codex"]);
});

test("a .cmd file really starts the way npm does", { skip: process.platform !== "win32" && "needs Windows" }, async () => {
  const dir = tempDir();
  writeFileSync(path.join(dir, "harmless-npm.cmd"), "@echo got %*\r\n");
  const codex = CLI_SPECS.find((s) => s.id === "codex")!;
  assert.ok(codex.args.includes("npm"));
  const { PATH } = process.env;
  process.env.PATH = `${dir};${PATH}`;
  try {
    assert.deepEqual(await runInstaller({ ...codex, args: codex.args.map((a) => (a === "npm" ? "harmless-npm" : a)) }), { ok: true, output: "got install -g @openai/codex" });
  } finally {
    process.env.PATH = PATH;
  }
});

test("a second request joins the install that's running", async () => {
  let runs = 0;
  let finish = () => {};
  const deps = { find: NONE, look: {}, run: () => new Promise<{ ok: boolean; output: string }>((resolve) => { runs++; finish = () => resolve({ ok: true, output: "done" }); }) };
  const both = [installClisOnce(deps, [SPECS[0]]), installClisOnce(deps, [SPECS[0]])];
  finish();
  const [one, two] = await Promise.all(both);
  assert.equal(runs, 1);
  assert.equal(one, two);
  assert.match(one[0].detail!, /still could not be found\. It said: done/);
  const again = installClisOnce(deps, [SPECS[0]]);
  finish();
  await again;
  assert.equal(runs, 2, "a later one starts anew");
});

test("reports failure when installer exits ok but CLI still cannot be found", async () => {
  const [res] = await checkAndInstallClis({
    find: { claude: () => null, codex: () => null, antigravity: () => null },
    look: {},
    run: async () => ({ ok: true, output: "" }),
  }, [SPECS[0]]);
  assert.equal(res.status, "failed");
  assert.match(res.detail!, /still could not be found/);
});
