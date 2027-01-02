// A run with a browser that reaches its time limit. It takes the shortest limit there is, a minute, so it has a file of its own.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { skip as noClaude, startApp } from "./app.ts";
import { running, Site, skip as noBrowser } from "./browser-site.ts";
import { allowing, permissions, tempDir, until } from "./helpers.ts";
import { startMockApi } from "./mock-api.ts";

test("no browser is left when the time is up", { skip: noClaude || noBrowser, timeout: 180_000 }, async (t) => {
  const site = new Site();
  await site.open();
  t.after(() => site.close());
  const model = await startMockApi();
  t.after(() => model.close());
  const data = path.join(tempDir(), "data");
  const app = await startApp(data, model.url);
  t.after(() => void app.child.kill());
  const { id } = await app.api("POST", "/routines", {
    name: "Timed", browser: true, permissions: permissions({ sites: allowing("localhost") }), limits: { minutes: 1 },
    instructions: `[[delay:2000]] [[loop:mcp__nightshift__browser_open ${JSON.stringify({ url: site.at("/?#", "localhost") })}]]`,
  });
  const { id: runId } = await app.api("POST", `/routines/${id}/run`);
  const profiles = path.join(data, "browsers");
  await until("the browser to be there", async () => fs.existsSync(profiles) && (await running(profiles)) > 0, 60_000);
  let run: any;
  await until("the time to be up", async () => (run = await app.api("GET", `/runs/${runId}`)).endedAt, 120_000);
  assert.equal(run.status, "limit", JSON.stringify(run));
  assert.match(run.error, /minute/);
  await until("every profile to be gone", () => fs.readdirSync(profiles).length === 0, 30_000);
  await until("its programs to be gone", async () => (await running(profiles)) === 0, 10_000);
});
