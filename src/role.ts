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
}

export function standing(db: Db): Standing {
  return { role: ROLES.find((r) => r === db.setting("role")) ?? null, repo: db.setting("mainRepo") || null };
}

/** Changes no files, routines or other settings. */
export function setStanding(db: Db, role: unknown, repo: unknown): void {
  const chosen = ROLES.find((r) => r === role);
  if (!chosen) throw new ValidationError(["Choose what this Nightshift is for."]);
  const given = String(repo ?? "").trim();
  const name = given && parseGitHubRepo(given);
  if (name === undefined) throw new ValidationError(["Enter the main repository as owner/repository, like octocat/hello-world."]);
  if (chosen !== "use" && !name) throw new ValidationError(["Enter the main repository first, as owner/repository."]);
  db.transaction(() => {
    db.setSetting("role", chosen);
    db.setSetting("mainRepo", name);
  });
}

export const sameRepo = (a: string | null | undefined, b: string | null | undefined): boolean => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** What an agent is told that could change Nightshift or its repository. Null if nothing was chosen. */
export function aboutRole({ role, repo }: Standing): string | null {
  if (role === "main") return `This is the main Nightshift, and \`${repo}\` is its repository. Versions are made, tested and published here. Someone else's pull request gets into its source with the operation take_in_pull, and never with a merge on GitHub, because the next version would undo that.`;
  if (role === "contributor") return `This Nightshift is a contributor's. The main repository is \`${repo}\`, and changes go there as pull requests. It can't publish releases or merge into the main repository, so don't try that another way either.`;
  if (role === "use") return "This Nightshift is only used here. It isn't the main one, so it can't publish releases or take in pull requests. Only the user can change that, under Settings.";
  return null;
}
