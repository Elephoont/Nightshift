// How hard a piece of work is for a coding agent, which isn't the same as how hard it is for a person. Ideas and runs
// can have such a rating, and Automatic goes by it (see providers.ts). It never changes what a run may do.
//
// Yours always wins over an agent's. What can still be added to it is that a run didn't manage: then the next try
// counts as harder, and your own rating stays as you wrote it.
import { ValidationError } from "./store/validate.ts";
import type { Difficulty, Rating, RunRating } from "./types.ts";

export const DIFFICULTIES: readonly Difficulty[] = ["small", "medium", "large"];
/** Who rated it if nobody did and it's Nightshift's own guess, or if it raised one. */
export const ITSELF = "Nightshift";
const LONGEST_WHY = 300;

/** What each of them means, for agents. */
export const MEANING = "small: few files, clear instructions, a test or check that shows it works, and nothing left to decide. medium: several related files or some edge cases, in a way that's well understood. large: a lot to keep in mind at once, such as permissions, security or things that happen at the same time, open choices, or a fault without a clear cause. If in doubt, take the harder one.";

const isHarder = (a: Difficulty, b: Difficulty): boolean => DIFFICULTIES.indexOf(a) > DIFFICULTIES.indexOf(b);

/** Checks a new rating. An agent has to say why, and you don't. "by" is null for you. */
export function checkRating(level: unknown, why: unknown, by: string | null): Rating {
  if (!DIFFICULTIES.includes(level as Difficulty)) throw new ValidationError([`A difficulty can be ${DIFFICULTIES.join(", ")}.`]);
  if (why !== undefined && why !== null && typeof why !== "string") throw new ValidationError(["The reason for a difficulty must be text."]);
  const words = (why ?? "").replace(/\r\n?/g, "\n").split("\n").map((line) => line.replace(/[^\S\n]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!words && by !== null) throw new ValidationError(["Say in a sentence why it has that difficulty."]);
  if (words.length > LONGEST_WHY) throw new ValidationError([`The reason for a difficulty is limited to ${LONGEST_WHY} characters.`]);
  return { level: level as Difficulty, why: words, by };
}

export const readRating = (saved: string | null | undefined): RunRating | null => (saved ? JSON.parse(saved) : null);

/** What counts: the rating, or what it was raised to since. */
export const levelOf = ({ level, raised }: Rating): Difficulty => (raised && isHarder(raised.level, level) ? raised.level : level);

/** The same rating, but counting as at least this hard from now on. Null if it does already. */
export const raise = <T extends Rating>(rating: T, to: Rating & { by: string }): T | null => (isHarder(to.level, levelOf(rating)) ? { ...rating, raised: to } : null);

/** In a few words, such as: small by "Planner", but counts as medium now. */
export function inShort(rating: Rating, you: string): string {
  const by = rating.by === null ? you : rating.by === ITSELF ? "Nightshift's own guess" : `"${rating.by}"`;
  const now = levelOf(rating);
  return `${rating.level} by ${by}${now === rating.level ? "" : `, but counts as ${now} now`}`;
}

/** The same with the reasons, in one line. */
export function inFull(rating: Rating, you: string): string {
  const { raised } = rating;
  const why = rating.why.replace(/\s+/g, " ");
  return `${inShort(rating, you)}${why ? `. Why: ${why}` : ""}${raised && levelOf(rating) !== rating.level ? `${/[.!?]$/.test(why) ? "" : "."} Why it counts as harder: ${raised.why.replace(/\s+/g, " ")}` : ""}`;
}

/** Signs of work with a lot to keep in mind. One of them can be a passing remark, two are taken seriously. */
const SIGNS = [
  /\b(rewrit|redesign|re-?architect|rebuild|migrat)\w*/i,
  /\b(concurren\w*|race conditions?|deadlocks?|in parallel)\b/i,
  /\b(security|permissions?|encrypt\w*|sandbox\w*|credentials?)\b/i,
  /\b(several|multiple) (machines|computers|pcs)\b/i,
  /\b(can't|cannot|couldn't) (be )?reproduced?\b|\bnot reproduced\b|\bcause (is |was )?(un|not )(known|clear)\b|\bintermittent\w*/i,
  /\b(open-ended|figure out|brainstorm\w*|investigat\w*)\b/i,
];

/**
 * For work that nobody rated. It never says small, because that would take work from Claude that nobody has judged, and
 * says nothing if there's no sign of anything.
 */
export function guess(text: string): Rating | null {
  const signs = SIGNS.filter((s) => s.test(text)).length;
  return signs ? { level: signs > 1 ? "large" : "medium", why: "Nobody rated it, and this is what its words suggest.", by: ITSELF } : null;
}
