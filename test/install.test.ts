// The real installer, in throwaway folders and with its own registry key. It copies Node and the packages from here.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import fs from "node:fs";
import net, { type AddressInfo } from "node:net";
import path from "node:path";
import { after, describe, test } from "node:test";
import { APP_ROOT, makePaths } from "../src/config.ts";
import { markBlocked } from "../src/settings.ts";
import { MAX_STARTS } from "../src/start.ts";
import { ASSET, buildRelease, trackedReleasePaths } from "../src/release-update.ts";
import { Db } from "../src/store/db.ts";
import { sourceManifestDigest, testedReleaseAsset, Updater } from "../src/updates.ts";
import { claude, skip } from "./app.ts";
import { permissions, tempDir, until } from "./helpers.ts";
import { startMockApi } from "./mock-api.ts";

const FILES = ["package.json", "package-lock.json", "nightshift.cmd", "README.md", "PLAN.md", "LICENSE", "src", "ui", "templates", "server-watch", "scripts"];
const isFile = (item: string) => item.includes(".") || item === "LICENSE";
const freePort = () =>
  new Promise<number>((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

async function setUp(extraEnv: Record<string, string> = {}) {
  const base = path.join(tempDir(), "Hay & den (1)");
  const [root, data, menu, source] = ["Programs\\Night shift", "Data é", "Menu", "source"].map((n) => path.join(base, n));
  fs.mkdirSync(path.join(menu, "Startup"), { recursive: true });
  // A source folder we can break. Node and the packages are links, so it's quick to make.
  fs.mkdirSync(source);
  for (const f of FILES) {
    // A version before 1.18.44 tests the next one in a copy without its license.
    if (f === "LICENSE" && !fs.existsSync(path.join(APP_ROOT, f))) fs.writeFileSync(path.join(source, f), "The license of the fixture\n");
    else fs.cpSync(path.join(APP_ROOT, f), path.join(source, f), { recursive: true });
  }
  for (const f of ["runtime", "node_modules"]) fs.symlinkSync(path.join(APP_ROOT, f), path.join(source, f), "junction");
  const port = await freePort();
  const key = `HKCU:\\Software\\NightshiftTest-${randomBytes(4).toString("hex")}`;
  const env = { ...process.env, NIGHTSHIFT_PORT: String(port), NIGHTSHIFT_TRAY: "off", NIGHTSHIFT_TEST_SHORTCUTS: menu, NIGHTSHIFT_TEST_KEY: key,NIGHTSHIFT_TEST_PAUSE: "100", NIGHTSHIFT_TEST_STARTED: "1", ...extraEnv };
  const ps = (file: string, ...args: string[]) =>
    new Promise<{ code: number | null; output: string }>((resolve) => {
      const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file, "-Key", key, "-Yes", ...args], { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => (output += d));
      // Not "close": the app it leaves running holds on to these pipes.
      child.once("exit", (code) => setTimeout(resolve, 200, { code, output }));
    });
  const install = () => ps(path.join(source, "scripts", "install.ps1"), "-Root", root, "-Data", data, "-SkipClaude", "-NoBrowser");
  const uninstall = (...args: string[]) => ps(path.join(root, "uninstall.ps1"), ...args);
  const registry = (name: string) => {
    try {
      return execFileSync("reg", ["query", key.replace("HKCU:", "HKCU"), "/v", name], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split(/ {4}/).at(-1);
    } catch {
      return null;
    }
  };
  // The installer replaces the process on this port. A pooled socket can reset
  // as the old process exits, even if the next process is ready to accept requests.
  const request = async (route: string, options: RequestInit = {}) => {
    const headers = new Headers(options.headers);
    headers.set("connection", "close");
    try {
      return await fetch(`http://127.0.0.1:${port}${route}`, { ...options, headers });
    } catch (cause) {
      throw new Error(`Installer fixture: ${options.method ?? "GET"} ${route} failed`, { cause });
    }
  };
  const up = () => request("/").then(async (response) => {
    await response.text();
    return response.status === 401;
  }).catch(() => false);
  const api = async (route: string, method = "GET", body?: object) =>
    (await request(`/api${route}`, { method, headers: { cookie: `nightshift=${fs.readFileSync(path.join(data, "ui-token"), "utf8").trim()}`, "content-type": "application/json" }, body: body && JSON.stringify(body) })).json() as Promise<any>;
  const apps = () => fs.readdirSync(root).filter((n) => n.startsWith("app-")).sort();
  const version = (v: string) => fs.writeFileSync(path.join(source, "package.json"), fs.readFileSync(path.join(APP_ROOT, "package.json"), "utf8").replace(/"version": "[\d.]+"/, `"version": "${v}"`));
  after(async () => {
    if (await up()) await api("/quit", "POST").catch(() => {});
    if (registry("DisplayName")) execFileSync("reg", ["delete", key.replace("HKCU:", "HKCU"), "/f"], { stdio: "ignore" });
  });
  const restart = async () => {
    const app = path.join(root, fs.readFileSync(path.join(root, "current.txt"), "utf8").trim());
    assert.deepEqual(await api("/quit", "POST"), { ok: true });
    await until("the fixture to stop", async () => !(await up()));
    execFileSync(path.join(app, "runtime", "node", "node.exe"), ["--disable-warning=ExperimentalWarning", path.join(app, "src", "launch.ts"), "--background"], { cwd: app, env, windowsHide: true });
  };
  return { root, data, menu, source, install, uninstall, registry, up, api, apps, version, restart };
}

const ROUTINE = { name: "Kept", instructions: "x", folder: "sandbox" };

test("source manifest digests order paths and identify file bytes", () => {
  const roots = [tempDir(), tempDir()];
  for (const [index, root] of roots.entries()) {
    fs.mkdirSync(path.join(root, "src"));
    const files = index === 0 ? ["a.ts", "b.ts"] : ["b.ts", "a.ts"];
    for (const file of files) fs.writeFileSync(path.join(root, "src", file), file);
    fs.writeFileSync(path.join(root, ".preinstall-evidence"), String(index));
  }
  const [first, second] = roots;
  const digest = sourceManifestDigest(first);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(digest, sourceManifestDigest(second));
  fs.appendFileSync(path.join(second, "src", "a.ts"), "\n");
  assert.notEqual(digest, sourceManifestDigest(second));
});

test("release packaging is reproducible and requires unchanged tracked inputs", () => {
  const root = tempDir();
  const inputs = [...FILES.map((item) => isFile(item) ? item : `${item}/fixture`), "test/release-smoke.test.ts"];
  for (const input of inputs) {
    const file = path.join(root, input);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, input);
  }
  const digest = sourceManifestDigest(root);
  const asset = testedReleaseAsset(root, inputs, digest);
  assert.ok(asset);
  const repeat = testedReleaseAsset(root, [...inputs].reverse(), digest);
  assert.ok(repeat);
  assert.deepEqual(repeat, asset);
  assert.equal(createHash("sha256").update(repeat).digest("hex"), createHash("sha256").update(asset).digest("hex"));

  const input = path.join(root, "src", "fixture");
  fs.appendFileSync(input, "changed");
  assert.equal(testedReleaseAsset(root, inputs, digest), undefined);
  fs.unlinkSync(input);
  assert.equal(testedReleaseAsset(root, inputs, digest), undefined);
  assert.equal(testedReleaseAsset(root, inputs, sourceManifestDigest(root)), undefined);
});

test("retention resumes after the rename and commits the notice once", () => {
  const paths = makePaths(tempDir());
  const app = path.join(paths.data, "fresh");
  fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(path.join(app, "package.json"), JSON.stringify({ name: "nightshift-personal", version: "9.9.8" }));
  const db = new Db(paths.db);
  try {
    const job = {
      id: "fixture", stage: "installing", app: "old", by: null, version: "9.9.8",
      testsPassed: true, sourceDigest: "fixture-source", tracked: [], stagedSmoke: "passed",
      assetDigest: createHash("sha256").update("fixture bytes").digest("hex"),
    };
    const pending = path.join(paths.data, "updates", job.id, ".release-evidence");
    fs.mkdirSync(pending, { recursive: true });
    fs.writeFileSync(path.join(pending, ASSET), "fixture bytes");
    db.setSetting("updating", JSON.stringify(job));
    const deps = {
      paths, app, db, runner: new EventEmitter() as ConstructorParameters<typeof Updater>[0]["runner"],
      routines: {} as ConstructorParameters<typeof Updater>[0]["routines"], installed: false,
    };
    const start = () => {
      const updater = new Updater(deps);
      try {
        updater.started();
      } finally {
        updater.close();
      }
    };
    const set = db.setSetting.bind(db);
    db.setSetting = (key, value) => {
      if (key === "updating") throw new Error("interrupted before committing the notice");
      set(key, value);
    };
    assert.throws(start, /interrupted/);
    assert.ok(fs.existsSync(path.join(paths.data, "updates", "release-fixture", ASSET)));
    assert.equal(db.setting("latestReleaseEvidence"), null);
    assert.equal(db.inbox().length, 0);

    db.setSetting = set;
    start();
    start();
    assert.equal(db.setting("latestReleaseEvidence"), "release-fixture");
    assert.equal(db.setting("updating"), "");
    assert.equal(db.inbox().length, 1);
    assert.ok(db.inbox()[0].body.includes(`${job.assetDigest}. Staged smoke passed.`));
  } finally {
    db.close();
  }
});

describe("installing", { skip: process.platform !== "win32", concurrency: true, timeout: 400_000 }, () => {
  test("a fresh install, an update, and taking it off again", async () => {
    const t = await setUp();
    const first = await t.install();
    assert.equal(first.code, 0, first.output);
    assert.ok(await t.up());
    assert.deepEqual(fs.readdirSync(t.root).filter((n) => !n.startsWith("app-")).sort(), ["current.txt", "nightshift.cmd", "nightshift.ico", "uninstall.ps1"]);
    assert.ok(fs.existsSync(path.join(t.menu, "Nightshift.lnk")) && fs.existsSync(path.join(t.menu, "Startup", "Nightshift.lnk")));
    assert.ok(fs.readFileSync(path.join(t.menu, "Nightshift.lnk")).toString("latin1").replaceAll("\0", "").includes("Night shift\\nightshift.cmd"));
    assert.equal(t.registry("DisplayName"), "Nightshift");
    assert.ok(!fs.existsSync(path.join(t.root, t.apps()[0], "node_modules", "typescript")), "nothing that's only for developing");
    await t.api("/routines", "POST", ROUTINE);

    // Turned off by you, so an update doesn't turn it on again.
    fs.rmSync(path.join(t.menu, "Startup", "Nightshift.lnk"));
    t.version("9.9.9");
    const second = await t.install();
    assert.equal(second.code, 0, second.output);
    const state = await t.api("/state");
    assert.deepEqual([state.version, state.routines.map((r: any) => r.name)], ["9.9.9", ["Kept"]]);
    assert.equal(state.shortcuts.startup, false);
    assert.deepEqual([t.apps().length, t.registry("DisplayVersion")], [2, "9.9.9"]);
    assert.equal(fs.readdirSync(path.join(t.data, "backups")).length, 1);

    const gone = await t.uninstall();
    assert.equal(gone.code, 0, gone.output);
    assert.deepEqual([await t.up(), fs.existsSync(t.root), t.registry("DisplayName"), fs.existsSync(path.join(t.menu, "Nightshift.lnk"))], [false, false, null, false]);
    assert.ok(fs.existsSync(path.join(t.data, "routines", "kept", "routine.yaml")), "your data stays");
  });

  for (const outcome of ["passed", "failed", "timed out", "changed", "rollback"] as const) {
    test(`a local install handles staged release smoke evidence (${outcome})`, async (context) => {
      if (spawnSync("git", ["--version"], { stdio: "ignore" }).error) return context.skip("Git is unavailable");
      const t = await setUp();
      const installed = await t.install();
      assert.equal(installed.code, 0, installed.output);
      t.version("9.9.8");
      const smoke = "test/release-smoke.test.ts";
      fs.mkdirSync(path.join(t.source, "test"));
      const stagedAction = {
        passed: "",
        failed: 'throw new Error("staged smoke failed on purpose");',
        "timed out": 'await new Promise(resolve => setTimeout(resolve, 60_000));',
        changed: 'appendFileSync("../.release-evidence/nightshift-source.json", "changed");',
        rollback: "",
      }[outcome];
      fs.writeFileSync(path.join(t.source, smoke), `
        import { test } from "node:test";
        import { appendFileSync, existsSync } from "node:fs";
        import assert from "node:assert/strict";
        test("fixture staged smoke", async () => {
          if (!process.cwd().includes(".release-smoke-")) return;
          assert.equal(existsSync("src/untracked.txt"), true);
          assert.equal(existsSync("src/ignored.txt"), false);
          assert.equal(existsSync("LICENSE"), true);
          ${stagedAction}
        });
      `);
      if (outcome === "rollback") fs.writeFileSync(path.join(t.source, "src", "main.ts"), 'throw new Error("rollback fixture");');
      const git = (...args: string[]) => execFileSync("git", args, { cwd: t.source, stdio: "pipe" });
      git("init", "--quiet");
      git("add", "--", ...FILES, smoke);
      // A new file belongs to the version that's tested, also before someone adds it. One that Git ignores doesn't.
      fs.writeFileSync(path.join(t.source, ".gitignore"), "src/ignored.txt\n");
      for (const name of ["untracked.txt", "ignored.txt"]) fs.writeFileSync(path.join(t.source, "src", name), "local fixture");
      const tracked = trackedReleasePaths(t.source);
      const asset = buildRelease(t.source, tracked);
      const assetDigest = createHash("sha256").update(asset).digest("hex");
      const sourceDigest = sourceManifestDigest(t.source);
      assert.deepEqual(await t.api("/update", "POST"), { ok: true });
      const title = outcome === "rollback" ? "Nightshift 9.9.8 wasn't installed" : "Nightshift 9.9.8 is installed";
      const notice = await until("the candidate's install outcome", async () =>
        (await t.api("/state").catch(() => null))?.inbox?.find((item: any) => item.title === title));
      const attempt = /Update attempt ([\w-]+)/.exec(notice.body)?.[1];
      assert.ok(attempt);
      const updates = path.join(t.data, "updates");
      const snapshot = path.join(updates, attempt);
      const retained = path.join(updates, `release-${attempt}`);
      if (fs.existsSync(snapshot)) assert.equal(fs.readdirSync(snapshot).some((name) => name.startsWith(".release-smoke-")), false);
      if (outcome === "changed" || outcome === "rollback") {
        assert.doesNotMatch(notice.body, /Staged smoke passed/);
        assert.equal(fs.existsSync(retained), false);
        assert.equal(fs.existsSync(path.join(snapshot, ".release-evidence", "evidence.json")), false);
        return;
      }
      assert.ok(notice.body.includes(`Release asset SHA-256 ${assetDigest}. Staged smoke ${outcome}.`), notice.body);
      const why = /\nWhy the staged smoke didn't pass, [^:]+: ([\s\S]+)/.exec(notice.body)?.[1] ?? "";
      assert.match(why, { passed: /^$/, failed: /^fixture staged smoke\n.*staged smoke failed on purpose/, "timed out": /^It wasn't done after 15 seconds\./ }[outcome]);
      assert.deepEqual(fs.readFileSync(path.join(retained, ASSET)), asset);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(retained, "evidence.json"), "utf8")), {
        attempt, version: "9.9.8", preinstall: "passed", sourceDigest, assetDigest, tracked, stagedSmoke: outcome,
      });
      await until("the installer to finish", () => t.registry("DisplayVersion") === "9.9.8");
    });
  }

  // A helper in the candidate's test folder must not count as a preinstall test.
  test("it updates itself, and undoes an update that doesn't start", async () => {
    const t = await setUp();
    assert.equal((await t.install()).code, 0);
    const { id: fixer } = await t.api("/routines", "POST", { ...ROUTINE, updates: "allow" });
    await t.api("/paused", "PUT", { paused: true }); // the run that fixes a failed update stays queued
    const same = await t.api("/update");
    assert.deepEqual([same.source, same.files, same.problem], [t.source, [], null]);

    const outcome = (title: RegExp) => until(`an inbox item like ${title}`, async () => (await t.api("/state").catch(() => null))?.inbox?.find((i: any) => title.test(i.title)));
    t.version("9.9.8");
    fs.mkdirSync(path.join(t.source, "test"));
    fs.writeFileSync(path.join(t.source, "test", "helper.ts"), 'throw new Error("a helper is not a test");');
    assert.deepEqual(await t.api("/update", "POST"), { ok: true });
    const installed = await outcome(/^Nightshift 9\.9\.8 is installed$/);
    assert.match(installed.body, /No preinstall tests ran/);
    assert.doesNotMatch(installed.body, /Source provenance:/);
    assert.doesNotMatch(installed.body, /tested|tests passed/i);
    const state = await t.api("/state");
    assert.deepEqual([state.version, state.routines.map((r: any) => r.name)], ["9.9.8", ["Kept"]]);
    assert.equal((await t.api("/update")).source, t.source, "the next one comes from the same place");
    await until("the installer to finish", () => t.registry("DisplayVersion") === "9.9.8");

    t.version("9.9.7");
    const candidateTest = path.join(t.source, "test", "evidence.test.ts");
    fs.writeFileSync(candidateTest, `
      import { test } from "node:test";
      test("a single-file page recovers an exact long filename and its patch", () => {
        throw new Error("fixture failure");
      });
    `);
    assert.match((await t.api("/update", "POST")).problems.join(), /9\.9\.8 is installed, so installing it would undo an update/);
    assert.deepEqual(await t.api("/update?older=yes", "POST"), { ok: true });
    const rejected = await outcome(/^Nightshift 9\.9\.7 wasn't installed$/);
    assert.match(rejected.body, /Its tests failed/);
    assert.doesNotMatch(rejected.body, /Source provenance:|Release asset SHA-256/);
    assert.match(rejected.body, /Update attempt [\w-]+\nPreinstall outcomes: 0 passed, 1 failed, 0 skipped, 0 todo\./);
    const named = /fail a single-file page recovers an exact long filename and its patch \(test\/evidence\.test\.ts\)\n  fixture failure\n  at test\/evidence\.test\.ts:\d+/;
    assert.match(rejected.body, named);
    assert.doesNotMatch(rejected.body, /TAP version|duration_ms/, "the end of the log says nothing more");
    const fix = await until("the run that fixes it", async () => (await t.api(`/routines/${fixer}`)).lastRun);
    assert.deepEqual([fix.trigger, fix.status], ["update", "queued"]);
    assert.match(fix.cause, named);
    assert.equal((await t.api("/state")).version, "9.9.8");
    fs.rmSync(candidateTest);

    t.version("9.9.9");
    fs.writeFileSync(path.join(t.source, "src", "main.ts"), 'throw new Error("broken on purpose");');
    await t.api("/update", "POST");
    const failed = await outcome(/^Nightshift 9\.9\.9 wasn't installed$/);
    assert.match(failed.body, /broken on purpose/);
    assert.doesNotMatch(failed.body, /Source provenance:/);
    const back = await t.api("/state");
    assert.deepEqual([back.version, back.routines.length], ["9.9.8", 1]);
  });

  test("a fresh install updates from a GitHub release", async (test) => {
    let bundle: Buffer | undefined;
    let digest = "0".repeat(64);
    let version = "9.9.8";
    let checks = 0;
    let downloads = 0;
    const earlier: { version: string; data: Buffer }[] = [];
    const server = createServer((req, res) => {
      if (bundle && req.url === "/repos/fixture/nightshift/releases/latest") {
        checks++;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({
          tag_name: `v${version}`, draft: false, prerelease: false,
          assets: [{ id: 1, name: "nightshift-source.json", digest: `sha256:${digest}` }],
        }));
      } else if (bundle && req.url === "/repos/fixture/nightshift/releases/assets/1" && req.headers.accept === "application/octet-stream") {
        downloads++;
        res.end(bundle);
      } else if (req.url?.startsWith("/repos/fixture/nightshift/releases/tags/v")) {
        // What's installed is compared with its own release, to find the user's own changes.
        const tag = req.url.split("/").at(-1)!;
        const index = earlier.findIndex((r) => `v${r.version}` === tag);
        if (index < 0) return void res.writeHead(404).end();
        res.end(JSON.stringify({
          tag_name: tag, draft: false, prerelease: false,
          assets: [{ id: index + 10, name: "nightshift-source.json", digest: `sha256:${createHash("sha256").update(earlier[index].data).digest("hex")}` }],
        }));
      } else if (/\/releases\/assets\/1\d$/.test(req.url ?? "")) {
        res.end(earlier[Number(req.url!.split("/").at(-1)) - 10].data);
      } else {
        res.writeHead(404).end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    test.after(() => { server.closeAllConnections(); server.close(); });
    const t = await setUp({
      NIGHTSHIFT_TEST_GITHUB: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    });
    const first = await t.install();
    assert.equal(first.code, 0, first.output);
    const before = await t.api("/state");
    assert.notEqual(before.version, "9.9.8");
    await t.api("/routines", "POST", ROUTINE);
    fs.rmSync(path.join(t.menu, "Startup", "Nightshift.lnk"));
    const memory = path.join(t.data, "routines", "kept", "memory.md");
    fs.writeFileSync(memory, "Remember this.\n");
    // Turned on under Settings, which has to last through a restart and the update itself.
    const source = { on: true, repo: "fixture/nightshift" };
    assert.deepEqual(await t.api("/update/releases", "PUT", source), { ok: true });

    const candidate = tempDir();
    for (const item of FILES) fs.cpSync(path.join(t.source, item), path.join(candidate, item), { recursive: true });
    fs.mkdirSync(path.join(candidate, "test"));
    const smoke = "test/release-smoke.test.ts";
    const marker = path.join(t.source, "release-tested");
    const smokeSource = fs.readFileSync(path.join(APP_ROOT, smoke), "utf8");
    fs.writeFileSync(path.join(candidate, smoke), smokeSource + `
test("the updater ran the staged smoke test file", () => {
  fs.writeFileSync(${JSON.stringify(marker)}, "passed");
});
test("a single-file page recovers an exact long filename and its patch", () => console.log("private-fixture-log"));
test("development handoffs survive an idle self-update", { skip: "private-fixture-reason" }, () => {});
for (let i = 0; i < 40; i++) test("private-fixture-name " + i, () => {});
`);
    fs.writeFileSync(path.join(candidate, "test", "install.test.ts"), 'throw new Error("recursive installer fixture");');
    const inputs = fs.readdirSync(candidate, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(candidate, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"));
    fs.writeFileSync(path.join(candidate, "src", "untracked.txt"), "must stay out of the bundle");

    const setVersion = (from: string, to: string) => {
      for (const name of ["package.json", "package-lock.json"]) {
        const file = path.join(candidate, name);
        fs.writeFileSync(file, fs.readFileSync(file, "utf8").replaceAll(`"version": "${from}"`, `"version": "${to}"`));
      }
    };
    earlier.push({ version: before.version, data: buildRelease(candidate, inputs) });
    setVersion(before.version, version);
    // Hold the release in setup while the installed app is stopped and restarted.
    const checking = path.join(t.source, "release-checking");
    const proceed = path.join(t.source, "release-proceed");
    const setupFile = path.join(candidate, "scripts", "setup.ps1");
    const setupScript = fs.readFileSync(setupFile, "utf8");
    const psPath = (file: string) => `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(file).toString("base64")}'))`;
    const setup = setupScript.replace("param([string]$Node)", `param([string]$Node)
$checking = ${psPath(checking)}
$proceed = ${psPath(proceed)}
[IO.File]::WriteAllText($checking, '')
for ($i = 0; $i -lt 1200 -and -not [IO.File]::Exists($proceed); $i++) { Start-Sleep -Milliseconds 100 }
if (-not [IO.File]::Exists($proceed)) { throw 'Release check fixture timed out' }
`);
    fs.writeFileSync(setupFile, setup);
    test.after(() => fs.writeFileSync(proceed, ""));
    bundle = buildRelease(candidate, inputs);
    const repeated = buildRelease(candidate, [...inputs].reverse());
    assert.deepEqual(bundle, repeated);
    const sha256 = (asset: Buffer) => createHash("sha256").update(asset).digest("hex");
    assert.equal(sha256(bundle), sha256(repeated));
    const packaged = JSON.parse(bundle.toString("utf8"));
    assert.ok(packaged[smoke]);
    assert.equal(packaged["test/install.test.ts"], undefined);
    assert.equal(packaged["src/untracked.txt"], undefined);
    await until("the invalid release digest to be refused", () => {
      const log = path.join(t.data, "nightshift.log");
      return fs.existsSync(log) && fs.readFileSync(log, "utf8").includes("did not match its SHA-256 digest");
    });
    assert.equal((await t.api("/state")).version, before.version);
    digest = sha256(bundle);
    const outcome = (title: string) => until(title, async () =>
      (await t.api("/state").catch(() => null))?.inbox?.find((item: any) => item.title === title));
    await until(() => `release setup to start\n${fs.readFileSync(path.join(t.data, "nightshift.log"), "utf8").slice(-3000)}`, async () => {
      const state = await t.api("/state");
      const failed = state.inbox.find((item: any) => item.title === "Nightshift 9.9.8 wasn't installed");
      assert.ok(!failed, failed?.body);
      return fs.existsSync(checking);
    });
    assert.equal((await t.api("/update")).stage, "checking");
    const beforeRestart = downloads;
    await t.restart();
    const interrupted = await outcome("Nightshift 9.9.8 wasn't installed");
    assert.match(interrupted.body, /closed before/);
    assert.doesNotMatch(interrupted.body, /Source provenance:|Release asset SHA-256/);
    assert.equal((await t.api("/state")).version, before.version);
    fs.writeFileSync(proceed, "");

    const afterRestart = checks;
    await until("the same release to download again or be skipped", () => downloads > beforeRestart || checks >= afterRestart + 3);
    assert.equal(downloads, beforeRestart + 1);
    const notice = await outcome("Nightshift 9.9.8 is installed");
    assert.match(notice.body, /preinstall tests passed/);
    const attempt = /Update attempt ([\w-]+)/.exec(notice.body)?.[1];
    assert.ok(attempt);
    const manifest = Object.entries(packaged as Record<string, string>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([name, content]) => [name, sha256(Buffer.from(content, "base64"))]);
    const expectedDigest = sha256(Buffer.from(JSON.stringify(manifest)));
    assert.ok(notice.body.includes(`Source provenance: attempt ${attempt}, version 9.9.8, preinstall passed, manifest SHA-256 ${expectedDigest}.`));
    assert.match(notice.body, /Update attempt [\w-]+\nPreinstall outcomes: \d+ passed, 0 failed, 1 skipped, 0 todo\./);
    assert.match(notice.body, /pass a single-file page recovers an exact long filename and its patch/);
    assert.match(notice.body, /skip development handoffs survive an idle self-update/);
    assert.match(notice.body, /\d+ more outcomes omitted/);
    assert.doesNotMatch(notice.body, /private-fixture/);
    assert.ok(notice.body.length < 2_048);
    assert.equal(fs.readFileSync(marker, "utf8"), "passed");
    await until("the installer to finish", () => t.registry("DisplayVersion") === "9.9.8");
    const state = await t.api("/state");
    assert.deepEqual([state.version, state.routines.map((r: any) => r.name), state.shortcuts.startup], ["9.9.8", ["Kept"], false]);
    const settings = await t.api("/update");
    assert.equal(settings.source, t.source);
    assert.deepEqual({ on: settings.releases.on, repo: settings.releases.repo }, source);
    assert.equal(fs.readFileSync(memory, "utf8"), "Remember this.\n");
    const license = Buffer.from(packaged.LICENSE, "base64");
    assert.deepEqual(fs.readFileSync(path.join(t.root, fs.readFileSync(path.join(t.root, "current.txt"), "utf8").trim(), "LICENSE")), license);
    assert.equal(t.apps().length, 2);
    assert.equal(JSON.parse(fs.readFileSync(path.join(t.source, "package.json"), "utf8")).version, before.version);

    // A real startup failure rolls back and the same digest remains blocked on subsequent polls.
    earlier.push({ version, data: bundle });
    version = "9.9.9";
    setVersion("9.9.8", version);
    fs.writeFileSync(setupFile, setupScript);
    fs.writeFileSync(path.join(candidate, "src", "main.ts"), 'throw new Error("release broken on purpose");');
    const installed = t.apps();
    const beforeFailure = downloads;
    bundle = buildRelease(candidate, inputs);
    digest = sha256(bundle);
    const failed = await outcome("Nightshift 9.9.9 wasn't installed");
    assert.match(failed.body, /release broken on purpose/);
    const afterRollback = checks;
    await until("more release polls after rollback", () => checks >= afterRollback + 3);
    assert.equal(downloads, beforeFailure + 1);
    assert.deepEqual([(await t.api("/state")).version, t.apps()], ["9.9.8", installed]);
  });

  test("development handoffs survive an idle self-update", { skip }, async (test) => {
    const mock = await startMockApi();
    test.after(() => mock.close());
    const t = await setUp({
      CLAUDE_CONFIG_DIR: tempDir(),
      NIGHTSHIFT_CLAUDE: claude!.exe,
      NIGHTSHIFT_TEST_API: mock.url,
    });
    // Record the queued ID and the version that actually builds the review's prompt.
    // These events exist only in the two throwaway installations.
    const runnerFile = path.join(t.source, "src", "runner.ts");
    const runner = fs.readFileSync(runnerFile, "utf8");
    const queued = '    db.addEvent(run.id, "note", `Started "${target.name}", ${when}`, note);';
    const dispatched = '      log("prompt", cutOff ? "Told it to carry on" : resume ? "Sent your reply" : "Sent the prompt", prompt);';
    assert.ok(runner.includes(queued) && runner.includes(dispatched), "fixture instrumentation points");
    fs.writeFileSync(runnerFile, runner
      .replace(queued, () => queued + '\n    if (target.name === "Next Steps") db.addEvent(run.id, "note", "Fixture queued review", next.id);')
      .replace(dispatched, () => dispatched + '\n      if (run.routineName === "Next Steps") log("note", "Fixture review build", JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8")).version);'));
    const first = await t.install();
    assert.equal(first.code, 0, first.output);
    assert.notEqual((await t.api("/state")).version, "9.9.8");
    const dbFile = makePaths(t.data).db;
    const create = async (name: string, instructions: string, settings: object = {}) =>
      (await t.api("/routines", "POST", { ...ROUTINE, name, instructions, permissions: permissions(), provider: "claude", ...settings })).id;
    const start = (name: string, note: string) =>
      `[[tool:mcp__nightshift__start_routine ${JSON.stringify({ name, note })}]]`;
    const readRun = (id: string) => t.api(`/runs/${id}`);
    const next = await create("Next Steps", "[[say:Reviewed]]");
    const retry = await create("Development retry", '[[tool:mcp__nightshift__add_memory {"note":"Checked the release manifest"}]] [[trouble:1]] [[say:Retried]]');
    const requestRetry = await create("Request retry", start("Development retry", "Retry the release check"), { starts: [retry] });
    const capped = await create("Capped review", "[[say:Unexpected start]]");
    const install = await create("Development", [
      '[[tool:mcp__nightshift__install_update {"notes":"Test isolated handoffs"}]]',
      start("Next Steps", "Review the staged build"),
      "[[say:Handed off]]",
    ].join(" "), { updates: "allow", starts: [next] });
    const checkCap = await create("Check cap", start("Capped review", "Try a seventh start"), { starts: [capped] });
    const improvementName = "Daily Nightshift Improvement Run";
    const improvement = await create(improvementName, "[[say:Implemented]]");
    const reverseCapCheck = await create("Check improvement cap", start(improvementName, "Try a seventh start"), { starts: [improvement] });
    const review = await create("Nightshift review and next steps", [
      start("Capped review", "Try the cap with the canonical caller"),
      start(improvementName, "Try the development handoff"),
    ].join(" "), { starts: [capped, improvement] });
    assert.deepEqual([review, improvement], ["nightshift-review-and-next-steps", "daily-nightshift-improvement-run"]);
    assert.equal((await t.api("/state")).developmentHandoff.unlimited, false);
    mock.resetsAt = Math.round(mock.resetsAt / 1000) * 1000;
    mock.trouble = "limit";
    const source = await t.api(`/routines/${requestRetry}/run`, "POST");
    const original = await until("the retry to hit quota after saving its checkpoint", async () => {
      const { lastRun } = await t.api(`/routines/${retry}`);
      return lastRun?.status === "queued" && lastRun.notBefore ? lastRun : null;
    });
    assert.deepEqual([original.carryOn, original.notBefore, original.cause], [true, mock.resetsAt, `${source.id}\nRetry the release check`]);
    assert.ok(original.sessionId);
    await until("the retry request to finish", async () => (await readRun(source.id)).endedAt);
    const retryRequests = () => mock.requests.filter((r) => r.userText.includes("Routine: Development retry"));
    const beforeUpdate = retryRequests().length;
    mock.trouble = null;
    const seed = new Db(dbFile);
    try {
      // Allow the separate review to run on restart while this retry still waits for its stored time.
      seed.setSetting("plan", "null");
      for (const [routineId, routineName] of [[capped, "Capped review"], [improvement, improvementName]]) {
        for (let i = 0; i < MAX_STARTS; i++) {
          const run = seed.addRun({ routineId, routineName, trigger: "agent", model: "default" });
          seed.updateRun(run.id, { status: "succeeded", endedAt: Date.now() });
        }
      }
    } finally {
      seed.close();
    }

    const requestHandoff = async () => {
      const run = await t.api(`/routines/${review}/run`, "POST");
      await until("the development handoff request to finish", async () => (await readRun(run.id)).endedAt);
      return run.id;
    };
    const capRefusalsSince = (index: number) =>
      mock.requests.slice(index).filter((r) => r.lastText.includes("which is the limit")).length;
    const beforeDisabled = mock.requests.length;
    await requestHandoff();
    assert.equal(capRefusalsSince(beforeDisabled), 2, "both targets are capped with the exemption disabled");
    const route = "/update/development-handoff";
    assert.deepEqual(await t.api(route, "PUT", { on: true }), { ok: true });
    assert.equal((await t.api("/state")).developmentHandoff.unlimited, true);

    // Agent-initiated updates require tests. The isolated candidate runs only this smoke test.
    t.version("9.9.8");
    fs.mkdirSync(path.join(t.source, "test"));
    fs.writeFileSync(path.join(t.source, "test", "candidate.test.ts"), 'import assert from "node:assert/strict"; import { INSTALLED } from "../src/config.ts"; assert.equal(INSTALLED, false);');
    const developer = await t.api(`/routines/${install}/run`, "POST");
    await until("the new build and its installation notice", async () => {
      const state = await t.api("/state").catch(() => null);
      const failed = state?.inbox?.find((i: any) => i.title === "Nightshift 9.9.8 wasn't installed");
      assert.ok(!failed, failed?.body);
      const run = await readRun(developer.id).catch(() => null);
      if (run?.endedAt) {
        assert.ok(run.events.some((e: any) => e.text === "Started the update of Nightshift to 9.9.8"), JSON.stringify(run.events.slice(-12)));
      }
      return state?.version === "9.9.8" && state.inbox.some((i: any) => i.title === "Nightshift 9.9.8 is installed");
    });
    const db = new Db(dbFile);
    test.after(() => db.close());
    const parent = await readRun(developer.id);
    assert.equal(parent.status, "succeeded");
    assert.ok(parent.events.some((e: any) => e.text === 'Started "Next Steps", after the update of Nightshift'));
    const queuedReviewId = parent.events.find((e: any) => e.text === "Fixture queued review")?.detail;
    assert.ok(queuedReviewId, "the development run recorded the queued review ID");
    const firstReview = await until("the original queued review to finish", async () => {
      const run = await readRun(queuedReviewId);
      return run?.endedAt ? run : null;
    });
    assert.deepEqual(firstReview.events.filter((e: any) => e.text === "Fixture review build").map((e: any) => e.detail),
      ["9.9.8"], "the replacement build dispatched the original queued review");
    assert.equal(firstReview.status, "succeeded", JSON.stringify(firstReview));
    assert.equal(firstReview.cause, `${developer.id}\nReview the staged build`);
    assert.ok(firstReview.startedAt! >= db.run(developer.id)!.endedAt!);
    assert.ok(mock.requests.some((r) => r.userText.includes("Routine: Next Steps") && r.userText.includes("Review the staged build")));
    const waits = db.runsOf(retry, 2);
    assert.equal(waits.length, 1);
    const waiting = waits[0];
    assert.deepEqual([waiting.id, waiting.status, waiting.cause, waiting.startedAt, waiting.notBefore, waiting.sessionId, waiting.carryOn, waiting.error],
      [original.id, "queued", original.cause, null, original.notBefore, original.sessionId, true, original.error]);
    const visible = (await t.api("/state")).runs.find((r: any) => r.id === waiting.id);
    assert.deepEqual([visible.status, visible.notBefore], ["queued", waiting.notBefore]);

    const cap = await t.api(`/routines/${checkCap}/run`, "POST");
    await until("the cap check to finish", async () => (await readRun(cap.id)).endedAt);
    assert.ok(mock.requests.some((r) => r.userText.includes("Routine: Check cap") && r.lastText.includes("which is the limit")));
    assert.equal(db.runsOf(capped, MAX_STARTS + 1).length, MAX_STARTS);

    assert.equal((await t.api("/state")).developmentHandoff.unlimited, true);
    const beforeReverse = mock.requests.length;
    const reverse = await t.api(`/routines/${reverseCapCheck}/run`, "POST");
    await until("the noncanonical caller to finish", async () => (await readRun(reverse.id)).endedAt);
    assert.equal(db.runsOf(improvement, MAX_STARTS + 1).length, MAX_STARTS, "matching only the target cannot bypass the cap");
    assert.equal(capRefusalsSince(beforeReverse), 1);

    const beforeReview = mock.requests.length;
    const requester = await requestHandoff();
    assert.equal(db.runsOf(capped, MAX_STARTS + 1).length, MAX_STARTS, "matching only the caller cannot bypass the cap");
    assert.equal(capRefusalsSince(beforeReview), 1);
    const seventh = await until("the exempt seventh start to finish", () =>
      db.runsOf(improvement, MAX_STARTS + 1).find((r) => r.endedAt && r.cause === `${requester}\nTry the development handoff`));
    assert.equal(seventh.status, "succeeded");
    assert.equal(db.runsOf(improvement, MAX_STARTS + 2).length, MAX_STARTS + 1);
    assert.deepEqual(await t.api(route, "PUT", { on: false }), { ok: true });
    await requestHandoff();
    assert.equal(db.runsOf(improvement, MAX_STARTS + 2).length, MAX_STARTS + 1);

    // Move the fixture's times instead of waiting an hour. The saved provider block must still win.
    const blockedUntil = original.notBefore + 60_000;
    markBlocked(db, "claude", blockedUntil);
    db.updateRun(waiting.id, { notBefore: Date.now() - 1 });
    const blocked = await until("the queued retry to be deferred again", async () => {
      const run = await readRun(waiting.id);
      return run.notBefore === blockedUntil ? run : null;
    });
    assert.deepEqual([blocked.status, blocked.startedAt, blocked.error], ["queued", null, "Claude's usage limit is used up."]);
    assert.equal(retryRequests().length, beforeUpdate);

    db.setSetting("plan", "null");
    db.updateRun(waiting.id, { notBefore: Date.now() - 1 });
    await until("the original retry to finish", async () => (await readRun(waiting.id)).endedAt);
    const done = await readRun(waiting.id);
    assert.deepEqual([done.status, done.sessionId, done.toolCalls], ["succeeded", original.sessionId, original.toolCalls]);
    assert.ok(retryRequests().at(-1)?.lastText.includes("Carry on where you left off"));
    const { memory } = await t.api(`/routines/${retry}`);
    assert.equal(memory.split("Checked the release manifest").length - 1, 1);
    assert.deepEqual(db.runsOf(next, 2).map((r) => r.id), [firstReview.id]);
    assert.deepEqual(db.runsOf(retry, 2).map((r) => r.id), [waiting.id]);
  });

  test("a new version that doesn't start is undone", async () => {
    const t = await setUp();
    assert.equal((await t.install()).code, 0);
    await t.api("/routines", "POST", ROUTINE);
    const before = t.apps();
    t.version("9.9.9");
    // It changes the database before it fails, as a real update might.
    fs.writeFileSync(path.join(t.source, "src", "main.ts"), 'import { Db } from "./store/db.ts"; import { makePaths } from "./config.ts"; const db = new Db(makePaths().db); db.setSetting("broken", "yes"); db.setSetting("paused", "yes"); db.close(); throw new Error("broken on purpose");');
    const { code, output } = await t.install();
    assert.equal(code, 1, output);
    assert.match(output.replace(/\s+/g, " "), /didn't start\..*broken on purpose.*version you had is running again/);
    const state = await t.api("/state");
    assert.deepEqual([state.version === "9.9.9", state.paused, state.routines.length, t.apps()], [false, false, 1, before]);

    // It starts again by itself after a crash. Only this test's own process is ended.
    // The tests next to this one can have an app folder of the same name, so go by this test's own temp folder.
    const own = path.basename(path.resolve(t.root, "..", "..", ".."));
    const main = execFileSync("powershell.exe", ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*main.ts*' -and $_.ExecutablePath -like '*${own}*' }).ProcessId`], { encoding: "utf8" }).trim();
    assert.match(main, /^\d+$/);
    process.kill(Number(main), "SIGKILL");
    await until("it to go down", async () => !(await t.up()) || fs.readFileSync(path.join(t.data, "nightshift.log"), "utf8").includes("Starting it again"));
    await until("it to come back", t.up);
    assert.match(fs.readFileSync(path.join(t.data, "nightshift.log"), "utf8"), /stopped unexpectedly/);

    // What runs and updates leave behind goes too.
    for (const name of ["undo", "updates"]) {
      fs.mkdirSync(path.join(t.data, name, "some run"), { recursive: true });
      fs.writeFileSync(path.join(t.data, name, "some run", "a.txt"), "x");
    }
    const gone = await t.uninstall("-RemoveData");
    assert.equal(gone.code, 0, gone.output);
    assert.deepEqual([fs.existsSync(t.root), fs.existsSync(t.data)], [false, false]);
  });
});
