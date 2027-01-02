// Choosing what this Nightshift is for, under Settings, in a real browser.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { APP_ROOT, makePaths } from "../src/config.ts";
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
  const page = await openPage(t, `${app.url}/?token=${app.cookie.split("=")[1]}&page=/settings/updates`);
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
  const saved = async () => {
    const { standing } = await app.api("GET", "/update");
    return [standing.role, standing.repo, standing.fork];
  };
  assert.deepEqual(await saved(), ["main", "me/app", null]);

  const fork = `${label("Your fork")}?.querySelector("input")`;
  assert.equal(await page.look(`!!(${fork})`), false, "only a contributor has one");
  await change(role, "change", "contributor");
  await has("the fork", `!!(${fork})`);
  await change(`(${fork})`, "input", "");
  await has("the button to wait for it", `${save}?.disabled`);
  await change(`(${fork})`, "input", "friend/app");
  await has("the button", `${save} && !${save}.disabled`);
  for (const width of [1_280, 390]) {
    await page.size(width, 900);
    await page.look(`(${fork}).scrollIntoView({ block: "center" })`);
    assert.ok((await page.look("document.documentElement.scrollWidth - innerWidth")) <= 0, `nothing sticks out at ${width}`);
  }
  await page.look(`${save}.click()`);
  await until("it to be saved", async () => (await saved())[0] === "contributor");
  assert.deepEqual(await saved(), ["contributor", "me/app", "friend/app"]);
  await has("the saved fork", `!${save} && (${fork})?.value === "friend/app"`);

  // Another role hides it, and coming back shows it again.
  await change(role, "change", "main");
  await has("it to be gone", `!(${fork})`);
  await page.look(`${save}.click()`);
  await until("it to be saved", async () => (await saved())[0] === "main");
  await change(role, "change", "contributor");
  await has("the fork again", `(${fork})?.value === "friend/app"`);
});

test("the pull requests in line are shown with the reason, and can be taken out", { skip: exe ? false : "needs Chrome or Edge", timeout: 180_000 }, async (t) => {
  const data = path.join(tempDir(), "data");
  fs.mkdirSync(data, { recursive: true });
  const db = new Db(makePaths(data).db);
  db.setSetting("paused", "yes"); // so the run that's in the way stays there
  db.addRun({ routineId: "gone", routineName: "Nightly work", trigger: "update", model: "m" });
  const pull = (number: number, title: string) => ({ pull: { repo: "me/app", number, sha: String(number).repeat(40), title, author: "Friend", authorId: 2, base: "main" }, by: { runId: "x", routineId: "gone" }, at: Date.now(), cutOff: 0 });
  db.setSetting("pullLine", JSON.stringify([pull(7, "Add a button"), pull(8, `A-long-title-${"without-a-space-".repeat(12)}`)]));
  db.close();
  const app = await startApp(data);
  t.after(() => void app.child.kill());
  const page = await openPage(t, `${app.url}/?token=${app.cookie.split("=")[1]}&page=/settings/updates`);
  const text = "document.body.innerText";
  await until("the line", () => page.look(`${text}.includes("Pull requests in line")`).catch(() => null), 30_000);
  const all = await page.look(text) as string;
  assert.match(all, /#7 Add a button\s+By Friend, commit 7777777\. Waits: Nightly work fixes a failed update first\./);
  assert.match(all, /commit 8888888\. Waits for #7, which goes first\./);
  const button = (n: number) => `document.querySelector('[aria-label="Take out pull request #${n}"]')`;
  for (const width of [1_280, 390]) {
    await page.size(width, 900);
    await page.look(`${button(7)}.scrollIntoView({ block: "center" })`);
    assert.ok((await page.look("document.documentElement.scrollWidth - innerWidth")) <= 0, `nothing sticks out at ${width}`);  }
  await page.look(`(window.confirm = () => true, ${button(7)}.click())`);
  await until("it to be gone", () => page.look(`!${button(7)} && !!${button(8)}`), 30_000);
  assert.deepEqual((await app.api("GET", "/update")).pulls.map((p: { number: number }) => p.number), [8]);
});

test("own changes, a release that waits for them and an older source folder are shown, and each needs a yes", { skip: exe ? false : "needs Chrome or Edge", timeout: 180_000 }, async (t) => {
  const data = path.join(tempDir(), "data");
  fs.mkdirSync(data, { recursive: true });
  const db = new Db(makePaths(data).db);
  const app_ = path.basename(APP_ROOT);
  const why = `It conflicts with your own changes in: src/${"a-long-name-".repeat(12)}.ts.`;
  for (const [key, value] of Object.entries({
    releaseUpdates: "yes", releaseRepo: "me/app", ownChanges: JSON.stringify({ app: app_, files: ["src/mine.ts"] }),
    releaseHeld: JSON.stringify({ key: "me/app@99.0.0:sha256:x", version: "99.0.0", app: app_, why, final: true }),
    releaseCheck: JSON.stringify({ at: Date.now(), ok: true, text: `Version 99.0.0 wasn't installed. ${why}` }),
  })) db.setSetting(key, value);
  db.close();
  const app = await startApp(data);
  t.after(() => void app.child.kill());
  const page = await openPage(t, `${app.url}/?token=${app.cookie.split("=")[1]}&page=/settings/updates`);
  const button = (words: string) => `[...document.querySelectorAll("button")].find((b) => b.textContent === ${JSON.stringify(words)})`;
  const replace = button("Replace my changes with the release");
  await until("the release", () => page.look(`!!${replace} && document.body.textContent.includes("changes of your own in 1 file, merged")`).catch(() => null), 30_000);
  const fits = async (at: string) => {
    for (const width of [390, 1_280]) {
      await page.size(width, 900);
      await page.look(`${at}.scrollIntoView({ block: "center" })`);
      assert.ok((await page.look("document.documentElement.scrollWidth - innerWidth")) <= 0, `nothing sticks out at ${width}`);
    }
  };
  await fits(replace);

  // This copy runs from its source, so what an installed one would get is put in here. What's pressed isn't sent on.
  await page.look(`(() => {
    const real = window.fetch;
    window.sent = []; window.asked = [];
    window.confirm = (words) => (window.asked.push(words), window.yes);
    window.fetch = async (url, options) => {
      if (options?.method === "POST") return window.sent.push([url, options.body ?? null]), Response.json({ ok: true });
      const answer = await real(url, options);
      if (url !== "/api/update") return answer;
      return Response.json({ ...(await answer.json()), problem: null, version: "1.0.0", files: ["src/a.ts"], older: true, own: [] });
    };
    window.dispatchEvent(new Event("nightshift-change"));
  })()`);
  const older = button("Install older version");
  await until("the older one", () => page.look(`!!${older} && document.body.textContent.includes("no changes of your own left")`), 30_000);
  await fits(older);
  for (const yes of [false, true]) await page.look(`(window.yes = ${yes}, ${older}.click(), ${replace}.click())`);
  await until("both to be sent", () => page.look("window.sent.length >= 2"), 30_000);
  assert.deepEqual(await page.look("window.sent"), [["/api/update?older=yes", null], ["/api/update/releases/replace", '{"version":"99.0.0"}']]);
  const asked = await page.look("window.asked") as string[];
  assert.equal(asked.length, 4);
  assert.match(asked[0], /^Go back to version 1\.0\.0\?.*undoes an update/);
  assert.match(asked[1], /^Replace your own changes with version 99\.0\.0\?/);
});

test("a contributor from before there were forks is asked for it", { skip: exe ? false : "needs Chrome or Edge", timeout: 180_000 }, async (t) => {
  const data = path.join(tempDir(), "data");
  fs.mkdirSync(data, { recursive: true });
  const db = new Db(makePaths(data).db);
  db.setSetting("role", "contributor");
  db.setSetting("mainRepo", "me/app");
  db.close();
  const app = await startApp(data);
  t.after(() => void app.child.kill());
  const page = await openPage(t, `${app.url}/?token=${app.cookie.split("=")[1]}&page=/settings/updates`);
  await until("the question", () => page.look(`document.body.textContent.includes("Your fork isn't saved yet")`).catch(() => null), 30_000);
  assert.deepEqual((await app.api("GET", "/update")).standing.role, "contributor");
});
