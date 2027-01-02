// What the browser of a run may open, and the parts that need no browser. See browser-pages, browser-network and
// browser-ends for the real one, and browser-runs for whole runs.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Browser, findBrowser, loggable, NO_BROWSER, tidyPictures } from "../src/browser.ts";
import { alwaysAllow, BROWSER_OPEN, decide, decideBrowse, describe as inWords } from "../src/policy.ts";
import type { Permissions } from "../src/types.ts";
import { CLOSED, context, rule } from "./browser-site.ts";
import { allowing, tempDir } from "./helpers.ts";

const says = (url: string, change: Partial<Permissions>) => decideBrowse(url, context(change)).action;

test("it follows the website rules, and a dot at the end doesn't get around them", () => {
  const rules = { sites: [...allowing("example.com"), rule("bad.com", "refuse"), rule("maybe.com", "ask")], otherSites: "allow" as const };
  assert.deepEqual(["https://example.com/a", "http://x.bad.com/", "https://bad.com./", "https://maybe.com/", "wss://bad.com/", "https://other.com:8443/"].map((u) => says(u, rules)), ["allow", "refuse", "refuse", "ask", "refuse", "allow"]);
  assert.equal(decide({ tool: "WebFetch", input: { url: "https://bad.com./" } }, context(rules)).action, "refuse");
  for (const odd of ["file:///C:/x.txt", "chrome://version", "edge://settings", "view-source:https://example.com", "javascript:alert(1)", "data:text/html,x", "nonsense", "https://me:secret@example.com/"]) assert.equal(says(odd, rules), "refuse", odd);
});

test("private addresses are refused, and this PC needs a rule that names it", () => {
  const open = { otherSites: "allow" as const, sites: allowing("*") };
  for (const host of ["localhost:3000", "127.0.0.1:3000", "[::1]:3000", "2130706433", "0x7f.1", "192.168.1.1", "10.0.0.1", "169.254.169.254", "8.8.8.8", "router", "nas.local", "app.localhost", "[fe80::1]"]) assert.equal(says(`http://${host}/`, open), "refuse", host);
  for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
    assert.equal(says(`http://${host}:3000/`, { sites: allowing(host) }), "allow");
    assert.equal(says(`http://${host}:3000/`, { sites: [rule(host, "ask")] }), "ask");
    assert.equal(says(`http://${host}:${CLOSED}/`, { sites: allowing(host), otherSites: "allow" }), "refuse", "Nightshift's own port");
  }
  assert.equal(says("http://127.0.0.1:3000/", { sites: allowing("localhost") }), "refuse", "one name isn't the other");
  assert.equal(says("http://192.168.1.1/", { sites: allowing("192.168.1.1") }), "refuse");
});

test("its tools are only for a run that has it, and never for a subagent", () => {
  const ctx = context({ otherSites: "ask" });
  const open = { tool: BROWSER_OPEN, input: { url: "https://example.com/", width: 390 } };
  const click = { tool: "nightshift__browser_click", input: { ref: "e1" } };
  assert.deepEqual([decide(open, ctx).action, decide(click, ctx).action], ["ask", "allow"]);
  for (const call of [open, click]) {
    assert.equal(decide(call, { ...ctx, browser: undefined }).action, "refuse");
    assert.equal(decide(call, ctx, true).action, "refuse");
  }
  for (const input of [{}, { url: 1 }, { url: "https://example.com/", file: "C:\\x" }, null]) assert.equal(decide({ tool: BROWSER_OPEN, input }, ctx).action, "refuse");
  assert.deepEqual(alwaysAllow(open, ctx)?.permissions.sites, allowing("example.com"));
  assert.deepEqual(alwaysAllow({ tool: BROWSER_OPEN, input: { url: "http://localhost:3000/" } }, context({ sites: [rule("localhost", "ask")] }))?.permissions.sites, allowing("localhost"));
  assert.match(inWords(ctx), /browser of your own[\s\S]*can change things on a website/);
  assert.doesNotMatch(inWords({ ...ctx, browser: undefined }), /browser of your own/);
});

test("what's typed isn't logged", () => {
  const logged = JSON.stringify(loggable("nightshift__browser_type", { ref: "e1", text: "hunter2", press_enter: true }));
  assert.match(logged, /"ref":"e1".*7 characters/);
  assert.doesNotMatch(logged, /hunter2/);
  assert.deepEqual(loggable(BROWSER_OPEN, { url: "x" }), { url: "x" });
});

test("it says so if there's no browser, and looks where you tell it to", async () => {
  assert.equal(findBrowser({}), null);
  assert.equal(findBrowser({ NIGHTSHIFT_BROWSER: "C:\\nowhere\\chrome.exe", ProgramFiles: process.env.ProgramFiles, "ProgramFiles(x86)": process.env["ProgramFiles(x86)"] }), null);
  assert.equal(findBrowser({ NIGHTSHIFT_BROWSER: process.execPath }), process.execPath);
  const none = new Browser({ profiles: tempDir(), pictures: "x", decide: () => ({ action: "allow", reason: "" }), ask: async () => false, note() {}, sees: false, exe: null });
  await assert.rejects(none.open("https://example.com/", {}), (e: Error) => e.message === NO_BROWSER);
});

test("old pictures are deleted, and new ones stay", () => {
  const folder = tempDir();
  for (const name of ["old", "new"]) {
    fs.mkdirSync(path.join(folder, name));
    fs.writeFileSync(path.join(folder, name, "1.png"), "x");
  }
  const long = new Date(Date.now() - 31 * 86_400_000);
  fs.utimesSync(path.join(folder, "old"), long, long);
  tidyPictures(folder);
  assert.deepEqual(fs.readdirSync(folder), ["new"]);
  tidyPictures(path.join(folder, "nowhere"));
});
