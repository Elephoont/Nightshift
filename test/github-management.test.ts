import assert from "node:assert/strict";
import test from "node:test";
import { CONNECTIONS, type ConnectionContext } from "../src/connections.ts";
import { GITHUB_MANAGE, GITHUB_RESULT_LIMIT, formatGitHubResult, githubManagementAccess, manageGitHubRepo, parseGitHubRepo } from "../src/github-management.ts";
import { Runner, type RunnerDeps } from "../src/runner.ts";
import { Db } from "../src/store/db.ts";
import { Routines } from "../src/store/routines.ts";
import { tempPaths, until } from "./helpers.ts";

const repo = "Elephoont/Nightshift";
const token = "test-secret";
const access = () => ({ repo, token });
const sha = "a".repeat(40);

test("the GitHub tool uses live saved access and keeps credentials out of agent messages", async (t) => {
  const paths = tempPaths();
  const db = new Db(paths.db);
  t.after(() => db.close());
  const routines = new Routines(paths);
  const grant = { connections: [GITHUB_MANAGE], githubManageRepo: repo };
  const routine = routines.create({ name: "GitHub worker", ...grant }, "Check the repo");
  const { id } = routine;
  assert.throws(() => routines.change(id, { githubManageRepo: "owner/.." }), /owner\/repository/);
  let savedToken: string | null = token;
  const live = githubManagementAccess(db, routines, id, repo, () => savedToken);
  const connection = CONNECTIONS.find((item) => item.id === GITHUB_MANAGE)!;
  const tools = () => connection.tools({ githubManagement: live } as ConnectionContext);
  assert.deepEqual(tools(), []);
  db.setSetting("githubManagement", "yes");
  savedToken = null;
  assert.deepEqual(tools(), []);
  savedToken = token;
  routines.change(id, { githubManageRepo: null });
  assert.deepEqual(tools(), []);
  routines.change(id, { ...grant, connections: [] });
  assert.deepEqual(tools(), []);
  routines.change(id, grant);

  const [tool] = tools();
  assert.ok(!JSON.stringify(tool).includes(token));

  let requests = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${token}`);
    return ++requests === 1
      ? Response.json({ id: 42, echo: token, description: "large repository description ".repeat(1_000) })
      : new Response(token, { status: 403 });
  });
  const args = { operation: "read_repo" };
  const result = await tool.run(args);
  assert.ok(result.length <= GITHUB_RESULT_LIMIT);
  const compact = JSON.parse(result.split("\n")[1]);
  assert.equal(compact.shortened, true);
  assert.equal(compact.result.id, 42);
  assert.match(result, /\[redacted\]/);
  assert.ok(!result.includes(token));
  await assert.rejects(async () => tool.run(args), (error: Error) => {
    assert.match(error.message, /denied access/);
    assert.ok(!error.message.includes(token));
    return true;
  });
  db.setSetting("githubManagement", "no");
  await assert.rejects(async () => tool.run(args), /disabled/);
  db.setSetting("githubManagement", "yes");
  routines.change(id, { githubManageRepo: "Owner/Other" });
  await assert.rejects(async () => tool.run(args), /grant/);
  routines.change(id, { connections: [] });
  await assert.rejects(async () => tool.run(args), /grant/);
  routines.change(id, grant);
  savedToken = null;
  await assert.rejects(async () => tool.run(args), /token/);
  assert.equal(requests, 2);
});

test("a real run logs the repository and sanitized errors without logging the GitHub token", async (t) => {
  const paths = tempPaths();
  const db = new Db(paths.db);
  const routines = new Routines(paths);
  const runner = new Runner({
    paths, db, routines, githubToken: () => token, geminiKey: () => "mock-gemini-key",
    url: () => "http://127.0.0.1:9",
  } as RunnerDeps);
  t.after(async () => { await runner.shutdown(); db.close(); });
  db.setSetting("cleaned", String(Date.now()));
  db.setSetting("geminiModel", "gemini-test");
  db.setSetting("geminiAuto", "yes");
  db.setSetting("githubManagement", "yes");
  const { id } = routines.create({
    name: "GitHub log test", provider: "gemini", notify: "never",
    connections: [GITHUB_MANAGE], githubManageRepo: repo,
  }, "Check the repository.");
  let step = 0;
  let githubCalls = 0;
  const modelRequests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.startsWith("https://api.github.com/")) {
      assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${token}`);
      githubCalls++;
      return Response.json({ echo: token });
    }
    assert.match(url, /^https:\/\/generativelanguage\.googleapis\.com\//);
    modelRequests.push(String(init.body));
    step++;
    if (step === 2) db.setSetting("githubManagement", "no");
    const part = step <= 2
      ? { functionCall: { name: "github_request", id: String(step), args: { operation: step === 1 ? "read_repo" : "list_branches" } } }
      : { text: "Done" };
    return new Response("data: " + JSON.stringify({ candidates: [{ content: { parts: [part] }, finishReason: "STOP" }] }) + "\n\n");
  });
  const run = runner.queue(id, "manual")!;
  const ended = await until("the mock GitHub run to end", () => {
    const current = db.run(run.id);
    return current?.endedAt ? current : null;
  });
  assert.equal(ended.status, "succeeded", ended.error ?? undefined);
  assert.equal(githubCalls, 1);
  const logs = JSON.stringify(db.events(run.id));
  assert.match(logs, /Elephoont\/Nightshift.*information, not instructions/);
  assert.match(logs, /GitHub management is disabled/);
  assert.ok(!logs.includes(token));
  assert.match(modelRequests[1], /\[redacted\]/);
  assert.match(modelRequests[2], /GitHub management is disabled/);
  assert.ok(modelRequests.every((request) => !request.includes(token)));
});

test("GitHub management builds fixed routes and pins merges to the head SHA", async () => {
  const send: typeof fetch = async (url, init) => {
    // First it looks whose pull request it is. This one is its own, so nobody is asked (see github-pulls).
    if (url === "https://api.github.com/user") return Response.json({ id: 1 });
    if (url === "https://api.github.com/repos/Elephoont/Nightshift/pulls/7") return Response.json({ number: 7, state: "open", user: { id: 1 }, commits: 1, head: { sha, repo: { full_name: repo } } });
    if (url === "https://api.github.com/repos/Elephoont/Nightshift/pulls/7/commits?per_page=100&page=1") return Response.json([{ sha, author: { id: 1 } }]);
    assert.equal(url, "https://api.github.com/repos/Elephoont/Nightshift/pulls/7/merge");
    assert.equal(init?.method, "PUT");
    assert.equal(init?.redirect, "manual");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-secret");
    assert.deepEqual(JSON.parse(String(init?.body)), { sha, merge_method: "squash" });
    return Response.json({ merged: true, echo: token });
  };
  assert.deepEqual(await manageGitHubRepo(repo, access, "merge_pull", {
    number: 7, sha, method: "squash", path: "/repos/Elephoont/Nightshift-other",
  }, send), { merged: true, echo: "[redacted]" });
});

test("GitHub management refuses invalid repositories, parameters and operations before sending", async () => {
  let requests = 0;
  const send: typeof fetch = async () => {
    requests++;
    return Response.json({});
  };
  for (const invalid of ["Elephoont/..", "Elephoont/Nightshift%2Fother", "https://api.github.com/repos/Elephoont/Nightshift", "Elephoont/Nightshift\n"]) {
    assert.equal(parseGitHubRepo(invalid), undefined);
    await assert.rejects(manageGitHubRepo(invalid, access, "read_repo", {}, send), /Invalid approved/);
  }
  await assert.rejects(manageGitHubRepo(repo + "-other", access, "read_repo", {}, send), /grant/);
  await assert.rejects(manageGitHubRepo(repo, () => undefined, "read_repo", {}, send), /disabled/);
  await assert.rejects(manageGitHubRepo(repo, access, "read_pull", { number: "../2" }, send), /positive/);
  await assert.rejects(manageGitHubRepo(repo, access, "merge_pull", { number: 7, sha: "main" }, send), /full commit SHA/);
  for (const head of ["friend:feature:x", ":feature", "friend:", ":", "-friend:feature", "fri_end:feature", "fri.end:feature", "friend/app:feature", `${"f".repeat(40)}:feature`, "friend :feature", "friend: feature", "friend:my feature", "friend:a..b", "..:feature", "friend:/feature", "https://github.com/friend/app", "git@github.com:friend/app", "friend:feature\n", "", 7]) {
    await assert.rejects(manageGitHubRepo(repo, access, "create_pull", { title: "PR", head, base: "main" }, send), /Invalid GitHub/, String(head));
  }
  for (const base of ["friend:main", "Elephoont:main", "https://github.com/a/b", ""]) {
    await assert.rejects(manageGitHubRepo(repo, access, "create_pull", { title: "PR", head: "friend:feature", base }, send), /Invalid GitHub branch/, base);
  }
  await assert.rejects(manageGitHubRepo(repo, access, "update_pull", { number: 7, base: "friend:main" }, send), /Invalid GitHub branch/);
  await assert.rejects(manageGitHubRepo(repo, access, "delete_repo", {}, send), /Unsupported/);
  assert.equal(requests, 0);
});

test("GitHub management refuses redirects and hides credential-bearing errors", async () => {
  for (const [status, message] of [[302, /redirects/], [401, /rejected the token/],
    [403, /denied access/], [404, /could not find/]] as const) {
    let requests = 0;
    const send: typeof fetch = async (url, init) => {
      requests++;
      assert.equal(url, "https://api.github.com/repos/Elephoont/Nightshift");
      assert.equal(init?.redirect, "manual");
      return new Response(token, { status, headers: { location: "https://example.invalid/" } });
    };
    await assert.rejects(manageGitHubRepo(repo, access, "read_repo", {}, send), (error: Error) => {
      assert.doesNotMatch(error.message, /test-secret|example\.invalid/);
      assert.match(error.message, message);
      return true;
    });
    assert.equal(requests, 1);
  }
});

test("marking a draft ready resolves a repo-bound ID and rechecks access", async () => {
  for (const scenario of ["ready", "revoked", "wrong repository"]) {
    let requests = 0;
    const liveAccess = () => scenario === "revoked" && requests ? undefined : access();
    const send: typeof fetch = async (url, init) => {
      assert.equal(url, "https://api.github.com/graphql");
      assert.equal(init?.method, "POST");
      const body = JSON.parse(String(init?.body));
      if (++requests === 1) {
        assert.match(body.query, /^query NightshiftFindPull/);
        assert.deepEqual(body.variables, { owner: "Elephoont", repo: "Nightshift", number: 7 });
        return Response.json({ data: { repository: {
          nameWithOwner: scenario === "wrong repository" ? repo + "-other" : repo, pullRequest: { id: "PR_7" },
        } } });
      }
      assert.equal(scenario, "ready");
      assert.match(body.query, /^mutation NightshiftReadyPull/);
      assert.deepEqual(body.variables, { id: "PR_7" });
      return Response.json({ data: { markPullRequestReadyForReview: { pullRequest: { number: 7, isDraft: false } } } });
    };
    const result = manageGitHubRepo(repo, liveAccess, "ready_pull", { number: 7, id: "PR_unapproved" }, send);
    if (scenario === "ready") assert.deepEqual(await result, { number: 7, isDraft: false });
    else await assert.rejects(result, scenario === "revoked" ? /grant/ : /approved repository/);
    assert.equal(requests, scenario === "ready" ? 2 : 1);
  }
});

test("large pull pages keep every record's identity and report shortening and pagination", async () => {
  const pulls = Array.from({ length: 20 }, (_, index) => ({
    body: (token + '\\n"😀').repeat(3_500),
    number: index + 1,
    id: 1_000 + index,
    node_id: `PR_${index}`,
    head: { ref: "feature", sha },
    base: { ref: "main", sha: "b".repeat(40) },
  }));
  // Stay under the transport limit after JSON-escaping the page.
  const send: typeof fetch = async (url, init) => {
    assert.equal(url, "https://api.github.com/repos/Elephoont/Nightshift/pulls?per_page=20&page=2&state=open");
    assert.equal(init?.redirect, "manual");
    const next = `https://api.github.com/repositories/42/pulls?page=3&secret=${token}`;
    return Response.json(pulls, { headers: { link: `<${next}>; rel="next", <https://api.github.com/last>; rel="last"` } });
  };
  const output = formatGitHubResult(await manageGitHubRepo(repo, access, "list_pulls", {
    page: 2, state: "open", path: "/repos/Elephoont/Other",
  }, send));
  assert.ok(output.length <= GITHUB_RESULT_LIMIT);
  assert.doesNotMatch(output, /test-secret|repositories\/42/);
  const decoded = JSON.parse(output.split("\n")[1]);
  assert.equal(decoded.shortened, true);
  assert.deepEqual(decoded.result.pagination, { page: 2, perPage: 20, nextPage: 3 });
  assert.deepEqual(decoded.result.items.map(({ number, id, node_id, head, base }: typeof pulls[number]) =>
    ({ number, id, node_id, head, base })), pulls.map(({ number, id, node_id, head, base }) =>
    ({ number, id, node_id, head, base })));
});

test("large nested check results and escaped patch text share the aggregate bound", async () => {
  const large = '\u0000"\\😀'.repeat(20_000);
  const checks = { total_count: 20, check_runs: Array.from({ length: 20 }, (_, index) => ({
    output: { text: large.slice(0, 15_000) }, id: index + 1, head_sha: sha, status: "completed",
  })) };
  const send: typeof fetch = async (url) => {
    assert.equal(url, `https://api.github.com/repos/Elephoont/Nightshift/commits/${sha}/check-runs?per_page=20&page=1&filter=all`);
    return Response.json(checks);
  };
  const output = formatGitHubResult(await manageGitHubRepo(repo, access, "list_checks", { sha }, send));
  assert.ok(output.length <= GITHUB_RESULT_LIMIT);
  const decoded = JSON.parse(output.split("\n")[1]);
  assert.equal(decoded.shortened, true);
  assert.deepEqual(decoded.result.pagination, { page: 1, perPage: 20, nextPage: null });
  assert.equal(decoded.result.items.total_count, 20);
  assert.equal(decoded.result.items.check_runs.length, 20);
  assert.ok(decoded.result.items.check_runs.every((item: { head_sha: string }) => item.head_sha === sha));

  const patch = formatGitHubResult({ id: 42, filename: "src/main.ts", sha, patch: large });
  assert.ok(patch.length <= GITHUB_RESULT_LIMIT);
  const file = JSON.parse(patch.split("\n")[1]);
  assert.equal(file.shortened, true);
  assert.equal(file.result.filename, "src/main.ts");
  assert.equal(file.result.sha, sha);
  assert.match(file.result.patch, /…$/);
});

test("list filters and page sizes are validated without changing write state rules", async () => {
  let requests = 0;
  const send: typeof fetch = async (url) => {
    requests++;
    assert.equal(url, `https://api.github.com/repos/Elephoont/Nightshift/issues?per_page=1&page=1&state=${requests === 1 ? "all" : "closed"}`);
    return Response.json([{ number: 48 }]);
  };
  for (const state of [undefined, "closed"]) {
    const output = formatGitHubResult(await manageGitHubRepo(repo, access, "list_issues", {
      per_page: 1, state,
    }, send));
    assert.deepEqual(JSON.parse(output.split("\n")[1]), {
      pagination: { page: 1, perPage: 1, nextPage: null }, items: [{ number: 48 }],
    });
  }
  await assert.rejects(manageGitHubRepo(repo, access, "list_issues", { state: "open&page=7" }, send), /list state/);
  await assert.rejects(manageGitHubRepo(repo, access, "list_pulls", { per_page: 21 }, send), /page size/);
  await assert.rejects(manageGitHubRepo(repo, access, "list_pulls", { page: 0 }, send), /positive/);
  await assert.rejects(manageGitHubRepo(repo, access, "update_issue", { number: 48, state: "all" }, send), /state/);
  assert.equal(requests, 2);
});

function restGitHubFixtures() {
  const api = `https://api.github.com/repos/${repo}`;
  const profile = "https://api.github.com/users/octocat";
  const user = {
    login: "octocat", id: 583231, node_id: "MDQ6VXNlcjU4MzIzMQ==",
    avatar_url: "https://avatars.githubusercontent.com/u/583231?v=4", gravatar_id: "",
    url: profile, html_url: "https://github.com/octocat", followers_url: profile + "/followers",
    following_url: profile + "/following{/other_user}", gists_url: profile + "/gists{/gist_id}",
    starred_url: profile + "/starred{/owner}{/repo}", subscriptions_url: profile + "/subscriptions",
    organizations_url: profile + "/orgs", repos_url: profile + "/repos",
    events_url: profile + "/events{/privacy}", received_events_url: profile + "/received_events",
    type: "User", user_view_type: "public", site_admin: false,
  };
  const baseSha = "b".repeat(40);
  const body = token.padEnd(60_000, "x");
  const issues = Array.from({ length: 20 }, (_, index) => {
    const number = index + 1;
    const url = `${api}/issues/${number}`;
    return {
      url, repository_url: api, labels_url: url + "/labels{/name}", comments_url: url + "/comments",
      events_url: url + "/events", html_url: `https://github.com/${repo}/issues/${number}`,
      id: 1_000 + index, node_id: `I_${number}`, number, title: `Issue or pull ${number}`, user,
      labels: [], state: "open", locked: false, assignee: null, assignees: [], milestone: null,
      comments: 0, created_at: "2026-12-31T00:00:00Z", updated_at: "2026-12-31T00:00:00Z",
      closed_at: null, author_association: "MEMBER",
      ...(index % 2 === 0 && { pull_request: {
        url: `${api}/pulls/${number}`, html_url: `https://github.com/${repo}/pull/${number}`,
        diff_url: `https://github.com/${repo}/pull/${number}.diff`,
        patch_url: `https://github.com/${repo}/pull/${number}.patch`, merged_at: null,
      } }),
      body,
    };
  });
  const pulls = issues.map(({ id, node_id, number, state, title }, index) => {
    const url = `${api}/pulls/${number}`;
    return {
      url, id, node_id, html_url: `https://github.com/${repo}/pull/${number}`,
      diff_url: `https://github.com/${repo}/pull/${number}.diff`,
      patch_url: `https://github.com/${repo}/pull/${number}.patch`,
      issue_url: `${api}/issues/${number}`, number, state, locked: false, title, user, body,
      created_at: "2026-12-31T00:00:00Z", updated_at: "2026-12-31T00:00:00Z", closed_at: null,
      merged_at: null, merge_commit_sha: null, assignee: null, assignees: [], requested_reviewers: [],
      labels: [], milestone: null, draft: index % 2 === 0, commits_url: url + "/commits",
      review_comments_url: url + "/comments", comments_url: `${api}/issues/${number}/comments`,
      statuses_url: `${api}/statuses/${sha}`,
      head: { label: "octocat:feature", ref: "f".repeat(120), sha, user, repo: { full_name: repo, url: api } },
      base: { label: "octocat:main", ref: "main", sha: baseSha, user, repo: { full_name: repo, url: api } },
      author_association: "MEMBER",
    };
  });
  return { issues, pulls, baseSha };
}

async function shortenedGitHubResult(operation: string, fixture: unknown) {
  const output = formatGitHubResult(await manageGitHubRepo(repo, access, operation, { number: 1 },
    async () => Response.json(fixture)));
  assert.ok(output.length <= GITHUB_RESULT_LIMIT);
  assert.ok(!output.includes(token));
  const decoded = JSON.parse(output.split("\n")[1]);
  assert.equal(decoded.shortened, true);
  return decoded;
}

test("shortened REST issue pages distinguish issues from pull requests", async () => {
  const { issues } = restGitHubFixtures();
  const { result } = await shortenedGitHubResult("list_issues", issues);
  assert.deepEqual(result.items.map((item: typeof issues[number]) =>
    [item.number, item.state, item.title, Object.hasOwn(item, "pull_request")]),
  issues.map((item) => [item.number, item.state, item.title, Object.hasOwn(item, "pull_request")]));
});

test("shortened REST pull pages retain draft flags and both full commit SHAs", async () => {
  const { pulls, baseSha } = restGitHubFixtures();
  const { result } = await shortenedGitHubResult("list_pulls", pulls);
  assert.deepEqual(result.items.map((item: typeof pulls[number]) => [item.number, item.draft]),
    pulls.map((item) => [item.number, item.draft]));
  assert.deepEqual(result.items.map((item: typeof pulls[number]) => [item.head.sha, item.base.sha]),
    pulls.map(() => [sha, baseSha]));
});

test("a long REST pull body leaves room for all merge decision fields", async () => {
  const { pulls } = restGitHubFixtures();
  const pull = { ...pulls[0], merged: false, mergeable: true, mergeable_state: "clean" };
  const { result } = await shortenedGitHubResult("read_pull", pull);
  assert.deepEqual([result.draft, result.mergeable, result.mergeable_state], [true, true, "clean"]);
  assert.equal(result.head.sha, sha);
});

test("a long REST branch ref does not displace the head SHA", async () => {
  const { pulls } = restGitHubFixtures();
  const { result } = await shortenedGitHubResult("read_pull", pulls[0]);
  assert.equal(result.head.sha, sha);
});

test("shortened results warn agents against rewriting incomplete bodies", async () => {
  const { issues } = restGitHubFixtures();
  const { warning } = await shortenedGitHubResult("read_issue", issues[0]);
  assert.match(warning, /Do not rewrite a body from a shortened result/);
  const connection = CONNECTIONS.find((item) => item.id === GITHUB_MANAGE)!;
  const [tool] = connection.tools({ githubManagement: access } as ConnectionContext);
  assert.match(tool.description, /Do not rewrite a body from a shortened result/);
});

test("full REST comment and pull file pages keep excerpts ahead of incidental metadata", async () => {
  const api = 'https://api.github.com/repos/' + repo;
  const comments = Array.from({ length: 20 }, (_, i) => ({
    url: api + '/issues/comments/' + (i + 100),
    html_url: 'https://github.com/' + repo + '/issues/7#issuecomment-' + (i + 100),
    issue_url: api + '/issues/7',
    id: i + 100, node_id: 'IC_' + i,
    user: { login: 'octocat', id: 1, avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4' },
    reactions: { url: api + '/issues/comments/' + (i + 100) + '/reactions', total_count: 1, '+1': 1 },
    created_at: '2027-01-01T12:00:00Z', updated_at: '2027-01-01T12:00:00Z',
    body: ('Comment ' + i + ' with details, quotes " and emoji 😀.\n').repeat(140),
  }));
  const files = Array.from({ length: 20 }, (_, i) => ({
    sha, filename: 'src/feature-' + i + '.ts', status: 'modified',
    additions: 210, deletions: 10, changes: 220,
    blob_url: 'https://github.com/' + repo + '/blob/main/src/feature-' + i + '.ts',
    raw_url: 'https://github.com/' + repo + '/raw/main/src/feature-' + i + '.ts',
    contents_url: api + '/contents/src/feature-' + i + '.ts?ref=' + sha,
    ...(i !== 19 && { patch: '@@ -1,10 +1,210 @@\n' + '+export const example = "new";\n'.repeat(210) }),
  }));
  const commentPage = await shortenedGitHubResult("list_comments", comments);
  assert.deepEqual(commentPage.result.items.map((item: typeof comments[number]) => item.id), comments.map(item => item.id));
  commentPage.result.items.forEach((item: typeof comments[number], i: number) => assert.match(item.body, new RegExp('^Comment ' + i + ' ')));
  const filePage = await shortenedGitHubResult("list_pull_files", files);
  assert.deepEqual(filePage.result.items.map((item: typeof files[number]) => [item.filename, item.sha]),
    files.map(item => [item.filename, item.sha]));
  filePage.result.items.slice(0, 19).forEach((item: typeof files[number]) => assert.match(item.patch!, /^@@ -1,10/));
  assert.equal(filePage.result.items[19].patchAvailable, false);
});

test("GitHub text reads reassemble redacted text and keep each chunk bounded", async () => {
  const source = "x".repeat(1799) + '😀' + ('\u0000\n"\\😀' + token).repeat(1_500);
  for (const operation of ["read_comment_body", "read_pull_file_patch"]) {
    const patch = operation === "read_pull_file_patch";
    const filename = "src/file with spaces.ts";
    const args = { number: 7, comment: 456, filename, page: 2, per_page: 1 };
    const path = patch ? "/pulls/7/files?per_page=1&page=2" : "/issues/comments/456";
    let current = source;
    const send: typeof fetch = async (url, init) => {
      assert.equal(url, 'https://api.github.com/repos/' + repo + path);
      assert.equal(init?.method, "GET");
      return Response.json(patch ? [{ filename, patch: current }] : { body: current });
    };
    const read = async (offset: number, revision?: string) => {
      const result = formatGitHubResult(await manageGitHubRepo(repo, access, operation, { ...args, offset, revision }, send));
      assert.ok(result.length <= GITHUB_RESULT_LIMIT);
      const chunk = JSON.parse(result.split("\n")[1]) as { text: string; nextOffset: number | null; revision: string };
      assert.equal(typeof chunk.text, "string");
      return chunk;
    };
    const first = await read(0);
    assert.equal(first.nextOffset, 1799);
    let chunk = first;
    let joined = chunk.text;
    while (chunk.nextOffset !== null) {
      chunk = await read(chunk.nextOffset, chunk.revision);
      joined += chunk.text;
    }
    assert.equal(joined, source.replaceAll(token, "[redacted]"));
    current += "edited";
    await assert.rejects(read(first.nextOffset!, first.revision), /text changed/);
    await assert.rejects(manageGitHubRepo(repo, () => ({ repo: repo + "-other", token }), operation, args,
      async () => assert.fail("Changed grants must stop the request")), /grant/);
  }
});

test("a single-file page recovers an exact long filename and its patch", async () => {
  const filename = "src/" + "generated-components-for-regional-account-settings/".repeat(13) + "index.ts";
  const patch = "@@ -0,0 +1,450 @@\n" + '+export const label = "Example 😀";\n'.repeat(450);
  const target = { filename, sha, status: "added", patch };
  const files = Array.from({ length: 20 }, (_, i) => i === 0 ? target : { ...target, filename: `src/file-${i}.ts` });
  const pullFilesRoute = `https://api.github.com/repos/${repo}/pulls/7/files`;
  const original = { number: 7, page: 2, per_page: 20 };
  const single = { ...original, page: (original.page - 1) * original.per_page + 1, per_page: 1 };
  const send: typeof fetch = async (url, init) => {
    assert.equal(init?.method, "GET");
    if (url === pullFilesRoute + "?per_page=20&page=2") return Response.json(files);
    assert.equal(url, pullFilesRoute + "?per_page=1&page=21");
    return Response.json([target]);
  };
  type FileList = { items: { filename?: string }[] };
  type Chunk = { text: string; nextOffset: number | null; revision: string };
  const read = async <T>(operation: string, args: Record<string, unknown>): Promise<T> => {
    const output = formatGitHubResult(await manageGitHubRepo(repo, access, operation, args, send));
    assert.ok(output.length <= GITHUB_RESULT_LIMIT);
    const parsed = JSON.parse(output.split("\n")[1]);
    return parsed.shortened ? parsed.result : parsed;
  };
  const fullPage = await read<FileList>("list_pull_files", original);
  assert.equal(fullPage.items.length, 20);
  assert.equal(fullPage.items[0].filename, undefined);
  const singlePage = await read<FileList>("list_pull_files", single);
  const recovered = singlePage.items[0].filename;
  assert.equal(recovered, filename);
  const args = { ...single, filename: recovered };
  let chunk = await read<Chunk>("read_pull_file_patch", args);
  assert.notEqual(chunk.nextOffset, null);
  let joined = chunk.text;
  while (chunk.nextOffset !== null) {
    chunk = await read<Chunk>("read_pull_file_patch", { ...args, offset: chunk.nextOffset, revision: chunk.revision });
    joined += chunk.text;
  }
  assert.equal(joined, patch);
});

test("pull file continuation identifies patches GitHub omitted", async () => {
  const send: typeof fetch = async () => Response.json([{ filename: "image.png", sha }]);
  await assert.rejects(manageGitHubRepo(repo, access, "read_pull_file_patch", { number: 7, filename: "image.png" }, send),
    /GitHub omitted the patch/);
  await assert.rejects(manageGitHubRepo(repo, access, "read_pull_file_patch", { number: 7, filename: "../other" }, send),
    /did not return that filename/);
});


