// That nothing in a page gets around a routine's website rules, in the real Chrome or Edge.
import assert from "node:assert/strict";
import dgram from "node:dgram";
import dns from "node:dns/promises";
import { describe, test } from "node:test";
import { rule, setUp, skip } from "./browser-site.ts";
import { allowing } from "./helpers.ts";

describe("the website rules in a real browser", { skip, concurrency: 2, timeout: 120_000 }, () => {
  const { site, start } = setUp();
  const { at, pages, visits } = site;

  test("go for frames, scripts, pictures, requests, sockets and workers", async (t) => {
    const other = (where: string) => at(where, "evil.test");
    pages.set("/mixed", `<p id=out>waiting</p><iframe src="${other("/frame")}"></iframe><script src="${other("/script.js")}"></script><img src="${other("/pic.png")}">
      <script>const say=(w)=>out.textContent+=' '+w;
      fetch('${other("/fetch")}').then(()=>say('fetch-got-out'),()=>say('fetch-stopped'));
      const s=new WebSocket('ws://evil.test:${site.port}/');s.onopen=()=>say('socket-got-out');s.onerror=()=>say('socket-stopped');
      const mine=new WebSocket('ws://shop.test:${site.port}/');mine.onopen=()=>say('own-socket-works');
      const w=new Worker(URL.createObjectURL(new Blob(["fetch('${other("/worker")}').then((r)=>postMessage(r.ok?'worker-got-out':'worker-stopped'),()=>postMessage('worker-stopped'))"])));w.onmessage=(e)=>say(e.data);</script>`);
    const b = start(t);
    await b.use("open", { url: at("/mixed") });
    await b.use("wait", { text: "worker-", seconds: 10 });
    const look = await b.use("snapshot");
    for (const word of ["socket-stopped", "worker-stopped", "own-socket-works"]) assert.ok(look.includes(word), `${word} isn't in ${look}`);
    assert.doesNotMatch(look, /(socket|worker)-got-out/);
    assert.match(b.notes.join("\n"), /kept from http:\/\/evil\.test/);
    assert.deepEqual([visits("evil.test"), site.sockets.filter((h) => h.startsWith("evil"))], [[], []], "nothing got there");
  });

  test("what was left out of a page is listed, and can't ask you", async (t) => {
    pages.set("/styled", `<h1>Plain</h1><script src="${at("/x.js", "cdn.test")}"></script>`);
    const b = start(t, { sites: [...allowing("shop.test"), rule("cdn.test", "ask")] });
    assert.match(await b.use("open", { url: at("/styled") }), /What happened:\n- Left out, from cdn\.test:\d+: cdn\.test needs the user's approval[\s\S]*# Plain/);
    assert.deepEqual([b.asked, visits("cdn.test")], [[], []]);
  });

  test("a page that isn't allowed stays closed, by address and by redirect", async (t) => {
    const b = start(t, { sites: allowing("shop.test", "localhost") });
    const closed = `http://localhost:${site.port + 1}/`;
    for (const [url, why] of [
      [at("/", "evil.test"), /isn't on your list/], [at(`/to?at=${encodeURIComponent(at("/", "evil.test"))}`), /evil\.test/],
      ["file:///C:/Windows/win.ini", /only opens http/], ["chrome://version", /only opens http/],
      [`http://127.0.0.1:${site.port}/`, /rule that says exactly 127\.0\.0\.1/], ["http://192.168.0.1/", /isn't a public website/],
      [closed, /Nightshift's own/], [at(`/to?at=${encodeURIComponent(closed)}`), /Nightshift's own/],
    ] as const) await assert.rejects(b.use("open", { url }), why, url);
    assert.match(await b.use("open", { url: `http://localhost:${site.port}/` }), /Welcome/, "this PC works with a rule that names it");
  });

  test("a click doesn't get further, and neither does a new window", async (t) => {
    const evil = at("/", "clicked.test");
    pages.set("/ways", `<button onclick="location='${evil}'">Go there</button><a href="${evil}" target=_blank>In a window</a><a href="/second" target=_blank>Own window</a><button onclick="location='http://localhost:${site.port + 1}/'">To Nightshift</button><button onclick="location='file:///C:/Windows/win.ini'">To a file</button>`);
    const b = start(t, { sites: allowing("shop.test", "localhost") });
    await b.use("open", { url: at("/ways") });
    assert.match(await b.click("Go there"), /It wanted to go to http:\/\/clicked\.test[\s\S]*refused/);
    await b.use("open", { url: at("/ways") });
    assert.match(await b.click("To Nightshift"), /Nightshift's own/);
    await b.use("open", { url: at("/ways") });
    await b.click("To a file");
    assert.match(await b.use("snapshot"), /shop\.test/);
    await b.click("In a window");
    assert.deepEqual(visits("clicked.test"), []);
    await b.use("close");
    await b.use("open", { url: at("/ways") });
    assert.match(await b.click("Own window"), /now: Second[\s\S]*window of its own/);
    assert.match(await b.use("close"), /now: .*\/ways/);
  });

  test("a name that leads to a private address is refused", async (t) => {
    const look = t.mock.method(dns, "lookup", (async (host: string) => [{ address: host.startsWith("inside") ? "192.168.1.1" : "127.0.0.1", family: 4 }]) as any);
    const b = start(t, { otherSites: "allow" }, { resolve: undefined });
    for (const host of ["inside.example.com", "loop.example.com"]) await assert.rejects(b.use("open", { url: at("/", host) }), /isn't a public website/, host);
    assert.ok(look.mock.callCount() >= 2);
    assert.deepEqual(visits("loop.example.com"), []);
  });

  test("a page that needs your yes asks: yes counts for the run, and after a no the page can't ask again", async (t) => {
    pages.set("/links", `<a href="${at("/second", "maybe.test")}">Maybe</a><a href="${at("/second", "never.test")}">Never</a>`);
    const asked: string[] = [];
    const b = start(t, { sites: [...allowing("shop.test"), rule("maybe.test", "ask"), rule("never.test", "ask")] }, { ask: async (url) => (asked.push(new URL(url).hostname), await new Promise((r) => setTimeout(r, 500)), url.includes("maybe")) });
    await assert.rejects(b.use("open", { url: at("/", "maybe.test") }), /Not allowed/, "who calls it has to have asked");
    for (let n = 0; n < 2; n++) {
      await b.use("open", { url: at("/links") });
      assert.match(await b.click("Maybe"), /now: Second, http:\/\/maybe\.test/);
    }
    for (let n = 0; n < 2; n++) {
      await b.use("open", { url: at("/links") });
      assert.match(await b.click("Never"), /didn't approve/);
    }
    assert.deepEqual([asked, visits("never.test")], [["maybe.test", "never.test"], []]);
    b.browser.grant(at("/", "www.never.test"));
    assert.match(await b.use("open", { url: at("/second", "never.test") }), /Two/);
  });

  test("WebRTC and WebTransport can't go around the proxy", async (t) => {
    const udp = dgram.createSocket("udp4");
    const packets: string[] = [];
    udp.on("message", (_, from) => packets.push(`${from.address}:${from.port}`));
    await new Promise<void>((r) => udp.bind(0, "127.0.0.1", r));
    t.after(() => udp.close());
    const to = udp.address().port;
    // A frame without an address has its own copies of what the guard takes away from the page.
    pages.set("/udp", `<p id=out>none</p><iframe id=f></iframe><script>
      for (const w of [window, f.contentWindow]) {
        try { const c = new w.RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:${to}'}]}); c.createDataChannel('x'); c.createOffer().then((o)=>c.setLocalDescription(o)); out.textContent+=' rtc'; } catch {}
        try { new w.WebTransport('https://127.0.0.1:${to}/'); out.textContent+=' transport'; } catch {}
      }</script>`);
    const b = start(t);
    await b.use("open", { url: at("/udp") });
    await b.use("wait", { seconds: 3 });
    assert.deepEqual(packets, [], await b.use("snapshot"));
  });
});
