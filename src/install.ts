// Runs the installer for updates.ts, in a process of its own that goes on when Nightshift is stopped.
// PowerShell isn't started detached itself, because without a console it would open windows.
import { spawn } from "node:child_process";
import fs from "node:fs";

const [script, root, data, source, log] = process.argv.slice(2);
const out = fs.openSync(log, "w");
const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Root", root, "-Data", data, "-Origin", source, "-Yes", "-SkipClaude", "-NoBrowser"];
// So a test doesn't write to the real entry under Installed apps.
if (process.env.NIGHTSHIFT_TEST_KEY) args.push("-Key", process.env.NIGHTSHIFT_TEST_KEY);
const child = spawn("powershell.exe", args, { cwd: root, windowsHide: true, stdio: ["ignore", out, out] });
child.once("error", (e) => {
  fs.writeSync(out, `Couldn't start the installer: ${e.message}`);
  process.exit(1);
});
// Not "close": the version it starts may hold on to the log.
child.once("exit", (code) => process.exit(code ?? 1));
