// Runs Nightshift in the background and starts it again if it crashes. launch.ts starts this.
import { spawn } from "node:child_process";
import path from "node:path";

const MAIN = path.join(import.meta.dirname, "main.ts");
const ms = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
/** If it ends sooner than this the first time, something is wrong with it, and launch.ts says what. */
const STARTED = ms("NIGHTSHIFT_TEST_STARTED", 20_000);
const PAUSE = ms("NIGHTSHIFT_TEST_PAUSE", 5_000);
const HOUR = 3_600_000;
const PER_HOUR = 5;

const say = (text: string) => console.error(`${new Date().toLocaleString("sv")} ${text}`);
const crashes: number[] = [];

function start(): void {
  const began = Date.now();
  const child = spawn(process.execPath, [...process.execArgv, MAIN, ...process.argv.slice(2)], { stdio: "inherit", windowsHide: true });
  child.once("error", (e) => (say(`Couldn't start Nightshift: ${e.message}`), process.exit(1)));
  child.once("exit", (code) => {
    if (code === 0) process.exit(0); // you quit it
    if (!crashes.length && Date.now() - began < STARTED) process.exit(code ?? 1);
    crashes.push(Date.now());
    if (crashes.filter((at) => at > Date.now() - HOUR).length > PER_HOUR) {
      say(`Nightshift stopped unexpectedly ${PER_HOUR + 1} times within an hour, so it stays off. The lines above may say why.`);
      process.exit(1);
    }
    say(`Nightshift stopped unexpectedly (code ${code}). Starting it again.`);
    setTimeout(start, PAUSE);
  });
}
start();
