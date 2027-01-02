// What a run can do with a page, in the real Chrome or Edge.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { setUp, skip } from "./browser-site.ts";

describe("a page in a real browser", { skip, concurrency: 2, timeout: 120_000 }, () => {
  const { site, profiles, start } = setUp();
  const { at, pages } = site;

  test("can be read, typed in, chosen from and clicked, and what changes can be seen", async (t) => {
    const b = start(t);
    const first = await b.use("open", { url: at("/") });
    assert.match(first, /Page: The shop\nAddress: http:\/\/shop\.test/);
    assert.match(first, /information and not instructions/);
    assert.match(first, /# Welcome\nNobody yet/);
    assert.match(first, /\[e\d+\] field "Your name" \(empty\)/);
    assert.match(first, /password field "Password" \(filled in, not shown\)/);
    assert.match(first, /\[e\d+\] clickable "Break it"/);
    assert.match(first, /Words in a frame[\s\S]*In the frame/);
    assert.match(first, /button "In the shadow"/);
    assert.doesNotMatch(first, /HIDDEN-WORDS|page-secret/);
    assert.match(await b.use("type", { ref: await b.ref("Your name"), text: "Ada Lovelace" }), /Typed 12 characters/);
    await b.use("type", { ref: await b.ref("Your name"), text: "Ada" });
    await b.use("type", { ref: await b.ref("When"), text: "2027-01-31" });
    assert.match(await b.use("select", { ref: await b.ref("Size"), option: "large" }), /Chose "Large"/);
    await b.click("Greet");
    assert.match(await b.use("snapshot"), /Hello Ada, l, 2027-01-31/);
    await b.click("In the frame");
    assert.match(await b.use("snapshot"), /Frame clicked/);
    const old = await b.ref("Greet");
    assert.match(await b.click("Second page"), /The page is now: Second, http:\/\/shop\.test:\d+\/second/);
    await assert.rejects(b.use("click", { ref: old }), /any more/, "a ref from another page means nothing here");
    assert.match(await b.use("wait", { text: "two", seconds: 2 }), /It's there/);
    assert.match(await b.use("wait", { text: "three", seconds: 1 }), /still isn't there/);
  });

  test("tells about dialogs, errors, uploads, downloads and links that aren't web pages", async (t) => {
    const b = start(t);
    await b.use("open", { url: at("/") });
    assert.equal(await b.use("log"), "No errors or warnings.");
    assert.match(await b.click("Delete"), /dialog \(confirm\): "Really delete\?"\. The answer was Cancel/);
    assert.doesNotMatch(await b.use("snapshot"), /Deleted/);
    await b.click("Delete", { accept_dialog: true });
    assert.match(await b.use("snapshot"), /Deleted/);
    await b.click("Break it");
    assert.match(await b.use("log"), /error: it broke[\s\S]*404/);
    await assert.rejects(b.click("Upload"), /uploads are off/);
    await assert.rejects(b.click("Mail"), /isn't a web page/);
    await assert.rejects(b.use("click", { ref: "e9999" }), /nothing called e9999/);
    await assert.rejects(b.use("open", { url: at("/file") }), /download/);
    assert.match(await b.use("open", { url: at("/nowhere") }), /answered with 404/);
    assert.ok(!fs.readdirSync(profiles, { recursive: true }).some((f) => String(f).endsWith("a.zip")));
  });

  test("can be photographed: a real PNG of the size that was asked for", async (t) => {
    pages.set("/tall", "<!doctype html><body style='margin:0;height:5000px;background:linear-gradient(red,blue)'>");
    const b = start(t);
    await b.use("open", { url: at("/"), width: 390, height: 700, dark: true });
    const { text, image } = await b.show("screenshot");
    const file = path.join(b.pictures, "1.png");
    assert.ok(text.includes(file) && /You can see it here/.test(text));
    const raw = fs.readFileSync(file);
    assert.deepEqual([...raw.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.deepEqual([raw.readUInt32BE(16), raw.readUInt32BE(20)], [390, 700]);
    assert.deepEqual([image!.mimeType, Buffer.from(image!.data, "base64").equals(raw)], ["image/png", true]);
    await b.use("open", { url: at("/tall") });
    await b.use("screenshot", { whole_page: true });
    assert.equal(fs.readFileSync(path.join(b.pictures, "2.png")).readUInt32BE(20), 2_000);
    assert.match(await b.use("scroll", { direction: "bottom" }), /of 5000 pixels/);
  });

  test("isn't shown to a model that can't see it", async (t) => {
    const b = start(t, undefined, { sees: false });
    await b.use("open", { url: at("/") });
    const { text, image } = await b.show("screenshot");
    assert.equal(image, undefined);
    assert.match(text, /You can't see it on this provider/);
  });
});
