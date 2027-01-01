// Finds out whether everything Nightshift needs is here, in one list instead of one error at a time.
import { execFile } from "node:child_process";
import path from "node:path";
import type { Account } from "./account.ts";
import type { AgyAccount } from "./agy.ts";
import type { CodexAccount } from "./codex.ts";
import { MISSING } from "./claude.ts";
import { APP_ROOT } from "./config.ts";

export interface Finding {
  name: string;
  /** null means it's missing, which is only a problem if you want to use it. */
  ok: boolean | null;
  text: string;
}

function version(exe: string): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(exe, ["--version"], { windowsHide: true, timeout: 30_000 }, (e, stdout, stderr) => (e ? reject(new Error(stderr.trim().split("\n")[0] || e.message.split("\n")[0])) : resolve(stdout.trim().split("\n")[0]))),
  );
}

/** Runs one harmless line, the way the icon and shortcuts are run. */
const powershell = (): Promise<Finding> =>
  new Promise((resolve) =>
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "'ok'"], { windowsHide: true, timeout: 30_000 }, (e, stdout) =>
      resolve({ name: "PowerShell", ...(!e && stdout.trim() === "ok" ? { ok: true, text: "It runs, so the icon, notifications and shortcuts can work." } : { ok: false, text: "It's blocked, so the icon, notifications and shortcuts won't work. Routines still do, but not their commands." }) }),
    ),
  );

async function claude(account: Account): Promise<Finding> {
  const { path: exe, desktop, version, signedIn, email } = await account.look();
  if (!exe) return { name: "Claude CLI", ok: false, text: MISSING };
  const where = `${version ? `Version ${version}` : "It doesn't say its version"}${desktop ? ", from the Claude desktop app" : ""}: ${exe}`;
  return { name: "Claude CLI", ok: signedIn === true, text: `${signedIn ? `Signed in${email ? ` as ${email}` : ""}.` : "Not signed in."} ${where}` };
}

function node(): Finding {
  const own = process.execPath.toLowerCase().startsWith(path.join(APP_ROOT, "runtime", path.sep).toLowerCase());
  return { name: "Node", ok: true, text: `Nightshift runs on ${own ? "its own copy" : "the one installed on this PC"}, version ${process.version.slice(1)}: ${process.execPath}` };
}

async function antigravity(agy: AgyAccount): Promise<Finding> {
  const { path: exe, version, signedIn, problem } = await agy.look();
  if (!exe) return { name: "Antigravity CLI", ok: null, text: "Optional. Install it to use your Google plan." };
  return { name: "Antigravity CLI", ok: signedIn, text: `${signedIn ? "Signed in." : signedIn === false ? "Sign in under Settings." : "Couldn't tell if it's signed in."} ${problem ? `${problem} ` : ""}${version ? `Version ${version}: ` : ""}${exe}` };
}

export function checkPc(account: Account, codex?: CodexAccount, googleKey = false, agy?: AgyAccount): Promise<Finding[]> {
  return Promise.all([
    claude(account),
    ...(agy ? [antigravity(agy)] : []),
    ...(codex ? [codex.look().then((s): Finding => ({ name: "Codex", ok: s.path ? s.signedIn : null,
      text: !s.path ? "Optional. Install Codex to use OpenAI." : (s.signedIn ? "Signed in. " : s.signedIn === false ? "Sign in under Settings. " : "Could not verify sign-in. ") + (s.version ?? "") + " " + s.path
    })).catch((): Finding => ({ name: "Codex", ok: false, text: "Could not check Codex." }))] : []),
    { name: "Gemini", ok: googleKey ? true : null, text: googleKey ? "Key stored. Refresh models in Settings to verify access." : "Optional. Add a Google API key in Settings." },
    node(),
    powershell(),
    version("git").then((v): Finding => ({ name: "Git", ok: true, text: `It starts. Version: ${v.replace(/^git version /, "")}` }), (): Finding => ({ name: "Git", ok: null, text: "Not found. Only routines that look at git history need it." })),
  ]);
}
