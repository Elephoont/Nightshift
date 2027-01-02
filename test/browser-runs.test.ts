// Whole runs with a browser, on the real Claude CLI with a pretend model. Codex's are in browser-codex.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { skip as noClaude, startApp, type TestApp } from "./app.ts";
import { rule, running, Site, skip as noBrowser } from "./browser-site.ts";
import { allowing, permissions, tempDir, until } from "./helpers.ts";
import { type MockApi, startMockApi } from "./mock-api.ts";

const own = (name: string, input: object = {}) => `[[tool:mcp__nightshift__browser_${name} ${JSON.stringify(input)}]]`;
const texts = (run: any, kind: string) => run.events.filter((e: any) => e.kind === kind).map((e: any) => e.text);

describe("runs with a browser", { skip: noClaude || noBrowser, concurrency: 2, timeout: 180_000 }, () => {
  let app: TestApp, model: MockApi;
  const site = new Site();
  const data = path.join(tempDir(), "data");
  const here = (where: string) => site.at(where, "localhost");
  const create = async (name: string, instructions: string, more: object = {}) =>
    (await app.api("POST", "/routines", { name, instructions, permissions: permissions({ sites: allowing("localhost") }), notify: "always", browser: true, ...more })).id as string;
  const mine = (name: string) => model.requests.filter((r) => r.userText.includes(`Routine: ${name}\n`));
  const profiles = () => (fs.existsSync(path.join(data, "browsers")) ? fs.readdirSync(path.join(data, "browsers")) : []);

  before(async () => {
    await site.open();
    site.pages.set("/form", "<title>Form</title><p id=said>Nothing</p><input id=f aria-label=Word><button onclick=\"said.textContent='You said '+f.value.length;console.error('oh no')\">Say it</button>");
    model = await startMockApi();
    app = await startApp(data, model.url);
    await app.api("PUT", "/claude", { model: null, runsAtOnce: 5, dailyTokens: 0 });
  });
  after(async () => {
    app?.child.kill();
    await model?.close();
    site.close();
  });

  test("open a page, use it and see it, and the log has each step but not what was typed", async () => {
    const steps = [own("open", { url: here("/form") }), own("type", { ref: "e1", text: "hunter2-secret" }), own("click", { ref: "e2" }), own("snapshot"), own("log"), own("screenshot"), "[[say:done]]"];
    const run = await app.run(await create("Tester", steps.slice(0, 1).join(" ") + steps.slice(1).join(" ").replace("hunter2-secret", "hunter2\\u002dsecret")));
    assert.deepEqual([run.status, run.summary, run.toolCalls, run.blocked], ["succeeded", "done", 6, 0], JSON.stringify(run));
    assert.deepEqual(texts(run, "tool"), ["open", "type", "click", "snapshot", "log", "screenshot"].map((n) => `nightshift__browser_${n}`));
    assert.ok(!JSON.stringify(run.events.filter((e: any) => e.kind !== "prompt")).includes("hunter2"));
    const requests = mine("Tester");
    assert.ok(requests.some((r) => /You said 14/.test(r.lastText)) && requests.some((r) => /error: oh no/.test(r.lastText)));
    assert.match(requests[0].userText, /browser of your own/);
    const file = path.join(data, "screenshots", run.id, "1.png");
    assert.equal(requests.at(-1)!.pictures.length, 1, "the model gets the picture itself");
    assert.match(requests.at(-1)!.lastText, /Saved as `.*1\.png`/);
    assert.equal(fs.readFileSync(file).subarray(1, 4).toString(), "PNG");
  });

  test("can list and search files next to it, and refused ones stay hidden", async () => {
    const folder = tempDir();
    for (const name of ["open.txt", "hidden.txt"]) fs.writeFileSync(path.join(folder, name), `needle in ${name}`);
    const rules = permissions({ sites: allowing("localhost"), files: [{ path: "hidden.txt", read: "refuse", change: "refuse" }] });
    const run = await app.run(await create("Searches", '[[tool:mcp__nightshift__list_files {}]] [[tool:mcp__nightshift__search_files {"text":"needle"}]] [[say:ok]]', { folder, permissions: rules }));
    assert.equal(run.status, "succeeded", JSON.stringify(run));
    const answers = mine("Searches").map((r) => r.lastText);
    assert.ok(answers.some((a) => /open\.txt:1: needle in open\.txt/.test(a)) && answers.some((a) => /^open\.txt$/m.test(a)), JSON.stringify(answers));
    for (const a of answers.slice(1)) assert.doesNotMatch(a, /hidden\.txt|could not be cloned/);
  });

  test("don't have one unless it's turned on, or if no website is allowed", async () => {
    for (const [name, more, noted] of [["Off", { browser: false }, false], ["Nowhere", { permissions: permissions() }, true]] as const) {
      const run = await app.run(await create(name, `${own("open", { url: here("/form") })} [[say:ok]]`, more));
      assert.ok(!mine(name)[0].tools.some((t) => t.name.includes("browser_")), name);
      assert.doesNotMatch(mine(name)[0].userText, /browser of your own/);
      assert.equal(texts(run, "note").some((n: string) => /rules refuse every website/.test(n)), noted);
      assert.deepEqual(texts(run, "tool"), []);
    }
  });

  test("ask about a page that needs it, and Always allow adds a rule for that website", async () => {
    const id = await create("Asks", `${own("open", { url: here("/form") })} ${own("open", { url: here("/second") })} ${own("open", { url: site.at("/second", "127.0.0.1") })} ${own("open", { url: app.url })} [[say:ok]]`, { permissions: permissions({ sites: [rule("localhost", "ask")], otherSites: "allow" }) });
    const answer = async (allow: boolean, always = false) => {
      const { id: runId } = await app.api("POST", `/routines/${id}/run`);
      const asked = new Set<number>();
      for (;;) {
        const item = await until("a question or the end", async () => {
          const run = await app.api("GET", `/runs/${runId}`);
          return run.endedAt ? "over" : (await app.api("GET", "/state")).inbox.find((i: any) => i.runId === runId && i.answer === "pending");
        }, 60_000);
        if (item === "over") return { run: await app.api("GET", `/runs/${runId}`), asked: asked.size };
        assert.match(item.title, /wants to open a page in its browser/);
        asked.add(item.id);
        await app.api("POST", `/inbox/${item.id}/answer`, { allow, always });
      }
    };
    const no = await answer(false);
    assert.deepEqual([no.asked, texts(no.run, "tool").length, no.run.blocked], [2, 0, 4], JSON.stringify(no.run));
    const yes = await answer(true, true);
    assert.deepEqual([yes.asked, texts(yes.run, "tool").length, yes.run.blocked], [1, 2, 2], JSON.stringify(yes.run));
    assert.ok(texts(yes.run, "blocked").some((b: string) => /Nightshift's own/.test(b)) && texts(yes.run, "blocked").some((b: string) => /says exactly 127\.0\.0\.1/.test(b)));
    assert.deepEqual((await app.api("GET", `/routines/${id}`)).permissions.sites, allowing("localhost"));
  });

  test("leave no browser behind when they finish, are stopped or reach a limit", async () => {
    const loop = `[[loop:mcp__nightshift__browser_open ${JSON.stringify({ url: here("/form?#") })}]]`;
    const limited = app.run(await create("Limited", loop, { limits: { toolCalls: 3 } }));
    const { id } = await app.api("POST", `/routines/${await create("Stopped", loop)}/run`);
    await until("it to browse", async () => (await app.api("GET", `/runs/${id}`)).toolCalls > 1, 60_000);
    await app.api("POST", `/runs/${id}/stop`);
    assert.deepEqual([(await app.ended(id)).status, (await limited).status], ["stopped", "limit"]);
    await until("every profile to be gone", () => profiles().length === 0, 60_000);
    await until("their programs to be gone", async () => (await running(path.join(data, "browsers"))) === 0, 10_000);
  });
});
