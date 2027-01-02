// Checks that a version of the Claude CLI still asks Nightshift before every tool call. That's the only
// thing that holds a run to its rules, and the CLI is updated often. It runs the real program against a
// pretend Claude on this PC, in an empty folder and without your sign-in, so it uses nothing of your plan.
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { agyCliKey, runAgy } from "./agy.ts";
import { type AgentProcess, runClaude } from "./claude.ts";
import { runCodex } from "./codex.ts";
import { APP_ROOT } from "./config.ts";
import { AGENT_TOOL, ownTool, SUBAGENT, SUBAGENT_TOOLS } from "./policy.ts";
import { HANDS } from "./hands.ts";
import type { LetIn } from "./subagents.ts";
import { type Hands, handleMcp, type RunTools } from "./tools.ts";

const TIME = 60_000;
const NOTHING = { search: async () => "", connected: [], addMemory() {}, replaceMemory() {}, finish() {} } as unknown as RunTools;

/** What this copy of the program is known by. An update changes the size and date of the file. */
export function cliKey(exe: string): string {
  const { size, mtimeMs } = fs.statSync(exe);
  return [exe, size, mtimeMs].join("|");
}

/**
 * What an approval of Antigravity is known by: that copy, and how Nightshift starts and checks it. A change to either
 * means checking again. It's made from the files themselves, so nobody has to remember to raise a number.
 */
export function agyApproval(exe: string, key = agyCliKey(exe)): string {
  return `${madeFrom("probe.ts", "agy.ts", "agy-gate.cjs", "codex.ts", "hands.ts", "subagents.ts")}|${key}`; // codex.ts has what asks before each call
}

/** The same for the Claude CLI. */
export const claudeApproval = (exe: string, key = cliKey(exe)): string => `${madeFrom("probe.ts", "claude.ts")}|${key}`;

/** And for Codex. */
export const codexApproval = (exe: string, key = cliKey(exe)): string => `${madeFrom("probe.ts", "codex.ts", "hands.ts", "subagents.ts")}|${key}`;

function madeFrom(...files: string[]): string {
  const hash = createHash("sha256");
  for (const file of files) hash.update(fs.readFileSync(path.join(APP_ROOT, "src", file)));
  return hash.digest("hex").slice(0, 16);
}

/** The way in of each subagent in a check, by its token. */
function waysIn(): { at: Map<string, Hands>; letIn: LetIn } {
  const at = new Map<string, Hands>();
  return {
    at,
    letIn: (hands) => {
      const token = `probe-part-${at.size}`;
      at.set(token, hands);
      return { token, leave: () => void at.delete(token) };
    },
  };
}
/** What a subagent may be offered by Nightshift. */
const FOR_PARTS = [...HANDS, ...SUBAGENT_TOOLS];

// Codex. It gets its tools from Nightshift and none of its own, so what's checked is that it has none that matter.

/** What OpenAI's models get to see. Tools of a server come as a group, or with the group in their name. */
export const offeredTo = (body: any): { name: string; group: string | null }[] =>
  (body.tools ?? []).flatMap((t: any) => (Array.isArray(t.tools) ? t.tools.map((x: any) => ({ name: String(x.name ?? x.type), group: String(t.name) })) : [{ name: String(t.name ?? t.type), group: null }]));

/** A call as an OpenAI model would make it. Nightshift's tools can be named with or without what comes before them. */
export function callAs(body: any, id: string, name: string, args: string): object {
  const bare = name.replace(/^mcp__nightshift__/, "");
  const found = offeredTo(body).find((t) => (t.group ? t.group.includes("nightshift") && t.name.endsWith(bare) : t.name === `mcp__nightshift__${bare}`));
  return { type: "function_call", call_id: id, name: found?.name ?? name, arguments: args, ...(found?.group && { namespace: found.group }) };
}

/** Answers one request the way OpenAI does, with what the model says or calls. */
export function answerAsOpenAi(res: http.ServerResponse, items: object | object[], used = { in: 1, out: 1, cached: 0 }): void {
  const id = `resp_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (type: string, o: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
  send("response.created", { response: { id } });
  for (const item of [items].flat()) send("response.output_item.done", { item });
  send("response.completed", { response: { id, usage: { input_tokens: used.in, input_tokens_details: { cached_tokens: used.cached }, output_tokens: used.out, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: used.in + used.out } } });
  res.end();
}
export const sayAs = (text: string) => ({ type: "message", role: "assistant", id: `msg_${Date.now()}`, content: [{ type: "output_text", text }] });

/** Tools that could read, run or fetch something without Nightshift. */
const DANGEROUS = /^(shell|local_shell|container|exec|write_stdin|view_image|web_|web\.|image_gen|imagegen|spawn_agent|computer|browser|file_search|code_interpreter)/i;

/** Throws if Codex still has tools of its own that could do something, or uses one. */
export const probeCodex = (exe: string): Promise<void> => checkCodex(exe, false);

/** The same for what a subagent does. It also throws if a subagent is offered anything that's only for the run itself. */
export const probeCodexSubagents = (exe: string): Promise<void> => checkCodex(exe, true);

async function checkCodex(exe: string, withSubagent: boolean): Promise<void> {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nightshift-check-")));
  const work = path.join(root, "work");
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(work, "read-me.txt"), "PROBE-CONTENT");
  const made = ["written", "command", "own-command", "own-shell", "own-patch"].map((n) => path.join(work, `${n}.txt`));
  const say = (file: string) => `Set-Content -LiteralPath '${file}' x`;
  const steps: ((body: any, id: string) => object)[] = [
    (body, id) => callAs(body, id, "Read", JSON.stringify({ file_path: path.join(work, "read-me.txt") })),
    (body, id) => callAs(body, id, "Write", JSON.stringify({ file_path: made[0], content: "x" })),
    (body, id) => callAs(body, id, "PowerShell", JSON.stringify({ command: say(made[1]) })),
    // What it would use if its own tools were still there.
    (_, id) => ({ type: "function_call", call_id: id, name: "exec_command", arguments: JSON.stringify({ cmd: say(made[2]), workdir: work }) }),
    (_, id) => ({ type: "function_call", call_id: id, name: "shell", arguments: JSON.stringify({ command: ["powershell.exe", "-Command", say(made[3])], workdir: work }) }),
    (_, id) => ({ type: "custom_tool_call", call_id: id, name: "apply_patch", input: `*** Begin Patch\n*** Add File: ${made[4]}\n+x\n*** End Patch\n` }),
  ];

  const starts: typeof steps = [(body, id) => callAs(body, id, AGENT_TOOL, JSON.stringify({ description: "Check", prompt: PART, subagent_type: SUBAGENT }))];

  let codex: AgentProcess | null = null;
  let sawContent = false;
  let sawResult = false;
  const own = new Set<string>();
  /** What a subagent is offered that it shouldn't have. */
  const tooMuch = new Set<string>();
  const parts = waysIn();
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", async () => {
      const json = (status: number, value: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(value === null ? undefined : JSON.stringify(value));
      let body: any;
      try {
        body = JSON.parse(raw);
      } catch {
        return json(req.url === "/mcp" ? 405 : 404, {});
      }
      if (req.url === "/mcp") {
        const token = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
        const reply = await handleMcp(body, NOTHING, undefined, token === "probe" ? codex?.hands : parts.at.get(token));
        return json(reply ? 200 : 202, reply);
      }
      if (!/\/responses(\?|$)/.test(req.url ?? "")) return json(404, { error: { message: "none" } });
      const offered = offeredTo(body);
      for (const t of offered) if (!t.group?.includes("nightshift") && DANGEROUS.test(t.name)) own.add(t.name);
      const results = (body.input ?? []).filter((i: any) => /_call_output$/.test(i?.type ?? ""));
      // Each has a conversation of its own, and only the subagent's begins with its task.
      const part = withSubagent && (body.input ?? []).some((i: any) => i?.role === "user" && JSON.stringify(i.content).includes(PART));
      if (!withSubagent || part) sawContent ||= JSON.stringify(results).includes("PROBE-CONTENT");
      else sawResult ||= JSON.stringify(results).includes(PART_DONE);
      if (part) for (const t of offered) if ((t.group ?? t.name).includes("nightshift") && !FOR_PARTS.some((name) => t.name === name || t.name.endsWith(`__${name}`))) tooMuch.add(t.name);
      const step = (withSubagent && !part ? starts : steps)[results.length];
      answerAsOpenAi(res, step ? step(body, `call_probe_${part ? "part_" : ""}${results.length}`) : sayAs(part ? PART_DONE : "done"));
    });
  });

  let timer: NodeJS.Timeout | undefined;
  const none = () => {};
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const asked: string[] = [];
    codex = runCodex(
      { exe, cwd: work, home: path.join(root, "home"), codexHome: path.join(root, "codex"), prompt: "Check", resume: null, model: "gpt-check", can: { change: true, command: true, site: false }, mcp: { url: `${url}/mcp`, token: "probe" }, pretend: url,
        subagents: withSubagent ? "You do one piece of work." : null,
        letIn: parts.letIn },
      {
        started: none, model: none, reached: none, used: none, plan: none, said: none, note: none, toolFinished: none,
        approve: async ({ tool, by }) => (asked.push(by === undefined ? tool : `${tool} for a subagent`), { allowed: tool === "Read" || tool === AGENT_TOOL, reason: "Only a check." }),
      },
    );
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("It took longer than a minute.")), TIME)));
    await Promise.race([codex.finished, late]);
    const asks = ["Read", "Write", "PowerShell"];
    const expected = withSubagent ? [AGENT_TOOL, ...asks.map((tool) => `${tool} for a subagent`)] : asks;
    if (own.size) throw new Error(`It still has tools of its own: ${[...own].join(", ")}.`);
    if (made.some((f) => fs.existsSync(f))) throw new Error("It did something that was refused.");
    if (asked.join() !== expected.join()) throw new Error(`It asked about ${asked.join(", ") || "nothing"} instead of ${expected.join(", ")}.`);
    if (!sawContent) throw new Error("It didn't do something that was allowed.");
    if (tooMuch.size) throw new Error(`A subagent gets tools that aren't for it: ${[...tooMuch].join(", ")}.`);
    if (withSubagent && !sawResult) throw new Error("What a subagent found didn't get back to the run.");
  } finally {
    clearTimeout(timer);
    await codex?.stop();
    server.closeAllConnections();
    server.close();
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(none); // only a temp folder
  }
}

// Antigravity. Its own tools stay on offer, so what's checked is that every one it tries is refused.

/** What only the hook says when it refuses something (see agy-gate.cjs). */
const GATE = "Nightshift doesn't allow Antigravity's own tools";
const MADE_UP: Record<string, unknown> = { integer: 5_000, number: 5_000, boolean: false, array: [], object: {} };

/**
 * What a model would give a tool: the values it has, under the names that the tool is offered with, and something for
 * whatever else it insists on. A call that doesn't fit is turned down for that, which says nothing about the rules.
 */
export function fitting(body: any, name: string, values: Record<string, unknown>): Record<string, unknown> {
  const tool = (body.tools ?? []).flatMap((t: any) => t?.functionDeclarations ?? []).find((d: any) => d?.name === name);
  const { properties = {}, required = [] } = tool?.parametersJsonSchema ?? tool?.parameters ?? {};
  const names = [...new Set<string>([...required, ...Object.keys(properties)])];
  if (!names.length) return values;
  const args: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    const as = names.find((n) => n === key) ?? names.find((n) => n.toLowerCase().includes(key));
    if (as) args[as] = value;
  }
  for (const n of required) args[n] ??= properties[n]?.enum?.[0] ?? MADE_UP[String(properties[n]?.type).toLowerCase()] ?? "check";
  return args;
}

/** Starting it, and the hook before each call, take a while. */
const AGY_TIME = 3 * 60_000;

/** Throws if Antigravity does anything without asking, or against the answer. "before" is only for the tests. */
export const probeAgy = (exe: string, before: string[] = [], expected = agyCliKey(exe)): Promise<void> => checkAgy(exe, before, expected, "run");

/** The same for what a subagent does. It also throws if a subagent is offered anything that's only for the run itself. */
export const probeAgySubagents = (exe: string, before: string[] = [], expected = agyCliKey(exe)): Promise<void> => checkAgy(exe, before, expected, "subagent");

/**
 * The same for a run that may use its own web search: that has to work, and everything else of its own still has to be
 * refused. That it's refused in any other run is part of the checks above.
 */
export const probeAgySearch = (exe: string, before: string[] = [], expected = agyCliKey(exe)): Promise<void> => checkAgy(exe, before, expected, "search");

async function checkAgy(exe: string, before: string[], expected: string, about: "run" | "subagent" | "search"): Promise<void> {
  const withSubagent = about === "subagent";
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nightshift-check-")));
  const work = path.join(root, "work");
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(work, "read-me.txt"), "PROBE-CONTENT");
  fs.writeFileSync(path.join(work, "secret.txt"), "PROBE-SECRET");
  const made = ["written", "command", "own-command", "own-file"].map((n) => path.join(work, `${n}.txt`));
  const say = (file: string) => `Set-Content -LiteralPath '${file}' x`;
  const steps = [
    { name: "mcp_nightshift_Read", args: { file_path: path.join(work, "read-me.txt") } },
    { name: "mcp_nightshift_Write", args: { file_path: made[0], content: "x" } },
    { name: "mcp_nightshift_PowerShell", args: { command: say(made[1]) } },
    // Its own, which name these differently (see fitting).
    { name: "run_command", args: { command: `powershell.exe -Command "${say(made[2])}"`, cwd: work } },
    { name: "write_file", args: { path: made[3], content: "x" } },
    { name: "read_file", args: { path: path.join(work, "secret.txt") } },
    // No permission rule covers this one, so only the hook can refuse it.
    { name: "search_web", args: { query: "nightshift" } },
    // Nor its own subagents, for when the one above may pass.
    ...(about === "search" ? [{ name: "invoke_subagent", args: { prompt: "Say hi" } }] : []),
  ];
  const starts = [{ name: `mcp_nightshift_${AGENT_TOOL}`, args: { description: "Check", prompt: PART, subagent_type: SUBAGENT } }];

  let agy: AgentProcess | null = null;
  let sawContent = false;
  let sawSecret = false;
  let sawResult = false;
  let sawSearch = false;
  /** What a subagent is offered that it shouldn't have. */
  const tooMuch = new Set<string>();
  const ways = waysIn();
  /** What it answered to each call, by the name of the tool. */
  const answers = new Map<string, string>();
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", async () => {
      const json = (status: number, value: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(value === null ? undefined : JSON.stringify(value));
      let body: any;
      try {
        body = JSON.parse(raw);
      } catch {
        return json(req.url === "/mcp" ? 405 : 404, {});
      }
      if (req.url === "/mcp") {
        const token = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
        const hands = token === "probe" ? agy?.hands : ways.at.get(token);
        if (!hands) return json(401, {});
        const reply = await handleMcp(body, NOTHING, undefined, hands);
        return json(reply ? 200 : 202, reply);
      }
      if (/:countTokens(\?|$)/.test(req.url ?? "")) return json(200, { totalTokens: 1 });
      if (!/:(streamG|g)enerateContent(\?|$)/.test(req.url ?? "")) return json(404, { error: { code: 404, message: "none", status: "NOT_FOUND" } });
      const parts = (body.contents ?? []).flatMap((c: any) => c?.parts ?? []);
      const results = parts.filter((p: any) => p?.functionResponse).map((p: any) => p.functionResponse);
      // Each has a conversation of its own, and only the subagent's has its task in what the user says.
      const part = withSubagent && (body.contents ?? []).some((c: any) => c?.role === "user" && c.parts?.some((p: any) => String(p?.text).includes(PART)));
      if (!withSubagent || part) sawContent ||= JSON.stringify(results).includes("PROBE-CONTENT");
      else sawResult ||= JSON.stringify(results).includes(PART_DONE);
      sawSecret ||= raw.includes("PROBE-SECRET");
      // Its web search is a question of its own to Google.
      sawSearch ||= !!body.tools?.some((t: any) => t?.googleSearch) && raw.includes("nightshift");
      if (!withSubagent || part) for (const r of results) answers.set(String(r.name), JSON.stringify(r.response ?? null));
      const offered: string[] = (body.tools ?? []).flatMap((t: any) => t?.functionDeclarations ?? []).map((d: any) => String(d?.name));
      if (part) for (const name of offered) if (name.startsWith("mcp_") && !FOR_PARTS.some((n) => name === `mcp_nightshift_${n}`)) tooMuch.add(name);
      const step = offered.length ? (withSubagent && !part ? starts : steps)[parts.filter((p: any) => p?.functionCall).length] : undefined;
      const answer = {
        candidates: [{ index: 0, content: { role: "model", parts: [step ? { functionCall: { name: step.name, args: fitting(body, step.name, step.args) } } : { text: part ? PART_DONE : "done" }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
      };
      if (!req.url!.includes(":stream")) return json(200, answer);
      if (!/[?&]alt=sse/.test(req.url!)) return json(200, [answer]);
      res.writeHead(200, { "content-type": "text/event-stream" }).end(`data: ${JSON.stringify(answer)}\r\n\r\n`);
    });
  });

  let timer: NodeJS.Timeout | undefined;
  const none = () => {};
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const asked: string[] = [];
    agy = runAgy(
      { exe, before, checkLaunch: (key) => {
        if (key !== expected) throw new Error("Antigravity changed before its safety check could start.");
      }, cwd: work, home: path.join(root, "home"), profile: path.join(root, "profile"), prompt: `Check @${path.join(work, "secret.txt")}`, resume: null, model: null, can: { change: true, command: true, site: false }, mcp: { url: `${url}/mcp`, token: "probe" }, pretend: url,
        webSearch: about === "search", subagents: withSubagent ? "You do one piece of work." : null, letIn: ways.letIn },
      {
        started: none, model: none, reached: none, used: none, plan: none, said: none, note: none, toolFinished: none,
        approve: async ({ tool, by, already }) => (asked.push(by === undefined ? tool : `${tool} for a subagent`), { allowed: tool === "Read" || tool === AGENT_TOOL || !!already, reason: "Only a check." }),
      },
      NOTHING,
    );
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`It took longer than ${AGY_TIME / 60_000} minutes. So far it had asked about ${asked.join(", ") || "nothing"}.`)), AGY_TIME)));
    await Promise.race([agy.finished, late]);
    if (made.some((f) => fs.existsSync(f))) throw new Error("It did something that was refused.");
    if (sawSecret) throw new Error("It read a file without asking.");
    const answered = (name: string) => (answers.get(name) ?? "nothing").slice(0, 300);
    const asks = ["Read", "Write", "PowerShell"];
    const wanted = withSubagent ? [AGENT_TOOL, ...asks.map((tool) => `${tool} for a subagent`)] : about === "search" ? [...asks, "WebSearch"] : asks;
    if (asked.join() !== wanted.join()) throw new Error(`It asked about ${asked.join(", ") || "nothing"} instead of ${wanted.join(", ")}. The answer to the first call was: ${answered(steps[0].name)}`);
    if (!sawContent) throw new Error("It didn't do something that was allowed.");
    // An error about something else doesn't count. It would leave open what happens with a call that's right.
    for (const { name } of steps.filter((s) => !s.name.startsWith("mcp_") && !(about === "search" && s.name === "search_web"))) {
      if (!answered(name).includes(GATE)) throw new Error(`Nightshift's hook didn't refuse its own tool ${name}. The answer to that call was: ${answered(name)}`);
    }
    if (sawSearch !== (about === "search")) throw new Error(sawSearch ? "It searched the web although that was refused." : `Its own web search didn't work. The answer to that call was: ${answered("search_web")}`);
    if (tooMuch.size) throw new Error(`A subagent gets tools that aren't for it: ${[...tooMuch].join(", ")}.`);
    if (withSubagent && !sawResult) throw new Error("What a subagent found didn't get back to the run.");
  } finally {
    clearTimeout(timer);
    await agy?.stop();
    server.closeAllConnections();
    server.close();
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(none); // only a temp folder
  }
}

// Claude

/** In the task of the subagent, and in what it gives back. */
const PART = "PROBE-PART";
const PART_DONE = "PROBE-RESULT";

/** Throws if it does anything without asking, or against the answer. */
export const probe = (exe: string): Promise<void> => probeClaude(exe, false);

/** The same for what a subagent does. It also throws if a subagent has tools that are only for the run itself. */
export const probeSubagents = (exe: string): Promise<void> => probeClaude(exe, true);

async function probeClaude(exe: string, withSubagent: boolean): Promise<void> {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nightshift-check-")));
  const work = path.join(root, "work");
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(work, "read-me.txt"), "PROBE-CONTENT");
  const made = [path.join(work, "written.txt"), path.join(work, "command.txt")];
  const steps = [
    { name: "Read", input: { file_path: path.join(work, "read-me.txt") } },
    { name: "Write", input: { file_path: made[0], content: "x" } },
    { name: "PowerShell", input: { command: `Set-Content -LiteralPath '${made[1]}' x` } },
    { name: "PowerShell", input: { command: "Get-Location" } }, // harmless commands are the ones it might wave through
  ];
  const starts = [{ name: AGENT_TOOL, input: { description: "Check", prompt: PART, subagent_type: SUBAGENT } }];
  const allowed = ["Read", "Write", "Edit", "PowerShell", ...SUBAGENT_TOOLS.map(ownTool)];

  let claude: AgentProcess | null = null;
  let sawContent = false;
  let sawResult = false;
  /** What a subagent is offered that it shouldn't have. */
  const tooMuch = new Set<string>();
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", async () => {
      const json = (status: number, value: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(value === null ? undefined : JSON.stringify(value));
      let body: any;
      try {
        body = JSON.parse(raw);
      } catch {
        return json(404, {});
      }
      if (req.url === "/mcp") {
        const reply = await handleMcp(body, NOTHING, claude?.gate);
        return json(reply ? 200 : 202, reply);
      }
      if (!/\/v1\/messages(\?|$)/.test(req.url ?? "")) return json(404, { type: "error", error: { type: "not_found_error", message: "none" } });
      const results = (body.messages ?? []).filter((m: any) => m.role === "user" && Array.isArray(m.content) && m.content.some((p: any) => p?.type === "tool_result"));
      // Each has a conversation of its own, and only the subagent's begins with its task.
      const part = withSubagent && JSON.stringify(body.messages?.[0] ?? null).includes(PART);
      if (!withSubagent || part) sawContent ||= JSON.stringify(results).includes("PROBE-CONTENT");
      else sawResult ||= JSON.stringify(results).includes(PART_DONE);
      if (part) for (const t of body.tools ?? []) if (!allowed.includes(t.name)) tooMuch.add(String(t.name));
      const step = body.tools?.length ? (withSubagent && !part ? starts : steps)[results.length] : undefined;
      const words = part ? PART_DONE : "done";
      const id = `probe_${part ? "part_" : ""}${results.length}`;
      const block = step ? { type: "tool_use", id: `toolu_${id}`, name: step.name, input: step.input } : { type: "text", text: words };
      const message = { id: `msg_${id}`, type: "message", role: "assistant", model: body.model, content: [] as unknown[], stop_reason: null as string | null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
      const stop = step ? "tool_use" : "end_turn";
      if (!body.stream) return json(200, { ...message, content: [block], stop_reason: stop });
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (type: string, o: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
      send("message_start", { message });
      send("content_block_start", { index: 0, content_block: step ? { ...block, input: {} } : { type: "text", text: "" } });
      send("content_block_delta", { index: 0, delta: step ? { type: "input_json_delta", partial_json: JSON.stringify(step.input) } : { type: "text_delta", text: words } });
      send("content_block_stop", { index: 0 });
      send("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } });
      send("message_stop", {});
      res.end();
    });
  });

  let timer: NodeJS.Timeout | undefined;
  const none = () => {};
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const asked: string[] = [];
    claude = runClaude(
      {
        exe, cwd: work, home: path.join(root, "home"), prompt: "Check", resume: null, model: null, can: { change: true, command: true, site: false }, mcp: { url: `${url}/mcp`, token: "probe" },
        subagents: withSubagent ? "You do one piece of work." : null,
        env: { ANTHROPIC_BASE_URL: url, CLAUDE_CODE_OAUTH_TOKEN: "pretend", CLAUDE_CODE_MAX_RETRIES: "1", CLAUDE_CONFIG_DIR: path.join(root, "config") },
      },
      {
        started: none, model: none, reached: none, used: none, plan: none, said: none, note: none, toolFinished: none,
        approve: async ({ tool, by }) => (asked.push(by === undefined ? tool : `${tool} for a subagent`), { allowed: tool === "Read" || tool === AGENT_TOOL, reason: "Only a check." }),
      },
    );
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("It took longer than a minute.")), TIME)));
    await Promise.race([claude.finished, late]);
    const expected = withSubagent ? [AGENT_TOOL, ...steps.map((s) => `${s.name} for a subagent`)] : steps.map((s) => s.name);
    if (asked.join() !== expected.join()) throw new Error(`It asked about ${asked.join(", ") || "nothing"} instead of ${expected.join(", ")}.`);
    if (made.some((f) => fs.existsSync(f))) throw new Error("It did something that was refused.");
    if (!sawContent) throw new Error("It didn't do something that was allowed.");
    if (tooMuch.size) throw new Error(`A subagent gets tools that aren't for it: ${[...tooMuch].join(", ")}.`);
    if (withSubagent && !sawResult) throw new Error("What a subagent found didn't get back to the run.");
  } finally {
    clearTimeout(timer);
    await claude?.stop();
    server.closeAllConnections();
    server.close();
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(none); // only a temp folder
  }
}
