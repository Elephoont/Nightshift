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
  const long = "A sentence that is long enough to fill a part of the page.\n\n".repeat(80);
  db.prepare("INSERT INTO inbox (kind, title, body, at, runId, routineId, routineName) VALUES ('report', 'A long report', ?, 1000, 'run-5', 'odd', 'Odd')").run(long);
  db.prepare("INSERT INTO inbox (kind, title, body, at, runId, routineId, routineName) VALUES ('report', 'A report', '## Start\n\nSome **words**.', ?, 'run-5', 'odd', 'Odd')").run(Date.now());
  for (const [n, words] of [[1, long], [2, "Short."]] as const) db.prepare("INSERT INTO runs (id, routineId, routineName, trigger, status, model, createdAt, startedAt, endedAt, provider, thread, reply, summary) VALUES (?, 'ask-claude', 'Ask Claude', 'chat', 'succeeded', '', ?, ?, ?, 'claude', ?, 'Hello', ?)").run(`chat-${n}`, 1_000 + n, 1_000 + n, 2_000 + n, `app-${n}`, words);
  const longId = Number(db.prepare("SELECT id FROM inbox WHERE title = 'A long report'").get()!.id);
  for (let i = 0; i < 12; i++) db.prepare("INSERT INTO events (runId, at, kind, text, detail) VALUES ('run-5', ?, 'tool', 'Read', '{}')").run(1_000 + i);
  const subagentMd = "Checked `currentPermissions()` and `ownOutput` in `C:\\Users\\example\\very\\long\\nested\\directory\\path\\with\\many\\segments\\browser-rules.test.ts` and [a long documentation reference](https://example.com/some/very/long/path/that/keeps/going/for/wrapping/tests).\n\n| Function | Notes |\n| --- | --- |\n| `currentPermissions()` | Checked against `ownOutput` in `C:\\Users\\example\\very\\long\\nested\\directory\\path\\file.ts` |";
  db.prepare("INSERT INTO events (runId, at, kind, text, detail, agent) VALUES ('run-5', 2000, 'text', ?, NULL, 'Cover live browser rules')").run(subagentMd);
  db.close();

  const first = await app.api("GET", "/runs");
  assert.deepEqual([first.total, first.runs.length, first.runs[0].id], [122, 50, "run-119"]);
  const last = await app.api("GET", "/runs?offset=100");
  assert.deepEqual([last.runs.length, last.runs.at(-1).id], [22, "chat-1"]);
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
  // Without the Claude CLI, as on GitHub, a note about that is above the bar and moves everything down.
  await page.look(`void document.styleSheets[0].insertRule("main > .note { display: none !important; }", document.styleSheets[0].cssRules.length)`);
  assert.equal(await page.look(`(() => { const main = document.querySelector("main"), note = main.appendChild(Object.assign(document.createElement("div"), { className: "note" })), { display } = getComputedStyle(note); note.remove(); return display; })()`), "none");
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
  await page.look(`[...document.querySelectorAll(".line")].find((l) => l.querySelector(".title").textContent === "A report").click()`);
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

  // A long message scrolls in its own column, with the scrollbar at that column's edge, and nothing else moves.
  for (const width of [2_560, 1_280]) {
    await page.size(width, 900);
    const places: string[] = [];
    for (const [to, column, isLong] of [["chat/app-2", ".talk", false], ["chat/app-1", ".talk", true], [`inbox/${longId}`, width > 1_500 ? ".detail" : ".reading", true]] as const) {
      await page.look(`location.hash = "#/${to}"`);
      await has(to, `location.hash === "#/${to}" && !!document.querySelector(${JSON.stringify(column)})?.querySelector(".md")`);
      // It goes there right after it is shown, which takes a moment on a busy PC.
      if (to === "chat/app-1") await has("the end of the chat", `(({ scrollHeight, clientHeight, scrollTop }) => scrollHeight - clientHeight > 500 && scrollTop > scrollHeight - clientHeight - 5)(document.querySelector(".talk"))`);
      const at = await page.look(`(() => { const c = document.querySelector(${JSON.stringify(column)}), r = c.getBoundingClientRect(), next = document.querySelector(".facts, .split.mail .beside"); return { page: document.documentElement.scrollHeight - innerHeight, more: c.scrollHeight - c.clientHeight, down: c.scrollTop, bar: c.offsetWidth - c.clientWidth, edge: Math.round(innerWidth > 1500 ? next.getBoundingClientRect().left - r.right : innerWidth - r.right), text: c.querySelector(".md").getBoundingClientRect().left }; })()`);
      assert.deepEqual([at.page, at.more > 500, at.edge], [0, isLong, 0], `${to} at ${width}: ${JSON.stringify(at)}`);
      assert.ok(at.bar >= 12, "there's room for the scrollbar, also when there is none");
      if (column === ".talk") places.push(String(at.text));
      if (to === "chat/app-1") assert.ok(at.down > at.more - 5, "a chat opens at its end");
      else assert.equal(at.down, 0, "a message opens at its start");
    }
    assert.equal(places[0], places[1], "a long conversation is where a short one is");
    const widths = [];
    for (const to of ["routines", "runs"]) {
      await page.look(`location.hash = "#/${to}"`);
      await has(to, `document.querySelector("main h1")?.textContent.toLowerCase() === "${to}" && !document.querySelector("main").textContent.includes("Loading...")`);
      widths.push(await page.look(`[document.documentElement.scrollHeight > innerHeight, document.querySelector(".top").getBoundingClientRect().width]`));
    }
    assert.deepEqual([widths[0][0], widths[1][0]], [false, true]);
    assert.equal(widths[0][1], widths[1][1], "a page that scrolls is as wide as one that doesn't");
  }

  // Every answer in a routine's rules looks the same, whatever it is, and so does every box to tick on any page.
  const { id } = await app.api("POST", "/routines", { name: "Rules", instructions: "x", folder: "sandbox", permissions: { ownFolder: { read: "allow", change: "ask" }, files: [], elsewhere: { read: "refuse", change: "ask" }, commands: [{ match: "git log *", answer: "ask" }], otherCommands: "refuse", sites: [], otherSites: "ask" } });
  await page.size(1_280, 900);
  await page.look(`location.hash = "#/routines/${id}/edit"`);
  await has("the form", `document.querySelectorAll("select.answer").length >= 7`);
  const looks = (selector: string, ...what: string[]) => page.look(`[...new Set([...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => { const s = getComputedStyle(e); return ${JSON.stringify(what)}.map((w) => s.getPropertyValue(w)).join(" "); }))]`);
  assert.deepEqual((await looks("select.answer", "padding", "height")).length, 1);
  const boxes = ["appearance", "width", "height", "border-radius"];
  const box = await looks('input[type="checkbox"]', ...boxes);
  assert.deepEqual(box, ["none 16px 16px 4px"]);
  if (await page.look(`CSS.supports("appearance", "base-select")`)) {
    const list = 'select[aria-label="Its own folder: read"]';
    await page.click(list);
    await has("the open list", `document.querySelector('${list}').matches(":open")`);
    await page.click(`${list} option[value="ask"]`);
    await has("the choice", `document.querySelector('${list}').value === "ask" && document.querySelector('${list}').classList.contains("ask")`);
  }
  await page.look(`location.hash = "#/runs/run-5"`);
  await has("the log", `!!document.querySelector('main input[type="checkbox"]') && location.hash === "#/runs/run-5" && !document.querySelector("select.answer")`);
  assert.deepEqual(await looks('input[type="checkbox"]', ...boxes), box);

  // Subagent Markdown keeps inline code readable (not one character per line) and wraps long paths inside its column.
  for (const width of [2_560, 1_280, 390]) {
    await page.size(width, 900);
    const wrap = await page.look(`(() => {
      const box = document.querySelector(".by-subagent");
      const boxRect = box.getBoundingClientRect();
      const codes = [...box.querySelectorAll("code")].filter((c) => c.textContent === "currentPermissions()" || c.textContent === "ownOutput");
      const minCodeHeight = Math.min(...codes.map((c) => c.getBoundingClientRect().height));
      const maxCodeHeight = Math.max(...codes.map((c) => c.getBoundingClientRect().height));
      const badOverflow = box.scrollWidth - box.clientWidth;
      return { count: codes.length, minCodeHeight, maxCodeHeight, badOverflow, boxRight: Math.round(boxRect.right), inner: innerWidth };
    })()`);
    assert.ok(wrap.count >= 4, `subagent inline code present at ${width}`);
    assert.ok(wrap.maxCodeHeight <= 40, `inline code stays readable at ${width}: ${JSON.stringify(wrap)}`);
    assert.ok(wrap.badOverflow <= 1, `subagent output stays within column at ${width}: ${JSON.stringify(wrap)}`);
  }
  // Inline ProviderLabel sits on the surrounding line height and baseline without overflowing or double spacing.
  const labelStyle = await page.look(`(() => {
    const p = document.createElement("p");
    p.innerHTML = 'Your <span class="provider-label"><svg viewBox="0 0 24 24" width="14" height="14"><path d="M4 12h16"/></svg>Claude</span> plan';
    document.querySelector("main").appendChild(p);
    const label = p.querySelector(".provider-label");
    const svg = p.querySelector("svg");
    const lRect = label.getBoundingClientRect(), pRect = p.getBoundingClientRect(), sRect = svg.getBoundingClientRect();
    const res = { display: getComputedStyle(label).display, verticalAlign: getComputedStyle(label).verticalAlign, heightDiff: Math.abs(lRect.height - pRect.height), svgCenterDiff: Math.abs((sRect.top + sRect.height / 2) - (pRect.top + pRect.height / 2)) };
    p.remove();
    return res;
  })()`);
  assert.equal(labelStyle.display, "inline");
  assert.equal(labelStyle.verticalAlign, "baseline");
  assert.ok(labelStyle.svgCenterDiff <= 4, JSON.stringify(labelStyle));
});
