// A fake Claude, so the whole app can be tested without signing in, network access or using your plan.
//
// The "model" is scripted by markers in the latest user message that has any:
//   [[tool:NAME {"json":"input"}]]  call that tool (several markers run in order)
//   [[say:TEXT]]                    final reply text
//   [[loop:NAME {"json":"input"}]]  call that tool forever (each # becomes a new number)
//   [[delay:MS]]                    wait before each reply
//   [[cached:N]]                    report N more prompt tokens as read from the cache
//   [[fail:STATUS]]                 answer with an HTTP error
//   [[trouble:N]]                   from the Nth tool call on, answer as `trouble` says
//   [[together:N]]                  make the first N tool calls in one reply
// What's meant for a subagent has << and >> instead, so that whoever starts it doesn't follow it too.
import http from "node:http";
import type { AddressInfo } from "node:net";

export interface MockRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  model?: string;
  tools: { name: string; schema: unknown; type?: string }[];
  system: string;
  userText: string;
  lastText: string;
  /** The pictures that tools gave back so far, in base64. */
  pictures: string[];
  /** Those that came with what the user said, in base64. */
  sent: string[];
}

export interface MockApi {
  /** What [[trouble:N]] runs into right now. */
  trouble: null | "limit" | "signin" | "overloaded";
  /** When the limit is over. */
  resetsAt: number;
  url: string;
  requests: MockRequest[];
  close(): Promise<void>;
}

interface Msg {
  role: string;
  content: unknown;
  tool_calls?: unknown[];
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((p) => p?.text ?? textOf(p?.content)).join("\n");
}

const isToolResult = (m: Msg) =>
  m.role === "tool" || (Array.isArray(m.content) && m.content.some((p) => p?.type === "tool_result"));

const isToolCall = (m: Msg) =>
  m.role === "assistant" &&
  (!!m.tool_calls?.length || (Array.isArray(m.content) && m.content.some((p) => p?.type === "tool_use")));

/**
 * What the app itself said in a message. If a conversation was cut off right after a tool's result, the CLI
 * sends your reply together with that result: next to it, or added to its text. Markers in what a tool gave
 * back, such as in a file it read, don't count.
 */
function saidIn(m: Msg): string {
  const text = wordsIn(m);
  return text.includes("[[") ? text : text.replaceAll("<<", "[[").replaceAll(">>", "]]");
}

function wordsIn(m: Msg): string {
  if (m.role !== "user") return "";
  if (!isToolResult(m)) return textOf(m.content);
  const parts = m.content as { type?: string; text?: string; content?: unknown }[];
  const beside = parts.filter((p) => p?.type === "text").map((p) => p.text ?? "");
  const within = parts.filter((p) => p?.type === "tool_result").map((p) => {
    const text = textOf(p.content);
    const from = text.lastIndexOf("# The user has replied\n");
    return from < 0 ? "" : text.slice(from);
  });
  return [...within, ...beside].join("\n");
}

type Step = { tool: string; input: string; also?: { tool: string; input: string }[] } | { text: string };

/** Makes looped calls differ. */
let loops = 0;

export function decide(messages: Msg[]): { step: Step; delay: number; fail: number; trouble: boolean } {
  let at = -1;
  messages.forEach((m, i) => {
    if (/\[\[\w+:/.test(saidIn(m))) at = i;
  });
  const script = at >= 0 ? saidIn(messages[at]) : "";
  const after = at >= 0 ? messages.slice(at + 1) : messages;
  const done = after.filter(isToolCall).length;
  const lastResult = textOf(after.filter(isToolResult).at(-1)?.content);

  const delay = Number(script.match(/\[\[delay:(\d+)\]\]/)?.[1] ?? 0);
  const fail = Number(script.match(/\[\[fail:(\d+)\]\]/)?.[1] ?? 0);
  const from = script.match(/\[\[trouble:(\d+)\]\]/)?.[1];
  const trouble = from !== undefined && done >= Number(from);
  const loop = script.match(/\[\[loop:(\S+) (\{.*?\})\]\]/s);
  if (loop) return { step: { tool: loop[1], input: loop[2].replaceAll("#", String(++loops)) }, delay, fail, trouble };

  const calls = [...script.matchAll(/\[\[tool:(\S+) (\{.*?\})\]\]/gs)];
  const together = Number(script.match(/\[\[together:(\d+)\]\]/)?.[1] ?? 1);
  const next = done ? done + together - 1 : 0;
  if (next < calls.length) {
    const also = done ? [] : calls.slice(1, together).map((c) => ({ tool: c[1], input: c[2] }));
    return { step: { tool: calls[next][1], input: calls[next][2], ...(also.length && { also }) }, delay, fail, trouble };
  }

  const say = script.match(/\[\[say:(.*?)\]\]/s)?.[1];
  const users = messages.filter((m) => m.role === "user" && !isToolResult(m)).length;
  return { step: { text: say ?? `mock reply (user messages: ${users}; last tool result: ${lastResult.slice(0, 300)})` }, delay, fail, trouble };
}

export async function startMockApi(port = 0): Promise<MockApi> {
  const requests: MockRequest[] = [];
  let calls = 0;
  let replies = 0;

  const api: MockApi = {
    url: "", trouble: null, resetsAt: Date.now() + 3_600_000, requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", async () => {
      let body: any = {};
      try {
        body = JSON.parse(raw);
      } catch {}
      const messages: Msg[] = body.messages ?? [];
      requests.push({
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        model: body.model,
        tools: (body.tools ?? []).map((t: any) => ({
          name: t.function?.name ?? t.name,
          schema: t.function?.parameters ?? t.input_schema,
          type: t.type,
        })),
        system: textOf(body.system) + messages.filter((m) => m.role === "system").map((m) => textOf(m.content)).join("\n"),
        userText: messages.filter((m) => m.role === "user" && !isToolResult(m)).map((m) => textOf(m.content)).join("\n---\n"),
        lastText: textOf(messages.at(-1)?.content),
        pictures: messages.filter(isToolResult).flatMap((m) => (m.content as any[]).flatMap((p) => (Array.isArray(p?.content) ? p.content : []))).filter((p) => p?.type === "image").map((p) => p.source.data),
        sent: messages.filter((m) => m.role === "user" && Array.isArray(m.content)).flatMap((m) => m.content as any[]).filter((p) => p?.type === "image").map((p) => p.source.data),
      });

      const json = (status: number, value: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };

      if (req.method !== "POST" || !/\/v1\/messages(\?|$)/.test(req.url ?? "")) return json(404, { type: "error", error: { type: "not_found_error", message: `mock: no route for ${req.method} ${req.url}` } });

      const { step, delay, fail, trouble } = decide(messages);
      const cached = Number(JSON.stringify(messages).match(/\[\[cached:(\d+)\]\]/)?.[1] ?? 0);
      if (delay) await new Promise((r) => setTimeout(r, delay));
      const refuse = (status: number, type: string, message: string) => json(status, { type: "error", error: { type, message } });
      if (fail) return refuse(fail, "invalid_request_error", `mock: scripted ${fail}`);
      if (trouble && api.trouble === "signin") return refuse(401, "authentication_error", "mock: signed out");
      if (trouble && api.trouble === "overloaded") return refuse(529, "overloaded_error", "mock: overloaded");
      const used = trouble && api.trouble === "limit";
      const reset = String(Math.round(api.resetsAt / 1000));
      const limits = {
        "anthropic-ratelimit-unified-status": used ? "rejected" : "allowed", "anthropic-ratelimit-unified-reset": reset, "anthropic-ratelimit-unified-representative-claim": "five_hour",
        "anthropic-ratelimit-unified-5h-utilization": used ? "1.0" : "0.25", "anthropic-ratelimit-unified-5h-reset": reset,
      };
      if (used) {
        for (const [name, value] of Object.entries(limits)) res.setHeader(name, value);
        return refuse(429, "rate_limit_error", "mock: limit used up");
      }
      const id = `toolu_${++calls}_${Date.now()}`;

      const stop = "tool" in step ? "tool_use" : "end_turn";
      const message = {
        id: `msg_mock_${++replies}`, type: "message", role: "assistant", model: body.model, content: [] as unknown[],
        stop_reason: null as string | null, stop_sequence: null, usage: { input_tokens: 100, cache_read_input_tokens: cached, cache_creation_input_tokens: 0, output_tokens: 10 },
      };
      if (!body.stream) {
        const block = "tool" in step ? { type: "tool_use", id, name: step.tool, input: JSON.parse(step.input) } : { type: "text", text: step.text };
        return json(200, { ...message, content: [block], stop_reason: stop });
      }
      res.writeHead(200, { "content-type": "text/event-stream", ...limits });
      const ev = (type: string, o: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
      ev("message_start", { message });
      ev("content_block_start", {
        index: 0,
        content_block: "tool" in step ? { type: "tool_use", id, name: step.tool, input: {} } : { type: "text", text: "" },
      });
      ev("content_block_delta", {
        index: 0,
        delta: "tool" in step ? { type: "input_json_delta", partial_json: step.input } : { type: "text_delta", text: step.text },
      });
      ev("content_block_stop", { index: 0 });
      for (const [i, c] of ("tool" in step ? (step.also ?? []) : []).entries()) {
        ev("content_block_start", { index: i + 1, content_block: { type: "tool_use", id: `toolu_${++calls}_${Date.now()}`, name: c.tool, input: {} } });
        ev("content_block_delta", { index: i + 1, delta: { type: "input_json_delta", partial_json: c.input } });
        ev("content_block_stop", { index: i + 1 });
      }
      ev("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 10 } });
      ev("message_stop", {});
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  api.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return api;
}

// `node test/mock-api.ts 4599` runs it standalone for trying the app by hand.
if (import.meta.main) {
  const api = await startMockApi(Number(process.argv[2] ?? 4599));
  console.log(`Pretend Claude on ${api.url}. Start Nightshift with NIGHTSHIFT_TEST_API set to that.`);
}
