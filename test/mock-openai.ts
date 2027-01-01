// A fake OpenAI, so runs on Codex can be tested without signing in, network access or using your plan. It's
// scripted by the same markers as the fake Claude (see mock-api.ts).
import http from "node:http";
import type { AddressInfo } from "node:net";
import { answerAsOpenAi, callAs, offeredTo, sayAs } from "../src/probe.ts";
import { decide } from "./mock-api.ts";

export interface OpenAiRequest {
  model: string;
  tools: { name: string; group: string | null }[];
  userText: string;
  /** What tools gave back so far. */
  results: string;
}

export interface MockOpenAi {
  url: string;
  requests: OpenAiRequest[];
  close(): Promise<void>;
}

const words = (content: unknown): string => (typeof content === "string" ? content : Array.isArray(content) ? content.map((p) => p?.text ?? "").join("\n") : "");

/** The same conversation as Claude would get it, which is what decide() reads. */
function asMessages(input: any[]): { role: string; content: unknown; tool_calls?: unknown[] }[] {
  return input.flatMap((i) => {
    if (/_call_output$/.test(i.type ?? "")) return [{ role: "tool", content: words(i.output) }];
    if (/^(function|custom_tool)_call$/.test(i.type ?? "")) return [{ role: "assistant", content: "", tool_calls: [i] }];
    return i.role ? [{ role: i.role, content: words(i.content) }] : [];
  });
}

export async function startMockOpenAi(): Promise<MockOpenAi> {
  const requests: OpenAiRequest[] = [];
  let calls = 0;
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    if (req.method !== "POST" || !/\/v1\/responses(\?|$)/.test(req.url ?? "")) return void res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: `mock: no route for ${req.method} ${req.url}` } }));
    const body = JSON.parse(raw);
    const messages = asMessages(body.input ?? []);
    const of = (role: string) => messages.filter((m) => m.role === role).map((m) => m.content).join("\n---\n");
    requests.push({ model: body.model, tools: offeredTo(body), userText: of("user"), results: of("tool") });
    const { step, delay, fail } = decide(messages);
    if (delay) await new Promise((r) => setTimeout(r, delay));
    if (fail) return void res.writeHead(fail, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: `mock: scripted ${fail}`, type: "invalid_request_error" } }));
    answerAsOpenAi(res, "tool" in step ? callAs(body, `call_${++calls}_${Date.now()}`, step.tool, step.input) : sayAs(step.text), { in: 100, out: 10, cached: 0 });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
