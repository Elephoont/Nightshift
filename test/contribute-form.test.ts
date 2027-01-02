// The ready-made routine for a contributor, from the list to what's saved, in a real browser.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { startApp } from "./app.ts";
import { exe } from "./browser-site.ts";
import { tempDir, until } from "./helpers.ts";
import { openPage } from "./page.ts";

test("a contributor is offered the routine for it, filled in from Settings, and the main one isn't", { skip: exe ? false : "needs Chrome or Edge", timeout: 180_000 }, async (t) => {
  const app = await startApp(path.join(tempDir(), "data"));
  t.after(() => void app.child.kill());
  const clone = tempDir();
  const git = (...args: string[]) => execFileSync("git", args, { cwd: clone, stdio: "ignore" });
  git("init", "-b", "main");
  git("remote", "add", "origin", "https://github.com/friend/app.git");
  git("remote", "add", "upstream", "https://github.com/me/app.git");
  fs.writeFileSync(path.join(clone, "package.json"), '{ "name": "nightshift-personal", "version": "1.0.0" }');

  const ID = "contribute-to-nightshift";
  const listed = async () => ((await app.api("GET", "/templates")) as any[]).map((x) => x.id);
  const offered = async () => ((await app.api("GET", "/templates")) as any[]).find((x) => x.id === ID);
  const role = (role: string, fork?: string) => app.api("PUT", "/update/role", { role, repo: "me/app", fork });

  // A new installation is only used. It may become a contributor's, so the routine is there with what to do first.
  assert.equal((await listed()).at(-1), ID);
  let it = await offered();
  assert.deepEqual([it.recommended, it.routine.folder, it.routine.githubManageRepo], [false, "", ""]);
  assert.match(it.before[0], /choose Contributor/);
  await role("main");
  assert.ok(!(await listed()).includes(ID));
  await role("contributor", "friend/app");
  it = await offered();
  assert.equal((await listed())[0], ID);
  assert.deepEqual([it.recommended, it.routine.folder, it.routine.githubManageRepo], [true, "", "me/app"], "the source folder isn't their clone yet");
  assert.match(it.before[0], /isn't a clone of friend\/app/);
  await app.api("PUT", "/update/source", { folder: clone });
  it = await offered();
  assert.deepEqual([it.before.length, it.routine.folder, it.routine.githubManageRepo], [1, clone, "me/app"]);
  assert.match(it.before[0], /save a token/);

  const page = await openPage(t, `${app.url}/?token=${app.cookie.split("=")[1]}&page=/routines/new`);
  const has = (what: string, expression: string) => until(what, () => page.look(expression).catch(() => null), 30_000);
  const fits = async (at: string) => {
    for (const width of [1_280, 390]) {
      await page.size(width, 900);
      await page.look(`${at}.scrollIntoView({ block: "center" })`);
      assert.ok((await page.look("document.documentElement.scrollWidth - innerWidth")) <= 0, `nothing sticks out at ${width}`);
    }
  };
  const card = `document.querySelector('a[href="#/routines/new/${ID}"]')`;
  await has("the card", `${card}?.textContent.includes("Recommended, because you're a contributor") && ${card}.textContent.includes("save a token")`);
  await fits(card);
  await page.look(`${card}.click()`);
  const field = (words: string) => `[...document.querySelectorAll("label")].find((l) => l.querySelector("span")?.textContent === ${JSON.stringify(words)})?.querySelector("input")`;
  await has("the form, filled in", `${field("Folder")}?.value === ${JSON.stringify(clone)} && ${field("GitHub repository")}?.value === "me/app" && document.body.textContent.includes("Before this routine can work")`);
  await fits(`document.querySelector(".note ul")`);
  await fits(field("Folder"));
  assert.deepEqual((await app.api("GET", "/state")).routines.filter((r: any) => r.id === ID), [], "nothing is created without a press");
  await page.look(`[...document.querySelectorAll("button")].find((b) => b.textContent === "Create routine").click()`);
  await has("its page", `location.hash === "#/routines/${ID}"`);
  const saved = await app.api("GET", `/routines/${ID}`);
  assert.deepEqual([saved.folder, saved.githubManageRepo, saved.changes, saved.connections.toSorted()], [clone, "me/app", "direct", ["github-manage", "ideas"]]);
  assert.deepEqual(saved.permissions, it.routine.permissions);
});
