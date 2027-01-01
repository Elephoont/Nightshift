// What nightshift.cmd runs. It starts Nightshift without a window, waits until it's up, opens your
// browser and ends. It can only use what comes with Node, because the packages may not be there yet.
//   --background   don't open the browser
//   --console      run in this window instead, to see what it's doing
//   --quit         stop the copy that's running
//   --status       say whether it's running and with how many runs, for the installer
//   --mcp          connect a Claude app that started this to the copy that's running (see bridge.cjs)
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import { APP_ROOT, makePaths, readFile } from "./config.ts";

/** Tells nightshift.cmd to install the packages first. */
const NEEDS_SETUP = 3;
const PORT = Number(process.env.NIGHTSHIFT_PORT ?? 4848);
const URL = `http://127.0.0.1:${PORT}`;
const has = (flag: string) => process.argv.includes(`--${flag}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const paths = makePaths();

async function running(): Promise<boolean> {
  const response = await fetch(URL, { signal: AbortSignal.timeout(3_000) }).catch(() => null);
  return response?.status === 401 && (await response.text()).includes("Open Nightshift with");
}

function openBrowser(): void {
  if (has("background")) return;
  // Started from your home folder, because a browser left open would otherwise lock this one.
  spawn("rundll32.exe", ["url.dll,FileProtocolHandler", `${URL}/?token=${readFile(paths.uiToken).trim()}`], { detached: true, stdio: "ignore", cwd: homedir() }).unref();
}

/** The exact versions this copy of Nightshift was tested with. */
function packagesReady(): boolean {
  const { dependencies } = JSON.parse(readFile(path.join(APP_ROOT, "package.json")));
  return Object.entries(dependencies).every(([name, version]) => {
    const installed = readFile(path.join(APP_ROOT, "node_modules", name, "package.json"));
    return installed && JSON.parse(installed).version === version;
  });
}

async function status(): Promise<number> {
  if (!(await running())) return console.log("stopped"), 0;
  const response = await fetch(`${URL}/api/state`, { headers: { cookie: `nightshift=${readFile(paths.uiToken).trim()}` } });
  if (!response.ok) return console.log("other"), 0; // it uses another data folder
  const { runs } = (await response.json()) as { runs: { status: string }[] };
  return console.log(`running ${runs.filter((r) => ["running", "waiting"].includes(r.status)).length}`), 0;
}

async function quit(): Promise<number> {
  if (!(await running())) return console.log("Nightshift isn't running."), 0;
  const response = await fetch(`${URL}/api/quit`, { method: "POST", headers: { cookie: `nightshift=${readFile(paths.uiToken).trim()}` } });
  if (!response.ok) return console.log("The copy that's running uses another data folder, so stop it from its own icon or page."), 1;
  for (let n = 0; n < 100 && (await running()); n++) await sleep(200);
  return console.log("Nightshift has stopped."), 0;
}

async function start(): Promise<number> {
  if (await running()) return openBrowser(), 0;
  if (!packagesReady()) return NEEDS_SETUP;
  const main = [...process.execArgv, path.join(APP_ROOT, "src", has("console") ? "main.ts" : "keep.ts")];
  if (has("console")) return spawnSync(process.execPath, [...main, ...(has("background") ? [] : ["--open"])], { stdio: "inherit", cwd: APP_ROOT }).status ?? 1;

  if ((fs.statSync(paths.log, { throwIfNoEntry: false })?.size ?? 0) > 2_000_000) fs.renameSync(paths.log, `${paths.log}.old`);
  const log = fs.openSync(paths.log, "a");
  const from = fs.fstatSync(log).size;
  const child = spawn(process.execPath, [...main, "--tray"], { detached: true, windowsHide: true, stdio: ["ignore", log, log], cwd: APP_ROOT });
  child.unref();
  for (let n = 0; n < 150; n++) {
    await sleep(200);
    if (await running()) return openBrowser(), 0;
    if (child.exitCode !== null) break;
  }
  console.log(`Nightshift didn't start. Its log says:\n\n${fs.readFileSync(paths.log).subarray(from).toString().trim() || "nothing"}\n\nThe log is in ${paths.log}`);
  return 1;
}

if (has("mcp")) {
  Object.assign(process.env, { NIGHTSHIFT_DATA: paths.data, NIGHTSHIFT_PORT: String(PORT) });
  createRequire(import.meta.url)("./bridge.cjs"); // it goes on until the app that started it closes stdin
} else process.exitCode = await (has("status") ? status() : has("quit") ? quit() : start());
