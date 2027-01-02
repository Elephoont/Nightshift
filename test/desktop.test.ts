// Starting without a window, the icon next to the clock, shortcuts and stopping again.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net, { type AddressInfo } from "node:net";
import path from "node:path";
import { describe, test } from "node:test";
import { APP_ROOT } from "../src/config.ts";
import { Runner } from "../src/runner.ts";
import { Db } from "../src/store/db.ts";
import { Tray, worthTelling } from "../src/tray.ts";
import { startApp } from "./app.ts";
import { tempDir, tempPaths, until } from "./helpers.ts";

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

function run(exe: string, args: string[], env: Record<string, string>, verbatim = false): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    // Windows calls it "Path", and a second spelling would leave both in place.
    const rest = Object.fromEntries(Object.entries(process.env).filter(([name]) => !Object.keys(env).some((n) => n.toLowerCase() === name.toLowerCase())));
    const child = spawn(exe, args, { env: { ...rest, ...env }, windowsHide: true, windowsVerbatimArguments: verbatim, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => (output += d));
    child.once("exit", (code) => resolve({ code, output }));
  });
}

describe("on the desktop", { skip: process.platform !== "win32", concurrency: true, timeout: 60_000 }, () => {
  test("nightshift.cmd starts it in the background, once, and can stop it", async () => {
    const data = path.join(tempDir(), "data");
    const port = await freePort();
    const env = { NIGHTSHIFT_DATA: data, NIGHTSHIFT_PORT: String(port), NIGHTSHIFT_TRAY: "off", HTTP_PROXY: "http://127.0.0.1:9", NO_PROXY: "" };
    const cmd = (...args: string[]) => run("cmd.exe", ["/d", "/c", path.join(APP_ROOT, "nightshift.cmd"), ...args], env);
    const up = () => fetch(`http://127.0.0.1:${port}/`).then((r) => r.status === 401, () => false);

    assert.match((await cmd("--quit")).output, /isn't running/);
    assert.deepEqual(await cmd("--background"), { code: 0, output: "" });
    assert.ok(await up());
    const log = fs.readFileSync(path.join(data, "nightshift.log"), "utf8");
    assert.ok(log.includes(`running at port ${port}`) && !log.includes(fs.readFileSync(path.join(data, "ui-token"), "utf8").trim()));
    assert.deepEqual(await cmd("--background"), { code: 0, output: "" });
    assert.equal(fs.readFileSync(path.join(data, "nightshift.log"), "utf8"), log, "the second one didn't start another");
    // Another data folder can't sign in to this one, so it can't stop it either.
    assert.equal((await run(process.execPath, [path.join(APP_ROOT, "src", "launch.ts"), "--quit"], { ...env, NIGHTSHIFT_DATA: tempDir() })).code, 1);
    assert.match((await cmd("--quit")).output, /has stopped/);
    assert.equal(await up(), false);
  });

  test("says why it didn't start", async () => {
    const data = tempDir();
    fs.writeFileSync(path.join(data, "nightshift.db"), "this is not a database, but it's long enough to look at ".repeat(20));
    const { code, output } = await run(process.execPath, [path.join(APP_ROOT, "src", "launch.ts"), "--background"], { NIGHTSHIFT_DATA: data, NIGHTSHIFT_PORT: String(await freePort()), NIGHTSHIFT_TRAY: "off" });
    assert.equal(code, 1);
    assert.match(output, /didn't start.*not a database.*The log is in/s);
  });

  test("asks for setup when packages are missing or old", async () => {
    const copy = tempDir();
    for (const file of ["package.json", "src/launch.ts", "src/config.ts"]) fs.cpSync(path.join(APP_ROOT, file), path.join(copy, file));
    const env = { NIGHTSHIFT_DATA: path.join(copy, "data"), NIGHTSHIFT_PORT: String(await freePort()) };
    assert.equal((await run(process.execPath, [path.join(copy, "src", "launch.ts")], env)).code, 3);
  });

  test("runs on the installed Node if that's new enough, and otherwise on its own", async () => {
    const windows = path.join(process.env.SystemRoot!, "System32");
    // The real nightshift.cmd, with stand-ins that say who started them. The folder names are awkward on purpose.
    const make = (launch: string) => {
      const root = path.join(tempDir(), "Night & shift (1)");
      for (const dir of ["src", "scripts", "new (x86)", "old"]) fs.mkdirSync(path.join(root, dir), { recursive: true });
      fs.copyFileSync(path.join(APP_ROOT, "nightshift.cmd"), path.join(root, "nightshift.cmd"));
      fs.writeFileSync(path.join(root, "src", "launch.ts"), launch);
      fs.writeFileSync(path.join(root, "scripts", "setup.ps1"), "param([string]$Node)\n\"setup with $Node\"\nNew-Item (Join-Path $PSScriptRoot 'done') | Out-Null\nif (-not (Test-Path -LiteralPath $Node)) { exit 1 }\n");
      fs.linkSync(process.execPath, path.join(root, "new (x86)", "node.exe"));
      fs.copyFileSync(path.join(windows, "where.exe"), path.join(root, "old", "node.exe")); // fails with our options, as an old Node does
      return root;
    };
    const start = (root: string, ...dirs: string[]) => {
      const env = { PATH: [...dirs.map((d) => path.join(root, d)), windows, path.join(windows, "WindowsPowerShell", "v1.0")].join(";") };
      return run("cmd.exe", ["/d", "/s", "/c", `""${path.join(root, "nightshift.cmd")}" --background"`], env, true);
    };
    const own = path.join("runtime", "node", "node.exe");
    const says = "const args: string[] = process.argv.slice(2); console.log(`by ${process.execPath} ${args}`);";

    const root = make(says);
    assert.deepEqual(await start(root, "new (x86)"), { code: 0, output: `by ${path.join(root, "new (x86)", "node.exe")} --background\n` });
    for (const dirs of [["old"], []]) {
      const { code, output } = await start(root, ...dirs);
      assert.equal(code, 1);
      assert.ok(output.includes(`setup with ${path.join(root, own)}`), output);
      assert.match(output, /Setting up didn't work/);
      fs.rmSync(path.join(root, "scripts", "done"));
    }
    fs.mkdirSync(path.join(root, "runtime", "node"), { recursive: true });
    fs.linkSync(process.execPath, path.join(root, own));
    assert.deepEqual(await start(root, "old"), { code: 0, output: `by ${path.join(root, own)} --background\n` });
    assert.deepEqual(await start(root, "new (x86)"), { code: 0, output: `by ${path.join(root, "new (x86)", "node.exe")} --background\n` });

    // Missing packages are installed with the same Node, so nothing downloads a second one.
    const fresh = make(`import fs from "node:fs"; if (!fs.existsSync("scripts/done")) process.exit(3); ${says}`);
    const { code, output } = await start(fresh, "new (x86)");
    const installed = path.join(fresh, "new (x86)", "node.exe");
    assert.equal(code, 0, output);
    assert.ok(output.includes(`setup with ${installed}`) && output.includes(`by ${installed}`), output);
  });

  test("settings: shortcuts, notifications and quitting", async () => {
    const root = tempDir();
    const menu = path.join(root, "Start ménu");
    fs.mkdirSync(path.join(menu, "Startup"), { recursive: true });
    const app = await startApp(path.join(root, "data"), undefined, { NIGHTSHIFT_TEST_SHORTCUTS: menu });
    const now = async () => (await app.api("GET", "/state")).shortcuts;
    assert.deepEqual(await now(), { startup: false, menu: false });
    await Promise.all([app.api("PUT", "/shortcuts/startup", { on: true }), app.api("PUT", "/shortcuts/menu", { on: true })]);
    assert.deepEqual(await now(), { startup: true, menu: true });
    const link = fs.readFileSync(path.join(menu, "Startup", "Nightshift.lnk")).toString("utf16le") + fs.readFileSync(path.join(menu, "Startup", "Nightshift.lnk")).subarray(1).toString("utf16le");
    assert.ok(link.includes("nightshift.cmd") && link.includes("--background"));
    await app.api("PUT", "/shortcuts/startup", { on: false });
    await app.api("PUT", "/shortcuts/startup", { on: false });
    assert.deepEqual(await now(), { startup: false, menu: true });
    await assert.rejects(app.api("PUT", "/shortcuts/desktop", { on: true }));

    await app.api("PUT", "/notify-me", { when: "all" });
    assert.equal((await app.api("GET", "/state")).notifyMe, "all");
    await assert.rejects(app.api("PUT", "/notify-me", { when: "sometimes" }));
    await app.api("POST", "/quit");
    await until("the app to stop", () => app.child.exitCode !== null);
    assert.equal(app.child.exitCode, 0);
  });

  test("the icon shows what's waiting, and its menu works", async () => {
    const paths = tempPaths();
    const db = new Db(paths.db);
    const runner = new Runner({ paths, db } as any);
    db.addInbox(null, "problem", "From before", "x");
    // A stand-in that writes down what it's told and "clicks" what the file next to it says.
    const told = path.join(paths.data, "told.txt");
    const clicks = path.join(paths.data, "clicks.txt");
    fs.writeFileSync(clicks, "");
    const script = `const fs = require("fs"); process.stdin.on("data", (d) => fs.appendFileSync(${JSON.stringify(told)}, d)).on("end", () => (fs.appendFileSync(${JSON.stringify(told)}, "end"), process.exit()));
      let n = 0; setInterval(() => { const t = fs.readFileSync(${JSON.stringify(clicks)}, "utf8"); if (t.length > n) process.stdout.write(t.slice(n)); n = t.length; }, 30);`;
    const done: string[] = [];
    const tray = new Tray({ db, runner, open: (page) => done.push(page), quit: () => done.push("quit"), command: [process.execPath, "-e", script] });
    const lines = () => (fs.existsSync(told) ? fs.readFileSync(told, "utf8").split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l)) : []);
    tray.start();
    assert.deepEqual(await until("the first line", () => lines()[0]), { waiting: 1, paused: false }, "nothing new, so no notification");
    db.addInbox(null, "approval", "A wants to post", "**Hello** team");
    runner.emit("change");
    runner.emit("change");
    assert.deepEqual(await until("the second", () => lines()[1]), { waiting: 2, paused: false, notify: { title: "A wants to post", text: "Hello team", page: "/inbox" } });
    db.addInbox(null, "report", "All fine", "x");
    runner.emit("change");
    assert.deepEqual(await until("the third", () => lines()[2]), { waiting: 3, paused: false }, "a report that needs nothing stays quiet");
    fs.appendFileSync(clicks, "open /inbox\npause\nquit\n");
    await until("the clicks", () => done.length === 2 && runner.paused);
    assert.deepEqual(done, ["/inbox", "quit"]);
    assert.equal((await until("the fourth", () => lines()[3])).paused, true);

    // On the Chat page you see an answer right away, unless it took so long that you've probably left.
    const run = db.addRun({ routineId: "ask-claude", routineName: "Ask Claude", trigger: "chat", model: "x", thread: "app-1" });
    db.addInbox(run, "report", "Quick answer", "x");
    runner.emit("change");
    assert.deepEqual(await until("the fifth", () => lines()[4]), { waiting: 4, paused: true });
    db.addInbox(run, "approval", "Ask Claude wants to run a command", "Get-Date");
    runner.emit("change");
    assert.deepEqual(await until("the sixth", () => lines()[5]), { waiting: 5, paused: true, notify: { title: "Ask Claude wants to run a command", text: "Get-Date", page: "/chat/app-1" } });
    const clock = Date.now;
    Date.now = () => clock() + 120_000;
    db.addInbox(run, "report", "Slow answer", "x");
    Date.now = clock;
    runner.emit("change");
    assert.deepEqual(await until("the seventh", () => lines()[6]), { waiting: 6, paused: true, notify: { title: "Slow answer", text: "Ask Claude", page: "/chat/app-1" } });
    db.updateRun(run.id, { provider: "codex" });
    db.addInbox(db.run(run.id), "approval", "Ask Claude wants to open a page", "example.com");
    runner.emit("change");
    assert.deepEqual((await until("the eighth", () => lines()[7])).notify, { title: "Ask Claude wants to open a page", text: "Codex: example.com", page: "/chat/app-1" }, "who really did it");
    tray.close();
    await until("it to end", () => fs.readFileSync(told, "utf8").endsWith("end"));
    db.close();

    const report = { kind: "report" } as any;
    assert.deepEqual([worthTelling(report, true, "needed"), worthTelling(report, false, "needed"), worthTelling(report, false, "all"), worthTelling({ kind: "approval" } as any, false, "off")], [true, false, true, false]);
    assert.deepEqual([worthTelling({ kind: "idea" } as any, false, "needed"), worthTelling({ kind: "idea" } as any, false, "all")], [false, true]);
  });

  test("the real icon starts, takes updates and leaves when Nightshift does", async () => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(APP_ROOT, "src", "tray.ps1")], { windowsHide: true });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => (output += d));
    child.stdin.write(`${JSON.stringify({ waiting: 2, paused: true })}\n${JSON.stringify({ waiting: 0, paused: false })}\n`);
    await new Promise((r) => setTimeout(r, 2_500));
    assert.equal(child.exitCode, null, output);
    child.stdin.end();
    await until("it to leave", () => child.exitCode !== null);
    assert.deepEqual([child.exitCode, output], [0, ""]);
  });
});
