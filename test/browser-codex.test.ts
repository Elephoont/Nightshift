// A run with a browser on the real Codex CLI, with a pretend model.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { startApp } from "./app.ts";
import { Site, skip as noBrowser } from "./browser-site.ts";
import { allowing, permissions, tempDir, until } from "./helpers.ts";
import { startMockOpenAi } from "./mock-openai.ts";
import { findCodex } from "../src/codex.ts";

const exe = findCodex();

test("Codex gets the same browser, and the picture itself", { skip: (!exe && "Codex isn't on this PC") || noBrowser, timeout: 180_000 }, async (t) => {
  const site = new Site();
  await site.open();
  t.after(() => site.close());
  const openai = await startMockOpenAi();
  t.after(() => openai.close());
  const data = path.join(tempDir(), "data");
  const app = await startApp(data, undefined, { NIGHTSHIFT_TEST_CODEX: openai.url, NIGHTSHIFT_CODEX: exe! });
  t.after(() => void app.child.kill());
  await app.api("PUT", "/providers", { provider: "codex", codexModel: "gpt-mock" });
  await until("Codex to be ready", async () => (await app.api("GET", "/state")).codex.account.signedIn);

  const own = (name: string, input: object) => `[[tool:mcp__nightshift__${name} ${JSON.stringify(input)}]]`;
  const agent = `[[tool:Agent ${JSON.stringify({ description: "Tries it", prompt: `MARK-PART <<tool:mcp__nightshift__browser_open {"url":"${site.at("/", "localhost")}"}>> <<say:ok>>`, subagent_type: "helper" })}]]`;
  const { id } = await app.api("POST", "/routines", {
    name: "Browses", notify: "always", provider: "codex", browser: true, permissions: permissions({ sites: allowing("localhost") }),
    instructions: [own("browser_open", { url: site.at("/second", "localhost") }), own("browser_open", { url: site.at("/", "evil.example.com") }), own("browser_screenshot", {}), agent, "[[say:ok]]"].join(" "),
  });
  const run = await app.run(id);
  assert.deepEqual([run.status, run.blocked], ["succeeded", 1], JSON.stringify(run));
  const requests = openai.requests.filter((r) => r.userText.includes("Routine: Browses"));
  const last = requests.at(-1)!;
  assert.match(last.results, /# Two[\s\S]*isn't on your list: evil\.example\.com[\s\S]*Saved as/);
  const raw = fs.readFileSync(path.join(data, "screenshots", run.id, "1.png"));
  assert.deepEqual(last.pictures, [`data:image/png;base64,${raw.toString("base64")}`]);
  const part = openai.requests.find((r) => r.userText.includes("MARK-PART") && !r.userText.includes("Routine: "))!;
  assert.ok(part && !part.tools.some((x) => x.name.includes("browser_")), "a subagent doesn't get it");
  assert.ok(!requests[0].tools.some((x) => /browser|computer/.test(`${x.group}${x.name}`) && !`${x.group}${x.name}`.includes("nightshift")), "its own stay off");
});
