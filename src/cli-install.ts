// Checks whether the three supported CLIs are installed and installs any that are missing.
import { execFile } from "node:child_process";

export type CliId = "claude" | "codex" | "antigravity";

export interface CliSpec {
  id: CliId;
  label: string;
  file: string;
  args: string[];
  /** What to run in PowerShell to do it by hand. */
  command: string;
}

export interface CliResult {
  id: CliId;
  label: string;
  status: "already-installed" | "installed" | "failed";
  path: string | null;
  detail: string | null;
  /** How to do it by hand, if it failed. */
  command: string | null;
}

const script = (command: string) => ({ file: "powershell.exe", args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command], command });

export const CLI_SPECS: readonly CliSpec[] = [
  { id: "claude", label: "Claude CLI", ...script("irm https://claude.ai/install.ps1 | iex") },
  // npm is a .cmd file, which Node only starts through cmd.exe. The arguments are fixed, so there's nothing to escape.
  { id: "codex", label: "Codex CLI", file: "cmd.exe", args: ["/d", "/s", "/c", "npm", "install", "-g", "@openai/codex"], command: "npm install -g @openai/codex" },
  { id: "antigravity", label: "Antigravity CLI", ...script("irm https://antigravity.google/cli/install.ps1 | iex") },
];

export interface CliInstallDeps {
  find: Record<CliId, () => string | null>;
  look: Partial<Record<CliId, () => Promise<unknown>>>;
  run?: (spec: CliSpec) => Promise<{ ok: boolean; output: string }>;
}

const clip = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 400);

export function runInstaller(spec: CliSpec): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    execFile(spec.file, spec.args, { timeout: 180_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      const output = clip([stderr, stdout, err?.message].filter(Boolean).join(" "));
      resolve({ ok: !err, output });
    });
  });
}

export async function checkAndInstallClis(deps: CliInstallDeps, specs: readonly CliSpec[] = CLI_SPECS): Promise<CliResult[]> {
  const run = deps.run ?? runInstaller;
  const results: CliResult[] = [];
  for (const spec of specs) {
    const before = deps.find[spec.id]();
    if (before) {
      results.push({ id: spec.id, label: spec.label, status: "already-installed", path: before, detail: null, command: null });
      continue;
    }
    // One that can't even be started doesn't keep the next ones from being tried.
    const attempt = await run(spec).catch((e: unknown) => ({ ok: false, output: clip(e instanceof Error ? e.message : String(e)) }));
    await deps.look[spec.id]?.().catch(() => {});
    const after = deps.find[spec.id]();
    if (attempt.ok && after) {
      results.push({ id: spec.id, label: spec.label, status: "installed", path: after, detail: null, command: null });
    } else if (attempt.ok) {
      results.push({ id: spec.id, label: spec.label, status: "failed", path: null, detail: `The installer finished, but the CLI still could not be found.${attempt.output ? ` It said: ${attempt.output}` : ""}`, command: spec.command });
    } else {
      results.push({ id: spec.id, label: spec.label, status: "failed", path: null, detail: attempt.output || "Installation failed.", command: spec.command });
    }
  }
  return results;
}

let running: Promise<CliResult[]> | null = null;

/** The same, but one at a time: who asks while it's running, such as from another tab, gets that one's results. */
export function installClisOnce(deps: CliInstallDeps, specs?: readonly CliSpec[]): Promise<CliResult[]> {
  return (running ??= checkAndInstallClis(deps, specs).finally(() => (running = null)));
}
