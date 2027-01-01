// Publishing a tested version as a GitHub release, against a pretend GitHub that remembers what was done to it.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { APP_ROOT } from "../src/config.ts";
import { CONNECTIONS, type ConnectionContext } from "../src/connections.ts";
import { GITHUB_MANAGE, manageGitHubRepo } from "../src/github-management.ts";
import type { KeptRelease, Release } from "../src/release-publish.ts";
import { ASSET, SMOKE } from "../src/release-update.ts";

const repo = "octocat/Nightshift";
const token = "test-secret";
const commit = "a".repeat(40);
const treeSha = "b".repeat(40);
const version = "9.9.8";
const access = () => ({ repo, token });
const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const blob = (text: string | Buffer) => createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest("hex");

const FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "nightshift-personal", version }), LICENSE: "the license\n", "src/main.ts": "one\ntwo\n",
  "install.cmd": "@echo off\r\npause\r\n", [SMOKE]: "smoke\n",
};

function kept(files = FILES): KeptRelease {
  const data = Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, Buffer.from(text).toString("base64")]))));
  return { version, digest: sha256(data), data };
}

interface Entry { path: string; mode: string; type: string; sha: string }

/** What Git has: text files with LF, whatever they have on the PC, and files that aren't part of a release. */
const TREE: Entry[] = [
  ...Object.entries(FILES).map(([name, text]) => ({ path: name, mode: "100644", type: "blob", sha: blob(text.replaceAll("\r\n", "\n")) })),
  { path: "src", mode: "040000", type: "tree", sha: "c".repeat(40) },
  ...[".github/workflows/ci.yml", "docs/index.md", "test/other.test.ts"].map((name) => ({ path: name, mode: "100644", type: "blob", sha: blob(name) })),
];

function gitHub() {
  const state = {
    status: "behind", tree: TREE, truncated: false, releases: [] as Release[], tags: {} as Record<string, string>,
    /** Each call, such as "POST /releases". */
    calls: [] as string[],
    /** Called before a request is answered. It can break it or change what's there. */
    before: null as ((call: string) => void | Response) | null,
    /** What arrived of an upload. */
    received: (data: Buffer) => data,
  };
  let nextId = 100;
  const json = (value: unknown, status = 200) => Response.json(value, { status });
  const send: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const upload = url.hostname === "uploads.github.com";
    assert.ok(url.protocol === "https:" && (upload || url.hostname === "api.github.com"), url.href);
    assert.equal(init?.redirect, "manual");
    assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${token}`);
    const root = `/repos/${repo}`;
    assert.ok(url.pathname === root || url.pathname.startsWith(`${root}/`), url.href);
    const route = url.pathname.slice(root.length);
    const call = `${method} ${route}`;
    state.calls.push(call);
    const broken = state.before?.(call);
    if (broken) return broken;
    const read = () => JSON.parse(String(init?.body));

    if (call === "GET ") return json({ default_branch: "main", echo: token });
    if (call === `GET /compare/main...${commit}`) return json({ status: state.status });
    if (call === `GET /git/commits/${commit}`) return json({ sha: commit, tree: { sha: treeSha } });
    if (call === `GET /git/trees/${treeSha}`) return json({ truncated: state.truncated, tree: state.tree });
    const tag = /^GET \/git\/ref\/tags\/(.+)$/.exec(call)?.[1];
    if (tag) return state.tags[tag] ? json({ object: { type: "commit", sha: state.tags[tag] } }) : json({}, 404);
    if (call === "GET /releases") return json(state.releases.slice((Number(url.searchParams.get("page")) - 1) * 20, Number(url.searchParams.get("page")) * 20));
    if (call === "POST /releases") {
      const made: Release = { id: nextId++, assets: [], ...read() };
      state.releases.push(made);
      return json(made, 201);
    }
    const asset = /^DELETE \/releases\/assets\/(\d+)$/.exec(call)?.[1];
    if (asset) {
      for (const r of state.releases) r.assets = r.assets.filter((a) => a.id !== Number(asset));
      return new Response(null, { status: 204 });
    }
    const [, id, more] = /^\w+ \/releases\/(\d+)(\/assets)?$/.exec(call) ?? [];
    const found = state.releases.find((r) => r.id === Number(id));
    if (!found) return json({}, 404);
    if (more) {
      assert.ok(upload && method === "POST" && url.searchParams.get("name") === ASSET);
      assert.equal(found.draft, true, "nothing is uploaded to a published release");
      const sent = Buffer.from(init?.body as Uint8Array);
      const data = state.received(sent);
      const whole = data.length === sent.length;
      found.assets.push({ id: nextId++, name: ASSET, state: whole ? "uploaded" : "starter", size: data.length, digest: whole ? `sha256:${sha256(data)}` : null });
      if (!whole) throw new TypeError(`socket hang up, sent ${token}`);
      return json(found.assets.at(-1), 201);
    }
    if (method === "PATCH") {
      const { make_latest: _, ...change } = read();
      Object.assign(found, change, { latest: read().make_latest });
      if (!found.draft) state.tags[found.tag_name] ??= found.target_commitish!;
    }
    return json(found);
  };
  const publish = (from: KeptRelease | (() => KeptRelease) = kept(), args: Record<string, unknown> = {}, may: typeof access | (() => undefined) = access, to = repo) =>
    manageGitHubRepo(to, may, "publish_release", { version, sha: commit, body: "What's new", ...args }, send, typeof from === "function" ? from : () => from) as Promise<any>;
  const wrote = () => state.calls.filter((c) => !c.startsWith("GET "));
  return { state, send, publish, wrote };
}

/** Says why it failed, and that it didn't say the token. */
async function refusal(asked: Promise<unknown>): Promise<string> {
  const message = await asked.then(() => assert.fail("It should have been refused"), (e: Error) => e.message);
  assert.ok(!message.includes(token), message);
  return message;
}

test("a tested version is published once, with exactly the tested file", async () => {
  const { state, publish, wrote } = gitHub();
  const file = kept();
  const result = await publish(file);
  assert.deepEqual([result.published, result.alreadyThere, result.commit, result.digest], [true, false, commit, `sha256:${file.digest}`]);
  assert.ok(!JSON.stringify(result).includes(token));
  assert.equal(state.releases.length, 1);
  const [made] = state.releases as (Release & { latest: string })[];
  assert.deepEqual([made.tag_name, made.name, made.draft, made.target_commitish, made.body, made.latest], [`v${version}`, `Nightshift ${version}`, false, commit, "What's new", "true"]);
  assert.deepEqual(made.assets.map((a) => [a.name, a.digest, a.size]), [[ASSET, `sha256:${file.digest}`, file.data.length]]);
  assert.deepEqual(wrote(), ["POST /releases", `POST /releases/${made.id}/assets`, `PATCH /releases/${made.id}`], "a draft first, and only published with its file");

  state.calls = [];
  const again = await publish(file);
  assert.deepEqual([again.published, again.alreadyThere, again.release.id], [true, true, made.id]);
  assert.deepEqual(wrote(), [], "a second call changes nothing");

  // The same version with another file never replaces what people may have downloaded.
  const license = "another license\n";
  state.tree = TREE.map((t) => (t.path === "LICENSE" ? { ...t, sha: blob(license) } : t));
  assert.match(await refusal(publish(kept({ ...FILES, LICENSE: license }))), /published already, with another file/);
  assert.deepEqual(wrote(), []);
});

test("an older version that is published later isn't the latest release", async () => {
  const { state, publish } = gitHub();
  state.releases = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, tag_name: i === 24 ? "v9.10.0" : `v1.0.${i}`, name: null, draft: false, prerelease: false, assets: [] }));
  await publish();
  assert.equal((state.releases.at(-1) as Release & { latest: string }).latest, "false");
});

test("nothing is published unless the commit is on main and has the tested files", async () => {
  const change = (name: string, to: Partial<Entry> | null) => TREE.flatMap((t) => (t.path !== name ? [t] : to ? [{ ...t, ...to }] : []));
  const extra = { path: "src/new.ts", mode: "100644", type: "blob", sha: blob("new") };
  const cases: [string, Partial<ReturnType<typeof gitHub>["state"]>, RegExp][] = [
    ["a commit that's ahead of main", { status: "ahead" }, /isn't on main/],
    ["a commit on another branch", { status: "diverged" }, /isn't on main/],
    ["a changed file", { tree: change("src/main.ts", { sha: blob("one\n2\n") }) }, /src\/main\.ts is different/],
    ["a file that's missing in the commit", { tree: change("LICENSE", null) }, /LICENSE isn't in the commit/],
    ["a file that wasn't tested", { tree: [...TREE, extra] }, /src\/new\.ts is only in the commit/],
    ["a link instead of a file", { tree: change("src/main.ts", { mode: "120000" }) }, /src\/main\.ts is different/],
    ["a submodule that wasn't tested", { tree: [...TREE, { path: "src/module", mode: "160000", type: "commit", sha: commit }] }, /src\/module is only in the commit/],
    ["a list of files that isn't complete", { truncated: true }, /didn't return all files/],
    ["a tag on another commit", { tags: { [`v${version}`]: "d".repeat(40) } }, /already stands for another commit/],
    ["a draft by someone else", { releases: [{ id: 1, tag_name: `v${version}`, name: "My own notes", draft: true, prerelease: false, assets: [] }] }, /that Nightshift didn't make/],
  ];
  for (const [what, given, expected] of cases) {
    const { state, publish, wrote } = gitHub();
    Object.assign(state, given);
    assert.match(await refusal(publish()), expected, what);
    assert.deepEqual(wrote(), [], what);
  }
  const many = gitHub();
  many.state.tree = [...TREE, ...Array.from({ length: 30 }, (_, i) => ({ ...extra, path: `src/n${i}.ts` }))];
  assert.match(await refusal(many.publish()), /, and 10 more\./);
});

test("nothing is asked of GitHub without the grant, the tested file or valid words", async () => {
  const { state, publish } = gitHub();
  const failed = () => { throw new Error("didn't pass its own test"); };
  assert.match(await refusal(publish(failed)), /didn't pass/);
  assert.match(await refusal(publish(kept(), {}, () => undefined)), /disabled/);
  assert.match(await refusal(publish(kept(), {}, access, "octocat/Other")), /grant/);
  for (const [args, expected] of [[{ sha: "main" }, /full commit SHA/], [{ version: "9.9" }, /like 1\.2\.3/], [{ version: "../x" }, /like 1\.2\.3/], [{ body: " " }, /needs notes/], [{ body: undefined }, /release notes/]] as const) {
    assert.match(await refusal(publish(kept(), args)), expected);
  }
  assert.deepEqual(state.calls, []);
  assert.match(await refusal(publish({ ...kept(), version: "9.9.7" })), /isn't version 9\.9\.7/);
  assert.deepEqual(state.calls, []);
});

test("an upload that's cut off is finished by the next call, in the same release", async () => {
  const { state, publish } = gitHub();
  const file = kept();
  state.received = (data) => data.subarray(0, data.length / 2);
  assert.match(await refusal(publish(file)), /could not be reached.*Nothing is published.*same call goes on/);
  assert.deepEqual(state.releases.map((r) => [r.draft, r.assets[0].state]), [[true, "starter"]]);

  state.received = (data) => data;
  const result = await publish(file);
  assert.equal(result.alreadyThere, false);
  assert.equal(state.releases.length, 1);
  assert.deepEqual([state.releases[0].draft, state.releases[0].assets.map((a) => a.digest)], [false, [`sha256:${file.digest}`]]);
});

test("a call that stops anywhere leaves one release, and nothing wrong is published", async () => {
  // Each request that changes something is lost once, before or after GitHub did it.
  for (const lost of ["POST /releases", "POST /releases/100/assets", "PATCH /releases/100"]) for (const when of ["before", "after"]) {
    const { state, send, wrote } = gitHub();
    const file = kept();
    let once = false;
    const flaky: typeof fetch = async (input, init) => {
      const hit = !once && `${init?.method} ${new URL(String(input)).pathname.slice(`/repos/${repo}`.length)}` === lost;
      if (hit) once = true;
      if (hit && when === "before") throw new TypeError("network");
      const response = await send(input, init);
      if (hit) throw new TypeError("network");
      return response;
    };
    const publish = () => manageGitHubRepo(repo, access, "publish_release", { version, sha: commit, body: "x" }, flaky, () => file) as Promise<any>;
    const message = await refusal(publish());
    assert.match(message, lost.startsWith("PATCH") ? /isn't certain/ : /Nothing is published/, `${lost} ${when}`);
    assert.equal((await publish()).published, true);
    assert.deepEqual(state.releases.map((r) => [r.draft, r.assets.length, r.assets[0].digest]), [[false, 1, `sha256:${file.digest}`]], `${lost} ${when}`);
    assert.ok(!wrote().some((c) => c.startsWith("DELETE")), "a whole file is never uploaded twice");
  }
});

test("a draft is only published while it's as Nightshift left it, and while access lasts", async () => {
  const wrong = gitHub();
  wrong.state.before = (call) => {
    if (call === "GET /releases/100" && wrong.state.releases[0].assets.length) wrong.state.releases[0].assets[0].digest = `sha256:${"0".repeat(64)}`;
  };
  assert.match(await refusal(wrong.publish()), /doesn't have the same file.*Nothing is published/);
  assert.equal(wrong.state.releases[0].draft, true);

  const extra = gitHub();
  extra.state.releases = [{ id: 7, tag_name: `v${version}`, name: `Nightshift ${version}`, draft: true, prerelease: false, assets: [{ id: 8, name: "other.exe", state: "uploaded" }] }];
  assert.match(await refusal(extra.publish()), /didn't put there: other\.exe/);
  assert.deepEqual(extra.wrote(), []);

  const revoked = gitHub();
  const may = () => (revoked.state.calls.some((c) => c.startsWith("POST ")) ? undefined : access());
  assert.match(await refusal(revoked.publish(kept(), {}, may as typeof access)), /disabled/);
  assert.deepEqual(revoked.wrote(), ["POST /releases"]);

  const denied = gitHub();
  denied.state.before = (call) => (call === "POST /releases" ? new Response(token, { status: 403 }) : undefined);
  assert.match(await refusal(denied.publish()), /write access to Contents.*Nothing is published/);

  const moved = gitHub();
  moved.state.before = (call) => (call.endsWith("/assets") ? new Response(null, { status: 307, headers: { location: "https://example.invalid/" } }) : undefined);
  const message = await refusal(moved.publish());
  assert.match(message, /redirects are refused/);
  assert.doesNotMatch(message, /example\.invalid/);
});

test("two calls at the same time make one release", async () => {
  const { state, publish } = gitHub();
  const [first, second] = await Promise.allSettled([publish(), publish()]);
  assert.deepEqual([first.status, second.status], ["fulfilled", "rejected"]);
  assert.match(String((second as PromiseRejectedResult).reason), /being published right now/);
  assert.equal(state.releases.length, 1);
});

test("releases and labels have fixed routes and short answers", async () => {
  const asked: unknown[] = [];
  const r = { id: 5, tag_name: "v1.0.0", name: "One", draft: false, prerelease: false, body: "Notes", upload_url: "https://uploads.github.com/x", author: { login: "octocat" }, assets: [{ id: 6, name: ASSET, state: "uploaded", size: 3, digest: "sha256:x", uploader: { login: "octocat" } }] };
  const send: typeof fetch = async (url, init) => {
    asked.push([String(url).replace(`https://api.github.com/repos/${repo}`, ""), init?.method, init?.body ? JSON.parse(String(init.body)) : null]);
    return Response.json(String(url).includes("/releases?") ? [r] : r);
  };
  const use = (operation: string, args: Record<string, unknown> = {}) => manageGitHubRepo(repo, access, operation, args, send) as Promise<any>;
  const listed = await use("list_releases");
  assert.deepEqual(listed.items.map((i: any) => [i.id, i.assets[0].digest, i.body, "author" in i, "upload_url" in i, "uploader" in i.assets[0]]), [[5, "sha256:x", "Notes", false, false, false]]);
  assert.equal((await use("read_release", { release: 5 })).tag_name, "v1.0.0");
  await use("list_labels");
  await use("create_label", { name: "bug", color: "ff0000", description: "Broken" });
  await use("set_labels", { number: 7, labels: ["bug", "ui"] });
  await use("set_labels", { number: 7, labels: [] });
  assert.deepEqual(asked, [
    ["/releases?per_page=20&page=1", "GET", null], ["/releases/5", "GET", null], ["/labels?per_page=20&page=1", "GET", null],
    ["/labels", "POST", { name: "bug", color: "ff0000", description: "Broken" }],
    ["/issues/7/labels", "PUT", { labels: ["bug", "ui"] }], ["/issues/7/labels", "PUT", { labels: [] }],
  ]);
  for (const [operation, args] of [["read_release", { release: "latest" }], ["create_label", { name: " " }], ["create_label", { name: "x", color: "#ff0000" }], ["set_labels", { number: 7, labels: "bug" }], ["set_labels", { number: 7, labels: [1] }], ["delete_release", { release: 5 }]] as const) {
    await assert.rejects(use(operation, args), /positive|label|Unsupported/i, operation);
  }
  assert.equal(asked.length, 6);
});

test("the tool offers publishing and hands over only what Nightshift kept", async (t) => {
  const connection = CONNECTIONS.find((c) => c.id === GITHUB_MANAGE)!;
  const asked: string[] = [];
  const mock = gitHub();
  t.mock.method(globalThis, "fetch", mock.send);
  const [tool] = connection.tools({ githubManagement: access, keptRelease: (v: string) => (asked.push(v), kept()) } as unknown as ConnectionContext);
  assert.match(JSON.stringify(tool.inputSchema), /"publish_release"/);
  const output = await tool.run({ operation: "publish_release", version, sha: commit, body: "x" });
  assert.match(output, /"published":true/);
  assert.ok(!output.includes(token));
  assert.deepEqual(asked, [version]);
  const [none] = connection.tools({ githubManagement: access } as ConnectionContext);
  await assert.rejects(async () => none.run({ operation: "publish_release", version, sha: commit, body: "x" }), /keeps no tested versions/);
});

test("the license is the GNU GPL, version 3, word for word", (t) => {
  const file = path.join(APP_ROOT, "LICENSE");
  // Versions before 1.18.44 leave it out of the copy they test.
  if (!fs.existsSync(file)) return t.skip("The version that made this copy doesn't know about the license");
  assert.equal(blob(fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n")), "f288702d2fa16d3cdf0035b15a9fcbc552cd88e7");
  const [manifest, lock] = ["package.json", "package-lock.json"].map((name) => JSON.parse(fs.readFileSync(path.join(APP_ROOT, name), "utf8")));
  assert.deepEqual([manifest.license, lock.packages[""].license], ["GPL-3.0-only", "GPL-3.0-only"]);
});
