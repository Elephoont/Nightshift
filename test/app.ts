// Starts the real app as a separate process with a throwaway data folder, and talks to its HTTP API.
import { type ChildProcess, spawn } from "node:child_process";
import path from "node:path";
import { findClaude } from "../src/claude.ts";
import { APP_ROOT } from "../src/config.ts";
import { reach } from "../src/reach.ts";
import { clues, until } from "./helpers.ts";

/** The real program, or why the tests that need it are skipped. */
export const claude = findClaude();
export const skip = !claude && "the Claude CLI isn't on this PC";

export interface TestApp {
  url: string;
  cookie: string;
  child: ChildProcess;
  output(): string;
  api(method: string, path: string, body?: unknown): Promise<any>;
  /** Waits for a run to end and returns it with its log. */
  ended(runId: string, timeout?: number): Promise<any>;
  /** Starts a run by hand and waits for it to end. */
  run(routineId: string, timeout?: number): Promise<any>;
}

/** Its Claude is the real program with a pretend model and its own empty folder, so your sign-in is never used. */
export async function startApp(data: string, model = "http://127.0.0.1:9", env: Record<string, string> = {}): Promise<TestApp> {
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", path.join(APP_ROOT, "src", "main.ts")], {
    env: { ...process.env, ...(claude && { NIGHTSHIFT_CLAUDE: claude.exe }), CLAUDE_CONFIG_DIR: `${data}-claude`, NIGHTSHIFT_TEST_API: model, NIGHTSHIFT_DATA: data, NIGHTSHIFT_PORT: "0", ...env },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (d) => (output += d));
  let errors = "";
  child.stderr.on("data", (d) => ((output += d), (errors = (errors + d).slice(-300))));
  const clue = () => (errors.trim() ? `\nThe app's last errors: ${errors.trim()}` : "");
  clues.add(clue);
  child.once("exit", () => clues.delete(clue));
  const [, url, token] = await until("the app to start", () => {
    if (child.exitCode !== null) throw new Error(`The app exited with code ${child.exitCode}: ${output}`);
    return /(http:\/\/127\.0\.0\.1:\d+)\/\?token=(\w+)/.exec(output);
  });
  const cookie = `nightshift=${token}`;

  const api: TestApp["api"] = async (method, route, body) => {
    const response = await reach(`${url}/api${route}`, {
      method,
      headers: { cookie, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json: any = await response.json();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status}: ${json.problems?.join(" ")}`);
    return json;
  };
  const ended: TestApp["ended"] = (runId, timeout) => {
    let run: any;
    // Tells a slow run from one that hangs or goes round in circles.
    const soFar = () => {
      const log = (run.events ?? []).slice(-8).map((e: any) => `${new Date(e.at).toISOString().slice(11, 23)} ${e.kind}: ${String(e.text).slice(0, 80)}`);
      return [`run ${runId} to end. At ${new Date().toISOString().slice(11, 23)} it was ${run.status}, after ${run.toolCalls} tool calls. Its last steps:`, ...log].join("\n");
    };
    return until(soFar, async () => {
      run = await api("GET", `/runs/${runId}`);
      return run.endedAt ? run : null;
    }, timeout);
  };
  const run: TestApp["run"] = async (id, timeout) => ended((await api("POST", `/routines/${id}/run`)).id, timeout);
  return { url, cookie, child, output: () => output, api, ended, run };
}
