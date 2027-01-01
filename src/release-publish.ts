// Publishes a version that was tested and installed on this PC as a GitHub release, for other PCs to update from.
// The file is the one Nightshift kept itself. Whoever asks only names the version and the commit, and nothing is
// published unless that commit has exactly the files that were tested.
import { createHash } from "node:crypto";
import { ASSET, newer, releasePaths } from "./release-update.ts";

/** The release file of a version that passed its tests, was installed here and hasn't changed since. */
export interface KeptRelease {
  version: string;
  /** SHA-256, in hex. */
  digest: string;
  data: Buffer;
}

/** Asks GitHub something about the one repository that was approved. */
export type Ask = (path: string, options?: { method?: string; body?: object; upload?: Buffer }) => Promise<unknown>;

/** Keeps the status, because "not there" can be a good answer. */
export class GitHubError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

interface Asset {
  id: number;
  name: string;
  state?: string;
  size?: number;
  digest?: string | null;
}

export interface Release {
  id: number;
  tag_name: string;
  name: string | null;
  draft: boolean;
  prerelease: boolean;
  target_commitish?: string;
  html_url?: string;
  published_at?: string | null;
  body?: string | null;
  assets: Asset[];
}

const PER_PAGE = 20;
const MAX_PAGES = 50;
/** Names of files in an error. The rest is counted. */
const NAMED = 20;

/** What's worth knowing about a release, without the addresses and people GitHub adds to each file. */
export function describeRelease(value: unknown) {
  const r = release(value);
  return {
    id: r.id, tag_name: r.tag_name, name: r.name, draft: r.draft, prerelease: r.prerelease, target_commitish: r.target_commitish,
    published_at: r.published_at, html_url: r.html_url,
    assets: r.assets.map(({ id, name, state, size, digest }) => ({ id, name, state, size, digest })), body: r.body,
  };
}

function release(value: unknown): Release {
  const r = value as Release | null;
  if (!r || !Number.isSafeInteger(r.id) || r.id < 1 || typeof r.tag_name !== "string" || typeof r.draft !== "boolean" || !Array.isArray(r.assets)) {
    throw new Error("GitHub didn't return a release.");
  }
  return r;
}

const orNull = async (asked: Promise<unknown>): Promise<unknown> => {
  try {
    return await asked;
  } catch (e) {
    if (e instanceof GitHubError && e.status === 404) return null;
    throw e;
  }
};

const gitHash = (data: Buffer) => createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex");

/** Git may have stored a text file with other line ends than it has on this PC. */
function isBlob(data: Buffer, sha: string): boolean {
  if (gitHash(data) === sha) return true;
  return !data.includes(0) && gitHash(Buffer.from(data.toString("latin1").replaceAll("\r\n", "\n"), "latin1")) === sha;
}

/** How the tested files differ from those in a commit, in words. Empty if they're the same. */
export function differences(files: Record<string, string>, tree: readonly { path: string; type: string; mode: string; sha: string }[]): string[] {
  // Folders aren't files, but anything else has to match, so a link or a submodule can't pass for one.
  const committed = new Map(tree.filter((t) => t.type !== "tree").map((t) => [t.path, t]));
  const wanted = new Set(releasePaths([...committed.keys()]));
  const tested = Object.keys(files).sort();
  return [
    ...tested.flatMap((name) => {
      const there = committed.get(name);
      if (!there || !wanted.has(name)) return [`${name} isn't in the commit`];
      const same = there.type === "blob" && /^100(644|755)$/.test(there.mode) && isBlob(Buffer.from(files[name], "base64"), there.sha);
      return same ? [] : [`${name} is different`];
    }),
    ...[...wanted].filter((name) => !Object.hasOwn(files, name)).map((name) => `${name} is only in the commit`),
  ];
}

/** Refuses unless the commit is on the default branch and has exactly the files that were tested. */
async function checkCommit(ask: Ask, kept: KeptRelease, sha: string): Promise<void> {
  const files = JSON.parse(kept.data.toString("utf8")) as Record<string, string>;
  const manifest = JSON.parse(Buffer.from(files["package.json"] ?? "", "base64").toString("utf8") || "{}") as { version?: unknown };
  if (manifest.version !== kept.version) throw new Error(`The kept file isn't version ${kept.version}.`);

  const { default_branch: main } = (await ask("")) as { default_branch?: unknown };
  if (typeof main !== "string" || !main) throw new Error("GitHub didn't say what the default branch is.");
  // Asked this way round, a commit that is on the branch has nothing that the branch lacks, so the answer stays small.
  const compared = (await orNull(ask(`/compare/${encodeURIComponent(main)}...${sha}`))) as { status?: unknown } | null;
  if (compared?.status !== "behind" && compared?.status !== "identical") throw new Error(`That commit isn't on ${main}, so it can't be released. Merge it first.`);

  const commit = (await ask(`/git/commits/${sha}`)) as { sha?: unknown; tree?: { sha?: unknown } };
  const treeSha = commit.tree?.sha;
  if (commit.sha !== sha || typeof treeSha !== "string" || !/^[0-9a-f]{40}$/.test(treeSha)) throw new Error("GitHub returned another commit.");
  const tree = (await ask(`/git/trees/${treeSha}?recursive=1`)) as { truncated?: unknown; tree?: unknown };
  if (tree.truncated !== false || !Array.isArray(tree.tree)) throw new Error("GitHub didn't return all files of the commit.");
  const wrong = differences(files, tree.tree);
  if (wrong.length) {
    const more = wrong.length > NAMED ? `, and ${wrong.length - NAMED} more` : "";
    throw new Error(`The commit doesn't have the files that were tested as ${kept.version}: ${wrong.slice(0, NAMED).join(", ")}${more}. The installed copy of that version has the tested files.`);
  }
}

async function allReleases(ask: Ask): Promise<Release[]> {
  const found: Release[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const some = await ask(`/releases?per_page=${PER_PAGE}&page=${page}`);
    if (!Array.isArray(some)) throw new Error("GitHub didn't return a list of releases.");
    found.push(...some.map(release));
    if (some.length < PER_PAGE) return found;
  }
  throw new Error("There are too many releases to be sure that this one isn't there yet.");
}

/** The commit a tag stands for, or null if there's no such tag. */
async function taggedCommit(ask: Ask, tag: string): Promise<string | null> {
  const ref = (await orNull(ask(`/git/ref/tags/${tag}`))) as { object?: { type?: unknown; sha?: unknown } } | null;
  if (!ref) return null;
  let object = ref.object;
  if (object?.type === "tag" && typeof object.sha === "string" && /^[0-9a-f]{40}$/.test(object.sha)) {
    object = ((await ask(`/git/tags/${object.sha}`)) as typeof ref).object; // a tag with a message of its own
  }
  if (object?.type !== "commit" || typeof object.sha !== "string") throw new Error(`The tag ${tag} doesn't stand for a commit.`);
  return object.sha;
}

const hasFile = (r: Release, kept: KeptRelease) => {
  const [file, ...others] = r.assets;
  return !others.length && file?.name === ASSET && file.state === "uploaded" && file.size === kept.data.length && file.digest === `sha256:${kept.digest}`;
};

/** One at a time per repository, so two runs can't both make the same release. */
const busy = new Set<string>();

export async function publishRelease(repo: string, ask: Ask, kept: KeptRelease, sha: string, notes: string) {
  const key = repo.toLowerCase();
  if (busy.has(key)) throw new Error("Another release of this repository is being published right now.");
  busy.add(key);
  try {
    return await publish(ask, kept, sha.toLowerCase(), notes);
  } finally {
    busy.delete(key);
  }
}

async function publish(ask: Ask, kept: KeptRelease, sha: string, notes: string) {
  const { version } = kept;
  const tag = `v${version}`;
  const name = `Nightshift ${version}`;
  await checkCommit(ask, kept, sha);

  const releases = await allReleases(ask);
  const same = releases.filter((r) => r.tag_name === tag);
  if (same.length > 1) throw new Error(`There are ${same.length} releases for ${tag} already. Look at them on GitHub first.`);
  const tagged = await taggedCommit(ask, tag);
  if (tagged && tagged !== sha) throw new Error(`The tag ${tag} already stands for another commit, ${tagged}.`);
  const done = (r: Release, already: boolean) => ({ published: true, alreadyThere: already, version, commit: sha, digest: `sha256:${kept.digest}`, release: describeRelease(r) });

  let draft = same[0];
  if (draft && !draft.draft) {
    if (tagged === sha && hasFile(draft, kept)) return done(draft, true);
    throw new Error(`${tag} is published already, with another file. A published release isn't changed, so publish a new version instead.`);
  }
  if (draft && draft.name !== name) throw new Error(`There's a draft for ${tag} that Nightshift didn't make. Publish or delete it on GitHub first.`);

  let stage = "Nothing is published.";
  try {
    if (!draft) {
      try {
        draft = release(await ask("/releases", { method: "POST", body: { tag_name: tag, target_commitish: sha, name, body: notes, draft: true, prerelease: false } }));
      } catch (e) {
        if (!(e instanceof GitHubError) || (e.status !== 403 && e.status !== 404)) throw e;
        throw new GitHubError(`${e.message} For a release, the token needs write access to Contents, and also to Workflows if the commit changes files in .github/workflows.`, e.status);
      }
    }
    const at = `/releases/${draft.id}`;
    stage = "Nothing is published. There's a draft, and the same call goes on with it.";
    const look = async () => {
      const now = release(await ask(at));
      if (now.id !== draft.id || now.tag_name !== tag || !now.draft) throw new Error("The draft was changed meanwhile. Look at it on GitHub.");
      return now;
    };
    let now = await look();
    if (!hasFile(now, kept)) {
      const other = now.assets.find((a) => a.name !== ASSET);
      if (other) throw new Error(`The draft has a file that Nightshift didn't put there: ${other.name}. Remove it on GitHub first.`);
      // What's left of an upload that was cut off. Nobody can have downloaded it, because it's only in a draft.
      for (const file of now.assets) await ask(`/releases/assets/${file.id}`, { method: "DELETE" });
      await ask(`${at}/assets?name=${ASSET}`, { method: "POST", upload: kept.data });
      now = await look();
      if (!hasFile(now, kept)) throw new Error("GitHub doesn't have the same file as this PC.");
    }

    stage = "It isn't certain whether it's published. The same call finds out, and goes on if it isn't.";
    const newest = releases.every((r) => r.draft || r.prerelease || !newer(r.tag_name, version));
    await ask(at, { method: "PATCH", body: { tag_name: tag, target_commitish: sha, name, body: notes, draft: false, prerelease: false, make_latest: String(newest) } });
    const finished = release(await ask(at));
    if (finished.draft || finished.tag_name !== tag || !hasFile(finished, kept) || (await taggedCommit(ask, tag)) !== sha) throw new Error("GitHub doesn't show the release as it should be. Look at it there.");
    return done(finished, false);
  } catch (e) {
    throw new Error(`${(e as Error).message} ${stage}`);
  }
}
