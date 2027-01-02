// Drives Google's Antigravity CLI (agy) in its headless mode: JSON messages, one per line, over stdin and stdout.
//
// It's your own, unmodified program with its own Google sign-in, which is what Google's terms ask for. Nightshift
// never sees that sign-in. It only counts in the home folder where it was made (seen with agy 1.6.7), so every run
// uses the one that you signed in to under Settings. What belongs to a single run is in a workspace of its own.
//
// Like Codex, it doesn't ask Nightshift before it uses a tool of its own. So it gets Nightshift's tools, which do ask
// (see hands.ts), and its own are refused three times over: by its permission rules, by a hook that runs before
// every call, and here, where a run is stopped if one of them worked all the same. Before a version of it does any
// work, probe.ts tries that out with a pretend model. The one exception is its web search, which a routine only gets if
// you've turned that on and allow it every website.
//
// Its own subagents stay off as well. A subagent is another Antigravity instead (see subagents.ts). As it makes its
// calls one after another (seen with 1.6.7), they work one by one.
//
// Its input only takes text: with a picture in it, it stops, and "@file" stays text. It does pass on the pictures that
// one of Nightshift's tools gives back (both seen with 1.6.7), so a run looks at what you sent with view_pictures.
//
// What's here comes from Google's documentation. Where that's silent, this stops instead of guessing.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import readline from "node:readline";
import { type AgentEvents, type AgentProcess, type AgentRequest, ClaudeTrouble, killTree } from "./claude.ts";
import { approvedHands } from "./codex.ts";
import { APP_ROOT, findProgram, readFile, writeFile } from "./config.ts";
import { plainEnvironment } from "./hands.ts";
import { AGENT_TOOL, MCP_SERVER, SUBAGENT_TOOLS } from "./policy.ts";
import { ValidationError } from "./store/validate.ts";
import { Crew, type LetIn } from "./subagents.ts";
import { handleMcp, type RunTools } from "./tools.ts";

export const AGY_MISSING = "The Antigravity CLI isn't on this PC. Install it, then sign in under Settings. If it's somewhere unusual, set NIGHTSHIFT_AGY to the full path of agy.exe.";
const SIGNED_OUT = "Antigravity isn't signed in, or its sign-in has run out. Sign in under Settings.";

export const validAgyModel = (id: string): boolean => /^[a-z0-9][a-z0-9._-]{1,99}$/i.test(id);

/** The one you name in NIGHTSHIFT_AGY, then one on your PATH, then where Google's installer puts it. */
export function findAgy(): string | null {
  const exe = process.platform === "win32" ? "agy.exe" : "agy";
  return findProgram("NIGHTSHIFT_AGY", null, (dir) => [path.join(dir, exe)], [path.join(process.env.LOCALAPPDATA ?? homedir(), "agy", "bin", exe)]);
}

/**
 * Your environment, with another home folder, so that none of your own Antigravity settings, hooks or tool servers
 * count. A key or a cloud project in there could make Google bill a run to that instead of your plan.
 */
function environment(profile: string, more: Record<string, string> = {}): NodeJS.ProcessEnv {
  const kept = Object.entries(plainEnvironment()).filter(([k]) => !/^(GEMINI|GOOGLE|AGY|GCLOUD|CLOUDSDK|VERTEX)/i.test(k) && !/^(HOME|USERPROFILE)$/i.test(k));
  return { ...Object.fromEntries(kept), HOME: profile, USERPROFILE: profile, ...more };
}

// What it's told before a run

const TOOL = (name: string) => `mcp_${MCP_SERVER}_${name}`;
/** Every kind of action it knows. A refusal wins from anything that would allow the same. */
const ACTIONS = ["read_file", "write_file", "read_url", "execute_url", "download_url", "command", "unsandboxed"];

/** What it calls its own web search. */
const SEARCH = "search_web";

/** What the folders of subagents start with. */
const PART_FOLDER = "antigravity-part-";

const conversation = (home: string, id: string) => path.join(home, "antigravity-conversations", id);

/** Whether a conversation was had by who has this folder. Antigravity itself has those of every routine in one place. */
export const canResumeAgy = (home: string, id: string): boolean => /^[\w-]{8,100}$/.test(id) && fs.existsSync(conversation(home, id));

/** Other runs may be using the same file right now, and Antigravity watches it, so it's left alone if it's right. */
function keepFile(file: string, content: string): void {
  if (readFile(file) !== content) writeFile(file, content);
}

/**
 * Writes its settings for one run. In the profile, which all runs share, is only what's the same for each of them.
 * The address and token of this run are in its workspace.
 */
function writeProfile(request: AgyRequest, names: string[]): { work: string; settings: string; servers: string } {
  const config = path.join(request.profile, ".gemini", "config");

  // The hook is one line for cmd.exe. Quotes are only used if the path needs them, as it can trip over those.
  const gate = path.join(config, "nightshift-gate.cmd");
  keepFile(path.join(config, "nightshift-gate.cjs"), fs.readFileSync(path.join(APP_ROOT, "src", "agy-gate.cjs"), "utf8"));
  keepFile(gate, `@"${process.execPath.replaceAll("%", "%%")}" "%~dp0nightshift-gate.cjs"\r\n`);
  const command = /^[\w:\\.-]+$/.test(gate) ? gate : `"${gate}"`;
  keepFile(path.join(config, "hooks.json"), JSON.stringify({ nightshift: { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command, timeout: 60 }] }] } }, null, 2));
  keepFile(path.join(config, "mcp_config.json"), JSON.stringify({ mcpServers: {} }, null, 2));

  // Up to 1.18.1 every routine had a profile of its own, which was never signed in.
  fs.rmSync(path.join(request.home, "antigravity"), { recursive: true, force: true });
  // Left behind if Nightshift was cut off while a subagent worked.
  fs.mkdirSync(request.home, { recursive: true });
  for (const name of fs.readdirSync(request.home)) {
    if (!name.startsWith(PART_FOLDER)) continue;
    try {
      fs.rmSync(path.join(request.home, name), { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
    } catch {} // another program holds a file in it, so a later run removes it. The token in there is no good any more.
  }
  // It starts in a folder with nothing else in it, so nothing in a project, such as its .agents folder, can count.
  const work = path.join(request.home, "antigravity-work");
  const servers = path.join(work, ".agents", "mcp_config.json");
  writeFile(servers, JSON.stringify({
    mcpServers: {
      [MCP_SERVER]: {
        serverUrl: request.mcp.url, headers: { Authorization: `Bearer ${request.mcp.token}` },
        // How long it waits for your approval: longer than the longest you can set.
        timeoutSeconds: 48 * 3_600,
        // Otherwise it would need a tool of its own to find and call these.
        tools: Object.fromEntries(names.map((n) => [n, { eager: true }])),
      },
    },
  }, null, 2));

  const settings = path.join(request.home, "antigravity-settings.json");
  writeFile(settings, JSON.stringify({
    // Empty is how it writes its default mode, and the word "default" is an error. It has to be there: without it,
    // it runs in auto mode, which approves some things by itself.
    agentMode: "", toolPermission: "request-review", allowNonWorkspaceAccess: false, trustedWorkspaces: [work],
    permissions: { allow: [`mcp(${MCP_SERVER}/*)`], deny: ACTIONS.map((a) => `${a}(*)`) },
    // Only what your plan includes. With this on, it would go on with credits once that's used up.
    useG1Credits: false,
    disableSlashCommands: true, sharedServer: "off", notifications: false,
    ...(request.pretend && { modelProvider: "gemini" }),
  }, null, 2));
  return { work, settings, servers };
}

const ABOUT = (folder: string, webSearch = false) => `You work inside Nightshift, an app that runs routines on the user's PC. Your own tools for files, commands, ${webSearch ? "web pages" : "the web"} and other agents are switched off here, so don't try them.${webSearch ? ` Of your own tools, only ${SEARCH} works.` : ""} Use the ones whose names start with ${TOOL("")} instead: ${TOOL("Read")}, ${TOOL("Edit")}, ${TOOL("Write")}, ${TOOL("PowerShell")}, ${TOOL("WebFetch")} and ${TOOL(AGENT_TOOL)}, as far as you have them. Where your instructions name a tool such as mcp__${MCP_SERVER}__list_files, that's ${TOOL("list_files")}. Your working folder is ${folder}, whatever else you're told about the current directory.`;

/** "@name" at the start of a word puts a file in the prompt, without asking. With a space after it, it's only text. */
export const withoutMentions = (prompt: string): string => prompt.replace(/(^|[\s("'`[])@(?=\S)/g, "$1@ ");

// Running

/** Approval identifies the original path and the bytes Nightshift will execute. */
export function agyCliKey(exe: string, copy = exe): string {
  return `${exe}|${createHash("sha256").update(fs.readFileSync(copy)).digest("hex")}`;
}

export interface AgyRequest extends AgentRequest {
  /** Synchronous check of the staged executable, immediately before launch. */
  checkLaunch: (key: string) => void;
  /** The home folder it's signed in to. All runs share it. */
  profile: string;
  /** What comes before its own arguments. Only for the tests, whose pretend Antigravity is a script. */
  before?: string[];
  /** The address of a pretend Google, for the check in probe.ts. */
  pretend?: string;
  /** Also let it use its own web search. It doesn't ask, so only where every website is allowed. */
  webSearch?: boolean;
  /** Without this there are no subagents. */
  letIn?: LetIn;
}

/** It got around the rules. The runner starts nothing more with this copy of it. */
export class AgyUnsafe extends Error {
  constructor(did: string) {
    super(`Antigravity used a tool of its own (${did}) without asking for permission first, so the run was stopped. This version of it may not be safe to use with Nightshift.`);
  }
}

/** Whether a step is its own web search, and nothing else. */
const isSearch = (step: any): boolean => step?.tool_name === SEARCH && (step.tool_info?.name ?? SEARCH) === SEARCH;

/**
 * What it did by itself according to one step, or null if all is well. A call that was refused ends with an error.
 * "webSearch" is whether this run may use its own web search.
 */
export function agyDidItself(step: any, webSearch = false): string | null {
  if (step?.subagent_info) {
    // As seen with 1.6.7: one that's asked for has no conversation yet, and if the hook refuses it, the list ends up
    // empty. One that did start has a conversation.
    const { subagents } = step.subagent_info;
    const none = Array.isArray(subagents) && (step.state === "ERROR" ? !subagents.length : step.state === "ACTIVE" && subagents.every((s) => s && !s.conversation_id));
    return none ? null : "another agent";
  }
  const name = step?.tool_info?.name ?? step?.tool_name;
  if (!name && step?.step_type !== "tool") return null;
  if (typeof name === "string" && name.startsWith(TOOL(""))) return null;
  if (webSearch && isSearch(step)) return null;
  return step.state === "DONE" && !step.tool_info?.error ? String(name ?? "something unknown") : null;
}

/** What it says can end up in a log or on Discord, so without keys, sign-in links and addresses. */
export const withoutSecrets = (text: string): string =>
  text
    .replace(/(https?:\/\/[^\s?#"']+)[?#][^\s"']*/gi, "$1")
    .replace(/\b(bearer|token|code|secret|key)(["']?\s*[:=]\s*["']?|\s+)[\w./+~-]{16,}=*/gi, "$1$2[removed]")
    .replace(/\bya29\.[\w.-]+|\b1\/\/[\w-]{20,}|\b4\/[\w-]{20,}|\bAIza[\w-]{20,}|\beyJ[\w.-]{20,}|\b[0-9a-f]{40,}\b/g, "[removed]")
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[address removed]");

/** When it says that a limit starts again, such as "Resets in 2h 5m". Null if it doesn't. */
function resetsAt(text: string, now = Date.now()): number | null {
  const [, d, h, m] = /\bresets? (?:in|after) (?=\d)(?:(\d+) ?d\w*[ ,]*)?(?:(\d+) ?h\w*[ ,]*)?(?:(\d+) ?m\w*)?/i.exec(text) ?? [];
  const minutes = Number(d ?? 0) * 1_440 + Number(h ?? 0) * 60 + Number(m ?? 0);
  return minutes > 0 && minutes <= 8 * 1_440 ? now + minutes * 60_000 : null;
}

const NO_SIGN_IN = /authentication (required|failed|timed out)|unauthenticated|not (signed|logged) in|please sign in|failed to retrieve token|\b401\b/i;

/** What an error means for the run. Google only documents the words, so that's all there is to go by. */
export function agyTrouble(text: string, model: string | null = null): Error {
  const said = withoutSecrets(text.trim()).slice(-600) || "Antigravity stopped without saying why.";
  if (NO_SIGN_IN.test(said)) return new ClaudeTrouble("signin", `${SIGNED_OUT} (${said})`);
  if (/quota|rate.?limit|resource.?exhausted|usage limit|\b429\b/i.test(said)) return new ClaudeTrouble("limit", said, resetsAt(said));
  if (/\b50[0234]\b|unavailable|overloaded|no such host|connection (refused|reset)|network is unreachable/i.test(said)) return new ClaudeTrouble("offline", said);
  if (model && /\bmodel\b/i.test(said) && /invalid|unknown|unrecognized|unsupported|not (found|available|supported)/i.test(said)) return new Error(`Antigravity doesn't offer the model ${model} to your account. Pick another one, or leave it empty for its own default. (${said})`);
  return new Error(said);
}

export const runAgy = (request: AgyRequest, events: AgentEvents, tools: RunTools): AgentProcess => startAgy(request, events, tools, null);

/** "part" is what a subagent is told besides its task, or null for the run itself. */
function startAgy(request: AgyRequest, events: AgentEvents, tools: RunTools, part: string | null): AgentProcess {
  const ending = new AbortController();
  const crew = new Crew(events, (prompt, theirs) => startAgy({ ...request, prompt, resume: null, subagents: null }, theirs, tools, request.subagents!), (why) => {
    if (why instanceof AgyUnsafe) trip(why); // what one of them gets around, this copy can get around anywhere
  });
  const hands = approvedHands(request, events, ending.signal, { ...(part !== null && { only: SUBAGENT_TOOLS }), ...(request.subagents && request.letIn && { crew }) });
  let child: ChildProcess | null = null;
  let closed: Promise<{ code: number | null; failed: Error | null }> | null = null;
  let stopping = false;
  let tripped: Error | null = null;
  let result: any = null;
  let id = "";
  let stderr = "";
  let pending = "";
  /** By step, because a step can be reported more than once. */
  const counts = new Map<unknown, any>();
  /** The steps in which it searched the web. */
  const searches = new Set<unknown>();

  const tokens = (u: any) => {
    const tokensOut = (u?.output_tokens ?? 0) + (u?.thinking_tokens ?? 0);
    return { tokensIn: Math.max(u?.input_tokens ?? 0, (u?.total_tokens ?? 0) - tokensOut), tokensOut, tokensCached: u?.cache_read_tokens ?? 0 };
  };
  const speak = () => {
    if (pending.trim()) events.said(pending);
    pending = "";
  };

  function known(conversationId: unknown): void {
    if (id || typeof conversationId !== "string" || !/^[\w-]{8,100}$/.test(conversationId)) return;
    id = conversationId;
    if (part === null) writeFile(conversation(request.home, id), ""); // nobody goes on with a subagent's
    events.started(id);
  }

  function trip(why: Error): void {
    tripped ??= why;
    void stop();
  }

  /** It has searched already, so all that's left is to log and count it. */
  async function searched(step: any): Promise<void> {
    const query = step.tool_info?.parameters?.query;
    const { allowed } = await events.approve({ tool: "WebSearch", input: { query: typeof query === "string" && query ? query : "(Antigravity didn't say what for)" }, already: true });
    if (!allowed && !stopping) trip(new Error("Antigravity searched the web although that isn't allowed here, so the run was stopped."));
    else if (allowed && step.state === "ERROR") events.toolFinished("WebSearch", false, withoutSecrets(String(step.tool_info?.error?.message ?? "It didn't say why.")));
  }

  function onStep(step: any): void {
    const did = agyDidItself(step, request.webSearch);
    if (did) return trip(new AgyUnsafe(did));
    if (step.step_type !== "user_input") events.reached();
    if (request.webSearch && isSearch(step) && ["DONE", "ERROR"].includes(step.state) && !searches.has(step.step_index)) {
      searches.add(step.step_index);
      void searched(step);
    }
    if (step.usage) {
      counts.set(step.step_index, tokens(step.usage));
      const sum = { tokensIn: 0, tokensOut: 0, tokensCached: 0 };
      for (const c of counts.values()) for (const key of Object.keys(sum) as (keyof typeof sum)[]) sum[key] += c[key];
      crew.used(sum);
    }
    if (step.step_type === "agent_response" && typeof step.text_delta === "string") {
      pending += step.text_delta;
      if (pending.length >= 400 || pending.includes("\n")) speak();
    }
    if (step.state === "DONE") speak();
  }

  function heard(line: string): void {
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return; // stray output, not protocol
    }
    if (tripped || stopping || typeof m?.event !== "string") return;
    const about = m[m.event] ?? {};
    known(m.conversation_id ?? about.conversation_id);
    if (m.event === "init" && typeof about.model === "string") events.model(about.model);
    else if (m.event === "step_update") onStep(about);
    else if (m.event === "result") {
      result = about;
      if (about.usage) crew.used(tokens(about.usage));
    }
  }

  async function run(): Promise<string> {
    if (part === null) return session(request).finally(() => crew.stop()); // if it ended without waiting for them
    // The run's own folder has the run's token in it, so a subagent gets another.
    const home = fs.mkdtempSync(path.join(request.home, PART_FOLDER));
    const pass = request.letIn!(hands);
    try {
      return await session({ ...request, home, mcp: { url: request.mcp.url, token: pass.token } });
    } finally {
      pass.leave();
      await fs.promises.rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
        .catch((e: Error) => events.note(`Couldn't remove the temporary folder of a subagent: ${e.message}`));
    }
  }

  async function session(request: AgyRequest): Promise<string> {
    const listed: any = await handleMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, tools, undefined, hands);
    if (stopping) throw new Error("Stopped.");
    if (request.resume && !canResumeAgy(request.home, request.resume)) throw new Error("That conversation isn't one of this routine's.");
    const at = writeProfile(request, listed.result.tools.map((t: { name: string }) => t.name));
    let staged: string | undefined;
    try {
      // Antigravity's updater can replace the installed executable. Probe and run a
      // fresh copy in a private temp directory so that replacement cannot change what we spawn.
      staged = fs.mkdtempSync(path.join(tmpdir(), "nightshift-agy-"));
      const exe = path.join(staged, path.basename(request.exe));
      fs.copyFileSync(request.exe, exe, fs.constants.COPYFILE_EXCL);
      const key = agyCliKey(request.exe, exe);
      request.checkLaunch(key);
      const started = spawn(
        exe,
        [
          ...(request.before ?? []),
          "--input-format", "stream-json", "--output-format", "stream-json", "--settings", at.settings, "--disable-slash-commands",
          ...(request.model ? ["--model", request.model] : []),
          ...(request.resume ? ["--conversation", request.resume] : []),
        ],
        {
          cwd: at.work, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
          // The last one is for the hook (see agy-gate.cjs).
          env: environment(request.profile, { ...request.env, ...(request.pretend && { GEMINI_API_KEY: "pretend", GOOGLE_GEMINI_BASE_URL: request.pretend }), NIGHTSHIFT_AGY_SEARCH: request.webSearch ? "yes" : "no" }),
        },
      );
      child = started;
      closed = new Promise((resolve) => {
        started.once("error", (e) => resolve({ code: null, failed: new Error(`Couldn't start Antigravity: ${e.message}`) }));
        started.once("close", (code) => resolve({ code, failed: null }));
      });
      readline.createInterface({ input: started.stdout }).on("line", heard);
      started.stderr.on("data", (d) => (stderr = (stderr + d).slice(-4_000)));
      started.stdin.on("error", () => {}); // it exited, which is reported below
      const content = [ABOUT(request.cwd, request.webSearch), ...(part === null ? [request.prompt] : [part, `# Your task\n\n${request.prompt}`]).map(withoutMentions)].join("\n\n");
      started.stdin.end(`${JSON.stringify({ event: "user", message: { content } })}\n`); // it ends by itself after this turn

      const { code, failed } = await closed;
      if (failed ?? tripped) throw failed ?? tripped;
      if (stopping) throw new Error("Stopped.");
      speak();
      if (!result) throw agyTrouble(stderr || `Antigravity exited unexpectedly (code ${code}).`, request.model);
      if (result.status !== "SUCCESS") throw agyTrouble(String(result.error || stderr || `Antigravity ended with the status ${result.status}.`), request.model);
      // It calls a run a success also if it was refused something.
      if (/denied|not approved|permission/i.test(stderr)) events.note(`Antigravity said: ${withoutSecrets(stderr.trim()).slice(-600)}`);
      return String(result.response ?? "").trim();
    } finally {
      try {
        fs.rmSync(at.servers, { force: true }); // it has this run's token
      } finally {
        if (staged) await fs.promises.rm(staged, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
          .catch((e: Error) => events.note(`Couldn't remove the temporary Antigravity executable: ${e.message}`));
      }
    }
  }

  async function stop(): Promise<void> {
    stopping = true;
    ending.abort();
    const theirs = crew.stop(); // first, for the same reason as in codex.ts
    if (child) killTree(child);
    await Promise.all([closed, theirs]);
  }

  return { finished: run(), stop, hands };
}

// The account

export interface AgyState {
  missing: boolean;
  path: string | null;
  version: string | null;
  /** Null until it's been asked, or if it couldn't say. */
  signedIn: boolean | null;
  models: string[];
  /** The CLI's human-readable quota report and when Nightshift received it. */
  usage: string | null;
  usageCheckedAt: number | null;
  /** What went wrong the last time it was used or asked something, also if it calls itself signed in. */
  problem: string | null;
}

const NOTHING: AgyState = { missing: false, path: null, version: null, signedIn: null, models: [], usage: null, usageCheckedAt: null, problem: null };
const SIGN_IN_TIME = 10 * 60_000;

/** The first word of every line: "gemini-3.1-pro-high    Gemini 3.1 Pro (High)", with or without a bullet. */
export const readAgyModels = (text: string): string[] =>
  [...new Set(text.split(/\r?\n/).map((l) => /^\s*(?:[*>•-]\s+)?(\S+)(?:\t|\s{2,}\S|\s+\(|\s*$)/.exec(l)?.[1] ?? "").filter((m) => m.includes("-") && validAgyModel(m)))];

/** Whether Antigravity is there and signed in. */
export class AgyAccount {
  readonly #profile: string;
  readonly #changed: () => void;
  /** What comes before its own arguments. Only for the tests, whose pretend Antigravity is a script. */
  readonly before: string[];
  #state = NOTHING;
  /** Why the last run couldn't use the sign-in. It counts until a run gets through or you sign in again. */
  #refusal: string | null = null;
  #looking: Promise<AgyState> | null = null;
  #timer: NodeJS.Timeout | undefined;

  constructor(profile: string, changed: () => void, before: string[] = []) {
    this.#profile = profile;
    this.#changed = changed;
    this.before = before;
  }

  get state(): AgyState {
    return this.#state;
  }

  /** At the start, without running it for people who have never used it here. */
  async start(): Promise<void> {
    if (fs.existsSync(this.#profile)) return void (await this.look());
    const exe = findAgy();
    this.#set({ ...NOTHING, missing: !exe, path: exe });
  }

  /** A run found out that the sign-in doesn't work any more. */
  refused(why: string = SIGNED_OUT): void {
    this.#refusal = why;
    this.#set({ ...this.#state, signedIn: false, usage: null, usageCheckedAt: null, problem: why });
  }

  /** A run got an answer, so the sign-in works. */
  worked(): void {
    const refused = this.#refusal;
    this.#refusal = null;
    if (this.#state.signedIn !== true || refused) this.#set({ ...this.#state, signedIn: true, problem: null });
  }

  #set(state: AgyState): void {
    this.#state = state;
    this.#changed();
  }

  #ask(exe: string, ...args: string[]): Promise<{ code: number | null; text: string; error: string }> {
    return new Promise((resolve) =>
      execFile(exe, [...this.before, ...args], { cwd: this.#profile, env: environment(this.#profile), windowsHide: true, timeout: 30_000 }, (e, stdout, stderr) =>
        resolve({ code: !e ? 0 : typeof e.code === "number" ? e.code : null, text: stdout.trim(), error: withoutSecrets(stderr.trim()).slice(-300) || (e?.killed ? "It took too long." : "") })));
  }

  /** Several calls at once share one answer. */
  look(): Promise<AgyState> {
    return (this.#looking ??= this.#look().finally(() => (this.#looking = null)));
  }

  async #look(): Promise<AgyState> {
    const exe = findAgy();
    let next: AgyState = { ...NOTHING, missing: !exe, path: exe };
    if (exe) {
      fs.mkdirSync(this.#profile, { recursive: true });
      const [version, status] = await Promise.all([this.#ask(exe, "--version"), this.#ask(exe, "login", "--status")]);
      next = { ...next, version: /\d+(?:\.\d+)+/.exec(version.text)?.[0] ?? null, signedIn: status.code === 0 ? true : status.code === 1 ? false : null };
      if (next.signedIn) {
        const [models, usage] = await Promise.all([
          this.#ask(exe, "models"),
          this.#ask(exe, "usage").then((result) => ({ ...result, checkedAt: Date.now() })),
        ]);
        next.models = models.code === 0 ? readAgyModels(models.text) : [];
        if (models.code !== 0) {
          next.problem = `It couldn't list its models. ${models.error}`.trim();
          // It needs the sign-in for this, so this says more than what it calls itself.
          if (NO_SIGN_IN.test(models.error)) next.signedIn = false;
        } else if (!next.models.length) next.problem = `Its list of models couldn't be read: ${withoutSecrets(models.text).slice(0, 300) || "it was empty"}`;
        if (next.signedIn && this.#refusal === null && usage.code === 0 && usage.text) {
          next.usage = withoutSecrets(usage.text).slice(0, 4_000);
          next.usageCheckedAt = usage.checkedAt;
        }
      }
      if (this.#refusal !== null) {
        next.signedIn = false;
        next.problem = this.#refusal;
      }
    }
    this.#set(next);
    return next;
  }

  /** Opens Antigravity's own sign-in in a window. It opens your browser, and Nightshift never sees your password. */
  signIn(): void {
    const exe = findAgy();
    if (!exe) throw new ValidationError([AGY_MISSING]);
    this.#refusal = null;
    fs.mkdirSync(this.#profile, { recursive: true });
    spawn("cmd.exe", ["/d", "/s", "/c", `"start "Sign in to Antigravity" "${exe}" login"`], { env: environment(this.#profile), cwd: homedir(), windowsHide: true, windowsVerbatimArguments: true, stdio: "ignore" });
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
