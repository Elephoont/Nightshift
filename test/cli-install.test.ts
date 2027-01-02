import assert from "node:assert/strict";
import test from "node:test";
import { checkAndInstallClis, type CliSpec } from "../src/cli-install.ts";

const SPECS: CliSpec[] = [
  { id: "claude", label: "Claude CLI", file: "powershell.exe", args: [] },
  { id: "codex", label: "Codex CLI", file: "npm.cmd", args: [] },
  { id: "antigravity", label: "Antigravity CLI", file: "powershell.exe", args: [] },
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

test("reports failure when installer exits ok but CLI still cannot be found", async () => {
  const [res] = await checkAndInstallClis({
    find: { claude: () => null, codex: () => null, antigravity: () => null },
    look: {},
    run: async () => ({ ok: true, output: "" }),
  }, [SPECS[0]]);
  assert.equal(res.status, "failed");
  assert.match(res.detail!, /still could not be found/);
});
