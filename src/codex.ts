// Drives OpenAI's Codex through "codex app-server": JSON messages, one per line, over stdin and stdout.
//
// Codex doesn't ask before every tool call, so its own tools can't be held to your rules. That's why they're all
// switched off, and it gets Nightshift's instead (see hands.ts), which do ask, every time. What's left of Codex's
// own can't get at anything: it's read-only, never asks to be let out, and works in an empty folder. If it uses a
// tool of its own all the same, the run is stopped. The one exception is its web search, which a routine only gets
// if you've turned that on and allow it every website.
//
// Its own subagents are switched off too. A subagent is another Codex instead (see subagents.ts).
//
// It's your own, unmodified program. Its sign-in, settings and conversations for Nightshift are in a folder of
// their own, so your Codex settings, tool servers and hooks don't count here and nothing of yours is changed.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import readline from "node:readline";
import { type AgentEvents, type AgentProcess, type AgentRequest, ClaudeTrouble, killTree, type Tokens } from "./claude.ts";
import { AGENT_HAND, HANDS, handTools, plainEnvironment, useHand } from "./hands.ts";
import { AGENT_TOOL, MCP_SERVER, SUBAGENT_TOOLS } from "./policy.ts";
import { Refusal } from "./providers.ts";
import { ValidationError } from "./store/validate.ts";
import { Crew, type LetIn, NO_TOKENS } from "./subagents.ts";
import type { Hands, Output, WithImage } from "./tools.ts";
import type { Plan } from "./types.ts";

export const CODEX_MISSING = "Codex isn't on this PC. Install the Codex CLI or OpenAI's extension for VS Code, then sign in under Settings. If it's somewhere unusual, set NIGHTSHIFT_CODEX to the full path of codex.exe.";
const SIGNED_OUT = "Codex isn't signed in for Nightshift, or its sign-in has run out. Sign in under Settings.";

const newestFirst = (a: string, b: string) => b.localeCompare(a, "en", { numeric: true });

/** The copies inside OpenAI's extension for VS Code and editors like it. Its folder changes with every update. */
function extensionCopies(): string[] {
  return [".vscode", ".vscode-insiders", ".cursor", ".windsurf"].flatMap((editor) => {
    const root = path.join(homedir(), editor, "extensions");
    try {
      return fs.readdirSync(root).filter((n) => n.startsWith("openai.chatgpt-")).sort(newestFirst).map((n) => path.join(root, n, "bin", "windows-x86_64", "codex.exe"));
    } catch {
      return [];
    }
  });
}

/** The one you name in NIGHTSHIFT_CODEX, then one you installed, then the one in the extension. */
export function findCodex(): string | null {
  const exe = process.platform === "win32" ? "codex.exe" : "codex";
  const vendor = path.join("vendor", "x86_64-pc-windows-msvc");
  const inPackage = ["bin", "codex"].flatMap((at) => [path.join("node_modules", "@openai", "codex-win32-x64", vendor, at, exe), path.join("node_modules", "@openai", "codex", "node_modules", "@openai", "codex-win32-x64", vendor, at, exe)]);
  const onPath = (process.env.PATH ?? "").split(path.delimiter).filter(path.isAbsolute).flatMap((dir) => [exe, ...inPackage].map((f) => path.join(dir, f)));
  const installed = path.join(process.env.LOCALAPPDATA ?? homedir(), "Programs", "OpenAI", "Codex", "bin", exe);
  return [process.env.NIGHTSHIFT_CODEX, ...onPath, installed, ...extensionCopies()].find((c) => c && fs.existsSync(c)) ?? null;
}

/** Your own Codex sign-in, which no routine may read. The one for Nightshift is in its data folder, which is off limits already. */
export const codexSignIn = (): string[] => [path.join(process.env.CODEX_HOME || path.join(homedir(), ".codex"), "auth.json")];

// Settings. They go along on the command line, so they win from any file.

/** Everything that could do something by itself, or would bring in things of yours. */
const OFF = [
  "shell_tool", "unified_exec", "view_image", "apps", "plugins", "remote_plugin", "hooks", "goals", "memories", "multi_agent", "multi_agent_v2", "image_generation", "tool_suggest",
  "sleep_tool", "browser_use", "browser_use_external", "computer_use", "in_app_browser", "skill_mcp_dependency_install", "shell_snapshot", "code_mode",
];
/** TOML writes text the way JSON does. */
const quote = (text: string) => JSON.stringify(text);

/** "pretend" is the address of a pretend OpenAI, for the tests and the check in probe.ts. */
function settings(mcp: string | null, pretend: string | undefined, webSearch = false): string[] {
  const at = `mcp_servers.${MCP_SERVER}`;
  return [
    ...OFF.map((f) => `features.${f}=false`),
    'approval_policy="never"', 'sandbox_mode="read-only"', `web_search="${webSearch ? "live" : "disabled"}"`, "agents.enabled=false",
    "project_doc_max_bytes=0", "skills.include_instructions=false", "skills.bundled.enabled=false",
    "analytics.enabled=false", "feedback.enabled=false", "check_for_update_on_startup=false",
    ...(mcp
      ? [
          `${at}.url=${quote(mcp)}`, `${at}.bearer_token_env_var="NIGHTSHIFT_RUN"`, `${at}.required=true`, `${at}.startup_timeout_sec=60`,
          // How long it waits for your approval: longer than the longest you can set.
          `${at}.tool_timeout_sec=${48 * 3_600}`,
          // Nightshift asks you itself, so Codex needn't as well.
          `${at}.default_tools_approval_mode="approve"`,
          `${at}.tool_input_schema_max_bytes=50000`,
        ]
      : []),
    ...(pretend
      ? [
          'model_provider="pretend"', 'model_providers.pretend.name="pretend"', `model_providers.pretend.base_url=${quote(`${pretend}/v1`)}`, 'model_providers.pretend.wire_api="responses"',
          "model_providers.pretend.request_max_retries=0", "model_providers.pretend.stream_max_retries=0", "features.enable_request_compression=false",
        ]
      : []),
  ].flatMap((s) => ["-c", s]);
}

// Talking to it

interface Server {
  ask(method: string, params?: object): Promise<any>;
  /** Resolves when the program has ended, with why if that wasn't our doing. */
  closed: Promise<Error>;
  /** Lets it save the conversation and end by itself, if it does so soon. */
  finish(): Promise<void>;
  stop(): Promise<void>;
}

function startServer(o: { exe: string; home: string; cwd: string; mcp?: { url: string; token: string }; pretend?: string; webSearch?: boolean; heard?(method: string, params: any): void }): Server {
  fs.mkdirSync(o.home, { recursive: true });
  const child = spawn(o.exe, [...settings(o.mcp?.url ?? null, o.pretend, o.webSearch), "app-server"], {
    cwd: o.cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    env: { ...plainEnvironment(), CODEX_HOME: o.home, ...(o.mcp && { NIGHTSHIFT_RUN: o.mcp.token }) },
  });
  let stderr = "";
  let ids = 0;
  const waiting = new Map<number, { resolve(value: any): void; reject(e: Error): void }>();
  const send = (message: object) => void child.stdin.write(`${JSON.stringify(message)}\n`);

  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return; // stray output, not protocol
    }
    if (typeof m.method !== "string") {
      const asked = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) asked?.reject(new Refused(String(m.error.message ?? "Codex answered with an error.")));
      else asked?.resolve(m.result);
    } else if (m.id !== undefined) {
      // It wants a yes for something of its own. Everything it may do goes through Nightshift's tools, so that's always no.
      if (/requestApproval$/.test(m.method)) send({ id: m.id, result: { decision: "decline" } });
      else if (m.method === "mcpServer/elicitation/request") send({ id: m.id, result: { action: "decline", content: null } });
      else send({ id: m.id, error: { code: -32601, message: "Not available here" } });
    } else o.heard?.(m.method, m.params ?? {});
  });
  child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-4_000)));
  child.stdin.on("error", () => {}); // it exited, which is reported below

  const closed = new Promise<Error>((resolve) => {
    child.once("error", (e) => resolve(new Error(`Couldn't start Codex: ${e.message}`)));
    child.once("close", (code) => resolve(new Error(`Codex exited unexpectedly (code ${code}). ${stderr.trim().slice(-600)}`.trim())));
  });
  void closed.then((e) => {
    for (const { reject } of waiting.values()) reject(e);
    waiting.clear();
  });
  let over = false;
  void closed.then(() => (over = true));

  const ask = async (method: string, params: object = {}): Promise<any> => {
    if (over) throw await closed;
    const id = ++ids;
    const answer = new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
    send({ id, method, params });
    return answer;
  };
  return {
    closed,
    ask: async (method, params) => {
      if (method === "initialize") {
        const hello = await ask(method, { clientInfo: { name: "nightshift", title: "Nightshift", version: "1" } });
        send({ method: "initialized" });
        return hello;
      }
      return ask(method, params);
    },
    finish: async () => {
      child.stdin.end();
      await Promise.race([closed, new Promise((r) => setTimeout(r, 5_000))]);
    },
    stop: async () => {
      killTree(child);
      await closed;
    },
  };
}

// Limits

/** Codex names a limit by its length. These two are the ones that Nightshift knows from Claude too. */
function windowName(minutes: unknown): string {
  const hours = typeof minutes === "number" ? Math.round(minutes / 60) : 0;
  if (hours === 5) return "five_hour";
  if (hours === 168) return "seven_day";
  return !hours ? "other limit" : hours % 24 ? `${hours}-hour limit` : `${hours / 24}-day limit`;
}

/** Null if it says nothing about limits, as with an API key. */
export function readCodexPlan(snapshot: any, now = Date.now()): Plan | null {
  const at = (t: unknown) => (typeof t === "number" ? (t > 1e12 ? t : t * 1000) : null);
  const windows = [snapshot?.primary, snapshot?.secondary].flatMap((w) => (typeof w?.usedPercent === "number" && at(w.resetsAt) ? [{ name: windowName(w.windowDurationMins), used: w.usedPercent / 100, resetsAt: at(w.resetsAt)! }] : []));
  if (!windows.length) return null;
  const full = windows.filter((w) => w.used >= 1).sort((a, b) => b.resetsAt - a.resetsAt)[0];
  // Any limit that's full stops everything in Codex, whatever it's called.
  return { at: now, status: full ? "rejected" : "allowed", type: full ? (full.name === "five_hour" ? "five_hour" : "seven_day") : null, resetsAt: full?.resetsAt ?? null, windows };
}

// Running

export interface CodexRequest extends AgentRequest {
  /** The folder with Codex's sign-in, settings and conversations for Nightshift. */
  codexHome: string;
  pretend?: string;
  /** Also offer Codex's own web search. It doesn't ask, so only where every website is allowed. */
  webSearch?: boolean;
  /** Without this there are no subagents. */
  letIn?: LetIn;
}

/**
 * Codex itself tells the model that its sandbox is read-only and that nothing can be approved. That's about its own
 * tools, but runs have taken it to mean that they couldn't change any file, and gave up without trying.
 */
export const ABOUT = (folder: string, webSearch = false) => `You work inside Nightshift, an app that runs routines on the user's PC. Your own shell, file, patch${webSearch ? " and image tools are switched off here, so don't try them. Your own web search does work." : ", image and web tools are switched off here, so don't try them."} Anything you're told about a read-only sandbox or filesystem, or about approvals being off, is only about those switched-off tools. It does not limit Nightshift's tools. What you may read, change and run is what your instructions list under "What you may do", and Nightshift checks each call. Never report that you have read-only access unless a call to Edit or Write was actually refused. Use the tools of the "${MCP_SERVER}" server instead: Read, Edit, Write, PowerShell, WebFetch and ${AGENT_TOOL}, as far as you have them, and the ones your instructions name, such as mcp__${MCP_SERVER}__list_files. If you don't see them, search your tools for "${MCP_SERVER}". Your working folder is ${folder}, whatever else you're told about the current directory.`;

/** What can show up in a conversation without anything having been done. */
const HARMLESS = ["userMessage", "agentMessage", "reasoning", "plan", "contextCompaction", "hookPrompt", "sleep", "functionCallOutput"];

/** What it did by itself, or null if all is well. */
export function ranByItself(item: any, done: boolean): string | null {
  if (HARMLESS.includes(item?.type)) return null;
  // "codex" is where its look at what servers offer is listed. Nightshift's is the only one.
  if (item?.type === "mcpToolCall") return [MCP_SERVER, "codex"].includes(item.server) ? null : `${item.server} ${item.tool}`;
  // It may still try to patch a file. Without a right to write, that fails.
  if (item?.type === "fileChange") return done && !["failed", "declined"].includes(item.status) ? "a patch" : null;
  return String(item?.type ?? "something unknown");
}

/** Codex did something without asking. That ends the whole run, also if a subagent did it. */
class OwnTool extends Error {
  constructor(did: string) {
    super(`Codex used a tool of its own (${did}) without asking for permission first, so the run was stopped. This version of Codex may not be safe to use with Nightshift.`);
  }
}

/** What an error from Codex means for the run. An ordinary error if trying again wouldn't help. */
export function codexTrouble(error: any, until: number | null): Error {
  const info = error?.codexErrorInfo;
  const kind = typeof info === "string" ? info : (Object.keys(info ?? {})[0] ?? "");
  const status = (typeof info === "object" && info?.[kind]?.httpStatusCode) || 0;
  const text = [error?.message, error?.additionalDetails].filter(Boolean).join(" ") || "Codex stopped without saying why.";
  if (kind === "unauthorized" || status === 401) return new ClaudeTrouble("signin", `${SIGNED_OUT} (${text})`);
  if (/(usage|spend)LimitExceeded$/i.test(kind)) return new ClaudeTrouble("limit", text, until);
  if (/^(serverOverloaded|internalServerError|httpConnectionFailed|responseStream|responseTooManyFailedAttempts|rateLimitExceeded|flexUnavailable|policyCapacityUnavailable)/.test(kind) && !(status >= 400 && status < 429)) return new ClaudeTrouble("offline", text);
  return new Error(text);
}

/** Codex answered a request of Nightshift's with an error. */
class Refused extends Error {}

/** What Codex says if it can't reach OpenAI for a moment. Only words that are known to mean that. */
const OUTAGE = /workspace routing discovery timed out|error sending request for url|connection (?:refused|reset|timed out)|network is unreachable|dns error|failed to lookup address|\b50[234] (?:bad gateway|service unavailable|gateway time-?out)/i;
/** These don't pass by themselves, also if the same message talks about a connection. */
const LASTING = /\b40[0-9]\b|unauthorized|forbidden|log ?in|sign(?:ed)? ?in|auth(?:entication|orization)?\b|token|usage limit|quota|config|certificate/i;

/** Whether a request that Codex turned down before it began its turn is worth trying again in a few minutes. */
export const isOutage = (message: string): boolean => OUTAGE.test(message) && !LASTING.test(message);

const sessionFolders = (home: string) => ["sessions", "archived_sessions"].map((n) => path.join(home, n));

/** Whether Codex still has this conversation. */
export function canResumeCodex(home: string, sessionId: string): boolean {
  return sessionFolders(home).some((folder) => {
    try {
      return fs.readdirSync(folder, { recursive: true }).some((f) => String(f).includes(sessionId));
    } catch {
      return false;
    }
  });
}

export const runCodex = (request: CodexRequest, events: AgentEvents): AgentProcess => startCodex(request, events, null);

/** "part" is what a subagent is told besides its task, or null for the run itself. */
function startCodex(request: CodexRequest, events: AgentEvents, part: string | null): AgentProcess {
  fs.mkdirSync(request.home, { recursive: true });
  // Nothing of a project's may count, such as its AGENTS.md or its own Codex settings, so it starts in an empty folder.
  const cwd = path.join(request.home, "codex");
  fs.mkdirSync(cwd, { recursive: true });
  const ending = new AbortController();
  let stopping = false;
  let lastWords = "";
  let streamed = "", pendingText = "";
  let thread = "";
  let turn = "";
  /** Whether its turn has begun, as far as it let us know. From then on, starting over could do things twice. */
  let working = false;
  let plan: Plan | null = null;
  /** What the conversation had used before this turn. */
  let before: Tokens | null = request.resume ? null : NO_TOKENS;
  const crew = new Crew(events, (prompt, theirs) => startCodex({ ...request, prompt, resume: null, subagents: null }, theirs, request.subagents!), (why) => {
    if (why instanceof OwnTool) caught(why);
  });
  let over: { resolve(words: string): void; reject(e: Error): void };
  const result = new Promise<string>((resolve, reject) => (over = { resolve, reject }));
  result.catch(() => {}); // it's awaited below, but may fail before that

  const tokensOf = (u: any): Tokens => ({ tokensIn: u?.inputTokens ?? 0, tokensOut: u?.outputTokens ?? 0, tokensCached: u?.cachedInputTokens ?? 0 });
  const minus = (a: Tokens, b: Tokens): Tokens => ({ tokensIn: a.tokensIn - b.tokensIn, tokensOut: a.tokensOut - b.tokensOut, tokensCached: a.tokensCached - b.tokensCached });
  const saw = (snapshot: any) => {
    const next = readCodexPlan(snapshot);
    if (next) events.plan((plan = next));
  };

  function caught(why: Error): void {
    over.reject(why);
    void stop();
  }

  /** It has searched already, so all that's left is to log and count it, and to stop if it shouldn't have. */
  async function searched(item: any): Promise<void> {
    const query = [item.query, item.action?.query, item.action?.url].find((q) => typeof q === "string" && q) ?? "(Codex didn't say what for)";
    const { allowed } = await events.approve({ tool: "WebSearch", input: { query }, already: true });
    if (!allowed && !stopping) caught(new OwnTool("a web search"));
  }

  function onItem(item: any, done: boolean): void {
    working = true;
    if (item?.type === "webSearch" && request.webSearch) {
      events.reached();
      return void (done && searched(item));
    }
    const did = ranByItself(item, done);
    if (did) return caught(new OwnTool(did));
    if (item.type !== "userMessage") events.reached();
    if (done && item.type === "agentMessage" && item.text?.trim()) {
      lastWords = item.text.trim();
      const rest = item.text.startsWith(streamed) ? item.text.slice(streamed.length) : item.text;
      if (rest.trim()) events.said(rest.trim());
      streamed = pendingText = "";
    }
  }

  function heard(method: string, p: any): void {
    if (stopping) return;
    if (method.startsWith("turn/")) working = true;
    if (method === "item/agentMessage/delta" && typeof p.delta === "string") {
      working = true;
      events.reached();
      pendingText += p.delta;
      if (pendingText.length >= 400 || pendingText.includes("\n")) {
        events.said(pendingText);
        streamed += pendingText;
        pendingText = "";
      }
    } else if (method === "item/started" || method === "item/completed") onItem(p.item, method === "item/completed");
    else if (method === "account/rateLimits/updated") saw(p.rateLimits);
    else if (method === "turn/started") turn ||= p.turn?.id ?? "";
    else if (method === "thread/tokenUsage/updated" && p.threadId === thread) {
      const total = tokensOf(p.tokenUsage?.total);
      // A conversation that's carried on first tells what it had used already.
      if (!turn || p.turnId !== turn) return void (before = total);
      before ??= minus(total, tokensOf(p.tokenUsage?.last));
      crew.used(minus(total, before));
    } else if (method === "error" && p.willRetry) events.note(`Codex didn't answer properly (${p.error?.message ?? "no connection"}). It tries again`);
    else if (method === "turn/completed" && (!turn || p.turn?.id === turn)) {
      if (p.turn?.status === "completed") over.resolve(lastWords);
      else over.reject(codexTrouble(p.turn?.error, plan?.resetsAt ?? null));
    }
  }

  const hands = approvedHands(request, events, ending.signal, { ...(part !== null && { only: SUBAGENT_TOOLS }), ...(request.subagents && request.letIn && { crew }) });
  const pass = part === null ? null : request.letIn!(hands);
  const server = startServer({ exe: request.exe, home: request.codexHome, cwd, mcp: pass ? { url: request.mcp.url, token: pass.token } : request.mcp, pretend: request.pretend ?? process.env.NIGHTSHIFT_TEST_CODEX, webSearch: request.webSearch, heard });
  void server.closed.then((e) => over.reject(e));

  async function run(): Promise<string> {
    try {
      await server.ask("initialize");
      const { account, requiresOpenaiAuth } = await server.ask("account/read", { refreshToken: false });
      if (!account && requiresOpenaiAuth) throw new ClaudeTrouble("signin", SIGNED_OUT);
      const limits = () => server.ask("account/rateLimits/read").then((r) => saw(r?.rateLimits), () => {}); // an API key has none
      if (account?.type === "chatgpt") await limits();
      const shared = { cwd, approvalPolicy: "never", sandbox: "read-only", developerInstructions: [ABOUT(request.cwd, request.webSearch), part].filter(Boolean).join("\n\n"), ...(request.model && { model: request.model }) };
      // Nobody goes on with a subagent's conversation, so it isn't kept.
      const started = request.resume ? await server.ask("thread/resume", { threadId: request.resume, excludeTurns: true, ...shared }) : await server.ask("thread/start", { ...shared, ...(part !== null && { ephemeral: true }) });
      thread = started.thread.id;
      events.started(thread);
      if (started.model) events.model(started.model);
      const begun = await server.ask("turn/start", { threadId: thread, input: [{ type: "text", text: request.prompt, text_elements: [] }, ...(part === null ? request.pictures ?? [] : []).map(({ data, mimeType }) => ({ type: "image", url: `data:${mimeType};base64,${data}` }))] });
      turn ||= begun?.turn?.id ?? "";
      const words = await result;
      if (account?.type === "chatgpt") await Promise.race([limits(), new Promise((r) => setTimeout(r, 5_000))]);
      return words;
    } catch (e) {
      // If it was stopped for using its own tools, that's what matters.
      if (stopping) throw await result.then(() => new Error("Stopped."), (why) => why);
      throw e instanceof Refused && !working && isOutage(e.message) ? new ClaudeTrouble("offline", e.message) : e;
    } finally {
      await crew.stop(); // if it ended without waiting for them
      if (!stopping) await server.finish();
      await stop();
      pass?.leave();
    }
  }

  async function stop(): Promise<void> {
    if (!stopping) {
      stopping = true;
      ending.abort();
      // Does nothing if the turn had already ended in some way.
      over.reject(new Error("Stopped."));
    }
    // Subagents first: ending a program can take seconds on a busy PC, and theirs may have a command running.
    await Promise.all([crew.stop(), server.stop()]);
  }

  return { finished: run(), stop, hands };
}

/** With a "crew" it can start subagents. "only" is which of Nightshift's other tools are on offer. */
export function approvedHands(request: AgentRequest, events: AgentEvents, signal: AbortSignal, { crew, only }: { crew?: Crew; only?: string[] } = {}): Hands {
  function start(args: unknown): Promise<string> {
    if (!crew) throw new ValidationError(["There are no subagents here."]);
    return crew.delegate(args);
  }
  /** Every call of a tool comes by here, and none runs before the answer. */
  async function call(name: string, args: unknown, own: () => Promise<Output>): Promise<{ ok: boolean } & WithImage> {
    const agent = name === AGENT_TOOL;
    const hand = agent || HANDS.includes(name);
    const tool = hand ? name : `${MCP_SERVER}__${name}`;
    if (signal.aborted) return { ok: false, text: "The run is ending." };
    const verdict = await events.approve({ tool, input: args ?? {} });
    if (!verdict.allowed || signal.aborted) return { ok: false, text: verdict.reason || "The run is ending." };
    let answer: { ok: boolean } & WithImage;
    try {
      const output = await (agent ? start(args) : hand ? useHand(name, args, { folder: request.cwd, signal }) : own());
      answer = { ok: true, ...(typeof output === "string" ? { text: output } : output) };
    } catch (e) {
      if (!(e instanceof ValidationError)) console.error(`The tool ${tool} failed:`, e);
      answer = { ok: false, text: (e as Error).message };
    }
    events.toolFinished(tool, answer.ok, answer.text);
    return answer;
  }
  return { tools: [...handTools(request.can), ...(crew ? [AGENT_HAND] : [])], call, only };
}

// The account

export interface CodexState {
  missing: boolean;
  path: string | null;
  version: string | null;
  /** Null until it's been asked. */
  signedIn: boolean | null;
  email: string | null;
  plan: string | null;
  /** What it can use, best first. */
  models: string[];
}

const NOTHING: CodexState = { missing: false, path: null, version: null, signedIn: null, email: null, plan: null, models: [] };
const SIGN_IN_TIME = 10 * 60_000;
/** How old what's known about its limits may be when a run picks between Claude and Codex. */
const FRESH = 10 * 60_000;
/** If it couldn't say whether it's signed in, such as while the PC was starting up, how soon to ask again. */
const ASK_AGAIN = 2 * 60_000;

/** The models in Codex's list that say what they take, without pictures among it. */
export const blindModels = (list: unknown): Set<string> =>
  new Set((Array.isArray(list) ? list : []).filter((m) => typeof m?.model === "string" && Array.isArray(m.inputModalities) && !m.inputModalities.includes("image")).map((m) => m.model));

/** Whether Codex is there and signed in for Nightshift. */
export class CodexAccount {
  readonly #home: string;
  readonly #changed: () => void;
  readonly #plan: (plan: Plan) => void;
  #state = NOTHING;
  #at = 0;
  #looking: Promise<CodexState> | null = null;
  #timer: NodeJS.Timeout | undefined;
  /** Models that Codex says can't take pictures. */
  #blind = new Set<string>();
  readonly #refusal: Refusal;

  constructor(home: string, changed: () => void, plan: (plan: Plan) => void) {
    this.#home = home;
    this.#changed = changed;
    this.#plan = plan;
    this.#refusal = new Refusal(path.join(home, "auth.json"));
  }

  get state(): CodexState {
    return this.#refusal.counts() ? { ...this.#state, signedIn: false } : this.#state;
  }

  /** Whether a model takes pictures. One that Codex says nothing about counts as if it does, like its default. */
  sees(model: string | null): boolean {
    return !model || !this.#blind.has(model);
  }

  /** A run found out that the sign-in doesn't work any more. Codex keeps saying that it's signed in. */
  refused(): void {
    this.#refusal.set();
    this.#changed();
    void this.look();
  }

  /** A run got an answer, so the sign-in works. */
  worked(): void {
    if (this.#refusal.clear()) this.#changed();
  }

  get #used(): boolean {
    return !!process.env.NIGHTSHIFT_TEST_CODEX || fs.existsSync(this.#home);
  }

  /** At the start, without running Codex for people who have never used it here. */
  async start(): Promise<void> {
    if (this.#used) return void (await this.look());
    const exe = findCodex();
    this.#state = { ...NOTHING, missing: !exe, path: exe, signedIn: exe ? false : null };
    this.#changed();
  }

  /** Looks again if that's been a while. Nothing to do for who doesn't use it. */
  async fresh(now = Date.now()): Promise<void> {
    const { signedIn } = this.#state;
    const age = now - this.#at;
    if (signedIn ? age > FRESH : signedIn === null && age > ASK_AGAIN && this.#used) await this.look();
  }

  /** Several calls at once share one answer. */
  look(): Promise<CodexState> {
    return (this.#looking ??= this.#look().finally(() => (this.#looking = null)));
  }

  async #look(): Promise<CodexState> {
    const exe = findCodex();
    let next: CodexState = { ...NOTHING, missing: !exe, path: exe };
    if (exe) {
      const server = startServer({ exe, home: this.#home, cwd: homedir(), pretend: process.env.NIGHTSHIFT_TEST_CODEX });
      const timer = setTimeout(() => void server.stop(), 30_000);
      try {
        const hello = await server.ask("initialize");
        next.version = /\/(\d+(?:\.\d+)+)/.exec(String(hello?.userAgent ?? ""))?.[1] ?? null;
        const { account, requiresOpenaiAuth } = await server.ask("account/read", { refreshToken: false });
        next = { ...next, signedIn: !!account || requiresOpenaiAuth === false, email: account?.email ?? null, plan: account?.type === "chatgpt" ? (account.planType ?? null) : account?.type === "apiKey" ? "API key" : null };
        if (next.signedIn) {
          const [limits, models] = await Promise.all([server.ask("account/rateLimits/read").catch(() => null), server.ask("model/list", {}).catch(() => null)]);
          const plan = readCodexPlan(limits?.rateLimits);
          if (plan) this.#plan(plan);
          next.models = (models?.data ?? []).filter((m: any) => !m.hidden && typeof m.model === "string").map((m: any) => m.model);
          if (models) this.#blind = blindModels(models.data);
        }
      } catch (e) {
        console.error("Couldn't ask Codex about its sign-in:", (e as Error).message);
      } finally {
        clearTimeout(timer);
        await server.stop();
      }
    }
    this.#at = Date.now();
    this.#state = next;
    this.#changed();
    return this.state;
  }

  /** Opens Codex's own sign-in in a window. It opens your browser, and Nightshift never sees your password. */
  signIn(): void {
    const exe = findCodex();
    if (!exe) throw new ValidationError([CODEX_MISSING]);
    fs.mkdirSync(this.#home, { recursive: true });
    spawn("cmd.exe", ["/d", "/s", "/c", `"start "Sign in to Codex" "${exe}" login"`], { env: { ...plainEnvironment(), CODEX_HOME: this.#home }, cwd: homedir(), windowsHide: true, windowsVerbatimArguments: true, stdio: "ignore" });
    const until = Date.now() + SIGN_IN_TIME;
    clearInterval(this.#timer);
    this.#timer = setInterval(async () => {
      if ((await this.look()).signedIn || Date.now() > until) clearInterval(this.#timer);
    }, 5_000);
  }

  close(): void {
    clearInterval(this.#timer);
  }
}
