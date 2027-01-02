// Checks whether the three supported CLIs are installed and installs any that are missing.
import { execFile } from "node:child_process";

export type CliId = "claude" | "codex" | "antigravity";

export interface CliSpec {
  id: CliId;
  label: string;
  file: string;
  args: string[];
}

export interface CliResult {
  id: CliId;
  label: string;
  status: "already-installed" | "installed" | "failed";
  path: string | null;
  detail: string | null;
}

export const CLI_SPECS: readonly CliSpec[] = [
  { id: "claude", label: "Claude CLI", file: "powershell.exe", args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "irm https://claude.ai/install.ps1 | iex"] },
  { id: "codex", label: "Codex CLI", file: "npm.cmd", args: ["install", "-g", "@openai/codex"] },
  { id: "antigravity", label: "Antigravity CLI", file: "powershell.exe", args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "irm https://antigravity.google/cli/install.ps1 | iex"] },
];

export interface CliInstallDeps {
  find: Record<CliId, () => string | null>;
  look: Partial<Record<CliId, () => Promise<unknown>>>;
  run?: (spec: CliSpec) => Promise<{ ok: boolean; output: string }>;
}

const clip = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 400);

function defaultRun(spec: CliSpec): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    execFile(spec.file, spec.args, { timeout: 180_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      const output = clip([stderr, stdout, err?.message].filter(Boolean).join(" "));
      resolve({ ok: !err, output });
    });
  });
}

export async function checkAndInstallClis(deps: CliInstallDeps, specs: readonly CliSpec[] = CLI_SPECS): Promise<CliResult[]> {
  const run = deps.run ?? defaultRun;
  const results: CliResult[] = [];
  for (const spec of specs) {
    const before = deps.find[spec.id]();
    if (before) {
      results.push({ id: spec.id, label: spec.label, status: "already-installed", path: before, detail: null });
      continue;
    }
    const attempt = await run(spec);
    await deps.look[spec.id]?.().catch(() => {});
    const after = deps.find[spec.id]();
    if (attempt.ok && after) {
      results.push({ id: spec.id, label: spec.label, status: "installed", path: after, detail: null });
    } else if (attempt.ok) {
      results.push({ id: spec.id, label: spec.label, status: "failed", path: null, detail: attempt.output || "The installer finished, but the CLI still could not be found." });
    } else {
      results.push({ id: spec.id, label: spec.label, status: "failed", path: null, detail: attempt.output || "Installation failed." });
    }
  }
  return results;
}
