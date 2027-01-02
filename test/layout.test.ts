// Paging through all runs, and the pages in a real browser: nothing sticks out at any width, and settings aren't lost between sections.
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { startApp } from "./app.ts";
import { exe } from "./browser-site.ts";
import { tempDir, until } from "./helpers.ts";
import { openPage } from "./page.ts";

test("all runs can be filtered and paged through, and the pages fit wide and narrow", { skip: exe ? false : "needs Chrome or Edge", timeout: 180_000 }, async (t) => {
  const data = path.join(tempDir(), "data");
  const app = await startApp(data);
  t.after(() => void app.child.kill());
  const db = new DatabaseSync(path.join(data, "nightshift.db"));
  db.exec("PRAGMA busy_timeout=5000");
  for (let i = 0; i < 120; i++) db.prepare("INSERT INTO runs (id, routineId, routineName, trigger, status, model, createdAt, provider, headline) VALUES (?, ?, ?, 'manual', ?, '', ?, 'claude', ?)").run(`run-${i}`, i % 2 ? "odd" : "even", i % 2 ? "Odd" : "Even", i % 3 ? "succeeded" : "failed", 1_000_000 + i, `Result ${i}`);
  db.prepare("INSERT INTO inbox (kind, title, body, at, runId, routineId, routineName) VALUES ('report', 'A report', '## Start\n\nSome **words**.', ?, 'run-5', 'odd', 'Odd')").run(Date.now());
  db.close();

  const first = await app.api("GET", "/runs");
  assert.deepEqual([first.total, first.runs.length, first.runs[0].id], [120, 50, "run-119"]);
  const last = await app.api("GET", "/runs?offset=100");
  assert.deepEqual([last.runs.length, last.runs.at(-1).id], [20, "run-0"]);
  assert.equal((await app.api("GET", "/runs?routine=odd&kind=trouble")).total, 20);
  assert.equal((await app.api("GET", "/runs?from=1000010&to=1000020&provider=claude")).total, 10);
  assert.equal((await app.api("GET", "/runs?provider=codex")).total, 0);
  await assert.rejects(app.api("GET", "/runs?kind=constructor"), /isn't one of the results/);
  await assert.rejects(app.api("GET", "/runs?offset=-1"), /whole number/);

  const page = await openPage(t, `${app.url}/?token=${app.cookie.split("=")[1]}&page=/settings/providers`);
  const has = (what: string, expression: string) => until(what, () => page.look(expression).catch(() => null), 30_000);
  const tokens = `[...document.querySelectorAll("label")].find((l) => l.querySelector("span")?.textContent === "Tokens per day")?.querySelector("input")`;
  const press = (words: string) => page.look(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(words)}).click()`);
  await has("the providers", `!!${tokens}?.offsetWidth`);
  assert.equal(await page.look(`!!document.querySelector(".savebar")`), false);
  await page.look(`(() => { const i = ${tokens}; i.value = "500000"; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await has("the bar", `document.querySelector(".savebar")?.textContent.includes("Claude")`);
  await page.look(`location.hash = "#/settings/general"`);
  await has("the other section", `!${tokens}.offsetWidth && !!document.querySelector(".savebar")`);
  await press("Save changes");
  await until("it to be saved", async () => (await app.api("GET", "/state")).claude.dailyTokens === 500_000);
  await has("the bar to go", `!document.querySelector(".savebar")`);

  // The newest message is there to read, but only counts as read once you pick it.
  const read = async () => (await app.api("GET", "/state")).inbox.find((i: any) => i.title === "A report").readAt;
  await page.size(2_560, 900);
  await page.look(`location.hash = "#/inbox"`);
  await has("the message", `document.querySelector(".detail h2.title")?.textContent === "A report" && document.querySelector(".beside")?.textContent.includes("The run")`);
  assert.equal(await page.look(`document.querySelector(".line .preview").textContent`), "Start Some words.");
  assert.ok(await page.look(`(({ right }) => innerWidth - right < 80)(document.querySelector(".beside").getBoundingClientRect())`), "it goes up to the edge");
  assert.ok(!(await read()), "not read yet");
  await page.look(`document.querySelector(".line").click()`);
  await until("it to be read", read);

  const bars = new Map<string, string[]>();
  for (const width of [2_560, 1_280, 390]) {
    await page.size(width, 900);
    for (const to of ["inbox", "chat", "ideas", "routines", "runs", "runs/run-5", "usage", "settings/connections"]) {
      await page.look(`location.hash = "#/${to}"`);
      await has(to, `location.hash === "#/${to}" && !!document.querySelector("main h1, main h2") && !document.querySelector("main").textContent.includes("Loading...")`);
      assert.ok((await page.look("document.documentElement.scrollWidth - innerWidth")) <= 0, `nothing sticks out of ${to} at ${width}`);
      if (width > 390) bars.set(`${width} ${to}`, await page.look(`(() => { const top = document.querySelector("main .top"), h = top.querySelector("h1"), { left, right, top: y, height } = top.getBoundingClientRect(); return [left, y, height, Math.round(innerWidth - right) <= 15, getComputedStyle(h).fontSize, top.querySelector("a[href]:first-child + span") ? "under another" : h.getBoundingClientRect().left].map(String); })()`));
    }
  }
  // The bar at the top is the same on every page. Only a page under another one has that one's name before its own.
  const want = ["210", "0", "64", "true", "20px"];
  for (const [where, [...bar]] of bars) {
    const title = bar.pop();
    assert.deepEqual(bar, want, where);
    assert.ok(title === "234" || title === "under another", `${where}: the title starts at ${title}`);
  }
});
