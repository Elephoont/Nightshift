import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { type AgentEvents, type AgentRequest, ClaudeTrouble } from "../src/claude.ts";
import { googleModels, runGemini, showsPictures, validModel } from "../src/gemini.ts";
import { modelFor, pickProvider, goToOther, parseProviderSettings } from "../src/providers.ts";
import { Reader } from "../src/store/validate.ts";
import type { RunTools } from "../src/tools.ts";

test("Google is opt-in and remains separate from both subscription models", () => {
  const ready = { ready: true, plan: null };
  const off = { ready: false, plan: null };
  const full = { ready: true, plan: { windows: [], blockedUntil: 99 } };
  assert.equal(pickProvider("auto", { claude: full, codex: off, gemini: off }), "claude");
  assert.equal(pickProvider("auto", { claude: full, codex: off, gemini: ready }), "gemini");
  assert.equal(pickProvider("auto", { claude: full, codex: ready, gemini: ready }), "codex");
  assert.equal(goToOther("claude", "limit", { claude: full, codex: off, gemini: ready })?.to, "gemini");
  assert.equal(parseProviderSettings(new Reader({ provider: "gemini" })).provider, "gemini");
  const models = { claude: "opus", codex: "gpt-9", gemini: "gemini-test" };
  assert.equal(modelFor("claude", "gemini-flash", models), "opus");
  assert.equal(modelFor("gemini", "gpt-9", models), "gemini-test");
  assert.equal(modelFor("gemini", "gemini-other", models), "gemini-other");
  assert.equal(validModel("gemini-test?key=x"), false);
});

const tool = { functionCall: { id: "one", name: "add_memory", args: { note: "saved" } }, thoughtSignature: "opaque" };
function stream(parts: object[], reason = "STOP") {
  return new Response("data: " + JSON.stringify({ candidates: [{ content: { parts }, finishReason: reason }],
    usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, thoughtsTokenCount: 1 } }) + "\r\n\r\n");
}

function fixture(t: TestContext, allow = true) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "nightshift-google-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const requests: any[] = [], answers: Response[] = [], notes: string[] = [], words: string[] = [];
  const state = { session: "", tokens: 0, approvals: 0 };
  const key = "private-google-test-key";
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.ok(url.startsWith("https://generativelanguage.googleapis.com/"));
    assert.ok(!url.includes(key) && !String(options.body).includes(key));
    assert.equal(new Headers(options.headers).get("x-goog-api-key"), key);
    assert.equal(options.redirect, "error");
    if (options.body) requests.push(JSON.parse(String(options.body)));
    return answers.shift()!;
  });
  const events: AgentEvents = {
    reached() {}, model() {}, note() {}, plan() {}, toolFinished() {},
    started(id) { state.session = id; }, used(u) { state.tokens = u.tokensIn + u.tokensOut; },
    said(s) { words.push(s); },
    async approve() { state.approvals++; return { allowed: allow, reason: allow ? "" : "Denied" }; },
  };
  const tools = { connected: [], addMemory(note: string) { notes.push(note); } } as unknown as RunTools;
  const start = (resume: string | null = null, retry = false, pictures?: AgentRequest["pictures"]) => runGemini({ cwd: home, model: "gemini-test", prompt: "hello", can: {}, resume, pictures } as AgentRequest, events, tools, home, key, retry);
  return { start, requests, answers, notes, state, words, key, tools };
}

test("pictures from a tool go along with its answer, only the newest stay, and a browser may do the same again after a wait", async t => {
  assert.deepEqual(["gemini-3-pro-preview", "gemini-3.1-flash", "gemini-12-pro", "gemini-2.5-pro", "gemini-flash-latest", null].map(showsPictures), [true, true, true, false, false, false]);
  const f = fixture(t);
  let n = 0;
  f.tools.browser = [{ name: "browser_screenshot", description: "", inputSchema: {}, run: async () => ({ text: "Saved", image: { data: `picture-${++n}`, mimeType: "image/png" } }) }];
  const shoot = () => stream([{ functionCall: { name: "browser_screenshot", args: {} } }]);
  f.answers.push(shoot(), shoot(), shoot(), new Response("", { status: 429 }), shoot(), stream([{ text: "Done" }]));
  await assert.rejects(f.start().finished, /quota/);
  const shown = (request: any) => request.contents.flatMap((c: any) => c.parts).filter((p: any) => p.functionResponse).map((p: any) => p.functionResponse.parts?.[0].inlineData.data ?? null);
  assert.deepEqual(f.requests[1].contents.at(-1).parts[0].functionResponse, { name: "browser_screenshot", response: { output: "Saved" }, parts: [{ inlineData: { mimeType: "image/png", data: "picture-1" } }] });
  assert.equal(await f.start(f.state.session, true).finished, "Done");
  assert.deepEqual(shown(f.requests.at(-1)), [null, "picture-2", "picture-3", "picture-4"]);
});

test("what you send goes in your message, and a try that carries on doesn't send it twice", async t => {
  const f = fixture(t);
  f.answers.push(stream([tool]), new Response("", { status: 429 }), stream([{ text: "Done" }]));
  const pictures = [{ data: "one", mimeType: "image/png" }, { data: "two", mimeType: "image/webp" }];
  await assert.rejects(f.start(null, false, pictures).finished, /quota/);
  const shown = (request: any) => request.contents.flatMap((c: any) => c.parts.filter((p: any) => p.inlineData).map((p: any) => [c.role, p.inlineData.mimeType, p.inlineData.data]));
  const both = [["user", "image/png", "one"], ["user", "image/webp", "two"]];
  assert.deepEqual(shown(f.requests[0]), both);
  assert.equal(await f.start(f.state.session, true).finished, "Done");
  assert.deepEqual(shown(f.requests.at(-1)), both);
});

test("Google discovery, tool results, signatures, usage and resume", async t => {
  const f = fixture(t);
  f.answers.push(Response.json({ models: [{ name: "models/gemini-test", supportedGenerationMethods: ["generateContent"] }] }),
    stream([tool]), stream([{ text: "All " }, { text: "done" }]), stream([{ text: "Next" }]));
  assert.deepEqual(await googleModels(f.key), ["gemini-test"]);
  assert.equal(await f.start().finished, "All done");
  assert.equal(f.words.join(""), "All done");
  assert.equal(f.state.tokens, 14);
  assert.equal(f.requests[1].contents[1].parts[0].thoughtSignature, "opaque");
  assert.equal(f.requests[1].contents[2].parts[0].functionResponse.response.output, "Saved.");
  assert.equal(await f.start(f.state.session).finished, "Next");
  assert.equal(f.requests[2].contents.length, 5);
  assert.deepEqual(f.notes, ["saved"]);
});

test("a second quota retry remembers the first completed action", async t => {
  const f = fixture(t);
  const call = (note: string) => stream([{ functionCall: { name: "add_memory", args: { note } } }]);
  f.answers.push(call("first"), new Response("", { status: 429 }),
    call("second"), new Response("", { status: 429 }), call("first"));
  await assert.rejects(f.start().finished, /quota/);
  await assert.rejects(f.start(f.state.session, true).finished, /quota/);
  await assert.rejects(f.start(f.state.session, true).finished, /repeated/);
  assert.deepEqual(f.notes, ["first", "second"]);
});

test("quota retry also protects completed calls without ids", async t => {
  const f = fixture(t);
  const part = { functionCall: { name: "add_memory", args: { note: "saved" } } };
  f.answers.push(stream([part]), new Response("", { status: 429 }), stream([part]));
  await assert.rejects(f.start().finished, /quota/);
  await assert.rejects(f.start(f.state.session, true).finished, /repeated/);
  assert.deepEqual(f.notes, ["saved"]);
});

test("denials, incomplete responses and cancellation cannot run tools", async t => {
  const f = fixture(t, false);
  f.answers.push(stream([tool]), stream([{ text: "OK" }]), stream([tool], "MAX_TOKENS"));
  await f.start().finished;
  assert.equal(f.requests[1].contents[2].parts[0].functionResponse.response.error, "Denied");
  await assert.rejects(f.start().finished, /MAX_TOKENS/);
  const p = f.start();
  await p.stop();
  await assert.rejects(p.finished);
  assert.equal(f.state.approvals, 1);
  assert.deepEqual(f.notes, []);
});

test("quota recovery cannot replay a completed call id", async t => {
  const f = fixture(t);
  f.answers.push(stream([tool]), new Response("private", { status: 429, headers: { "retry-after": "120" } }), stream([tool]));
  await assert.rejects(f.start().finished, (e: unknown) => e instanceof ClaudeTrouble && e.kind === "limit" && !!e.until && !e.message.includes("private"));
  await assert.rejects(f.start(f.state.session, true).finished, /repeated/);
  assert.deepEqual(f.notes, ["saved"]);
});
