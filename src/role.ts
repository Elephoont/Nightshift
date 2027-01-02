// What this copy of Nightshift is for: only used, a contributor's that sends pull requests, or the main one that takes
// them in and publishes versions. Only you choose it, under Settings. GitHub's own permissions stay the real
// protection. This prevents mistakes, such as a contributor's routine that publishes a release.
import { parseGitHubRepo } from "./github-management.ts";
import type { Db } from "./store/db.ts";
import { ValidationError } from "./store/validate.ts";

const ROLES = ["use", "contributor", "main"] as const;
export type Role = (typeof ROLES)[number];

export interface Standing {
  /** Null on an installation from before there were roles, until you choose. It goes on as it was. */
  role: Role | null;
  /** The main repository, as owner/repository. */
  repo: string | null;
  /** A contributor's own copy of it on GitHub. Kept with the other roles too, but it only counts for a contributor. */
  fork: string | null;
}

export function standing(db: Db): Standing {
  return { role: ROLES.find((r) => r === db.setting("role")) ?? null, repo: db.setting("mainRepo") || null, fork: db.setting("forkRepo") || null };
}

const ownerOf = (repo: string) => repo.split("/")[0];

/** Changes no files, routines or other settings. */
export function setStanding(db: Db, role: unknown, repo: unknown, fork?: unknown): void {
  const chosen = ROLES.find((r) => r === role);
  if (!chosen) throw new ValidationError(["Choose what this Nightshift is for."]);
  const given = String(repo ?? "").trim();
  const name = given && parseGitHubRepo(given);
  if (name === undefined) throw new ValidationError(["Enter the main repository as owner/repository, like octocat/hello-world."]);
  if (chosen !== "use" && !name) throw new ValidationError(["Enter the main repository first, as owner/repository."]);
  const own = parseGitHubRepo(String(fork ?? "").trim());
  if (chosen === "contributor") {
    if (!own) throw new ValidationError(["Enter your fork as owner/repository. It's your own copy of the main repository on GitHub."]);
    if (ownerOf(own).toLowerCase() === ownerOf(name).toLowerCase()) throw new ValidationError([`Your fork can't belong to ${ownerOf(name)}, because the main repository does. Enter the copy under your own account.`]);
  }
  db.transaction(() => {
    db.setSetting("role", chosen);
    db.setSetting("mainRepo", name);
    if (chosen === "contributor") db.setSetting("forkRepo", own!);
  });
}

export const sameRepo = (a: string | null | undefined, b: string | null | undefined): boolean => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** Whose branches a pull request into this repository has to come from, or null if that's free. */
export function forkOwner({ role, repo: main, fork }: Standing, repo: string): string | null {
  return role === "contributor" && fork && sameRepo(main, repo) ? ownerOf(fork) : null;
}

/** What still has to be done before a contributor's ready-made routine can work, in that order. "origin" and "upstream" are those of the source folder. */
export function beforeContributing({ role, repo, fork }: Standing, now: { origin: string | null; upstream: string | null; github: boolean }): string[] {
  const steps: string[] = [];
  if (role !== "contributor") steps.push("Under Settings, Updates, choose Contributor and enter the main repository and your fork.");
  else if (!fork) steps.push("Under Settings, Updates, enter your fork.");
  else if (!sameRepo(now.origin, fork)) steps.push(`The source folder under Settings, Updates isn't a clone of ${fork}. Choose your clone there, or enter it in the form as the folder it works in.`);
  else if (!sameRepo(now.upstream, repo)) steps.push(`In your clone, run: git remote add upstream https://github.com/${repo}.git`);
  if (!now.github) steps.push("Under Settings, GitHub, save a token and allow routines to manage GitHub repositories.");
  return steps;
}

/** What an agent is told that could change Nightshift or its repository. Null if nothing was chosen. */
export function aboutRole({ role, repo, fork }: Standing): string | null {
  if (role === "main") return `This is the main Nightshift, and \`${repo}\` is its repository. Versions are made, tested and published here. Someone else's pull request gets into its source with the operation take_in_pull, and never with a merge on GitHub, because the next version would undo that.`;
  if (role === "contributor") {
    const from = fork
      ? `Its fork is \`${fork}\`: push a branch there, and open the pull request in \`${repo}\` with the head \`${ownerOf(fork)}:branch\` and a plain branch of the main repository as base.`
      : "The user hasn't entered its fork yet, under Settings, Updates. The head of a pull request from a fork is `owner:branch`, with the fork's owner.";
    return `This Nightshift is a contributor's. The main repository is \`${repo}\`, and changes go there as pull requests. ${from} It can't publish releases or merge into the main repository, so don't try that another way either.`;
  }
  if (role === "use") return "This Nightshift is only used here. It isn't the main one, so it can't publish releases or take in pull requests. Only the user can change that, under Settings.";
  return null;
}

/** The same for an agent that looks at the app's settings. */
export function standingSettings({ role, repo, fork }: Standing): object {
  return {
    thisNightshiftIs: role ?? "not chosen yet", mainRepository: repo,
    ...(role === "contributor" && { fork: fork ?? "not entered yet", headOfItsPullRequests: `${fork ? ownerOf(fork) : "owner"}:branch` }),
  };
}
