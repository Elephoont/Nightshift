// That browsers share nothing, and that no program and no profile of one stays behind.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { sweepProfiles } from "../src/browser.ts";
import { APP_ROOT } from "../src/config.ts";
import { running, setUp, skip } from "./browser-site.ts";
import { until } from "./helpers.ts";

describe("the end of a browser", { skip, concurrency: 2, timeout: 120_000 }, () => {
  const { site, root, start } = setUp();
  const { at, visits } = site;

  test("two at once share nothing, and one that's closed has forgotten everything", async (t) => {
    const [a, b] = [start(t), start(t)];
    await Promise.all([a.use("open", { url: at("/cookie?who=a") }), b.use("open", { url: at("/cookie?who=b") })]);
    assert.match(await a.use("open", { url: at("/cookie?who=a") }), /Cookie: who=a/);
    assert.match(await b.use("open", { url: at("/cookie?who=b") }), /Cookie: who=b/);
    await a.use("close");
    await assert.rejects(a.use("snapshot"), /No page is open/);
    assert.match(await a.use("open", { url: at("/cookie?who=c") }), /Cookie: none/);
    assert.match(await b.use("snapshot"), /who=b/);
  });

  test("nothing of it is left, also if it ends in the middle of something", async (t) => {
    const own = path.join(root, "own-profiles");
    const b = start(t, undefined, { profiles: own });
    await b.use("open", { url: at("/") });
    const [name] = fs.readdirSync(own);
    assert.ok((await running(name)) > 1);
    const slow = b.use("open", { url: at("/slow") });
    slow.catch(() => {});
    await until("the page to be asked for", () => visits("shop.test/slow").length, 15_000);
    const began = Date.now();
    await b.browser.close();
    await assert.rejects(slow, /run is ending/);
    const took = Date.now() - began;
    assert.ok(took < 15_000, `it took ${took} ms`);
    assert.deepEqual(fs.readdirSync(own), []);
    // Windows can still list a program for a moment after it was ended. One that stays is a fault.
    let left = 0;
    await until(() => `its programs to be gone, ${left} left`, async () => (left = await running(name)) === 0, 10_000);
    await assert.rejects(b.use("open", { url: at("/") }), /run is ending/);
  });

  test("if Nightshift itself is cut off, it ends too, and its profile goes at the next start", async () => {
    const own = path.join(root, "crashed");
    const script = `import { Browser } from ${JSON.stringify(pathToFileURL(path.join(APP_ROOT, "src", "browser.ts")).href)};
      const b = new Browser({ profiles: ${JSON.stringify(own)}, pictures: "x", decide: () => ({ action: "allow", reason: "" }), ask: async () => false, note() {}, sees: false, resolve: async () => ["127.0.0.1"] });
      await b.open(${JSON.stringify(at("/"))}, {}); console.log("open"); setInterval(() => {}, 1000);`;
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let said = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => (said += d));
    await until(() => `it to open: ${said}`, () => said.includes("open"), 30_000);
    const [name] = fs.readdirSync(own);
    assert.ok((await running(name)) > 0);
    child.kill("SIGKILL");
    await until("the browser to end by itself", async () => (await running(name)) === 0, 30_000);
    assert.deepEqual(fs.readdirSync(own), [name]);
    fs.mkdirSync(path.join(own, "something-else"));
    sweepProfiles(own);
    await until("the profile to be deleted", () => !fs.existsSync(path.join(own, name)), 15_000);
    assert.ok(fs.existsSync(path.join(own, "something-else")));
  });
});
