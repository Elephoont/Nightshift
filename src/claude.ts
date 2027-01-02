// Drives the Claude CLI in print mode: the prompt goes in on stdin, events come out one JSON per line.
// It's your own, unmodified installation, and it uses its own sign-in. Nightshift never sees that.
// Checked against Claude Code 2.1.358. The quirks noted here came from running it.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import readline from "node:readline";
import type { PictureData } from "./pictures.ts";
import { type Abilities, AGENT_TOOL, APPROVE_TOOL, MCP_SERVER, ownTool, realPath, SUBAGENT, SUBAGENT_TOOLS } from "./policy.ts";
import type { Hands } from "./tools.ts";
import type { Plan, Run } from "./types.ts";

export interface AgentRequest {
  exe: string;
  /** Folder the agent works in. */
  cwd: string;
  /** Private folder for the settings of this routine's runs. */
  home: string;
  /** Null for whatever the CLI picks. */
  model: string | null;
  prompt: string;
  /** Go along with the prompt. Not for Antigravity, whose input only takes text (see agy.ts). */
  pictures?: PictureData[];
  /** Carry on this conversation instead of starting a new one. */
  resume: string | null;
  can: Abilities;
  mcp: { url: string; token: string };
  /** Replaces parts of its environment. */
  env?: Record<string, string>;
  /** What a subagent is told besides its task. Without this there are none. Not for the Gemini API. */
  subagents?: string | null;
  /** Also offer Claude Code's built-in Grep, Glob and (when website rules allow) WebSearch. Only for the Claude CLI. */
  cliTools?: boolean;
}

export type Tokens = Pick<Run, "tokensIn" | "tokensOut" | "tokensCached">;

export interface AgentEvents {
  started(sessionId: string): void;
  /** Which model it turned out to be. */
  model(name: string): void;
  /** The model answered, so from now on the agent may have done something. */
  reached(): void;
  /** Tokens so far in this conversation turn. Replaces the last count. */
  used(tokens: Tokens): void;
  plan(plan: Plan): void;
  /** A finished block of the agent's own words. Here and below, "by" is the subagent that did it, if it wasn't the run itself. */
  said(text: string, by?: string): void;
  /** Something worth having in the log, such as Claude being overloaded. */
  note(text: string, by?: string): void;
  /**
   * Must resolve before the tool runs. `ownOutput` marks reading back what an allowed tool printed
   * earlier in this conversation, which the CLI had saved to a file because it was long. `already` is for a web
   * search that Codex or Antigravity has done by itself: it can't be held back, so it's only counted, logged and checked.
   */
  approve(call: { tool: string; input: unknown; ownOutput?: boolean; already?: boolean; by?: string }): Promise<{ allowed: boolean; reason: string }>;
  /** "asked" is false for a call that the CLI turned down by itself, before `approve` heard of it. */
  toolFinished(tool: string, ok: boolean, output: string, by?: string, asked?: boolean): void;
}

export interface AgentProcess {
  /** Resolves with the agent's last message, or rejects with a readable reason. */
  finished: Promise<string>;
  /** Kills the process and everything it started. */
  stop(): Promise<void>;
  /** Answers a permission prompt. Only for the Claude CLI, which asks. */
  gate?(args: unknown): Promise<string>;
  /** Only for a program that gets its tools from Nightshift (see codex.ts). */
  hands?: Hands;
}

/** Why a run ended that isn't about the run itself, so it can go on later. Codex has the same troubles. */
export class ClaudeTrouble extends Error {
  readonly kind: "signin" | "limit" | "offline";
  /** When the limit is over, if it's known. */
  readonly until: number | null;
  constructor(kind: ClaudeTrouble["kind"], message: string, until: number | null = null) {
    super(message);
    this.kind = kind;
    this.until = until;
  }
}

/** Where the CLI keeps its sign-in and conversations. */
export const configFolder = (): string => process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), ".claude");
/** Files no routine may read, whatever its rules say. */
export const signInFiles = (): string[] => [path.join(configFolder(), ".credentials.json")];

/**
 * Your own environment, without what would change how the CLI signs in or behaves. An API key in there
 * would be used instead of your plan. NIGHTSHIFT_TEST_API is for the tests, which use a pretend Claude.
 */
export function environment(): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|NIGHTSHIFT|MCP)_/i.test(k) && !/^(no_proxy|claudecode)$/i.test(k));
  const { CLAUDE_CONFIG_DIR, NIGHTSHIFT_TEST_API } = process.env;
  return {
    ...Object.fromEntries(inherited),
    ...(CLAUDE_CONFIG_DIR && { CLAUDE_CONFIG_DIR }),
    ...(NIGHTSHIFT_TEST_API && { ANTHROPIC_BASE_URL: NIGHTSHIFT_TEST_API, CLAUDE_CODE_OAUTH_TOKEN: "pretend", CLAUDE_CODE_MAX_RETRIES: "1" }),
    // A proxy must not swallow the agent's calls back to this app.
    NO_PROXY: [process.env.NO_PROXY ?? process.env.no_proxy, "127.0.0.1", "localhost"].filter(Boolean).join(","),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
  };
}

const runEnvironment = (): NodeJS.ProcessEnv => ({
  ...environment(),
  CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1",
  // "@file" in a prompt would otherwise be swapped for that file's contents without asking.
  CLAUDE_CODE_DISABLE_ATTACHMENTS: "1",
  // Memory is this app's job, and git status would list files your rules may hide.
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
  CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS: "1",
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
  CLAUDE_CODE_USE_POWERSHELL_TOOL: "1",
});

/** How many subagents can be at work at once. The CLI turns down any more. */
export const SUBAGENTS_AT_ONCE = 3;
/** What a subagent is called in the log and the inbox: what it was started for, and a number if there's one like it. */
export function subagentName(description: unknown, taken: Iterable<string>): string {
  const words = typeof description === "string" ? description.replace(/\s+/g, " ").trim().slice(0, 60) : "";
  const name = words || "Subagent";
  const all = new Set(taken);
  for (let n = 1; ; n++) {
    const unique = n === 1 ? name : `${name} (${n})`;
    if (!all.has(unique)) return unique;
  }
}
/** How long to wait to hear whether a call is a subagent's. It normally takes a few milliseconds. */
const WHO_ASKS = 10_000;

const subagentEnvironment: NodeJS.ProcessEnv = {
  // Only our own kind, whose tools we choose.
  CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS: "1",
  CLAUDE_CODE_FORK_SUBAGENT: "0",
  CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: "1",
  CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: String(SUBAGENTS_AT_ONCE),
  // Without its words, the tokens of its last step would be missing too.
  CLAUDE_CODE_FORWARD_SUBAGENT_TEXT: "1",
  CLAUDE_CODE_DISABLE_AGENT_PROGRESS_SUMMARIES: "1",
  // It may be waiting for your approval. The run has a time limit of its own.
  CLAUDE_ASYNC_AGENT_STALL_TIMEOUT_MS: String(48 * 3_600_000),
};

const newestFirst = (a: string, b: string) => b.localeCompare(a, "en", { numeric: true });
const folders = (dir: string): string[] => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(dir, d.name)).sort(newestFirst);
  } catch {
    return [];
  }
};

/** The copy that comes with the Claude desktop app, newest first. Its folder changes with every update. */
function desktopCopies(): string[] {
  const root = path.join(process.env.LOCALAPPDATA ?? "", "Claude-Data");
  const versions = folders(root).flatMap((app) => folders(path.join(app, "claude-code"))).sort((a, b) => newestFirst(path.basename(a), path.basename(b)));
  return versions.flatMap((v) => [path.join(v, "claude.exe"), ...folders(v).map((build) => path.join(build, "claude.exe"))]);
}

export interface Found {
  exe: string;
  /** It's the one inside the Claude desktop app. */
  desktop: boolean;
}

/** The one you name in NIGHTSHIFT_CLAUDE, then one you installed, then the one in the desktop app. */
export function findClaude(): Found | null {
  const exe = process.platform === "win32" ? "claude.exe" : "claude";
  const inPackage = path.join("node_modules", "@anthropic-ai", "claude-code", "bin", exe);
  const onPath = (process.env.PATH ?? "").split(path.delimiter).filter(path.isAbsolute).flatMap((dir) => [path.join(dir, exe), path.join(dir, inPackage)]);
  const installed = [process.env.NIGHTSHIFT_CLAUDE, ...onPath, path.join(homedir(), ".local", "bin", exe)].find((c) => c && fs.existsSync(c));
  if (installed) return { exe: installed, desktop: false };
  const copy = desktopCopies().find((c) => fs.existsSync(c));
  return copy ? { exe: copy, desktop: true } : null;
}

export const MISSING = "The Claude CLI isn't on this PC. Install Claude Code, then sign in under Settings. If it's somewhere unusual, set NIGHTSHIFT_CLAUDE to the full path of claude.exe.";

export function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  if (process.platform === "win32" && spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }).status === 0) return;
  // taskkill can fail on a busy PC. Then at least the program itself has to go.
  child.kill("SIGKILL");
}

const clip = (text: string) => (text.length > 20_000 ? `${text.slice(0, 20_000)}\n[cut short]` : text);
/** The rest of the app calls our own tools by one short name. */
const plainName = (tool: string) => (tool.startsWith("mcp__") ? tool.slice(5) : tool);

/**
 * The built-in tools it gets. Grep, Glob and WebSearch are only added when the routine opts in; every call
 * still goes through the permission gate. PowerShell rather than Bash, because the command rules are written for it.
 */
const offeredTools = (can: Abilities, cliTools = false) => [
  "Read",
  ...(can.change ? ["Edit", "Write"] : []),
  ...(can.command ? ["PowerShell"] : []),
  ...(can.site ? ["WebFetch"] : []),
  ...(cliTools ? ["Grep", "Glob", ...(can.site ? ["WebSearch"] : [])] : []),
];

function writeSettings(request: AgentRequest): { settings: string; mcp: string; agents: string | null } {
  fs.mkdirSync(request.home, { recursive: true });
  const put = (file: string, value: unknown) => {
    const at = path.join(request.home, file);
    fs.writeFileSync(at, JSON.stringify(value, null, 2));
    return at;
  };
  return {
    settings: put("settings.json", {
      // Without this it reads files and runs harmless-looking commands without asking anyone.
      permissions: { ask: ["*"] },
      // It would otherwise check each web address with Anthropic first. Your rules decide about those.
      skipWebFetchPreflight: true,
    }),
    mcp: put("mcp.json", {
      mcpServers: {
        // The timeout is how long it waits for your approval: longer than the longest you can set.
        [MCP_SERVER]: { type: "http", url: request.mcp.url, headers: { Authorization: `Bearer ${request.mcp.token}` }, timeout: 48 * 3_600_000 },
      },
    }),
    agents: request.subagents
      ? put("agents.json", {
          [SUBAGENT]: {
            description: "Does one separate piece of the work and returns what it found or did. It sees only the prompt you give it.",
            prompt: request.subagents,
            tools: [...offeredTools(request.can, request.cliTools), ...SUBAGENT_TOOLS.map(ownTool)],
            model: "inherit",
          },
        })
      : null,
  };
}

/** Long output is saved as projects/<folder>/<conversation>/tool-results/<file>, for it to read in parts. */
function isOwnOutput(sessionId: string, tool: string, input: any): boolean {
  if (tool !== "Read" || typeof input?.file_path !== "string" || !path.isAbsolute(input.file_path)) return false;
  const parts = path.relative(realPath(path.join(configFolder(), "projects")), realPath(input.file_path)).split(path.sep);
  return parts.length === 4 && parts[0] !== ".." && parts[1] === sessionId && parts[2] === "tool-results";
}

/** Whether the CLI still has this conversation. It clears out old ones by itself. */
export function canResume(sessionId: string): boolean {
  return folders(path.join(configFolder(), "projects")).some((d) => fs.existsSync(path.join(d, `${sessionId}.jsonl`)));
}

function readPlan(info: any): Plan {
  const at = (seconds: unknown) => (typeof seconds === "number" ? seconds * 1000 : null);
  const windows = Object.entries<any>(info.unifiedWindows ?? {}).flatMap(([name, w]) => (typeof w?.utilization === "number" && at(w.resetsAt) ? [{ name, used: w.utilization, resetsAt: at(w.resetsAt)! }] : []));
  return { at: Date.now(), status: info.status, type: info.rateLimitType ?? null, resetsAt: at(info.resetsAt), windows };
}

/** What an error from Claude means for the run, or null if trying again wouldn't help. */
function troubleOf(m: any, text: string, plan: Plan | null): ClaudeTrouble | null {
  if (m.error === "authentication_failed") return new ClaudeTrouble("signin", `The Claude CLI isn't signed in, or its sign-in has run out. Sign in under Settings. (${text})`);
  if (m.api_error === "usage_limit_reached") {
    const until = m.api_error_params?.rate_limit_info?.resetsAt;
    return new ClaudeTrouble("limit", text, typeof until === "number" ? until * 1000 : (plan?.resetsAt ?? null));
  }
  const status = m.api_error_status;
  const passing = m.api_error === "connection_failed" || ["server_error", "overloaded", "rate_limit"].includes(m.error) || status === 429 || status >= 500;
  return passing ? new ClaudeTrouble("offline", text) : null;
}

export function runClaude(request: AgentRequest, events: AgentEvents): AgentProcess {
  const files = writeSettings(request);
  const sessionId = request.resume ?? randomUUID();
  const child = spawn(
    request.exe,
    [
      "-p", "--output-format", "stream-json", "--verbose",
      // Only this kind of input can have pictures in it.
      ...(request.pictures?.length ? ["--input-format", "stream-json"] : []),
      ...(request.model ? ["--model", request.model] : []),
      ...(request.resume ? ["--resume", sessionId] : ["--session-id", sessionId]),
      "--tools", [...offeredTools(request.can, request.cliTools), ...(files.agents ? [AGENT_TOOL] : [])].join(","),
      ...(files.agents ? ["--agents", files.agents] : []),
      "--permission-mode", "default", "--permission-prompt-tool", ownTool(APPROVE_TOOL),
      // None of your own or the project's settings. They could add hooks, or allow things your rules don't.
      "--setting-sources", "", "--settings", files.settings,
      "--strict-mcp-config", "--mcp-config", files.mcp,
      "--disable-slash-commands",
    ],
    { cwd: request.cwd, env: { ...runEnvironment(), ...(files.agents && subagentEnvironment), ...request.env }, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
  );

  let stopping = false;
  let stderr = "";
  let lastWords = "";
  let result: any = null;
  let plan: Plan | null = null;
  let trouble: ClaudeTrouble | null = null;
  let tripped: Error | null = null;
  const tools = new Map<string, string>();
  const verdicts = new Map<string, boolean>();
  /** By message, because each block of one comes with the same count. */
  const counts = new Map<string, Tokens>();
  const subagentCounts = new Map<string, Tokens>();
  /** What each subagent is called, by the call that started it. */
  const subagents = new Map<string, string>();
  /** Who made each call. Undefined is the run itself. */
  const callers = new Map<string, string | undefined>();
  const waiting = new Map<string, () => void>();

  function add(...all: Tokens[]): Tokens {
    const sum = { tokensIn: 0, tokensOut: 0, tokensCached: 0 };
    for (const c of all) for (const key of Object.keys(sum) as (keyof Tokens)[]) sum[key] += c[key];
    return sum;
  }

  const nameOf = (call: string) => subagents.get(call) ?? "Subagent";

  function assistant(m: any): void {
    const { message } = m;
    // Set for everything that a subagent says and does.
    const by: string | undefined = m.parent_tool_use_id ? nameOf(m.parent_tool_use_id) : undefined;
    const text = (message.content ?? []).map((b: any) => b.text ?? "").join("\n").trim();
    if (m.is_api_error_message) {
      // The run itself goes on after a subagent's trouble. If it has the same, it says so too.
      if (by === undefined) trouble = troubleOf(m, text, plan);
      else events.note(`The subagent was cut off: ${text}`, by);
      return;
    }
    if (by === undefined) trouble = null;
    events.reached();
    const u = message.usage ?? {};
    const cached = u.cache_read_input_tokens ?? 0;
    (by === undefined ? counts : subagentCounts).set(message.id, { tokensIn: (u.input_tokens ?? 0) + cached + (u.cache_creation_input_tokens ?? 0), tokensOut: u.output_tokens ?? 0, tokensCached: cached });
    events.used(add(...counts.values(), ...subagentCounts.values()));
    for (const block of message.content ?? []) {
      if (block.type === "text" && block.text.trim()) {
        if (by === undefined) lastWords = block.text.trim();
        events.said(block.text.trim(), by);
      } else if (block.type === "tool_use") {
        tools.set(block.id, plainName(block.name));
        if (block.name === AGENT_TOOL && by === undefined) subagents.set(block.id, subagentName(block.input?.description, subagents.values()));
        callers.set(block.id, by);
        waiting.get(block.id)?.();
      }
    }
  }

  /** Who makes a call. The CLI says so right before it asks, but on another line, so the question can get here first. */
  async function known(call: string): Promise<boolean> {
    if (!request.subagents || callers.has(call)) return true;
    let timer: NodeJS.Timeout | undefined;
    await new Promise<void>((resolve) => {
      waiting.set(call, resolve);
      timer = setTimeout(resolve, WHO_ASKS);
    });
    clearTimeout(timer);
    waiting.delete(call);
    return callers.has(call);
  }

  function toolResult(block: any): void {
    const by = callers.get(block.tool_use_id);
    const tool = tools.get(block.tool_use_id) ?? "unknown tool";
    const { content } = block;
    const text = clip(Array.isArray(content) ? content.map((c: any) => c.text ?? `[${c.type}]`).join("\n") : String(content ?? ""));
    const allowed = verdicts.get(block.tool_use_id);
    if (allowed) return events.toolFinished(tool, !block.is_error, text, by);
    if (allowed === false) return; // already logged as refused
    // It turns some calls down before asking, such as a tool that doesn't exist or an edit that doesn't fit.
    if (block.is_error && /^\s*<tool_use_error>/.test(text)) return events.toolFinished(tool, false, text.replace(/<\/?tool_use_error>/g, "").trim(), by, false);
    // The permission gate is the only thing enforcing the rules. If a tool ever runs without asking, stop.
    tripped = new Error(`Claude ran "${tool}" without asking for permission first, so the run was stopped. This version of the Claude CLI may not be safe to use with Nightshift.`);
    void stop();
  }

  /**
   * The final count is the exact one. By model it also has what others used, such as for reading web pages,
   * but in a conversation that's carried on it includes everything from before. The other count leaves subagents out.
   */
  function finish(m: any): void {
    result = m;
    if (request.resume) {
      const u = m.usage ?? {};
      const cached = u.cache_read_input_tokens ?? 0;
      const tokensIn = (u.input_tokens ?? 0) + cached + (u.cache_creation_input_tokens ?? 0);
      if (tokensIn) events.used(add({ tokensIn, tokensOut: u.output_tokens ?? 0, tokensCached: cached }, ...subagentCounts.values()));
      return;
    }
    const models = Object.values<any>(m.modelUsage ?? {});
    if (!models.length) return;
    const sum = (...keys: string[]) => models.reduce((n, u) => n + keys.reduce((k, key) => k + (u[key] ?? 0), 0), 0);
    events.used({ tokensIn: sum("inputTokens", "cacheReadInputTokens", "cacheCreationInputTokens"), tokensOut: sum("outputTokens"), tokensCached: sum("cacheReadInputTokens") });
  }

  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return; // stray output, not protocol
    }
    if (tripped) return;
    if (m.type === "system" && m.subtype === "init" && m.model) events.model(m.model);
    else if (m.type === "system" && m.subtype === "api_retry") events.note(`Claude didn't answer properly (${m.error_status ?? "no connection"}). Trying again in ${Math.ceil((m.retry_delay_ms ?? 0) / 1000)} s`);
    else if (m.type === "rate_limit_event" && m.rate_limit_info) events.plan((plan = readPlan(m.rate_limit_info)));
    else if (m.type === "assistant") assistant(m);
    else if (m.type === "user" && Array.isArray(m.message?.content)) for (const b of m.message.content) if (b.type === "tool_result") toolResult(b);
    if (m.type === "result") finish(m);
  });
  child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-4_000)));
  child.stdin.on("error", () => {}); // it exited, which is reported below
  child.stdin.end(request.pictures?.length
    ? `${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: request.prompt }, ...request.pictures.map(({ data, mimeType }) => ({ type: "image", source: { type: "base64", media_type: mimeType, data } }))] } })}\n`
    : request.prompt);
  events.started(sessionId);

  const closed = new Promise<{ code: number | null; failed: Error | null }>((resolve) => {
    child.once("error", (e) => resolve({ code: null, failed: new Error(`Couldn't start the Claude CLI: ${e.message}`) }));
    child.once("close", (code) => resolve({ code, failed: null }));
  });

  async function run(): Promise<string> {
    const { code, failed } = await closed;
    if (failed ?? tripped) throw failed ?? tripped;
    if (stopping) throw new Error("Stopped.");
    if (!result) throw new Error(`The Claude CLI exited unexpectedly (code ${code}). ${stderr.trim().slice(-600)}`.trim());
    if (result.is_error) throw trouble ?? new Error(String(result.result ?? result.errors?.join(" ") ?? `The Claude CLI stopped early (${result.subtype}). ${stderr.trim().slice(-600)}`));
    return lastWords || String(result.result ?? "");
  }

  async function stop(): Promise<void> {
    if (stopping) return;
    stopping = true;
    killTree(child);
    await closed;
  }

  /** It calls this through our tool server before every tool, and waits for as long as the answer takes. */
  async function gate(args: any): Promise<string> {
    const deny = (message: string) => JSON.stringify({ behavior: "deny", message });
    if (typeof args?.tool_name !== "string" || typeof args.tool_use_id !== "string") return deny("Nightshift couldn't read this request.");
    let verdict = { allowed: false, reason: "The run is ending." };
    try {
      if (!(await known(args.tool_use_id))) verdict = { allowed: false, reason: "Nightshift couldn't tell whether you or a subagent made this call, so it was refused. Try it again." };
      else if (!stopping) verdict = await events.approve({ tool: plainName(args.tool_name), input: args.input, ownOutput: isOwnOutput(sessionId, args.tool_name, args.input), by: callers.get(args.tool_use_id) });
    } finally {
      verdicts.set(args.tool_use_id, verdict.allowed && !stopping);
    }
    return verdict.allowed && !stopping ? JSON.stringify({ behavior: "allow", updatedInput: args.input }) : deny(verdict.reason);
  }

  return { finished: run(), stop, gate };
}
