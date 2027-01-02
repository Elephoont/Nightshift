// For the tests of keeping own changes through release updates: a main repository with releases on a pretend GitHub, a
// contributor's clone with real Git, and installed versions of Nightshift, all in temporary folders.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { TestContext } from "node:test";
import { APP_ROOT } from "../src/config.ts";
import { ASSET, buildRelease } from "../src/release-update.ts";
import { Runner } from "../src/runner.ts";
import { Db } from "../src/store/db.ts";
import { Routines } from "../src/store/routines.ts";
import { ITEMS, Updater } from "../src/updates.ts";
import { tempDir, tempPaths, until } from "./helpers.ts";
import { code, everything, git, PASSES } from "./take-in-world.ts";

const REPO = "main/app";
/** Fails if the change that breaks things is there. A release comes without it, so only a merged version runs it. */
const FULL = 'import { test } from "node:test";\nimport fs from "node:fs";\ntest("the full tests", () => { if (fs.readFileSync("src/code.ts", "utf8").includes("BREAKS")) throw new Error("it breaks"); });\n';
/** What's written to files. Null deletes one. */
type Change = Record<string, string | null>;

export async function world(t: TestContext) {
  const base = tempDir();
  const [main, remote, clone] = ["main", "remote.git", "clone"].map((n) => path.join(base, n));
  const write = (root: string, files: Change) => {
    for (const [name, text] of Object.entries(files)) {
      const at = path.join(root, name);
      if (text === null) {
        fs.rmSync(at);
        continue;
      }
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, text);
    }
  };
  const numbered = (version: string): Change => {
    const manifest = { name: "nightshift-personal", version };
    return { "package.json": `${JSON.stringify(manifest, null, 2)}\n`, "package-lock.json": `${JSON.stringify({ ...manifest, packages: { "": manifest } }, null, 2)}\n` };
  };
  write(main, {
    ".gitignore": "node_modules/\nserver-watch/watch.json\nsrc/*.local\n", "docs/guide.md": "guide\n", "install.cmd": "first\n", "nightshift.cmd": "x\n", "README.md": "x\n", "PLAN.md": "x\n", LICENSE: "x\n",
    "src/code.ts": code(), "src/windows.ts": code(), "src/old.ts": "old\n", "ui/app.js": "x\n", "templates/a.yaml": "x\n", "scripts/setup.ps1": "exit 0\n", "server-watch/watch.ps1": "x\n",
    "test/release-smoke.test.ts": PASSES, "test/full.test.ts": FULL,
    ...Object.fromEntries(["evidence", "progress"].map((n) => [`src/preinstall-${n}.mjs`, fs.readFileSync(path.join(APP_ROOT, "src", `preinstall-${n}.mjs`), "utf8")])),
  });
  git(main, "init", "-q", "-b", "main");
  git(base, "init", "-q", "--bare", "-b", "main", remote);
  git(main, "remote", "add", "origin", remote);

  const releases = new Map<string, Buffer>();
  const github = { latest: "", asked: [] as string[] };
  const publish = (version: string, files: Change = {}) => {
    write(main, { ...numbered(version), ...files });
    git(main, "add", "-A");
    git(main, "commit", "-qm", version);
    git(main, "tag", `v${version}`);
    git(main, "push", "-q", "origin", "main", `v${version}`);
    releases.set(version, buildRelease(main, git(main, "ls-files").split("\n")));
    github.latest = version;
  };
  publish("1.0.0");
  git(base, "clone", "-q", remote, clone);

  const server = createServer((req, res) => {
    const url = req.url!.replace(`/repos/${REPO}/releases/`, "");
    github.asked.push(url);
    const names = [...releases.keys()];
    const file = /^assets\/(\d+)$/.exec(url);
    if (file) return void res.end(releases.get(names[Number(file[1]) - 1]));
    const version = url === "latest" ? github.latest : url.replace("tags/v", "");
    const data = releases.get(version);
    if (!data) return void res.writeHead(404).end();
    res.end(JSON.stringify({ tag_name: `v${version}`, draft: false, prerelease: false, assets: [{ id: names.indexOf(version) + 1, name: ASSET, digest: `sha256:${createHash("sha256").update(data).digest("hex")}` }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const env = { NIGHTSHIFT_TEST_KEY: "x", NIGHTSHIFT_TEST_GITHUB: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  Object.assign(process.env, env);

  const paths = tempPaths();
  const db = new Db(paths.db);
  const routines = new Routines(paths);
  const keeper = routines.create({ name: "Keeper", updates: "allow" }, "x").id;
  for (const [key, value] of [["paused", "yes"], ["roleAsked", "yes"], ["releaseUpdates", "yes"], ["releaseRepo", REPO]]) db.setSetting(key, value);
  const runner = new Runner({ paths, db, routines } as ConstructorParameters<typeof Runner>[0]);
  const installs: string[] = [];
  const open: Updater[] = [];
  let apps = 0;
  const closeAll = () => { for (const u of open.splice(0)) u.close(); };
  /** Puts what the installer copies from this folder in a program folder of its own. */
  const program = (from: string): string => {
    const app = path.join(base, `app-${++apps}`);
    for (const item of ITEMS) if (fs.existsSync(path.join(from, item))) fs.cpSync(path.join(from, item), path.join(app, item), { recursive: true });
    fs.mkdirSync(path.join(app, "runtime", "node"), { recursive: true });
    fs.copyFileSync(process.execPath, path.join(app, "runtime", "node", "node.exe"));
    fs.mkdirSync(path.join(app, "node_modules"));
    return app;
  };
  /** As the app does when it starts. A test looks for a release every half second. */
  const begin = (app: string): Updater => {
    closeAll();
    const updater = new Updater({ paths, db, runner, routines, app, source: clone, installed: true, remote, install: (folder) => new Promise(() => installs.push(folder)) });
    open.push(updater);
    updater.started();
    runner.release();
    return updater;
  };
  t.after(async () => {
    for (const name of Object.keys(env)) delete process.env[name];
    closeAll();
    server.closeAllConnections();
    server.close();
    await runner.shutdown();
    db.close();
  });
  const updates = path.join(paths.data, "updates");
  const left = () => (fs.existsSync(updates) ? fs.readdirSync(updates) : []);
  return {
    main, remote, clone, write, publish, numbered, releases, github, db, routines, keeper, installs, program, begin, left,
    /** An installed version that was made from a copy of the clone with these changes. */
    installed(files: Change = {}) {
      const from = path.join(base, `from-${apps}`);
      fs.cpSync(clone, from, { recursive: true });
      write(from, files);
      return program(from);
    },
    /** The folder that the nth installation was given. */
    async installing(n = 1): Promise<string> {
      await until(`installation ${n}`, () => installs.length >= n, 60_000);
      return installs[n - 1];
    },
    notices: () => db.inbox().map((i) => i.title),
    /** Until it has looked some more times. */
    async polls(n = 3) {
      const looks = () => github.asked.filter((u) => u === "latest").length;
      const before = looks();
      await until("more looks", () => looks() >= before + n, 30_000);
    },
    /** Between two looks, a folder may be there for a moment. */
    tidied: () => until("nothing to be left behind", () => !left().length, 30_000),
  };
}
export type World = Awaited<ReturnType<typeof world>>;

/** Everything in the clone, with its branches and its index. */
export function stateOf(clone: string) {
  const own = (name: string) => fs.readFileSync(path.join(clone, ".git", name), "hex");
  return { files: everything(clone), index: own("index"), head: own("HEAD"), refs: git(clone, "for-each-ref") };
}

/** Leaves work in the clone that's staged, not staged and new. None of it may ever be installed or changed. */
export function unfinished(w: World) {
  git(w.clone, "switch", "-qc", "feature/mine");
  w.write(w.clone, { "ui/app.js": "staged\n" });
  git(w.clone, "add", "ui/app.js");
  w.write(w.clone, { "ui/app.js": "staged, and then more\n", "README.md": "UNFINISHED\n", "src/unfinished.ts": "new\n" });
  return stateOf(w.clone);
}
