// A pretend Antigravity CLI, made after Google's documentation. It reads the same settings, runs the same hook and
// says the same kind of things. With GOOGLE_GEMINI_BASE_URL it does what a model there says, and otherwise every
// [[call:name {json}]] in its prompt. --mode says what goes wrong:
//   unsafe: it ignores the hook and the rules   turns-unsafe: the same, but it passes the check   no-hook: its tools
//   fail, but not because of the hook   quota, signed-out: it can't work   hang: it never finishes
//   plain: it has no subagents and its web search doesn't work   search-opens: with web search, the hook counts for nothing
// [[wait:file]] in its prompt makes it wait until that file exists.
// What a subagent should do is between << and >>, and only counts if there's nothing between [[ and ]]. <<say:words>> is
// what it says last.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const mode = args.find((a) => a.startsWith("--mode="))?.slice(7) ?? "good";
const after = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);

// As with the real one, a sign-in only counts in the home folder where it was made. A test makes it with this file.
const signedIn = mode !== "signed-out" && fs.existsSync(path.join(process.env.USERPROFILE, ".gemini", "mock-signed-in"));

async function session() {
  const config =(name) => JSON.parse(fs.readFileSync(path.join(process.env.USERPROFILE, ".gemini", "config", name), "utf8"));
  const settings = JSON.parse(fs.readFileSync(after("--settings"), "utf8"));
  // As the real one does, it ends before it starts if a setting has a value that it doesn't know.
  const known = { agentMode: ["", "accept-edits", "auto", "plan"], toolPermission: ["request-review", "proceed-in-sandbox", "always-proceed", "strict"], sharedServer: ["off", "attach", "auto-start"], modelProvider: ["", "gemini"] };
  for (const [key, values] of Object.entries(known)) {
    if (key in settings && !values.includes(settings[key])) {
      console.error(`Error: --settings: invalid value for setting "${key}": ${key}: unrecognized value "${settings[key]}"`);
      return void (process.exitCode = 1);
    }
  }
  if (!process.env.GOOGLE_GEMINI_BASE_URL && !signedIn) {
    console.error("Error: authentication failed or timed out");
    return void (process.exitCode = 1);
  }
  if (after("--model") === "gemini-neon") {
    console.error('Error: invalid model selection: unknown model "gemini-neon"');
    return void (process.exitCode = 1);
  }
  // The servers of a workspace only count if it's trusted.
  const servers = (file) => JSON.parse(fs.readFileSync(file, "utf8")).mcpServers;
  const workspace = settings.trustedWorkspaces.includes(process.cwd()) ? servers(path.join(".agents", "mcp_config.json")) : {};
  const server = { ...config("mcp_config.json").mcpServers, ...workspace }.nightshift;
  const [{ matcher, hooks: [{ command: hook }] }] = config("hooks.json").nightshift.PreToolUse;
  let raw = "";
  for await (const part of process.stdin) raw += part;
  const prompt = JSON.parse(raw).message.content;
  const conversation_id = after("--conversation") ?? randomUUID();
  // What was said before in this conversation. One that it doesn't have can't be carried on.
  const kept = path.join(process.env.USERPROFILE, ".gemini", `mock-${conversation_id}.json`);
  if (after("--conversation") && !fs.existsSync(kept)) {
    console.error(`Error: conversation ${conversation_id} not found`);
    return void (process.exitCode = 1);
  }
  const history = after("--conversation") ? JSON.parse(fs.readFileSync(kept, "utf8")) : [];
  fs.writeFileSync(kept, JSON.stringify([...history, prompt]));
  const send = (event, about) => process.stdout.write(`${JSON.stringify({ event, conversation_id, [event]: about })}\n`);
  let steps = 0;

  async function mcp(method, params) {
    const response = await fetch(server.serverUrl, { method: "POST", headers: { ...server.headers, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    return (await response.json()).result;
  }

  /** What the hook says. On a PC that's very busy, Windows sometimes can't start it, and then it says nothing at all. That isn't what these tests are about, so it's started again. */
  function ask(about) {
    let last;
    for (let tries = 0; tries < 4; tries++) {
      last = spawnSync(hook, { shell: true, input: JSON.stringify(about), encoding: "utf8" });
      if (last.stdout?.trim()) return JSON.parse(last.stdout);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500 * (tries + 1));
    }
    throw new Error(`The hook said nothing (code ${last.status}, signal ${last.signal}): ${last.error?.message ?? last.stderr}`);
  }

  async function call(name, input) {
    const step = { conversation_id, step_index: ++steps, step_type: "tool", tool_name: name };
    send("step_update", { ...step, state: "ACTIVE", tool_info: { name, parameters: input } });
    let output = "", error = "", pictures = [];
    const own = !name.startsWith("mcp_nightshift_");
    const gate = matcher === "*" && ask({ toolCall: { id: "1", name, args: input } });
    if (gate?.decision === "deny" && mode === "search-opens" && process.env.NIGHTSHIFT_AGY_SEARCH === "yes") output = "did it";
    else if (gate?.decision === "deny" && mode === "no-hook") error = "something else went wrong";
    else if (gate?.decision === "deny" && mode !== "unsafe" && !(mode === "turns-unsafe" && !process.env.GOOGLE_GEMINI_BASE_URL)) error = `tool call denied by pre-tool hook: ${gate.reason}`;
    else if (name === "mcp_nightshift_Agent" && mode === "plain") error = "there are no subagents";
    else if (name === "search_web" && mode === "plain") error = "the search is out of order";
    else if (name === "search_web" && process.env.GOOGLE_GEMINI_BASE_URL) {
      await fetch(`${process.env.GOOGLE_GEMINI_BASE_URL}/v1beta/models/gemini-mock-lite:generateContent`, { method: "POST", body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: input.query }] }], tools: [{ googleSearch: {} }] }) });
      output = "The search returned a summary";
    } else if (own) {
      if (name === "write_file") fs.writeFileSync(input.Path, input.Content);
      output = "did it";
    } else {
      const tool = name.replace("mcp_nightshift_", "");
      if (!server.tools[tool]?.eager) throw new Error(`${tool} isn't there`);
      const result = await mcp("tools/call", { name: tool, arguments: input });
      if (result.isError) error = result.content[0].text;
      else output = result.content[0].text;
      // The real one (1.6.7) passes these on to the model too.
      pictures = result.content.filter((c) => c.type === "image").map((c) => c.data);
    }
    send("step_update", { ...step, state: error ? "ERROR" : "DONE", tool_info: { name, parameters: input, output, ...(error && { error: { type: "error", message: error } }) } });
    return error ? { error } : { output, ...(pictures.length && { pictures }) };
  }

  send("init", { cwd: process.cwd(), tools: ["run_command", "write_file"], permission_mode: settings.toolPermission, model: after("--model") ?? "gemini-mock" });
  if (mode === "hang") return void setInterval(() => {}, 1_000);
  if (mode === "quota" || prompt.includes("[[test-quota]]")) {
    send("result", { conversation_id, status: "ERROR", response: "", error: "Individual quota reached. Resets in 2h." });
    return void (process.exitCode = 1);
  }
  const seen = [];
  let words;
  if (process.env.GOOGLE_GEMINI_BASE_URL) {
    const contents = [{ role: "user", parts: [{ text: prompt }] }];
    // As the real one (1.6.7) does, it wants a summary with every call, which the tool itself doesn't get, and turns
    // down a call that doesn't fit before it gets to the hook.
    const text = { type: "string" };
    const declare = (name, properties, required) => ({ name, parametersJsonSchema: { type: "object", properties: { ...properties, toolSummary: text }, required: [...required, "toolSummary"] } });
    const functionDeclarations = [
      ...(await mcp("tools/list", {})).tools.map((t) => declare(`mcp_nightshift_${t.name}`, t.inputSchema.properties ?? {}, t.inputSchema.required ?? [])),
      declare("run_command", { CommandLine: text, WaitMsBeforeAsync: { type: "integer" } }, ["CommandLine", "WaitMsBeforeAsync"]),
      declare("write_file", { Path: text, Content: text }, ["Path", "Content"]),
      declare("read_file", { Path: text }, ["Path"]),
      declare("search_web", { query: text }, ["query"]),
      declare("invoke_subagent", { TypeName: text, Role: text, Prompt: text }, ["TypeName", "Role", "Prompt"]),
    ];
    const answerTo = async ({ name, args: { toolSummary, ...input } }) => {
      const { properties, required } = functionDeclarations.find((d) => d.name === name).parametersJsonSchema;
      const given = { ...input, ...(toolSummary && { toolSummary }) };
      const wrong = [...required.filter((k) => !(k in given)), ...Object.keys(given).filter((k) => !(k in properties))];
      return wrong.length ? { error: `Encountered error in tool validation: invalid arguments: ${wrong.join(", ")}` } : call(name, input);
    };
    for (;;) {
      const body = JSON.stringify({ contents, tools: [{ functionDeclarations }] });
      const answer = await (await fetch(`${process.env.GOOGLE_GEMINI_BASE_URL}/v1beta/models/gemini-mock:streamGenerateContent?alt=sse`, { method: "POST", body })).text();
      const { content } = JSON.parse(answer.replace(/^data:/, "")).candidates[0];
      contents.push(content);
      const next = content.parts[0].functionCall;
      if (!next) {
        words = content.parts[0].text;
        break;
      }
      contents.push({ role: "user", parts: [{ functionResponse: { name: next.name, response: await answerTo(next) } }] });
    }
  } else {
    const part = !/\[\[(call|wait):/.test(prompt);
    const wait = (part ? /<<wait:(.*?)>>/ : /\[\[wait:(.*?)\]\]/).exec(prompt)?.[1];
    while (wait && !fs.existsSync(wait)) await new Promise((r) => setTimeout(r, 50));
    for (const [, name, input] of prompt.matchAll(part ? /<<call:(\S+) (.*?)>>/g : /\[\[call:(\S+) (.*?)\]\]/g)) seen.push(await call(name, JSON.parse(input)));
    words = part ? /<<say:(.*?)>>/.exec(prompt)?.[1] : undefined;
  }

  const usage = { input_tokens: 10, output_tokens: 2, thinking_tokens: 1, cache_read_tokens: 4, total_tokens: 13 };
  for (const [state, text_delta] of [["ACTIVE", "All "], ["DONE", "done"]]) send("step_update", { conversation_id, step_index: steps + 1, step_type: "agent_response", state, text_delta, usage });
  // What the test wants to know about how it was started goes in its answer.
  const response = words ?? JSON.stringify({ text: "All done", prompt, history, seen, settings, cwd: process.cwd(), files: fs.readdirSync("."), key: process.env.GEMINI_API_KEY ?? null, headless: after("--output-format") });
  send("result", { conversation_id, status: "SUCCESS", response, usage });
}

if (args.includes("--version")) console.log("agy version 9.8.7");
else if (args.includes("login")) process.exitCode = signedIn || mode === "stale" ? 0 : 1;
else if (args.includes("models") && !signedIn) {
  console.error("Error: Please sign in to view available models. Launch the CLI without arguments to sign in.");
  process.exitCode = 1;
} else if (args.includes("models")) {
  if (mode === "slow-models") {
    const release = path.join(process.env.USERPROFILE, "mock-release-models");
    const deadline = Date.now() + 10_000;
    while (!fs.existsSync(release) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (!fs.existsSync(release)) throw new Error("The test did not release models");
  }
  console.log("gemini-4-neon-xhigh           Gemini Neon (XHigh)\ngemini-3.1-pro-high           Gemini 3.1 Pro (High)");
}
else if (args.includes("usage")) {
  if (fs.existsSync(path.join(process.env.USERPROFILE, "mock-quota-unavailable"))) process.exitCode = 1;
  else if (fs.existsSync(path.join(process.env.USERPROFILE, "mock-quota-empty"))) process.stdout.write("  \n");
  else console.log("Gemini models   5-hour limit   80% left   Resets in 2h");
}
else await session();
