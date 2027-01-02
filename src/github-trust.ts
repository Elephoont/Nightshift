// Whose words on GitHub an AI may read. The user keeps one list for each repository, by account number, because a name
// can change hands. Triggers, the GitHub tool and the ideas board all ask here before a text goes to a model, and they ask
// again for each request, so taking someone off the list counts at once.
//
// What can't be checked is left out. The agent only learns how much that is, and the numbers of issues and pull requests,
// never a title, name, branch, file name or anything else that the person chose.
//
// Being on the list only means that an AI may read it. It allows no merge and runs no code. Names of branches and labels
// in the repository itself aren't checked, because only people who may write to it can make those.
import type { Db } from "./store/db.ts";
import { ValidationError } from "./store/validate.ts";

const KEY = "githubTrust";
/** People to suggest, for each repository. The newest stay, so a flood can't fill the page. */
const MOST_SEEN = 20;
const MOST_IGNORED = 500;
/** GitHub's own account, which commits what's merged or edited on its pages. */
const WEB_FLOW = 19_864_447;
/** GitHub lists no more commits of a pull request than this. */
const MOST_COMMITS = 250;
const AT_ONCE = 100;
const WHERE = "Only the user can change who's trusted, under Settings, GitHub.";

export interface Person {
  id: number;
  login: string;
  at: number;
}

interface Seen extends Person {
  /** What they did, in Nightshift's words. */
  did: string;
}

interface List {
  repo: string;
  people: Person[];
  seen: Seen[];
  /** Names in lower case. They aren't suggested again. */
  ignored: string[];
}

interface Kept {
  /** Null until the user has decided, on an installation whose routines read GitHub already. It goes on as it was. */
  on: boolean | null;
  lists: Record<string, List>;
}

interface Account {
  id?: unknown;
  login?: unknown;
  type?: unknown;
}

const load = (db: Db): Kept => JSON.parse(db.setting(KEY) || '{"on":null,"lists":{}}');
const save = (db: Db, kept: Kept) => db.setSetting(KEY, JSON.stringify(kept));
const listOf = (kept: Kept, repo: string): List => kept.lists[repo.toLowerCase()] ?? { repo, people: [], seen: [], ignored: [] };
const change = (db: Db, repo: string, to: (list: List) => List) => {
  const kept = load(db);
  kept.lists[repo.toLowerCase()] = to(listOf(kept, repo));
  save(db, kept);
};

/** Whether only trusted people's words reach an AI. */
export const trustIsOn = (db: Db): boolean => load(db).on === true;
export const trustSetting = (db: Db): boolean | null => load(db).on;
export const setTrust = (db: Db, on: boolean): void => save(db, { ...load(db), on });
export const isTrusted = (db: Db, repo: string, id: unknown): boolean => typeof id === "number" && listOf(load(db), repo).people.some((p) => p.id === id);
export const trustedRepos = (db: Db): string[] => Object.values(load(db).lists).map((l) => l.repo);

/** Once, on the first start with this: it's on for everyone whose routines don't read GitHub yet, and the others are asked. */
export function settleTrust(db: Db, readsGitHub: boolean): void {
  if (db.setting(KEY)) return;
  db.transaction(() => {
    save(db, { on: readsGitHub ? null : true, lists: {} });
    if (readsGitHub) db.addInbox(null, "message", "Choose whose words on GitHub your routines may read", "What people write on GitHub can try to mislead an AI. Nightshift can now leave out everything from people you haven't trusted, before a routine sees it.\n\nYour routines read GitHub already, so nothing changes until you turn it on. Under **Settings**, **Connections**, **GitHub**, trust the people you work with first, and then turn it on.");
  });
}

export function trustPerson(db: Db, repo: string, { id, login }: { id: number; login: string }): void {
  change(db, repo, (l) => ({ ...l, people: [...l.people.filter((p) => p.id !== id), { id, login, at: Date.now() }], seen: l.seen.filter((p) => p.id !== id), ignored: l.ignored.filter((n) => n !== login.toLowerCase()) }));
}

export function distrust(db: Db, repo: string, id: number): void {
  change(db, repo, (l) => ({ ...l, people: l.people.filter((p) => p.id !== id) }));
}

export function ignorePerson(db: Db, repo: string, login: string): void {
  const name = login.toLowerCase();
  change(db, repo, (l) => ({ ...l, seen: l.seen.filter((p) => p.login.toLowerCase() !== name), ignored: [...l.ignored.filter((n) => n !== name), name].slice(-MOST_IGNORED) }));
}

/** For the page. "named" are people the user has entered elsewhere, and others who have something open there. */
export function peopleOf(db: Db, repo: string, named: { login: string; did: string }[]) {
  const { people, seen, ignored } = listOf(load(db), repo);
  const known = new Set([...people.map((p) => p.login.toLowerCase()), ...ignored]);
  const suggested = [...seen].reverse().concat(named as Seen[]).flatMap(({ login, did }) => {
    const name = login.toLowerCase();
    return known.has(name) ? [] : (known.add(name), [{ login, did }]);
  });
  return { repo, people, suggested };
}

const LOGIN = /^[a-z0-9][a-z0-9-]{0,38}(\[bot\])?$/i;
export function checkLogin(value: unknown): string {
  const login = String(value ?? "").trim().replace(/^@/, "");
  if (!LOGIN.test(login)) throw new ValidationError(["Enter the name of a GitHub account, like octocat."]);
  return login;
}

/** How to ask GitHub, for whoever reads. */
export interface Asks {
  get(path: string): Promise<any>;
  /** Only for GraphQL questions, which change nothing. */
  query(body: object): Promise<any>;
  /** The number of the token's own account. */
  me(): Promise<number | null>;
}

// Everything with a body has "editor". Titles have their own history.
const EDITS = `query NightshiftEdits($ids: [ID!]!) {
  nodes(ids: $ids) {
    id
    ... on Comment { lastEditedAt editor { ...who } }
    ... on Issue { issueTitles: timelineItems(last: 1, itemTypes: [RENAMED_TITLE_EVENT]) { nodes { ... on RenamedTitleEvent { actor { ...who } } } } }
    ... on PullRequest { pullTitles: timelineItems(last: 1, itemTypes: [RENAMED_TITLE_EVENT]) { nodes { ... on RenamedTitleEvent { actor { ...who } } } } }
  }
}
fragment who on Actor { __typename ... on User { databaseId } ... on Bot { databaseId } ... on Organization { databaseId } }`;

const pick = (from: any, names: readonly string[]) => Object.fromEntries(names.filter((n) => from?.[n] !== undefined).map((n) => [n, from[n]]));
/** Numbers, times and GitHub's own words. Nobody can write a sentence in these. */
const FACTS = ["id", "number", "state", "state_reason", "draft", "locked", "merged", "mergeable", "mergeable_state", "comments", "review_comments", "commits", "additions", "deletions", "changed_files", "created_at", "updated_at", "closed_at", "merged_at", "submitted_at"] as const;
const WRITTEN = [...FACTS, "node_id", "title", "body", "html_url", "author_association", "merge_commit_sha", "maintainer_can_modify", "commit_id", "original_commit_id", "in_reply_to_id", "pull_request_review_id", "side", "start_side", "line", "start_line", "original_line", "subject_type"] as const;
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** Reads one repository for an agent. Call start() first. */
export class Reader {
  readonly #db: Db;
  readonly #repo: string;
  readonly #asks: Asks;
  #me: number | null = null;

  constructor(db: Db, repo: string, asks: Asks) {
    this.#db = db;
    this.#repo = repo;
    this.#asks = asks;
  }

  async start(): Promise<void> {
    this.#me = await this.#asks.me();
  }

  trusts(user: Account | null | undefined): boolean {
    return typeof user?.id === "number" && (user.id === this.#me || isTrusted(this.#db, this.#repo, user.id));
  }

  /** The same, and someone new is suggested to the user. */
  welcomes(user: Account | null | undefined, did: string): boolean {
    if (this.trusts(user)) return true;
    if (typeof user?.id !== "number" || typeof user.login !== "string" || !LOGIN.test(user.login) || user.type === "Bot" || user.login.endsWith("[bot]")) return false;
    const { id, login } = user as { id: number; login: string };
    const { seen, ignored } = listOf(load(this.#db), this.#repo);
    if (!ignored.includes(login.toLowerCase()) && !seen.some((p) => p.id === id)) change(this.#db, this.#repo, (l) => ({ ...l, seen: [...l.seen, { id, login, at: Date.now(), did }].slice(-MOST_SEEN) }));
    return false;
  }

  /** The names that a trusted person goes by, now or when they were added. */
  isNamed(user: Account | null | undefined, names: string[]): boolean {
    const person = listOf(load(this.#db), this.#repo).people.find((p) => p.id === user?.id);
    return !!person && names.includes(person.login.toLowerCase());
  }

  /** Those whose text and title nobody else changed last. Others who may write to the repository can edit them. */
  async untouched<T extends { node_id?: unknown }>(all: T[]): Promise<T[]> {
    const fine = new Set<unknown>();
    const ids = [...new Set(all.map((x) => x.node_id).filter((id): id is string => typeof id === "string" && !!id))];
    for (let i = 0; i < ids.length; i += AT_ONCE) {
      const answer = await this.#asks.query({ query: EDITS, variables: { ids: ids.slice(i, i + AT_ONCE) } });
      const nodes: unknown = answer?.data?.nodes;
      if (!Array.isArray(nodes)) throw new Error("GitHub didn't say who edited this last, so nothing is shown. Try again later.");
      for (const n of nodes) {
        // If the answer lacks a part, it isn't known.
        if (typeof n?.id !== "string" || n.lastEditedAt === undefined || n.editor === undefined) continue;
        const by = (who: any) => this.trusts({ id: who?.databaseId });
        const renames: any[] = (n.issueTitles ?? n.pullTitles)?.nodes ?? [];
        if ((n.lastEditedAt === null && n.editor === null) || by(n.editor)) if (renames.every((r) => by(r?.actor))) fine.add(n.id);
      }
    }
    return all.filter((x) => fine.has(x.node_id));
  }

  /** Issues, pull requests, comments or reviews as an agent may see them, and the others. */
  async #sort(all: any[], did: (x: any) => string): Promise<{ shown: any[]; others: any[] }> {
    const shown = await this.untouched(all.filter((x) => this.welcomes(x?.user, did(x))));
    return { shown, others: all.filter((x) => !shown.includes(x)) };
  }

  /** Only what's known to be fine. GitHub adds fields, and many of them hold what someone else wrote. */
  #clean(x: any, code: boolean): object {
    const person = (u: any) => (!u ? null : this.trusts(u) ? { id: u.id, login: u.login } : { id: u.id });
    const side = (s: any, all: boolean) => ({ sha: s?.sha, ...(all && { ...pick(s, ["ref", "label"]), repo: s?.repo ? pick(s.repo, ["full_name"]) : null }) });
    return {
      ...pick(x, WRITTEN), user: person(x.user),
      ...(x.head && { head: side(x.head, this.trusts(x.head.user)), base: side(x.base, true) }),
      ...(x.pull_request && { pull_request: pick(x.pull_request, ["merged_at"]) }),
      ...(Array.isArray(x.labels) && { labels: x.labels.map((l: any) => pick(l, ["name"])) }),
      ...(Array.isArray(x.assignees) && { assignees: x.assignees.map(person) }),
      ...(Array.isArray(x.requested_reviewers) && { requested_reviewers: x.requested_reviewers.map(person) }),
      ...(x.merged_by && { merged_by: person(x.merged_by) }),
      ...(code && pick(x, ["path", "diff_hunk"])),
    };
  }

  /** What an agent gets to know about one that's left out. */
  #facts(x: any): object {
    return { ...pick(x, FACTS), ...(typeof x?.head?.sha === "string" && { head: { sha: x.head.sha } }), leftOut: `Written or last edited by someone who isn't trusted, or that can't be checked, so its words aren't shown. ${WHERE}` };
  }

  /** A page of issues or pull requests. */
  async works(page: any): Promise<unknown> {
    const { shown, others } = await this.#sort(this.#items(page), (x) => `opened ${x.pull_request || x.head ? "pull request" : "issue"} #${x.number}`);
    return {
      ...page, items: shown.map((x) => this.#clean(x, false)),
      ...(others.length && { leftOut: `${others.map((x) => `#${Number(x?.number)}`).join(", ")}: by people who aren't trusted, or last edited by one, or that can't be checked. ${WHERE}` }),
    };
  }

  async work(x: any): Promise<unknown> {
    const { shown } = await this.#sort([x], () => `opened ${x?.pull_request || x?.head ? "pull request" : "issue"} #${Number(x?.number)}`);
    return shown.length ? this.#clean(x, false) : this.#facts(x);
  }

  /** A page of comments or reviews on one issue or pull request. Comments in the code quote it, so that's checked too. */
  async texts(page: any, on: number): Promise<unknown> {
    const { shown, others } = await this.#sort(this.#items(page), () => `wrote on #${on}`);
    const code = shown.some((x) => x.diff_hunk !== undefined || x.path !== undefined) && (await this.#why(on)).why === null;
    return { ...page, items: shown.map((x) => this.#clean(x, code)), ...(others.length && { leftOut: `${count(others.length, "text")} by people who aren't trusted, or last edited by one, or that can't be checked. ${WHERE}` }) };
  }

  /** Whether one comment may be read. */
  async mayRead(x: any): Promise<boolean> {
    const on = Number(/\/(\d+)$/.exec(String(x?.issue_url ?? ""))?.[1]);
    return (await this.#sort([x], () => (on ? `wrote on #${on}` : "wrote a comment"))).shown.length === 1;
  }

  #items(page: any): any[] {
    if (!Array.isArray(page?.items)) throw new Error("GitHub did not return a list.");
    return page.items;
  }

  /** Whether the accounts that wrote and committed it are trusted. An address that GitHub doesn't know is nobody's. */
  byTrusted = (commit: any): boolean => this.trusts(commit?.author) && (commit?.committer?.id === WEB_FLOW || this.trusts(commit?.committer));

  /** Why the changes of a pull request can't be shown, or null, and the head that this is about. */
  async #why(pull: number): Promise<{ why: string | null; head: string }> {
    const at = `/repos/${this.#repo}/pulls/${pull}`;
    const p = await this.#asks.get(at);
    const head = String(p?.head?.sha);
    if (!this.welcomes(p?.user, `opened pull request #${pull}`)) return { head, why: "the pull request is by someone who isn't trusted" };
    if (!this.trusts(p.head?.user)) return { head, why: "its branch belongs to someone who isn't trusted, or is gone" };
    const commits: any[] = [];
    for (let page = 1; page <= Math.ceil(MOST_COMMITS / 100); page++) {
      const found: unknown = await this.#asks.get(`${at}/commits?per_page=100&page=${page}`);
      if (!Array.isArray(found)) break;
      commits.push(...found);
      if (found.length < 100) break;
    }
    if (!commits.length || commits.length !== p.commits || !commits.some((c) => c?.sha === head)) return { head, why: "its commits can't all be checked" };
    const others = commits.filter((c) => !this.byTrusted(c)).length;
    return { head, why: others ? `${count(others, "commit")} in it ${others === 1 ? "is" : "are"} by someone who isn't trusted, or whose address GitHub doesn't know` : null };
  }

  /** Reads what a pull request changes, if everyone who had a hand in it is trusted. File names count as their words too. */
  async changes<T>(pull: number, read: () => Promise<T>): Promise<T | { leftOut: string }> {
    const { why, head } = await this.#why(pull);
    if (why) return { leftOut: `The changes of pull request #${pull} aren't shown: ${why}. ${WHERE}` };
    const found = await read();
    // Commits can arrive in between.
    if ((await this.#asks.get(`/repos/${this.#repo}/pulls/${pull}`))?.head?.sha !== head) throw new Error(`Pull request #${pull} changed while it was read. Try again.`);
    return found;
  }

  /** A branch can bring checks of its own, so only names that the default branch has too are shown. Their output never is. */
  async checks(page: any): Promise<unknown> {
    const all: unknown = page?.items?.check_runs;
    if (!Array.isArray(all)) throw new Error("GitHub did not return a list of checks.");
    const root = `/repos/${this.#repo}`;
    const main = String((await this.#asks.get(root))?.default_branch);
    const known = new Set(((await this.#asks.get(`${root}/commits/${encodeURIComponent(main)}/check-runs?per_page=100`))?.check_runs ?? []).map((c: any) => c?.name));
    return {
      ...page, items: {
        total_count: page.items.total_count,
        check_runs: all.map((c: any) => ({
          ...pick(c, ["id", "head_sha", "status", "conclusion", "started_at", "completed_at"]), ...(known.has(c?.name) ? { name: c.name } : { nameLeftOut: true }),
          ...(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(actions\/)?runs\/\d+(\/job\/\d+)?$/.test(String(c?.html_url)) && { html_url: c.html_url }),
        })),
      },
    };
  }

  status(page: any): unknown {
    const all: any[] = Array.isArray(page?.items?.statuses) ? page.items.statuses : [];
    return { ...page, items: { ...pick(page?.items, ["state", "sha", "total_count"]), statuses: all.map((s) => ({ ...pick(s, ["id", "state", "created_at", "updated_at"]), ...(this.trusts(s?.creator) && pick(s, ["context", "description", "target_url"])) })) } };
  }

  /** A release, or null if its writer isn't trusted. */
  release = <T>(raw: any, show: (raw: any) => T): T | object => (this.trusts(raw?.author) ? show(raw) : { ...pick(raw, ["id", "draft", "prerelease", "created_at", "published_at"]), leftOut: `By someone who isn't trusted. ${WHERE}` });

  /** The repository's own page, without what it was copied from. */
  repository(raw: any): unknown {
    const { parent, source, template_repository: _, ...rest } = raw ?? {};
    return { ...rest, ...(parent && { parent: pick(parent, ["id", "full_name"]) }), ...(source && { source: pick(source, ["id", "full_name"]) }) };
  }
}
