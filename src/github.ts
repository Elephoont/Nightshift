// Starts routines when something new happens in a GitHub repository. GitHub can't reach this PC, so
// Nightshift asks it every few minutes. It only reads.
import { GitHubPosts, marked } from "./github-posts.ts";
import { Reader, trustIsOn } from "./github-trust.ts";
import type { Secrets } from "./secrets.ts";
import type { Db } from "./store/db.ts";
import type { GitHubTrigger } from "./types.ts";

const EVERY = 5 * 60_000;
/** Without a token, GitHub answers 60 questions an hour for this whole network. */
const EVERY_WITHOUT = 20 * 60_000;
const IN_DETAIL = 5;
const LOG_LINES = 100;
const LONGEST = 30_000;
const MEMBERS = ["OWNER", "MEMBER", "COLLABORATOR"];
/** Pull requests with news that it reads in one look. Each takes three questions. The rest comes next time. */
const FOLLOWED_AT_ONCE = 5;
/** How often news on one open pull request starts a routine in 24 hours, so that two AIs can't keep each other busy. */
export const FOLLOWS_A_DAY = 12;
const DAY = 86_400_000;
/** GitHub may show something a little later than the time it gives it. What was seen already is known by its id. */
const OVERLAP = 2 * 60_000;

/** An open pull request, as it was when its news was last read. */
interface Followed {
  updated: string;
  head: string;
  /** On GitHub's clock. What was written before this isn't news. */
  at: number;
  /** When its news started the routine, in the last 24 hours. */
  starts: number[];
}

interface State {
  /** What it was looking for. Something else starts afresh. */
  what: string;
  /** GitHub's own clock when it first looked. Anything older isn't news. */
  since: number;
  seen: string[];
  /** The rest is only there if it follows open pull requests. When it last looked, on GitHub's clock. */
  looked?: number;
  pulls?: Record<string, Followed>;
  posts?: string[];
}

interface Item {
  key: string;
  at: number;
  line: string;
  /** For news on an open pull request: its number. */
  pull?: number;
  /** Whether its text is here already, so that it costs no question. */
  here?: boolean;
  detail(): Promise<string>;
}

interface Following {
  items: Item[];
  pulls: Record<string, Followed>;
}

interface Me {
  token: string;
  id: number;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}\n[cut short]` : text);

/** Only what trusted people wrote, if the user wants that. Without a list, everything stays as it came. */
interface Filter {
  reader: Reader | null;
  /** Leaves out what someone else may have changed last. */
  clean(all: any[]): Promise<any[]>;
}
const NOT_SHOWN = "(left out, because someone who isn't trusted may have changed it)";

export class GitHub {
  readonly #db: Db;
  readonly #secrets: Secrets;
  readonly #base = process.env.NIGHTSHIFT_TEST_GITHUB ?? "https://api.github.com";
  readonly #nextLook = new Map<string, number>();
  readonly #busy = new Set<string>();
  /** Why a routine's repository can't be followed right now. */
  readonly trouble = new Map<string, string>();
  readonly #posts: GitHubPosts;
  #me: Me | null = null;

  constructor(db: Db, secrets: Secrets) {
    this.#db = db;
    this.#posts = new GitHubPosts(db);
    this.#secrets = secrets;
  }

  /** Without a token it can't tell which account is the user's. */
  get hasToken(): boolean {
    return !!this.#secrets.get("github");
  }

  /** Only reads. Throws with what to tell the user. */
  async ask(path: string, accept = "application/vnd.github+json", query?: object): Promise<Response> {
    const token = this.#secrets.get("github");
    let response: Response;
    try {
      response = await fetch(`${this.#base}${path}`, { ...(query && { method: "POST", body: JSON.stringify(query) }), headers: { accept, "user-agent": "personal-automation", "x-github-api-version": "2022-11-28", ...(token && { authorization: `Bearer ${token}` }) }, signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new Error("GitHub can't be reached right now.");
    }
    if (response.ok) return response;
    await response.body?.cancel();
    if (response.status === 401) throw new Error("GitHub doesn't accept the token. Enter a new one under Settings.");
    if (response.status === 404) throw new Error(token ? "GitHub doesn't know this repository, or the token can't read it." : "GitHub doesn't know this repository. If it's private, enter a token under Settings.");
    if (response.status === 429 || response.headers.get("x-ratelimit-remaining") === "0") throw new Error(`GitHub wants fewer questions, so Nightshift waits.${token ? "" : " With a token under Settings it can ask more often."}`);
    if (response.status === 403) throw new Error("The GitHub token may not read this. It needs read access to Issues, Pull requests and Actions.");
    throw new Error(`GitHub answered with an error (${response.status}).`);
  }

  /** Who a token belongs to, which is also a check that it works. */
  async whoIs(token: string): Promise<string> {
    const response = await fetch(`${this.#base}/user`, { headers: { accept: "application/vnd.github+json", "user-agent": "personal-automation", authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (!response) throw new Error("GitHub can't be reached right now.");
    if (!response.ok) throw new Error("GitHub doesn't accept this token.");
    return ((await response.json()) as { login: string }).login;
  }

  /** The account of the token, by its number, because a name can change hands. Null without a token. */
  async whose():Promise<number | null> {
    const token = this.#secrets.get("github");
    if (!token) return null;
    if (this.#me?.token !== token) {
      const { id } = (await (await this.ask("/user")).json()) as { id?: unknown };
      if (typeof id !== "number") throw new Error("GitHub didn't say whose token this is.");
      this.#me = { token, id };
    }
    return this.#me.id;
  }

  /** An account by its name, for the user to trust. */
  async account(login: string): Promise<{ id: number; login: string; since: number; bot: boolean }> {
    const response = await this.ask(`/users/${encodeURIComponent(login)}`).catch((e: Error) => {
      throw /doesn't know/.test(e.message) ? new Error(`GitHub has no account called ${login}.`) : e;
    });
    const found = (await response.json()) as { id?: unknown; login?: unknown; created_at?: unknown; type?: unknown };
    if (typeof found.id !== "number" || typeof found.login !== "string") throw new Error("GitHub didn't say whose account this is.");
    return { id: found.id, login: found.login, since: Date.parse(String(found.created_at)) || 0, bot: found.type !== "User" };
  }

  /** The newest of a list that GitHub only gives oldest first: its first page, and the last two if there are more. */
  async newest(path: string): Promise<any[]> {
    const first = await this.ask(`${path}&per_page=100`);
    const last = Number(/[?&]page=(\d+)[^>]*>\s*;\s*rel="last"/.exec(first.headers.get("link") ?? "")?.[1] ?? 1);
    const pages = [(await first.json()) as any[]];
    for (const page of new Set([Math.max(last - 1, 1), last])) if (page > 1) pages.push((await (await this.ask(`${path}&per_page=100&page=${page}`)).json()) as any[]);
    return pages.flat();
  }

  /** What sorts out who wrote what in a repository, or null if the user lets routines read everyone. */
  async reader(repo: string): Promise<Reader | null> {
    if (!trustIsOn(this.#db)) return null;
    if (!this.hasToken) throw new Error("Only what trusted people write may reach a routine, and without a token Nightshift can't check who edited it. Enter one under Settings, GitHub.");
    const reader = new Reader(this.#db, repo, {
      get: async (path) => (await this.ask(path)).json(), query: async (body) => (await this.ask("/graphql", undefined, body)).json(), me: () => this.whose(),
    });
    await reader.start();
    return reader;
  }

  async #diff(repo: string, pull: number, { reader }: Filter): Promise<string> {
    const read = async () => clip(await (await this.ask(`${repo}/pulls/${pull}`, "application/vnd.github.diff")).text(), 12_000);
    const found = reader ? await reader.changes(pull, read) : await read();
    return typeof found === "string" ? found : found.leftOut;
  }

  /**
   * What's new on open pull requests. A pull request's own time changes with every commit, comment and review, so
   * the list that it has to ask for anyway says which ones to look at.
   */
  async #follow(t: GitHubTrigger, open: any[], saved: State | null, now: number, welcome: (x: any) => boolean, filter: Filter): Promise<Following> {
    const repo = `/repos/${t.repo}`;
    const items: Item[] = [];
    const pulls: Record<string, Followed> = {};
    const me = await this.whose();
    const changed: any[] = [];
    for (const p of open) {
      const head = String(p.head?.sha ?? "");
      if (!saved) {
        pulls[p.number] = { updated: p.updated_at, head, at: now, starts: [] };
        continue;
      }
      // One that wasn't there last time was opened or reopened since.
      const was = saved.pulls?.[p.number] ?? { updated: "", head, at: saved.looked ?? now, starts: [] };
      const starts = was.starts.filter((at) => Date.now() - at < DAY);
      pulls[p.number] = { ...was, starts };
      if ((was.updated !== p.updated_at || was.head !== head) && starts.length < FOLLOWS_A_DAY) changed.push(p);
    }
    const written = (p: any, key: string, x: any, time: string, line: string) => {
      const at = Date.parse(time);
      if (!(at >= pulls[p.number].at) || saved?.posts?.includes(key) || !welcome(x)) return;
      const mine = me !== null && x.user?.id === me;
      if (mine && (marked(x.body) || this.#posts.has(t.repo, p.number, key))) return;
      items.push({
        key, at, pull: p.number, here: true, detail: async () => clip(x.body || "It has no text.", 3_000),
        line: `${line} by ${x.user?.login}${mine ? " (the user's own account)" : ""} on pull request #${p.number}, "${p.title}" (${x.html_url})`,
      });
    };
    // Those that waited longest go first, so that a busy one can't keep the others waiting.
    for (const p of changed.reverse().slice(0, FOLLOWED_AT_ONCE)) {
      const was = pulls[p.number];
      const head = String(p.head?.sha ?? "");
      const since = new Date(was.at).toISOString();
      const found = await Promise.all([
        this.newest(`${repo}/issues/${p.number}/comments?since=${since}`), this.newest(`${repo}/pulls/${p.number}/comments?since=${since}`), this.newest(`${repo}/pulls/${p.number}/reviews?`),
      ]);
      const [comments, inline, reviews] = await Promise.all(found.map((all) => filter.clean(all.filter((x) => welcome({ ...x, number: p.number })))));
      // A file's name is part of the change, and others may have had a hand in that.
      const named = !filter.reader || !inline.length || (await filter.reader.changes(p.number, async () => null)) === null;
      for (const c of comments) written(p, `c${c.id}`, c, c.created_at, "New comment");
      for (const c of inline) written(p, `l${c.id}`, c, c.created_at, `New comment in ${named ? c.path : "a file"}${c.line ? `, line ${c.line},` : ""}`);
      for (const r of reviews) {
        // Comments in the code come with a review that says nothing itself. One that isn't sent yet has no time.
        if (!r.submitted_at || (r.state === "COMMENTED" && !r.body)) continue;
        written(p, `r${r.id}`, r, r.submitted_at, `New review (${String(r.state).toLowerCase().replaceAll("_", " ")})`);
      }
      if (was.head !== head) {
        items.push({
          key: `h${p.number}:${head}`, at: Date.parse(p.updated_at), pull: p.number, line: `New commits on pull request #${p.number} by ${p.user?.login}, now at ${head}: ${p.title} (${p.html_url})`,
          detail: async () => `All its changes as they are now:\n\n${await this.#diff(repo, p.number, filter)}`,
        });
      }
      pulls[p.number] = { ...was, updated: p.updated_at, head, at: Math.max(was.at, Date.parse(p.updated_at) - OVERLAP) };
    }
    return { items: [...new Map(items.map((i) => [i.key, i])).values()], pulls };
  }

  async #look(t: GitHubTrigger, saved: State | null): Promise<{ items: Item[]; now: number; news: Item[]; pulls?: Record<string, Followed> }> {
    const repo = `/repos/${t.repo}`;
    const items: Item[] = [];
    let now = 0;
    const list = async (path: string) => {
      const response = await this.ask(path);
      // The first answer's time, so that nothing falls between two questions.
      now ||= Date.parse(response.headers.get("date") ?? "") || Date.now();
      return (await response.json()) as any;
    };
    const named = (t.people ?? []).map((p) => p.toLowerCase());
    const isNamed = (user: any) => named.includes(String(user?.login ?? "").toLowerCase());
    const reader = await this.reader(t.repo);
    const filter: Filter = { reader, clean: async (all) => (reader && all.length ? reader.untouched(all) : all) };
    const did = (x: any) => (x.pull_request_url || x.issue_url || x.submitted_at ? `wrote on #${x.number}` : `opened ${x.head || x.pull_request ? "pull request" : "issue"} #${x.number}`);
    const welcome = (x: any) => (!reader || reader.welcomes(x.user, did(x))) && (t.from === "anyone" || MEMBERS.includes(x.author_association) || isNamed(x.user) || !!reader?.isNamed(x.user, named));
    /** What it hasn't seen yet. Only that is worth a question about who edited it. */
    const isNew = (key: string, time: string) => !!saved && !saved.seen.includes(key) && Date.parse(time) >= saved.since;
    let following: Following | undefined;
    if (t.events.includes("issues")) {
      const open = (await list(`${repo}/issues?state=open&sort=created&direction=desc&per_page=50`) as any[]).filter((i) => !i.pull_request && welcome(i));
      const fresh = open.filter((i) => isNew(`i${i.number}`, i.created_at));
      const clean = await filter.clean(fresh);
      for (const i of open) {
        if (fresh.includes(i) && !clean.includes(i)) continue;
        items.push({ key: `i${i.number}`, at: Date.parse(i.created_at), line: `New issue #${i.number} by ${i.user?.login}: ${i.title} (${i.html_url})`, detail: async () => clip(i.body ?? "It has no text.", 6_000) });
      }
    }
    const follows = t.events.includes("updates");
    if (t.events.includes("pulls") || follows) {
      // A new one is also one of the last that changed, so one list is enough for both.
      const all: any[] = await list(`${repo}/pulls?state=open&sort=${follows ? "updated" : "created"}&direction=desc&per_page=${follows ? 100 : 50}`);
      const me = t.skipOwn ? await this.whose() : null;
      const open = all.filter((p) => welcome(p) && (me === null || p.user?.id !== me));
      if (reader) {
        const fresh = open.filter((p) => isNew(`p${p.number}`, p.created_at) || (follows && !!saved && saved.pulls?.[p.number]?.updated !== p.updated_at));
        const clean = await filter.clean(fresh);
        for (const p of fresh) if (!clean.includes(p)) p.title = p.body = NOT_SHOWN;
        for (const p of open) if (!reader.trusts(p.head?.user)) p.head = { sha: p.head?.sha, label: "a branch that isn't named here" };
      }
      for (const p of t.events.includes("pulls") ? open : []) {
        items.push({
          key: `p${p.number}`, at: Date.parse(p.created_at), line: `New pull request #${p.number} by ${p.user?.login}, from ${p.head?.label} into ${p.base?.ref}: ${p.title} (${p.html_url})`,
          detail: async () => `${clip(p.body ?? "It has no text.", 3_000)}\n\nIts changes:\n\n${await this.#diff(repo, p.number, filter)}`,
        });
      }
      if (follows) following = await this.#follow(t, open, saved, now, welcome, filter);
    }
    if (t.events.includes("failures")) {
      for (const r of (await list(`${repo}/actions/runs?status=failure&per_page=30`)).workflow_runs ?? []) {
        // A run for someone's fork builds what a stranger wrote.
        const own = r.head_repository?.full_name?.toLowerCase() === r.repository?.full_name?.toLowerCase();
        const { owner } = r.head_repository ?? {};
        if (t.from !== "anyone" && !isNamed(owner) && !reader?.isNamed(owner, named) && !own) continue;
        if (reader && !own && !reader.trusts(owner)) continue;
        if (reader && isNew(`r${r.id}:${r.run_attempt}`, r.updated_at)) {
          // Its name, branch, commit and log come from whoever pushed it and started it.
          const fine = reader.trusts(r.actor) && reader.trusts(r.triggering_actor) && reader.byTrusted(await (await this.ask(`${repo}/commits/${r.head_sha}`)).json());
          if (!fine) {
            items.push({ key: `r${r.id}:${r.run_attempt}`, at: Date.parse(r.updated_at), line: `A build failed (run ${Number(r.id)})`, detail: async () => "Its name, commit and log are left out, because someone who isn't trusted had a hand in it, or that can't be checked." });
            continue;
          }
        }
        items.push({ key: `r${r.id}:${r.run_attempt}`, at: Date.parse(r.updated_at), line: `The build "${r.name}" failed on ${r.head_branch}, at the commit "${String(r.head_commit?.message ?? "").split("\n")[0]}" (${r.html_url})`, detail: () => this.#log(repo, r.id) });
      }
    }
    return { items, now, news: following?.items ?? [], pulls: following?.pulls };
  }

  async #log(repo: string, run: number): Promise<string> {
    const { jobs } = (await (await this.ask(`${repo}/actions/runs/${run}/jobs?filter=latest&per_page=50`)).json()) as any;
    const failed = (jobs as any[]).filter((j) => j.conclusion === "failure").slice(0, 3);
    const parts = await Promise.all(failed.map(async (j) => {
      const step = j.steps?.find((s: any) => s.conclusion === "failure")?.name;
      const text = await this.ask(`${repo}/actions/jobs/${j.id}/logs`).then((r) => r.text(), () => null);
      const end = text?.trimEnd().split("\n").slice(-LOG_LINES).map((l) => l.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /, "")).join("\n");
      return `Job "${j.name}"${step ? ` failed at the step "${step}"` : " failed"}.${end ? ` The end of its log:\n\n${end.slice(-8_000)}` : " Its log can't be read without a token that may read Actions."}`;
    }));
    return parts.join("\n\n");
  }

  /** Forgets what it knew, so that what happens during a pause doesn't count later. */
  forget(id: string): void {
    if (this.#db.setting(`github:${id}`)) this.#db.setSetting(`github:${id}`, "");
    this.#nextLook.delete(id);
    this.trouble.delete(id);
  }

  /** Looks again if it's time. "start" gets what's new and says whether a run was started with it. */
  async check(id: string, t: GitHubTrigger, now: number, start: (what: string) => boolean): Promise<void> {
    if (this.#busy.has(id) || now < (this.#nextLook.get(id) ?? 0)) return;
    this.#busy.add(id);
    this.#nextLook.set(id, now + (this.#secrets.get("github") ? EVERY : EVERY_WITHOUT));
    try {
      const what = JSON.stringify(t);
      const known: State | null = JSON.parse(this.#db.setting(`github:${id}`) || "null");
      const saved = known?.what === what ? known : null;
      const { items, now: theirs, news: followed, pulls } = await this.#look(t, saved);
      this.trouble.delete(id);
      if (saved && !this.#db.setting(`github:${id}`)) return; // paused meanwhile, see forget()
      const save =(state: State) => this.#db.setSetting(`github:${id}`, JSON.stringify(state));
      if (!saved) return save({ what, since: theirs, seen: items.map((i) => i.key), ...(pulls && { looked: theirs, pulls, posts: [] }) });
      const unseen = items.filter((i) => !saved.seen.includes(i.key) && i.at >= saved.since);
      const fresh = [...unseen, ...followed].sort((a, b) => a.at - b.at);
      if (!fresh.length) {
        if (pulls) save({ ...saved, looked: theirs, pulls });
        return;
      }
      let asked = 0;
      const inFull = new Set(fresh.filter((i) => i.here || ++asked <= IN_DETAIL));
      const details = await Promise.all([...inFull].map(async (i) => `## ${i.line}\n\n${await i.detail().catch((e) => `(${(e as Error).message})`)}`));
      const rest = fresh.filter((i) => !inFull.has(i)).map((i) => `- ${i.line}`);
      const news = clip([`In ${t.repo} on GitHub:`, ...details, ...(rest.length ? [`## Also new\n\n${rest.join("\n")}`] : [])].join("\n\n"), LONGEST);
      // If it's busy, the same things are still new next time.
      if (!start(news)) return;
      for (const pull of new Set(followed.map((i) => i.pull!))) pulls![pull].starts.push(Date.now());
      save({
        ...saved, seen: [...saved.seen, ...unseen.map((i) => i.key)].slice(-500),
        // On their own, so that a long discussion can't push out the rest.
        ...(pulls && { looked: theirs, pulls, posts: [...(saved.posts ?? []), ...followed.map((i) => i.key)].slice(-500) }),
      });
    } catch (e) {
      this.trouble.set(id, (e as Error).message);
    } finally {
      this.#busy.delete(id);
    }
  }
}
