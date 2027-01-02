/** Whose model does the work (see providers.ts). */
export type Provider = "claude" | "codex" | "gemini" | "antigravity";
/** "auto" chooses when a run starts, by the kind of work and how much of each limit is left. */
export const PROVIDER_CHOICES = ["claude", "codex", "gemini", "antigravity", "auto"] as const;
export type ProviderChoice = (typeof PROVIDER_CHOICES)[number];

/** What goes for every routine unless it says otherwise. */
export interface ClaudeSettings {
  /** A short name such as "sonnet", a full model id, or null for whatever your plan starts with. */
  model: string | null;
  runsAtOnce: number;
  /** Stop starting runs once they've used this many tokens today. 0 = no cap. */
  dailyTokens: number;
}

/** What Anthropic last said about your plan's limits. It comes along with the answers to runs. */
export interface Plan {
  at: number;
  status: "allowed" | "allowed_warning" | "rejected";
  /** Which limit the status is about, such as "five_hour". */
  type: string | null;
  resetsAt: number | null;
  windows: { name: string; used: number; resetsAt: number }[];
}

export type Answer = "allow" | "ask" | "refuse";

export interface FileAnswers {
  read: Answer;
  change: Answer;
}

/**
 * A full path, a path inside the routine's folder ("config\\live.json"), or a bare name
 * that applies in every folder (".env*", "*.pem").
 */
export interface FileRule extends FileAnswers {
  path: string;
}

/** A command or website, with * as a wildcard. */
export interface MatchRule {
  match: string;
  answer: Answer;
}

/** What a routine may do. You define all of it; see policy.ts for how rules combine. */
export interface Permissions {
  ownFolder: FileAnswers;
  files: FileRule[];
  elsewhere: FileAnswers;
  commands: MatchRule[];
  otherCommands: Answer;
  sites: MatchRule[];
  otherSites: Answer;
}

export interface Limits {
  minutes: number;
  toolCalls: number;
  /** 0 = no cap. */
  tokens: number;
  /** How long an approval may wait in the inbox before it counts as "no". */
  approvalMinutes: number;
}

/**
 * What happens to files a run changes in your folder. "direct" works in the folder itself. The others
 * work in a copy: "ask" lets you look first, "apply" puts changes back by itself, "never" drops them.
 */
export const CHANGES = ["ask", "apply", "never", "direct"] as const;
export type Changes = (typeof CHANGES)[number];

export type Notify = "always" | "only-if-needed" | "never";

/** Starts a routine when files change. */
export interface Watch {
  /** Full path, or null for the routine's own folder. */
  folder: string | null;
  /** A file name pattern such as *.csv, or null for any file. */
  files: string | null;
  /** The least time between two runs it starts, in minutes. */
  gapMinutes: number;
}

/** When a routine that comes after another one starts: if that one finished, if it also needs you, or if it failed. */
export const AFTER_WHEN = ["finished", "needed", "failed"] as const;
export type AfterWhen = (typeof AFTER_WHEN)[number];

/** Starts a routine on plan that would otherwise go unused. */
export interface Spare {
  /** The least time between two runs it starts. */
  gapHours: number;
}

export const PC_EVENTS = ["idle", "unlock", "close", "crash"] as const;
/** Starts a routine when something happens on this PC. */
export interface PcTrigger {
  event: (typeof PC_EVENTS)[number];
  /** "idle" only: how long you've been away. */
  idleMinutes: number;
  /** "close" and "crash" only: its file name, such as blender.exe. Null for any that crashes. */
  program: string | null;
  gapMinutes: number;
}

/** "updates" is what happens on open pull requests: new commits, comments and reviews. */
export const GITHUB_EVENTS = ["issues", "pulls", "updates", "failures"] as const;
export const GITHUB_FROM = ["members", "named", "anyone"] as const;
export interface GitHubTrigger {
  /** owner/name */
  repo: string;
  events: (typeof GITHUB_EVENTS)[number][];
  /** "members" leaves out what strangers write in a public repository. "named" is members and "people". */
  from: (typeof GITHUB_FROM)[number];
  /** Only with "named": names of GitHub accounts. */
  people?: string[];
  /** Leaves out pull requests from the account that the token belongs to. Only there if it's on. */
  skipOwn?: true;
}

export interface Routine {
  /** Folder name, and the stable identifier. */
  id: string;
  name: string;
  /** Five-field cron expression in local time, or null for manual runs only. */
  schedule: string | null;
  /** Id of another routine. This one starts whenever that one finishes. */
  after: string | null;
  afterWhen: AfterWhen;
  watch: Watch | null;
  spare: Spare | null;
  pc: PcTrigger | null;
  github: GitHubTrigger | null;
  /** Whether other programs can start it through its own web address. */
  web: boolean;
  /** Whether it may start by itself, in any of the ways above. */
  enabled: boolean;
  ifMissed: "run-once" | "skip";
  /** Null for the one in Settings. */
  provider: ProviderChoice | null;
  /** Short name or id, or null for the one in Settings. */
  model: string | null;
  /** Absolute path, or "sandbox" for a private folder. */
  folder: string;
  changes: Changes;
  permissions: Permissions;
  /** Ids of what it can use besides files, commands and websites (see connections.ts). All off unless you turn them on. */
  connections: string[];
  githubManageRepo: string | null;
  /** Whether its agent may create other routines. They never get more access than this one has. */
  createRoutines: Answer;
  /** Whether its agent may install a new version of Nightshift: never, once you approve it, or by itself. */
  updates: Answer;
  /** Ids of the routines its agent may start whenever it wants. */
  starts: string[];
  /** Whether Claude runs and their subagents may also use Grep, Glob and WebSearch, and those on Codex and Antigravity their web search. Off unless turned on. */
  cliTools: boolean;
  /** Whether its runs may use a browser on the websites that its rules allow (see browser.ts). Off unless turned on. */
  browser: boolean;
  limits: Limits;
  notify: Notify;
  /** The routine whose agent created this one, or null if you did. */
  createdBy: string | null;
  /** False until you approve a routine that an agent created. It can't run before that. */
  approved: boolean;
  instructions: string;
}

export type RunStatus =
  | "queued"
  | "running"
  | "waiting" // an approval is in the inbox
  | "succeeded"
  | "failed"
  | "stopped" // by you
  | "limit" // hit a time, tool-call or token limit
  | "interrupted"; // the app or PC went down mid-run

export const ACTIVE: readonly RunStatus[] = ["queued", "running", "waiting"];

export type Trigger = "schedule" | "missed" | "manual" | "reply" | "after" | "files" | "spare" | "pc" | "github" | "web" | "discord" | "chat" | "update" | "agent" | "idea";

/** Whether it ever starts by itself, as opposed to only when you start it. */
export const hasTrigger = (r: Pick<Routine, "schedule" | "after" | "watch" | "spare" | "pc" | "github" | "web">): boolean => !!(r.schedule || r.after || r.watch || r.spare || r.pc || r.github || r.web);

export interface Run {
  id: string;
  routineId: string;
  routineName: string;
  trigger: Trigger;
  status: RunStatus;
  /** Who did it. Null before it has started, and for runs from before there was a choice, which were all Claude's. */
  provider: Provider | null;
  model: string;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
  headline: string | null;
  summary: string | null;
  error: string | null;
  needsUser: boolean;
  tokensIn: number;
  tokensOut: number;
  /** The part of tokensIn that came from the cache. */
  tokensCached: number;
  toolCalls: number;
  blocked: number;
  /** Claude's own name for the conversation, so a reply can carry it on. */
  sessionId: string | null;
  /** Where it worked. A conversation can only be carried on in the same folder. */
  folder: string | null;
  /** Replies only: the run you replied to, and what you said. */
  continues: string | null;
  reply: string | null;
  /**
   * After another routine: the run that finished. Started by files: their paths, one per line. Started by
   * another routine's agent: its run, and its note from the second line on. Started for an idea on your board: the idea, in words
   * for the agent. Otherwise what happened, in words.
   */
  cause: string | null;
  /** The conversation it's a message in, if it is: a thread on Discord, or one on the Chat page (see APP_CHAT). */
  thread: string | null;
  /** How often it was started before and couldn't go on, and when it tries again. */
  tries: number;
  notBefore: number | null;
  /** Provider whose quota deferred dispatch. Deliberate delays and outage backoffs leave this unset. */
  quotaWait?: Provider | null;
  /** What notBefore is for, and whose: "limit:codex" or "offline:claude". Empty if it was asked to wait. */
  waitFor?: string | null;
  /** Notes that agents added while it waited, as JSON (see AddedNote). What you say yourself is a reply. */
  added?: string | null;
  /** It had already begun when it was cut off, so next time it carries on instead of starting over. */
  carryOn: boolean;
  /** The copy it worked in, or null if it worked in the folder itself. A reply uses the same one. */
  copy: string | null;
  /** The folder that copy was made from. */
  project: string | null;
  /** What became of the files it changed in its copy. Null if there weren't any. */
  changes: ChangeState | null;
  /** It ended without ever having reached Claude, so its agent did nothing. */
  unreached: boolean;
  /** How hard its task is, as JSON (see RunRating). Automatic goes by it. */
  rating?: string | null;
}

export type Difficulty = "small" | "medium" | "large";

/** How hard something is for a coding agent (see difficulty.ts). */
export interface Rating {
  level: Difficulty;
  why: string;
  /** The routine whose agent rated it, or Nightshift. Null if you did. */
  by: string | null;
  /** What it turned out to be at least, after a run that didn't manage or whose agent found out. It only counts if that's harder. */
  raised?: Omit<Rating, "raised"> & { by: string };
}

export interface RunRating extends Rating {
  /** The idea that the run is about. */
  idea?: number;
  /** Whether the raise comes from the run before it. */
  passedOn?: boolean;
}

export interface AddedNote {
  /** The run that left it, or empty for a Claude app on this PC. */
  runId: string;
  by: string;
  text: string;
}

/** Why a run isn't at work, in words that go after its name, and when it can start at the earliest, if that's known. */
export interface Wait {
  reason: string;
  until: number | null;
}

/** A run that isn't over, and why it waits if it does. */
export interface ActiveRun {
  run: Run;
  wait: Wait | null;
}

export type ChangeState =
  | "pending" // waiting for you
  | "applied"
  | "discarded"
  | "replaced"; // a reply went on with them, so they're part of that run now

/** One file that's different in a run's copy. */
export interface FileChange {
  path: string;
  kind: "added" | "changed" | "deleted";
  /** What it became, as a hash, so that you get exactly what you looked at. Null if it was deleted. */
  hash: string | null;
  /** What your own file has to be for this to fit. Null if there shouldn't be one, "?" if that's not known. */
  was: string | null;
  /** Null if it isn't text or is too long. */
  diff: string | null;
  /** Why it needs a closer look, if it does. */
  flag: string | null;
}

export type RunEventKind = "prompt" | "text" | "tool" | "blocked" | "asked" | "memory" | "note" | "error";

export interface RunEvent {
  id: number;
  runId: string;
  at: number;
  kind: RunEventKind;
  text: string;
  detail: string | null;
  /** The subagent that did it. Null if it was the run itself. */
  agent: string | null;
}

export type InboxKind = "report" | "problem" | "approval" | "proposal" | "changes" | "brief" | "server" | "question" | "update" | "message" | "idea";

export type IdeaStatus =
  | "suggested" // by a routine, and waiting for your yes
  | "open"
  | "taken"
  | "done"
  | "dropped";

/** Something on the ideas board (see ideas.ts). */
export interface Idea {
  id: number;
  at: number;
  title: string;
  about: string;
  status: IdeaStatus;
  /** The only routine that may take it, or null if any may. */
  routineId: string | null;
  /** The run and the routine that suggested it. Null if you added it. */
  byRun: string | null;
  byName: string | null;
  /** The routine that has it or did it, by id and name, and the run it did that in. */
  takenBy: string | null;
  takenName: string | null;
  runId: string | null;
  /** What that routine wrote when it finished or gave it back. */
  note: string | null;
  /** How hard it is, as JSON (see Rating). Null if nobody said. */
  rating: string | null;
  changedAt: number;
  /** Its place in your order, lowest first. Null until it has been open. */
  rank: number | null;
  /** When you put it in the queue for its worker, or null if it isn't there. */
  queuedAt: number | null;
  /** The run that was last started for it from the board. */
  startedRun: string | null;
  /** The numbers of the ideas that have to be done before it, as JSON. Null if there are none. */
  needs: string | null;
}

/** Who would do an idea, and how far that is, for its card on the board. */
export interface IdeaWork {
  /** The routine it's for, or else the one that answers you. The id is null if that one is gone. */
  worker: { id: string | null; name: string };
  /** What pressing the main button does. Null if it can't be started as things are. */
  can: "start" | "queue" | null;
  /** Why it can't start this moment, in a sentence. */
  why: string | null;
  /** Its place among what's queued for the same worker, from 1. Null if it isn't queued, or waits for another idea. */
  place: number | null;
  /** The run that was last started for it, and why that one waits if it does. */
  run: { id: string; status: RunStatus; wait: Wait | null } | null;
}

/** Something an agent asks you. You can always write an answer of your own. */
export interface Question {
  question: string;
  options: { label: string; description: string | null }[];
  /** Whether you may pick more than one. */
  multiple: boolean;
}

export interface InboxItem {
  id: number;
  kind: InboxKind;
  runId: string;
  routineId: string;
  routineName: string;
  at: number;
  title: string;
  body: string;
  readAt: number | null;
  /** Approvals, proposals and changed files: pending until you answer, or until an approval times out. */
  answer: "pending" | "allowed" | "denied" | "expired" | null;
  /** Approvals: what "Always allow" would allow from now on, if there is such a thing. */
  always: string | null;
  /** The routine a proposal is about, the copy an update would be installed from, or the number of an idea. */
  about: string | null;
  /** Questions only: the list of them as JSON, and what you answered in words. */
  questions: string | null;
  response: string | null;
}

/** When the icon next to the clock shows a notification. */
export const NOTIFY_ME = ["needed", "all", "off"] as const;
export type NotifyMe = (typeof NOTIFY_ME)[number];

export interface BriefSettings {
  enabled: boolean;
  /** Local time, like "08:00". */
  time: string;
  days: "weekdays" | "daily";
}
