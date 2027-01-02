// Choosing what this Nightshift is for, under Settings, in a real browser.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { makePaths } from "../src/config.ts";
import { Db } from "../src/store/db.ts";
import { startApp } from "./app.ts";
import { exe } from "./browser-site.ts";
import { tempDir, until } from "./helpers.ts";
import { openPage } from "./page.ts";

test("an installation that hasn't chosen yet says so, and saves what you choose", { skip: exe ? false : "needs Chrome or Edge", timeout: 180_000 }, async (t) => {
  const data = path.join(tempDir(), "data");
  fs.mkdirSync(data, { recursive: true });
  const db = new Db(makePaths(data).db);
  db.setSetting("role", ""); // as on one from before there were roles
  db.close();
  const app = await startApp(data);
  t.after(() => void app.child.kill());
  const page = await openPage(t, `${app.url}/?token=${app.cookie.split("=")[1]}&page=/settings`);
  const has = (what: string, expression: string) => until(what, () => page.look(expression).catch(() => null), 30_000);
  const label = (words: string) => `[...document.querySelectorAll("label")].find((l) => l.textContent.startsWith(${JSON.stringify(words)}))`;
  const change = (at: string, event: string, value: string) => page.look(`(() => { const i = ${at}; i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event(${JSON.stringify(event)}, { bubbles: true })); })()`);
  const role = `${label("This Nightshift is")}.querySelector("select")`;
  const repo = `${label("Main repository")}.querySelector("input")`;
  const save = `[...${label("This Nightshift is")}.parentElement.querySelectorAll("button.main")].find((b) => b.textContent === "Save" && b.previousElementSibling === null && b.nextElementSibling?.textContent === "Cancel")`;
  await has("the choice", `!!${label("This Nightshift is")}`);
  assert.deepEqual(await page.look(`[${role}.value, document.body.textContent.includes("Not chosen yet, so everything works as before"), !!${label("Main repository")}]`), ["", true, false]);
  await change(role, "change", "main");
  await has("the repository", `!!${label("Main repository")}`);
  assert.equal(await page.look(`${save}.disabled`), !(await page.look(`${repo}.value`)), "not without a repository");
  await change(repo, "input", "me/app");
  await has("the button", `${save} && !${save}.disabled`);
  for (const width of [1_280, 390]) {
    await page.size(width, 900);
    await page.look(`${role}.scrollIntoView({ block: "center" })`);
    assert.ok((await page.look("document.documentElement.scrollWidth - innerWidth")) <= 0, `nothing sticks out at ${width}`);  }
  await page.look(`${save}.click()`);
  await has("it to be saved", `!document.body.textContent.includes("Not chosen yet, so everything")`);
  const { standing } = await app.api("GET", "/update");
  assert.deepEqual([standing.role, standing.repo], ["main", "me/app"]);
});
