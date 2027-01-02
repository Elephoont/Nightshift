// What a routine could do after a change of its settings that it couldn't before. An agent that controls
// Nightshift may change what it likes, except that this needs your yes. When it's not clear whether a
// change opens something, it counts as if it does: one question too many is better than one too few.
import path from "node:path";
import { FilePolicy, isName } from "./policy.ts";
import type { Answer, Changes, MatchRule, Routine } from "./types.ts";

/** A routine with the folder it works in, as a full path. */
export interface Placed {
  routine: Routine;
  folder: string;
}

const RANK: Record<Answer, number> = { allow: 0, ask: 1, refuse: 2 };
const looser = (now: Answer, was: Answer) => RANK[now] < RANK[was];
const HOW: Record<Answer, string> = { allow: "without asking you", ask: "if you approve it each time", refuse: "never" };
const VERBS = ["read", "change"] as const;
/** From what leaves your files alone to what changes them at once. */
const REACH: Changes[] = ["never", "ask", "apply", "direct"];

const policyOf = ({ routine, folder }: Placed) => new FilePolicy({ permissions: routine.permissions, folder, forbidden: [], locked: [] });
const placesOf = ({ routine, folder }: Placed) => [folder, ...routine.permissions.files.filter((f) => !isName(f.path)).map((f) => path.resolve(folder, f.path))];

/** The strictest answer that rules with exactly this text give, or null if there are none. */
function given(rules: MatchRule[], match: string): Answer | null {
  const found = rules.filter((r) => r.match === match).map((r) => r.answer);
  return found.length ? found.reduce((a, b) => (RANK[b] > RANK[a] ? b : a)) : null;
}

function matches(words: { one(match: string): string; other: string }, was: { rules: MatchRule[]; other: Answer }, now: { rules: MatchRule[]; other: Answer }): string[] {
  const found: string[] = [];
  if (looser(now.other, was.other)) found.push(`${words.other}, ${HOW[now.other]}`);
  for (const match of new Set(now.rules.map((r) => r.match))) {
    const answer = given(now.rules, match)!;
    if (looser(answer, given(was.rules, match) ?? was.other)) found.push(`${words.one(match)}, ${HOW[answer]}`);
  }
  // Without a strict rule, what it covered falls under another one.
  const loosest = [now.other, ...now.rules.map((r) => r.answer)].reduce((a, b) => (looser(b, a) ? b : a));
  for (const match of new Set(was.rules.map((r) => r.match))) {
    const answer = given(was.rules, match)!;
    if (given(now.rules, match) === null && looser(loosest, answer)) found.push(`Its stricter rule for "${match}" is gone`);
  }
  return found;
}

/**
 * In words, one per line, what "now" may do that "was" may not. Empty if there's nothing. For a new
 * routine, "was" is the one that makes it.
 */
export function wider(was: Placed, now: Placed): string[] {
  const [a, b] = [was.routine, now.routine];
  const [p, q] = [a.permissions, b.permissions];
  const found: string[] = [];

  for (const verb of VERBS) if (looser(q.elsewhere[verb], p.elsewhere[verb])) found.push(`It may ${verb} files anywhere else on this PC, ${HOW[q.elsewhere[verb]]}`);
  // The closest folder decides, so the answer can only be different from the one in "elsewhere" at or below a
  // place that one of the two names. Looking at each of those covers everything.
  const [before, after] = [policyOf(was), policyOf(now)];
  const seen = new Set<string>();
  for (const place of [...placesOf(was), ...placesOf(now)]) {
    if (seen.has(place.toLowerCase())) continue;
    seen.add(place.toLowerCase());
    if (place === now.folder && b.folder === "sandbox" && was.folder !== now.folder) continue; // a private folder of its own opens nothing of yours
    for (const verb of VERBS) {
      const answer = after.check(place, verb).action;
      if (looser(answer, before.check(place, verb).action)) found.push(`It may ${verb} files in ${place}, ${HOW[answer]}`);
    }
  }
  for (const rule of p.files.filter((f) => isName(f.path))) {
    const same = q.files.filter((f) => f.path.toLowerCase() === rule.path.toLowerCase());
    for (const verb of VERBS) if (rule[verb] !== "allow" && !same.some((f) => !looser(f[verb], rule[verb]))) found.push(`Its rule that keeps it from ${verb === "read" ? "reading" : "changing"} ${rule.path} is gone or less strict`);
  }

  found.push(...matches({ one: (m) => `It may run the command "${m}"`, other: "It may run any command that has no rule" }, { rules: p.commands, other: p.otherCommands }, { rules: q.commands, other: q.otherCommands }));
  found.push(...matches({ one: (m) => `It may read the website ${m}`, other: "It may read any website that has no rule" }, { rules: p.sites, other: p.otherSites }, { rules: q.sites, other: q.otherSites }));

  if (b.folder !== "sandbox" && REACH.indexOf(b.changes) > REACH.indexOf(a.changes)) found.push(b.changes === "direct" ? "It works directly in its folder, without a copy" : b.changes === "apply" ? "What it changes in its copy is applied by itself" : "What it changes in its copy can be applied, once you've looked at it");
  for (const id of b.connections) if (id !== "github-manage" && !a.connections.includes(id)) found.push(`It may use the connection "${id}"`);
  if (b.connections.includes("github-manage") && b.githubManageRepo &&
      (!a.connections.includes("github-manage") || a.githubManageRepo?.toLowerCase() !== b.githubManageRepo.toLowerCase())) {
    found.push(`It may manage the GitHub repository "${b.githubManageRepo}"`);
  }
  if (looser(b.createRoutines, a.createRoutines)) found.push(`It may create other routines, ${HOW[b.createRoutines]}`);
  if (looser(b.updates, a.updates)) found.push(`It may update Nightshift itself, ${HOW[b.updates]}`);
  for (const id of b.starts) if (!a.starts.includes(id)) found.push(`It may start the routine "${id}"`);
  if (b.cliTools && !a.cliTools) found.push("It may use the Claude CLI's own search (Grep, Glob) and web search (WebSearch), and on Codex and Antigravity their web search if every website is allowed");
  if (b.browser && !a.browser) found.push("It may use a browser on the websites its rules allow, and click and type there, which can change things on them");
  if (b.web && !a.web) found.push("Other programs can start it through a web address");
  if (b.github?.from === "anyone" && a.github?.from !== "anyone") found.push("It reads what strangers write in a GitHub repository");
  if (b.github?.from === "named" && a.github?.from !== "anyone") {
    const known = (a.github?.people ?? []).map((p) => p.toLowerCase());
    const more = (b.github.people ?? []).filter((p) => !known.includes(p.toLowerCase()));
    if (more.length) found.push(`It reads what these people write in a GitHub repository: ${more.join(", ")}`);
  }
  return found;
}
