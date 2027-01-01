// Starts routines when something new happens in a GitHub repository. GitHub can't reach this PC, so
// Nightshift asks it every few minutes. It only reads.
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

interface State {
  /** What it was looking for. Something else starts afresh. */
  what: string;
  /** GitHub's own clock when it first looked. Anything older isn't news. */
  since: number;
  seen: string[];
}

interface Item {
  key: string;
  at: number;
  line: string;
  detail(): Promise<string>;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}\n[cut short]` : text);

export class GitHub {
  readonly #db: Db;
  readonly #secrets: Secrets;
  readonly #base = process.env.NIGHTSHIFT_TEST_GITHUB ?? "https://api.github.com";
  readonly #nextLook = new Map<string, number>();
  readonly #busy = new Set<string>();
  /** Why a routine's repository can't be followed right now. */
  readonly trouble = new Map<string, string>();

  constructor(db: Db, secrets: Secrets) {
    this.#db = db;
    this.#secrets = secrets;
  }

  async #ask(path: string, accept = "application/vnd.github+json"): Promise<Response> {
    const token = this.#secrets.get("github");
    let response: Response;
    try {
      response = await fetch(`${this.#base}${path}`, { headers: { accept, "user-agent": "personal-automation", "x-github-api-version": "2022-11-28", ...(token && { authorization: `Bearer ${token}` }) }, signal: AbortSignal.timeout(30_000) });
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

  async #look(t: GitHubTrigger): Promise<{ items: Item[]; now: number }> {
    const repo = `/repos/${t.repo}`;
    const items: Item[] = [];
    let now = 0;
    const list = async (path: string) => {
      const response = await this.#ask(path);
      now = Date.parse(response.headers.get("date") ?? "") || Date.now();
      return (await response.json()) as any;
    };
    const welcome = (x: any) => t.from === "anyone" || MEMBERS.includes(x.author_association);
    if (t.events.includes("issues")) {
      for (const i of await list(`${repo}/issues?state=open&sort=created&direction=desc&per_page=50`)) {
        if (i.pull_request || !welcome(i)) continue;
        items.push({ key: `i${i.number}`, at: Date.parse(i.created_at), line: `New issue #${i.number} by ${i.user?.login}: ${i.title} (${i.html_url})`, detail: async () => clip(i.body ?? "It has no text.", 6_000) });
      }
    }
    if (t.events.includes("pulls")) {
      for (const p of await list(`${repo}/pulls?state=open&sort=created&direction=desc&per_page=50`)) {
        if (!welcome(p)) continue;
        items.push({
          key: `p${p.number}`, at: Date.parse(p.created_at), line: `New pull request #${p.number} by ${p.user?.login}, from ${p.head?.label} into ${p.base?.ref}: ${p.title} (${p.html_url})`,
          detail: async () => `${clip(p.body ?? "It has no text.", 3_000)}\n\nIts changes:\n\n${clip(await (await this.#ask(`${repo}/pulls/${p.number}`, "application/vnd.github.diff")).text(), 12_000)}`,
        });
      }
    }
    if (t.events.includes("failures")) {
      for (const r of (await list(`${repo}/actions/runs?status=failure&per_page=30`)).workflow_runs ?? []) {
        // A run for someone's fork builds what a stranger wrote.
        if (t.from === "members" && r.head_repository?.full_name?.toLowerCase() !== r.repository?.full_name?.toLowerCase()) continue;
        items.push({ key: `r${r.id}:${r.run_attempt}`, at: Date.parse(r.updated_at), line: `The build "${r.name}" failed on ${r.head_branch}, at the commit "${String(r.head_commit?.message ?? "").split("\n")[0]}" (${r.html_url})`, detail: () => this.#log(repo, r.id) });
      }
    }
    return { items, now };
  }

  async #log(repo: string, run: number): Promise<string> {
    const { jobs } = (await (await this.#ask(`${repo}/actions/runs/${run}/jobs?filter=latest&per_page=50`)).json()) as any;
    const failed = (jobs as any[]).filter((j) => j.conclusion === "failure").slice(0, 3);
    const parts = await Promise.all(failed.map(async (j) => {
      const step = j.steps?.find((s: any) => s.conclusion === "failure")?.name;
      const text = await this.#ask(`${repo}/actions/jobs/${j.id}/logs`).then((r) => r.text(), () => null);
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
      const { items, now: theirs } = await this.#look(t);
      this.trouble.delete(id);
      const saved: State | null = JSON.parse(this.#db.setting(`github:${id}`) || "null");
      const save = (state: State) => this.#db.setSetting(`github:${id}`, JSON.stringify(state));
      if (saved?.what !== what) return save({ what, since: theirs, seen: items.map((i) => i.key) });
      const fresh = items.filter((i) => !saved.seen.includes(i.key) && i.at >= saved.since).sort((a, b) => a.at - b.at);
      if (!fresh.length) return;
      const details = await Promise.all(fresh.slice(0, IN_DETAIL).map(async (i) => `## ${i.line}\n\n${await i.detail().catch((e) => `(${(e as Error).message})`)}`));
      const rest = fresh.slice(IN_DETAIL).map((i) => `- ${i.line}`);
      const news = clip([`In ${t.repo} on GitHub:`, ...details, ...(rest.length ? [`## Also new\n\n${rest.join("\n")}`] : [])].join("\n\n"), LONGEST);
      // If it's busy, the same things are still new next time.
      if (start(news)) save({ ...saved, seen: [...saved.seen, ...fresh.map((i) => i.key)].slice(-500) });
    } catch (e) {
      this.trouble.set(id, (e as Error).message);
    } finally {
      this.#busy.delete(id);
    }
  }
}
