// What agents write on pull requests: how it's marked, and how much of it there may be. The agents and the
// user share one GitHub account, so without a mark nobody could tell who wrote something, and two AIs could
// go on answering each other.
import type { Db } from "./store/db.ts";

const MARK = "<!-- nightshift:ai -->";
const LINE = "*Written by an AI in Nightshift, not by the owner of this account.*";
const SIGNATURE = `${MARK}\n${LINE}\n\n`;
/** GitHub's own limit for a text, less what's added to it. */
export const MAX_SIGNED = 65_536 - SIGNATURE.length;
/** How many in a row on one pull request, until the user writes there or allows more. */
export const AI_ROW = 3;
/** How many in 24 hours on one pull request, whatever anyone writes. */
export const AI_DAY = 10;
const DAY = 86_400_000;
/** More than both limits need. The rest is for telling whose a text is if its mark was taken out. */
const KEPT = 200;

/** Anyone can copy the mark, so it only says something about a text from the account that the token belongs to. */
export const marked = (body: unknown): boolean => typeof body === "string" && body.trimStart().startsWith(MARK);

/** At the top, where nothing in the text can hide it. Never twice, also if an agent edits what it read. */
export const sign = (body: string): string => SIGNATURE + body.replaceAll(MARK, "").replaceAll(LINE, "").trimStart();

interface Post {
  /** "c" for a comment or "r" for a review, and GitHub's id. It starts with "?" until it's known that it arrived. */
  key: string;
  /** This PC's clock, for the limit per day. */
  at: number;
  /** GitHub's clock, to compare with what the user wrote. */
  theirs: number;
}

interface Kept {
  posts: Post[];
  /** Posts up to this time, on GitHub's clock, don't count as in a row any more. */
  reset: number;
  /** When the user last didn't allow more, so that they aren't asked again and again. */
  refused: number;
  /** Commits whose conflict the author has been told about, newest last. */
  told?: string[];
}

export interface PostChecks {
  /** When the user last wrote on the pull request themselves, on GitHub's clock. 0 if they didn't. */
  userWrote(since: number): Promise<number>;
  askForMore(inARow: number): Promise<boolean>;
}

/** Kept in the database, so a restart doesn't start the count again. */
export class GitHubPosts {
  readonly #db: Pick<Db, "setting" | "setSetting">;
  readonly #now: () => number;
  /** Pull requests about which the user is being asked. */
  static readonly #asking = new Set<string>();

  constructor(db: Pick<Db, "setting" | "setSetting">, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  #name = (repo: string, pull: number) => `githubPosts:${repo.toLowerCase()}#${pull}`;
  #read = (name: string): Kept => JSON.parse(this.#db.setting(name) || "null") ?? { posts: [], reset: 0, refused: 0 };
  #change(name: string, change: (kept: Kept) => void): void {
    const kept = this.#read(name);
    change(kept);
    this.#db.setSetting(name, JSON.stringify({ ...kept, posts: kept.posts.slice(-KEPT) }));
  }

  /** Also if someone who may edit comments took out the mark. */
  has(repo: string, pull: number, key: string): boolean {
    return this.#read(this.#name(repo, pull)).posts.some((p) => p.key === key);
  }

  /** Whether the author knows that this commit has a conflict. */
  wasTold(repo: string, pull: number, sha: string): boolean {
    return !!this.#read(this.#name(repo, pull)).told?.includes(sha);
  }

  setTold(repo: string, pull: number, sha: string, told: boolean): void {
    this.#change(this.#name(repo, pull), (kept) => void (kept.told = [...(kept.told ?? []).filter((s) => s !== sha), ...(told ? [sha] : [])].slice(-KEPT)));
  }

  /** Takes a place for one post, or throws. The place counts until "undo", which is only for a post that surely isn't there. */
  async reserve(repo: string, pull: number, { userWrote, askForMore }: PostChecks): Promise<{ done(key: string, theirs: number): void; undo(): void }> {
    const name = this.#name(repo, pull);
    const inARow = (kept = this.#read(name)) => kept.posts.filter((p) => p.theirs > kept.reset);
    const checkDay = () => {
      if (this.#read(name).posts.filter((p) => this.#now() - p.at < DAY).length >= AI_DAY) throw new Error(`Nightshift's agents have written ${AI_DAY} times on #${pull} in 24 hours, which is the limit. Put the rest in your report, and don't try it another way.`);
    };
    const stop = () => new Error(`Nightshift's agents have written ${AI_ROW} times in a row on #${pull}, and the user hasn't allowed more. It goes on once the user writes there. Put the rest in your report, and don't try it another way.`);
    checkDay();
    const before = inARow();
    if (before.length >= AI_ROW) {
      const wrote = await userWrote(Math.min(...before.map((p) => p.theirs)));
      this.#change(name, (kept) => {
        if (wrote > kept.reset) Object.assign(kept, { reset: wrote, refused: 0 });
      });
      if (inARow().length >= AI_ROW) {
        if (this.#now() - this.#read(name).refused < DAY || GitHubPosts.#asking.has(name)) throw stop();
        GitHubPosts.#asking.add(name);
        try {
          const counted = inARow();
          const yes = await askForMore(counted.length);
          this.#change(name, (kept) => {
            if (yes) Object.assign(kept, { reset: Math.max(kept.reset, ...counted.map((p) => p.theirs)), refused: 0 });
            else kept.refused = this.#now();
          });
        } finally {
          GitHubPosts.#asking.delete(name);
        }
      }
    }
    // From here on without a pause, so two at the same time can't take the same place.
    checkDay();
    if (inARow().length >= AI_ROW) throw stop();
    const id = `?${this.#now()}-${Math.random()}`;
    this.#change(name, (kept) => void kept.posts.push({ key: id, at: this.#now(), theirs: this.#now() }));
    return {
      done: (key, theirs) => this.#change(name, (kept) => {
        const post = kept.posts.find((p) => p.key === id);
        if (post) Object.assign(post, { key, theirs: theirs || post.theirs });
      }),
      undo: () => this.#change(name, (kept) => void (kept.posts = kept.posts.filter((p) => p.key !== id))),
    };
  }
}
