// Opening files from a report. Nothing here starts Explorer.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { opening } from "../src/open.ts";
import { ValidationError } from "../src/store/validate.ts";
import { startApp } from "./app.ts";
import { tempDir } from "./helpers.ts";

const windows = { skip: process.platform !== "win32" };

test("finds the paths in a report", async () => {
  const { pathIn } = await import(String(new URL("../ui/paths.js", import.meta.url)));
  assert.equal(pathIn("C:\\my work\\a.txt"), "C:\\my work\\a.txt");
  assert.equal(pathIn("c:/work/a.ts:12"), "c:/work/a.ts");
  assert.equal(pathIn("C:\\work\\a.ts:12-20"), "C:\\work\\a.ts");
  for (const no of ["src/a.ts", "npm test", "C:", "C:\\work\\*.txt", "\\\\server\\share\\a.txt", "C:\\a.txt:hidden", "https://example.com/a"]) assert.equal(pathIn(no), null, no);
});

test("opens what's harmless and only shows the rest", windows, () => {
  const root = fs.realpathSync(tempDir());
  const make = (name: string) => {
    const file = path.join(root, name);
    fs.writeFileSync(file, "x");
    return file;
  };
  assert.deepEqual(opening(root), { args: `"${root}"`, opened: true });
  for (const name of ["my notes, new.txt", "Photo.PNG"]) assert.deepEqual(opening(make(name)), { args: `"${path.join(root, name)}"`, opened: true });
  for (const name of ["a.exe", "a.cmd", "a.ps1", "a.lnk", "a.html", "a.txt.js", "a.docm", "plain"]) assert.deepEqual(opening(make(name)), { args: `/select,"${path.join(root, name)}"`, opened: false });
  // Whatever way it's written, Explorer gets the plain path.
  assert.equal(opening(`${root.replaceAll("\\", "/")}/x/../a.exe`).args, `/select,"${path.join(root, "a.exe")}"`);
});

test("refuses other computers, tricks and files that are gone", windows, () => {
  const root = tempDir();
  for (const bad of ["", "a.txt", "\\\\server\\share\\a.txt", "//server/share/a.txt", "\\\\?\\C:\\Windows", "shell:startup", "https://example.com", `${root}\\a.txt" /root,"C:\\`, `${root}\\a.txt:hidden`]) {
    assert.throws(() => opening(bad), (e: unknown) => e instanceof ValidationError && /Only files and folders on this PC/.test(e.problems[0]), bad);
  }
  assert.throws(() => opening(path.join(root, "gone.txt")), (e: unknown) => e instanceof ValidationError && /isn't there/.test(e.problems[0]));
});

test("follows links on this PC, and stops before one that leads to another computer", windows, (t) => {
  const root = fs.realpathSync.native(tempDir());
  fs.mkdirSync(path.join(root, "real", "sub"), { recursive: true });
  fs.writeFileSync(path.join(root, "real", "sub", "a.txt"), "x");
  fs.symlinkSync(path.join(root, "real"), path.join(root, "link"), "junction");
  assert.deepEqual(opening(path.join(root, "link", "sub", "a.txt")), { args: `"${path.join(root, "real", "sub", "a.txt")}"`, opened: true });
  fs.symlinkSync(path.join(root, "round"), path.join(root, "round"), "junction");
  assert.throws(() => opening(path.join(root, "round", "a.txt")), (e: unknown) => e instanceof ValidationError && /isn't there/.test(e.problems[0]));
  try {
    fs.symlinkSync("\\\\nightshift-test.invalid\\share", path.join(root, "away"), "dir");
  } catch {
    return t.skip("Windows only lets administrators and developers make this kind of link");
  }
  // Following it would say that it isn't there, because no such computer exists.
  assert.throws(() => opening(path.join(root, "away", "a.txt")), (e: unknown) => e instanceof ValidationError && /leads to another computer/.test(e.problems[0]));
});

test("the page can ask for it, and nobody else", windows, async () => {
  const root = tempDir();
  const app = await startApp(path.join(root, "data"));
  try {
    await assert.rejects(app.api("POST", "/open", { path: path.join(root, "gone.txt") }), /400: .*isn't there/);
    await assert.rejects(app.api("POST", "/open", {}), /400: Only files/);
    const stranger = await fetch(`${app.url}/api/open`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: root }) });
    assert.equal(stranger.status, 401);
    assert.match(await (await fetch(`${app.url}/paths.js`, { headers: { cookie: app.cookie } })).text(), /pathIn/);
  } finally {
    await app.api("POST", "/quit");
  }
});
