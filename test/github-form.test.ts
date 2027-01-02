// The routine form for following pull requests, in a real browser.
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { startApp } from "./app.ts";
import { exe } from "./browser-site.ts";
import { tempDir, until } from "./helpers.ts";
import { openPage } from "./page.ts";

test("the form saves and shows who counts and what it follows, also on a narrow page", { skip: exe ? false : "needs Chrome or Edge", timeout: 180_000 }, async (t) => {
  const app = await startApp(path.join(tempDir(), "data"));
  t.after(() => void app.child.kill());
  const page = await openPage(t, `${app.url}/?token=${app.cookie.split("=")[1]}&page=/routines/new/review-pull-requests`);
  const has = (what: string, expression: string) => until(what, () => page.look(expression).catch(() => null), 30_000);
  const find = (words: string, all = "label") => `[...document.querySelectorAll(${JSON.stringify(all)})].find((l) => (l.querySelector("span") ?? l).textContent.trim() === ${JSON.stringify(words)})`;
  const input = (words: string) => `${find(words)}.querySelector("input")`;
  const enter = (words: string, value: string) => page.look(`(() => { const i = ${input(words)}; i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  const save = () => page.look(`${find("Create routine", "button")}.click()`);
  await has("the form", `!!${find("GitHub accounts")}`);
  assert.deepEqual(await page.look(`[${input("Repository")}.value, ${input("GitHub accounts")}.value, ${input("GitHub repository")}.value]`), ["", "", ""]);
  await save();
  await has("what's missing", `document.body.textContent.includes("Enter the GitHub repository it may manage")`);
  await enter("Repository", "me/app");
  await enter("GitHub repository", "me/app");
  await enter("GitHub accounts", "not/a name");
  await save();
  await has("the problem", `document.body.textContent.includes("can only have names of GitHub accounts")`);
  await enter("GitHub accounts", "@Friend, hubot");
  for (const width of [1_280, 390]) {
    await page.size(width, 900);
    await page.look(`${find("GitHub accounts")}.scrollIntoView({ block: "center" })`);
    assert.ok((await page.look("document.documentElement.scrollWidth - innerWidth")) <= 0, `nothing sticks out at ${width}`);
  }
  await save();
  await has("its page", `document.body.textContent.includes("news on an open pull request in me/app, by people who work on it or by Friend, hubot")`);
  const saved = await app.api("GET", "/routines/review-pull-requests");
  assert.deepEqual(saved.github, { repo: "me/app", events: ["pulls", "updates"], from: "named", people: ["Friend", "hubot"], skipOwn: true });
  assert.deepEqual([saved.githubManageRepo, saved.folder, saved.permissions.otherCommands, saved.permissions.ownFolder.change, saved.permissions.otherSites], ["me/app", "sandbox", "refuse", "refuse", "refuse"]);
  await page.look(`location.hash = "#/routines/review-pull-requests/edit"`);
  await has("what was saved", `${find("GitHub accounts")} && ${input("GitHub accounts")}.value === "Friend, hubot"`);
  assert.equal(await page.look(`${input("New commits, comments and reviews on open pull requests")}.checked && ${input("Leave out pull requests from my own account")}.checked`), true);
});
