// Your own private Discord bot: it sends you what lands in your inbox, and you can start, answer and
// reply from your phone. Nightshift connects out to Discord, so nothing on this PC is open to the
// internet. The bot only listens to one account: yours if you entered its ID, and otherwise the one that
// made the bot. It does so in direct messages, and in one channel that you can pick for chatting with
// the agent (see chat.ts). In a server that you pick, it keeps a log of everything that happened, and
// routines that may do so can change that server (see guild.ts).
import { createHash, randomBytes } from "node:crypto";
import { askRoutine } from "./ask.ts";
import { boardOn, boardText, limitsText, waitLine } from "./board.ts";
import { type ChatChannel, chatChannel, chatText, inApp, linkTo, splitAnswer, threadName } from "./chat.ts";
import { type Attachment, isPicture, loadPictures } from "./discord-files.ts";
import { accessOf, checkCall, isAdministrator, type SentFile, type ServerAccess, type ServerCall } from "./guild.ts";
import { IDEAS, readIdea, saveIdea, waitsFor } from "./ideas.ts";
import { type Presence, presenceOf, type Seen } from "./pc.ts";
import { onlyPictures, type Picture } from "./pictures.ts";
import { inWords, reach } from "./reach.ts";
import type { Runner } from "./runner.ts";
import type { Secrets } from "./secrets.ts";
import { describe } from "./policy.ts";
import { NAMES } from "./providers.ts";
import type { Db } from "./store/db.ts";
import type { Routines } from "./store/routines.ts";
import { ValidationError } from "./store/validate.ts";
import { worthTelling } from "./tray.ts";
import type { Given } from "./questions.ts";
import type { InboxItem, Question, Routine, Run } from "./types.ts";

const DIRECT_MESSAGES = 1 << 12;
/** Servers, their messages, and what's in those. Discord refuses the last one until it's turned on for the bot. */
const CHAT = (1 << 0) | (1 << 9) | (1 << 15);
const NOT_TURNED_ON = 4014;
/** How Discord says that a bot may read messages: the first is for bots in 100 servers or more. */
const MAY_READ = (1 << 18) | (1 << 19);
const READ_SWITCH = 1 << 19;
/** The switches that a bot can change for itself. */
const SWITCHES = (1 << 13) | (1 << 15) | READ_SWITCH;
const HOW_TO_READ = "On https://discord.com/developers/applications, pick the bot, open Bot, turn on Message Content Intent and save.";
/** What you type is shown as being answered for 10 seconds each time. */
const TYPING = 8_000;
/** Longer answers get a file. */
const MOST_PARTS = 10;
const NO_PREVIEWS = 1 << 2;
/** It arrives without a sound. */
const SILENT = 1 << 12;
/** Discord's code for a file that's too big for it. */
const FILE_TOO_BIG = 40005;
const LONGEST = 1_900;
/** After a long time offline, only what still needs an answer is sent one by one. */
const AT_ONCE = 8;
/** How long after the connection failed it tries to send again. */
const RETRY = 15_000;
/** Of how many runs it remembers that you asked for them there. */
const ASKED_KEPT = 50;
/** They have to fit in one message. */
const IDEAS_SHOWN = 10;
const WAITS = [1, 2, 5, 15, 60, 300];
/** Codes with which Discord says that trying again is pointless. */
const FINAL = [4004, 4010, 4011, 4012, 4013, 4014];
/** A message that another account wrote, such as the bot you had before. */
const NOT_ITS_OWN = 50005;

/** The channel for the log. It's made if there's none, and then only you and the bot can see it. */
const LOG = "nightshift-log";
const LOG_AT_ONCE = 20;
// Permissions, as Discord numbers them.
const ADMINISTRATOR = 1n << 3n;
const MANAGE_CHANNELS = 1n << 4n;
/** Seeing a channel, writing and adding files in it, and reading back what was said. */
const USE_CHANNEL = String((1n << 10n) | (1n << 11n) | (1n << 15n) | (1n << 16n));
const SEE_CHANNEL = String(1n << 10n);
const MARKS: Partial<Record<Run["status"], string>> = { succeeded: "✅", stopped: "⏹️" };

export interface DiscordSettings {
  when: "needed" | "all";
  /** Whether you can also start, answer and reply there, or only read. */
  control: boolean;
  /** Whether your inbox only comes as direct messages while you're away from this PC. */
  onlyAway: boolean;
  /** After how many minutes without keyboard or mouse you count as away. */
  awayMinutes: number;
}

export interface DiscordState {
  status: "off" | "connecting" | "online" | "failed";
  problem: string | null;
  bot: string | null;
  owner: string | null;
  /** Adds the bot to a server of yours. Discord only lets it write to you if you share one. */
  invite: string | null;
  /** Whether you can use its slash commands. "taken" if the bot has others already, which are left alone. */
  slash: "on" | "taken" | null;
  /** Why the log in your server stopped, if it did. */
  logProblem: string | null;
  /** Whether it hears you in the channel for chatting. "unread" if Discord doesn't let it read messages there yet. */
  chat: "on" | "unread" | null;
}

/** The server you picked, and the channel in it that gets the log. */
export interface PickedServer {
  id: string;
  name: string;
  channel: string;
}

export interface OfferedServer {
  id: string;
  name: string;
  /** Whether the bot may make channels there, and whether it may do everything. */
  may: boolean;
  full: boolean;
  /** Where you let it do everything there. */
  link: string;
}

export interface DiscordDeps {
  db: Db;
  routines: Routines;
  runner: Runner;
  secrets: Secrets;
  /** Lets the schedule know about a routine you've just approved. */
  tick(): void;
  /** The last look at whether you're at this PC. Without it, that isn't known. */
  seen?(): Seen;
}

interface Button {
  id: string;
  label: string;
  style?: "main" | "danger";
}
interface Post {
  text: string;
  file?: { name: string; text: string };
  /** One that an agent attached. */
  picture?: Picture;
  /** Whether it arrives without a sound, because something with one came just before it. */
  quiet?: boolean;
  buttons?: Button[];
  /** The run it's about, so that you can reply to it. */
  runId?: string;
  /** What the run's agent attached, which comes after it. */
  pictures?: Post[];
  /** What to send after it, each with its own buttons. */
  after?: InboxItem[];
}

const TEXT = 3;
const WHICH = { type: TEXT, name: "routine", description: "Which routine", required: true, autocomplete: true };
/** Discord shows these when you type a slash. "contexts" keeps them to direct messages with the bot. */
export const COMMANDS = [
  { name: "ask", description: "Ask the agent anything, or have it do something", options: [{ type: TEXT, name: "request", description: "What you'd like", required: true, max_length: 6_000 }] },
  { name: "run", description: "Start a routine", options: [WHICH, { type: TEXT, name: "note", description: "Something to tell it, only for this time", max_length: 4_000 }] },
  { name: "report", description: "What a routine reported last", options: [WHICH] },
  { name: "routines", description: "Your routines, with buttons to start them" },
  { name: "status", description: "What's running, and what ran last" },
  { name: "inbox", description: "What waits for your answer" },
  { name: "idea", description: "Put something on your ideas board, for a routine to pick up", options: [{ type: TEXT, name: "idea", description: "What should be done some day", required: true, max_length: 5_000 }] },
  { name: "ideas", description: "Your ideas board, and what routines suggest for it" },
  { name: "limits", description: "How much is used of your Claude, Codex and Antigravity limits" },
  { name: "stop", description: "Stop a run", options: [{ type: TEXT, name: "run", description: "Which one. Leave it out if only one is running", autocomplete: true }] },
  { name: "pause", description: "Start nothing new until you resume" },
  { name: "resume", description: "Go on after a pause" },
  { name: "server", description: "Keep a log in your server, and let the agent manage it", options: [{ type: TEXT, name: "name", description: "Which server, or off. Leave it out if the bot is in only one", max_length: 100 }] },
  { name: "board", description: "Keep a live overview pinned in your log's channel", options: [{ type: TEXT, name: "switch", description: "Say off to stop it. Leave it out to start", max_length: 100 }] },
  { name: "chat", description: "Pick a channel where you can chat with the agent without a command", options: [{ type: TEXT, name: "name", description: "Which channel, or off", max_length: 100 }] },
  { name: "help", description: "What you can say here" },
].map((c) => ({ type: 1, contexts: [1], integration_types: [0], ...c }));
const VERSION = createHash("sha256").update(JSON.stringify(COMMANDS)).digest("hex").slice(0, 16);

const OFF: DiscordState = { status: "off", problem: null, bot: null, owner: null, invite: null, slash: null, logProblem: null, chat: null };
/** These take nothing after them, so a sentence that begins with one is something for the agent. */
const BARE = ["routines", "list", "status", "inbox", "ideas", "limits", "pause", "resume", "help"];
const READ_ONLY: Post = { text: "I only tell you things here. You can change that in Nightshift, under Settings." };
const HELP: Post = {
  text: ["Here's what you can say, with or without a slash:", "**ask** *anything* gives the agent something to do that has nothing to do with a routine. A whole sentence does that too, without the word.","**run** *name* starts a routine. Without the slash, add a note after a colon, like *run git summary: only the last two days*.", "**report** *name* shows what a routine reported last.", "**routines** lists them, with buttons to start them.", "**status** says what's running.", "**inbox** shows what waits for you.", "**idea** *anything* puts it on your ideas board, and **ideas** shows the board.","**limits** shows how much is used of your Claude, Codex and Antigravity limits.", "**stop** *name* stops a run.", "**pause** and **resume** are for everything.", "**server** puts a log of everything in your server, and lets the agent manage it when you ask. **server off** stops that.", "**board** keeps a live overview pinned in the log's channel. **board off** removes it.", "**chat** *channel* picks a channel in your server where you can chat with the agent without a command. **chat off** stops that.", "To answer a report, use Discord's Reply on it."].join("\n"),
};
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** Links into Nightshift's own page mean nothing on a phone. */
const unlink = (text: string) => text.replace(/\[([^\]]+)\]\(#[^)]*\)/g, "$1");
const code = (text: string) => `\`\`\`\n${text}\n\`\`\``;
const words = (text: string) => text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter((w) => w && !["the", "my", "a", "routine", "please", "now"].includes(w));

export const discordSettings = (db: Db): DiscordSettings => ({ when: "needed", control: true, onlyAway: false, awayMinutes: 10, ...JSON.parse(db.setting("discord") ?? "{}") });

/** Inbox items that wait until you leave the PC, or that are about to be sent. Kept, so a restart doesn't lose them. */
const heldItems = (db: Db): number[] => JSON.parse(db.setting("discordHeld") ?? "[]");
const saveHeld = (db: Db, ids: number[]) => db.setSetting("discordHeld", JSON.stringify(ids));

/** Runs that you replied to or woke from Discord, so you get what comes of them there, also at the PC. */
const askedRuns = (db: Db): string[] => JSON.parse(db.setting("discordAsked") ?? "[]");

/** The ID of the one account it listens to, or empty for the account that made the bot. */
export const discordUser = (db: Db): string => db.setting("discordUser") ?? "";

export const discordServer = (db: Db): PickedServer | null => JSON.parse(db.setting("discordServer") ?? "null");

/** The overview's message, and what it says now. */
interface Shown {
  channel: string;
  id: string;
  text: string;
}
const shownBoard = (db: Db): Shown | null => JSON.parse(db.setting("discordBoardAt") ?? "null");

/** Reads a user ID as you'd paste it. A token is refused: it isn't needed, and whoever has it has your account. */
export function parseUser(value: unknown): string {
  const id = typeof value === "string" ? value.trim().replace(/^<@!?(\d+)>$/, "$1") : "";
  if (!id || /^\d{17,20}$/.test(id)) return id;
  if (/^[\w.-]{40,}$/.test(id)) throw new ValidationError(["That looks like a token, so it wasn't saved. Your account's token gives full access to your account, so don't paste it anywhere. Nightshift only needs your user ID, which is a number."]);
  throw new ValidationError(["A user ID is a number of 17 to 20 digits. In Discord, turn on Developer Mode under Settings, Advanced. Then right-click your name and press Copy User ID."]);
}

/** Which routines you may mean. One if it's clear. */
export function findRoutine<T extends { name: string }>(asked: string, routines: T[]): T[] {
  const want = words(asked);
  if (!want.length) return [];
  const exact = routines.filter((r) => words(r.name).join(" ") === want.join(" "));
  return exact.length ? exact : routines.filter((r) => want.every((w) => words(r.name).some((n) => n.startsWith(w))));
}

/** An answer from Discord that isn't what we hoped for. */
class Refused extends Error {
  readonly status: number;
  readonly code: number;
  /** Which part of a request was wrong, if Discord says so. */
  readonly detail: string;
  constructor(status: number, code: number, message: string, detail = "") {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

/** Whether the same request may well work a little later: the connection failed, or Discord is busy or broken. */
const passing = (e: unknown): boolean => !(e instanceof Refused) || e.status === 429 || e.status >= 500;
/** Keeps Discord's nonce within its 25-character limit while matching the same entry on retry. */
const logKey = (kind: string, value: string | number) => `log-${kind}-${createHash("sha256").update(String(value)).digest("hex").slice(0, 18)}`;
/** Whether an inbox item is the run's own end-of-run problem, not a later notice such as pausing the routine. */
const isRunProblem = (item: InboxItem, run: Run | null): boolean =>
  !!run?.endedAt && item.kind === "problem" && ["failed", "limit", "interrupted"].includes(run.status) && item.title === `${run.routineName} ${run.status === "limit" ? "hit a limit" : run.status === "interrupted" ? "was cut off" : "failed"}`;

export class Discord implements ServerAccess {
  readonly #d: DiscordDeps;
  readonly #base = process.env.NIGHTSHIFT_TEST_DISCORD ?? "https://discord.com/api/v10";
  readonly #testFiles = process.env.NIGHTSHIFT_TEST_DISCORD_FILES;
  readonly #update = () => this.#soon();
  state: DiscordState = OFF;
  #socket: WebSocket | null = null;
  #beat: NodeJS.Timeout | undefined;
  #again: NodeJS.Timeout | undefined;
  #timer: NodeJS.Timeout | undefined;
  /** Sends once more what the connection failed on. */
  #retry: NodeJS.Timeout | undefined;
  #tries = 0;
  #heard = true;
  #sequence: number | null = null;
  #session: { id: string; url: string } | null = null;
  #ownerId = "";
  #appId = "";
  /** The bot's own account. */
  #botId = "";
  /** Channels known to be in the server you picked, with their names. */
  readonly #inServer = new Map<string, string>();
  #lastTrouble = "";
  /** Shows that the agent is at work in your conversations, and looks whether it may read them by now. */
  #ticker: NodeJS.Timeout | undefined;
  #ticks = 0;
  /** Discord said no to reading messages, although the switch seemed to be on. */
  #refused = false;
  /** What you're saying in each conversation, so it's taken in order. */
  readonly #hearing = new Map<string, Promise<void>>();
  /** Whether a channel is a thread in the channel for chatting. */
  readonly #threads = new Map<string, boolean>();
  /** What you say in direct messages, which waits while the pictures of an earlier one are loaded. */
  #saying: Promise<void> = Promise.resolve();
  /** For inbox items that the connection failed on halfway: how many of their messages arrived, and where. */
  readonly #half = new Map<number, { channel: string; sent: number }>();
  /** Notes and pictures waiting for you to pick which routine to start. Kept only in memory. */
  readonly #picks = new Map<string, { note: string; pictures: string[]; routines: string[] }>();
  /** Runs in conversations that wait for their provider, and until when. You're told once. */
  readonly #told = new Map<string, number>();
  #channel = "";
  #sending: Promise<void> = Promise.resolve();
  /** The overview while it's being brought up to date. */
  #boarding: Promise<void> | null = null;
  /** Goes up whenever it starts or stops, so what was still under way knows it's too late. */
  #turn = 0;
  /** Whether you were there when it last looked. */
  #presence: Presence | null = null;

  constructor(deps: DiscordDeps) {
    this.#d = deps;
  }

  start(): void {
    this.close();
    if (!this.#d.secrets.get("discord")) return;
    this.#set({ ...OFF, status: "connecting" });
    this.#d.runner.on("change", this.#update);
    this.#ticker = setInterval(() => this.#tick(), TYPING);
    void this.#connect(this.#turn);
  }

  close(): void {
    this.#turn++;
    for (const id of [...this.#picks.keys()]) this.#dropPick(id);
    clearInterval(this.#beat);
    clearInterval(this.#ticker);
    clearTimeout(this.#again);
    clearTimeout(this.#timer);
    clearTimeout(this.#retry);
    this.#d.runner.off("change", this.#update);
    this.#socket?.close(1000);
    this.#socket = this.#session = this.#sequence = null;
    this.#channel = this.#ownerId = this.#lastTrouble = "";
    this.#inServer.clear();
    this.#threads.clear();
    this.#refused = false;
    this.#presence = null;
    this.#tries = 0;
    this.state = OFF;
  }

  /** Whether you're at the PC, or null if that doesn't matter for what you get. */
  get presence(): Presence | null {
    const { onlyAway, awayMinutes } = discordSettings(this.#d.db);
    return onlyAway ? presenceOf(this.#d.seen?.() ?? null, awayMinutes) : null;
  }

  /** Sends what waited for you to leave, and has the page show it, once you leave or it can't tell any more. */
  look(): void {
    if (this.state.status === "off") return;
    const now = this.presence;
    if (now === this.#presence) return;
    this.#presence = now;
    this.#d.runner.emit("change");
  }

  #set(state: DiscordState): void {
    const same = JSON.stringify(state) === JSON.stringify(this.state);
    this.state = state;
    if (!same) this.#d.runner.emit("change");
  }

  #fail(problem: string): void {
    clearInterval(this.#beat);
    this.#set({ ...this.state, status: "failed", problem });
  }

  async #ask(method: string, path: string, body?: object, file?: Post["file"] | SentFile): Promise<any> {
    for (let left = 3; ; left--) {
      let sent: string | FormData | undefined;
      const headers: Record<string, string> = { authorization: `Bot ${this.#d.secrets.get("discord")}`, "user-agent": "DiscordBot (https://discord.com, 1.0)" };
      if (file) {
        sent = new FormData();
        sent.append("payload_json", JSON.stringify(body));
        sent.append("files[0]", "data" in file ? new Blob([file.data]) : new Blob([file.text], { type: "text/plain" }), file.name);
      } else if (body) {
        sent = JSON.stringify(body);
        headers["content-type"] = "application/json";
      }
      const response = await reach(`${this.#base}${path}`, { method, headers, body: sent, signal: AbortSignal.timeout(file && "data" in file ? 180_000 : 30_000) });
      const json: any = response.status === 204 ? null : await response.json().catch(() => null);
      if (response.ok) return json;
      if (response.status === 429 && left > 0) {
        await new Promise((r) => setTimeout(r, Math.min(60, Number(json?.retry_after) || 1) * 1_000));
        continue;
      }
      throw new Refused(response.status, json?.code ?? 0, json?.message ?? `Discord answered with an error (${response.status}).`, json?.errors ? JSON.stringify(json.errors).slice(0, 1_500) : "");
    }
  }

  // The connection that brings your messages here

  async #connect(turn: number): Promise<void> {
    try {
      if (!this.#ownerId || !this.state.owner) {
        const app = await this.#ask("GET", "/applications/@me");
        if (turn !== this.#turn) return;
        this.#appId = app.id;
        this.#botId = app.bot?.id ?? app.id;
        this.#set({ ...this.state, chat: this.#chatState(app), bot: app.name, invite: `https://discord.com/oauth2/authorize?client_id=${app.id}&scope=bot+applications.commands&permissions=0` });
        const chosen = discordUser(this.#d.db);
        const owner = chosen ? await this.#user(chosen) : app.team ? app.team.members?.find((m: any) => m.user?.id === app.team.owner_user_id)?.user : app.owner;
        if (turn !== this.#turn) return;
        if (!owner?.id) return this.#fail(chosen ? "Discord doesn't know an account with the user ID you entered. Check the number." : "Discord doesn't say who this bot belongs to. Enter your user ID, so it knows whom to listen to.");
        if (owner.bot) return this.#fail("The user ID you entered belongs to a bot. Enter the one of your own account.");
        this.#ownerId = owner.id;
        this.#set({ ...this.state, owner: owner.username });
      }
      const url = this.#session?.url ?? (await this.#ask("GET", "/gateway/bot")).url;
      if (turn !== this.#turn) return;
      this.#open(turn, `${url.replace(/\/$/, "")}/?v=10&encoding=json`);
    } catch (e) {
      if (turn !== this.#turn) return;
      if (e instanceof Refused && e.status === 401) return this.#fail("Discord doesn't accept the token. Enter a new one.");
      this.#later(turn);
    }
  }

  /** Who has this ID, or null if nobody does. */
  #user(id: string): Promise<{ id: string; username: string; bot?: boolean } | null> {
    return this.#ask("GET", `/users/${id}`).catch((e) => {
      if (e instanceof Refused && e.status === 404) return null;
      throw e;
    });
  }

  /** Tells Discord which slash commands there are. If the bot has some from another program, those stay as they are. */
  async #register(turn: number): Promise<void> {
    const { db } = this.#d;
    const app = this.#appId;
    const at = `/applications/${app}/commands`;
    const last: { app: string; version: string; names: string[] } | null = JSON.parse(db.setting("discordCommands") ?? "null");
    const there: { name: string; description: string }[] = await this.#ask("GET", at);
    if (turn !== this.#turn) return;
    const before = last?.app === app ? last : null;
    const names = COMMANDS.map((c) => c.name);
    const ours = (c: { name: string; description: string }) => (before ? [...names, ...before.names].includes(c.name) : COMMANDS.some((o) => o.name === c.name && o.description === c.description));
    if (!there.every(ours)) return this.#set({ ...this.state, slash: "taken" });
    if (before?.version !== VERSION || there.length !== COMMANDS.length) {
      await this.#ask("PUT", at, COMMANDS);
      db.setSetting("discordCommands", JSON.stringify({ app, version: VERSION, names }));
      if (turn !== this.#turn) return;
    }
    this.#set({ ...this.state, slash: "on" });
  }

  #later(turn: number): void {
    clearInterval(this.#beat);
    clearTimeout(this.#again);
    const wait = WAITS[Math.min(this.#tries++, WAITS.length - 1)];
    if (this.#tries > 2) this.#set({ ...this.state, status: "connecting", problem: "Discord can't be reached right now. It keeps trying." });
    this.#again = setTimeout(() => void this.#connect(turn), wait * 1_000 * (0.75 + Math.random() / 2));
  }

  #open(turn: number, url: string): void {
    const socket = (this.#socket = new WebSocket(url));
    const send = (op: number, d: unknown) => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify({ op, d }));
    const beat = () => {
      // No answer to the last one means the connection is dead, even if it doesn't look it.
      if (!this.#heard) return socket.close(4000);
      this.#heard = false;
      send(1, this.#sequence);
    };
    /** In case it never even says hello. */
    const silent = setTimeout(() => socket.close(4000), 30_000);
    let over = false;
    const ended = (code: number) => {
      clearTimeout(silent);
      if (over || turn !== this.#turn) return;
      over = true;
      clearInterval(this.#beat);
      if (code === NOT_TURNED_ON && this.state.chat === "on") {
        // Everything else works without reading messages in your server, so go on with that.
        this.#refused = true;
        this.#session = this.#sequence = null;
        this.#set({ ...this.state, chat: "unread" });
        return this.#later(turn);
      }
      if (FINAL.includes(code)) return this.#fail(code === 4004 ? "Discord doesn't accept the token. Enter a new one." : `Discord refused the connection (${code}).`);
      if ([4007, 4009].includes(code)) this.#session = this.#sequence = null;
      this.#later(turn);
    };
    socket.addEventListener("close", (e) => ended(e.code));
    socket.addEventListener("error", () => ended(0));
    socket.addEventListener("message", (e) => {
      if (turn !== this.#turn || over) return;
      const { op, d, s, t } = JSON.parse(String(e.data));
      if (typeof s === "number") this.#sequence = s;
      if (op === 10) {
        clearTimeout(silent);
        this.#heard = true;
        clearInterval(this.#beat);
        this.#beat = setInterval(beat, d.heartbeat_interval);
        const token = this.#d.secrets.get("discord");
        if (this.#session) send(6, { token, session_id: this.#session.id, seq: this.#sequence });
        else send(2, { token, intents: DIRECT_MESSAGES | (this.state.chat === "on" ? CHAT : 0), properties: { os: "windows", browser: "bot", device: "bot" } });
      } else if (op === 11) this.#heard = true;
      else if (op === 1) send(1, this.#sequence);
      else if (op === 7) socket.close(4000);
      else if (op === 9) {
        if (!d) this.#session = this.#sequence = null;
        socket.close(4000);
      } else if (op === 0) this.#event(t, d);
    });
  }

  #event(name: string, d: any): void {
    if (name === "READY" || name === "RESUMED") {
      if (name === "READY") this.#session = { id: d.session_id, url: d.resume_gateway_url };
      this.#tries = 0;
      this.#set({ ...this.state, status: "online", problem: null });
      if (!this.state.slash) void this.#register(this.#turn).catch((e) => console.error("Discord didn't take the slash commands:", e.message));
      this.#soon();
    } else if (name === "MESSAGE_CREATE") {
      if (d.author?.bot || d.author?.id !== this.#ownerId) return;
      if (d.guild_id) return this.#hear(d);
      this.#channel = d.channel_id;
      void this.#inTurn(d).catch((e) => this.#trouble(e));
    } else if (name === "INTERACTION_CREATE") {
      if ((d.user ?? d.member?.user)?.id !== this.#ownerId) return;
      // In a server, only the buttons in your conversations count.
      if (d.guild_id && !(d.type === 3 && this.#d.db.runsInThread(String(d.channel_id ?? "")).length)) return;
      const handlers: Record<number, () => Promise<void>> = { 2: () => this.#slash(d), 3: () => this.#pressed(d), 4: () => this.#suggest(d) };
      void handlers[d.type]?.().catch((e) => (d.guild_id ? this.#chatTrouble(e, d.channel_id) : this.#trouble(e)));
    }
  }

  #trouble(e: Error): void {
    if (e instanceof ValidationError) return void this.#send({ text: e.message }).catch(() => {});
    // It tries again at every change, and the log doesn't get better from the same line each time.
    const said = inWords(e);
    if (said !== this.#lastTrouble) console.error("Discord:", said);
    this.#lastTrouble = said;
  }

  // Your server

  get server(): PickedServer | null {
    return discordServer(this.#d.db);
  }

  /** The servers the bot is in. */
  async servers(): Promise<OfferedServer[]> {
    if (this.state.status !== "online") throw new ValidationError([this.state.problem ?? "The bot isn't connected yet."]);
    const all: { id: string; name: string; permissions?: string }[] = await this.#ask("GET", "/users/@me/guilds");
    return all.map(({ id, name, permissions }) => {
      const has = BigInt(permissions ?? 0);
      const full = (has & ADMINISTRATOR) !== 0n;
      return { id, name, full, may: full || (has & MANAGE_CHANNELS) !== 0n, link: `https://discord.com/oauth2/authorize?client_id=${this.#appId}&scope=bot+applications.commands&permissions=${ADMINISTRATOR}&guild_id=${id}&disable_guild_select=true` };
    });
  }

  /** Starts the log in a server, or stops it if there's no id. Routines can only reach the server picked here. */
  async useServer(id: string): Promise<PickedServer | null> {
    const { db } = this.#d;
    if (!id) {
      await this.useBoard(false); // nothing would keep it up to date
      db.setSetting("discordServer", "null");
      this.#inServer.clear();
      this.#set({ ...this.state, logProblem: null });
      return null;
    }
    const turn = this.#turn;
    const server = (await this.servers()).find((s) => s.id === id);
    if (!server) throw new ValidationError(["The bot isn't in that server."]);
    if (!server.may) throw new ValidationError([`The bot may not make a channel in ${server.name} yet. Let it manage the server first.`]);
    const before = this.server;
    let channel: string;
    try {
      const there: any[] = await this.#ask("GET", `/guilds/${id}/channels`);
      const old = there.find((c) => before?.id === id && c.id === before.channel) ?? there.find((c) => c.type === 0 && c.name === LOG);
      channel = (old ?? (await this.#ask("POST", `/guilds/${id}/channels`, {
        name: LOG, type: 0, topic: "What your routines did. Written by Nightshift.",
        // The first is everyone in the server.
        permission_overwrites: [{ id, type: 0, deny: SEE_CHANNEL }, { id: this.#ownerId, type: 1, allow: USE_CHANNEL }, { id: this.#botId, type: 1, allow: USE_CHANNEL }],
      }))).id;
      await this.#ask("POST", `/channels/${channel}/messages`, this.#body({ text: "Nightshift's log goes here from now on. To answer something, use your direct messages with me." }));
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      throw new ValidationError([`Discord didn't let the bot set up the log in ${server.name}: ${e.message}`]);
    }
    if (turn !== this.#turn) throw new ValidationError(["The bot's settings changed meanwhile. Try again."]);
    const picked = { id, name: server.name, channel };
    db.setSetting("discordServer", JSON.stringify(picked));
    this.#inServer.clear();
    // Nothing from before you set it up.
    if (before?.id !== id) db.setSetting("discordLogged", JSON.stringify({ inbox: db.newestInbox(), at: Date.now() }));
    // The log has everything, so your direct messages can keep to what matters. You can change that.
    if (!before) db.setSetting("discord", JSON.stringify({ ...discordSettings(db), when: "needed" }));
    this.#set({ ...this.state, logProblem: null });
    this.#soon();
    return picked;
  }

  // The overview in the log's channel

  /** Starts the overview, or takes it away. */
  async useBoard(on: boolean): Promise<void> {
    const { db, runner } = this.#d;
    if (on) {
      if (!this.server) throw new ValidationError(["The overview goes in the log's channel, so set up the log first. Say **server** to the bot, or pick a server in Nightshift under Settings, Discord."]);
      const problem = this.state.status === "online" ? this.state.logProblem : (this.state.problem ?? "The bot isn't connected yet.");
      if (problem) throw new ValidationError([problem]);
      db.setSetting("discordBoard", "yes");
      await this.#showBoard();
      if (shownBoard(db)?.channel !== this.server?.channel) throw new ValidationError([this.state.logProblem ?? "Discord didn't take the overview just now. Nightshift keeps trying."]);
    } else {
      db.setSetting("discordBoard", "no");
      await this.#boarding;
      const shown = shownBoard(db);
      db.setSetting("discordBoardAt", "null");
      if (shown && this.state.status === "online") await this.#ask("DELETE", `/channels/${shown.channel}/messages/${shown.id}`).catch((e) => console.error("Discord didn't delete the overview:", e.message));
    }
    runner.emit("change");
  }

  /** Brings the overview up to date. If that's being done already, it waits for it. */
  #showBoard(): Promise<void> {
    return (this.#boarding ??= this.#board().catch((e) => this.#trouble(e)).finally(() => (this.#boarding = null)));
  }

  async #board(): Promise<void> {
    const { db, routines, runner } = this.#d;
    const { server } = this;
    if (!boardOn(db) || !server || this.state.status !== "online" || this.state.logProblem) return;
    const turn = this.#turn;
    const text = boardText(db, routines.all(), runner.paused, runner.active(), runner.agyLimits());
    const save = (id: string) => db.setSetting("discordBoardAt", JSON.stringify({ channel: server.channel, id, text }));
    const shown = shownBoard(db);
    if (shown?.channel === server.channel) {
      if (shown.text === text) return;
      try {
        await this.#ask("PATCH", `/channels/${shown.channel}/messages/${shown.id}`, { content: text, allowed_mentions: { parse: [] } });
        return save(shown.id);
      } catch (e) {
        // You may have deleted it. Then there's a new one.
        if (!(e instanceof Refused) || (e.status !== 404 && e.code !== NOT_ITS_OWN)) throw e;
      }
    } else if (shown) await this.#ask("DELETE", `/channels/${shown.channel}/messages/${shown.id}`).catch(() => {});
    if (turn !== this.#turn) return;
    try {
      const { id } = await this.#put(server.channel, { text });
      save(id);
      // It's still useful if the bot may not pin.
      await this.#ask("PUT", `/channels/${server.channel}/messages/pins/${id}`).catch((e) => console.error("Discord didn't pin the overview:", e.message));
    } catch (e) {
      if (!this.#isGone(e) || turn !== this.#turn) throw e;
      await this.#logStopped(server, e);
    }
  }

  async #useBoardNamed(which: string): Promise<Post> {
    const off = ["off", "none", "stop"].includes(which.toLowerCase());
    if (which && !off && which.toLowerCase() !== "on") return { text: "Say **board** to keep a live overview in your log's channel, or **board off** to remove it." };
    await this.useBoard(!off);
    return { text: off ? "The overview is gone." : `There's a live overview in <#${this.server!.channel}> now, pinned to the channel. It shows what's running, what waits for you, what comes next and how much of your plan is used. It uses no tokens.` };
  }

  async #useNamed(which: string): Promise<Post> {
    if (["off", "none", "stop"].includes(which.toLowerCase())) {
      await this.useServer("");
      return { text: "The log is off, and routines can't change your server any more. What's in the server stays." };
    }
    const all = await this.servers();
    if (!all.length) return { text: `I'm not in a server yet. Add me to one, then say **server** again:\n${this.state.invite}` };
    const found = which ? findRoutine(which, all) : all.length > 1 ? all.filter((s) => s.id === this.server?.id) : all;
    if (found.length !== 1) return { text: `Which one? Say **server** and its name: ${all.map((s) => s.name).join(", ")}` };
    const [server] = found;
    if (!server.may) return { text: `I may not change **${server.name}** yet. Open this link and authorize me there, then say **server** again. It makes me an administrator of that server, so I can set up all of it for you.\n${server.link}` };
    const picked = await this.useServer(server.id);
    const full = server.full ? "" : `\n\nI may make channels there, but not everything. To let the agent do all of it, open this link:\n${server.link}`;
    return { text: `The log now goes to <#${picked!.channel}> in **${server.name}**. Here you only get what's important or needs you.\n\nYou can also ask the agent to change that server, for example: *set up channels for my projects*. It asks you before it deletes anything.${full}` };
  }

  /** Makes sure that a channel is in your server, and returns its name. Your direct messages aren't. */
  async #nameOf(channel: string, server: string): Promise<string> {
    const known = this.#inServer.get(channel);
    if (known !== undefined) return known;
    const found = await this.#ask("GET", `/channels/${channel}`).catch((e) => {
      if (e instanceof Refused) return null;
      throw e;
    });
    if (found?.guild_id !== server) throw new ValidationError(["There's no such channel in the user's server, and anything outside it is off limits."]);
    this.#inServer.set(channel, `#${found.name}`);
    return `#${found.name}`;
  }

  async call(call: ServerCall): Promise<unknown> {
    const { server } = this;
    if (!server) throw new ValidationError(["The user hasn't picked a Discord server."]);
    if (this.state.status !== "online") throw new ValidationError(["The Discord bot isn't connected right now."]);
    const { channel, parts } = checkCall(call, server.id);
    if (channel && call.method === "PATCH" && parts.length) {
      if (!/^[1-9]\d*$/.test(parts[1] ?? "")) throw new ValidationError(['"path" must end with the id of the message to change.']);
      // You have to be able to trust what a request says when you press its button.
      if (this.#d.db.post(parts[1]) || shownBoard(this.#d.db)?.id === parts[1]) throw new ValidationError(["Nightshift sent that message itself, so it can't be changed. Send a new one instead."]);
    }
    try {
      if (channel) await this.#nameOf(channel, server.id);
      return await this.#ask(call.method, call.path, call.body as object | undefined);
    } catch (e) {
      if (e instanceof ValidationError) throw e;
      if (!(e instanceof Refused)) throw new ValidationError([`Discord couldn't be reached, so look whether this worked before you try again. ${(e as Error).message}`]);
      const hint = e.status === 403 ? " The bot lacks a permission for that, or its role is below the one it wants to change. To give it all permissions, the user can say \"server\" to the bot or look in Nightshift under Settings, Discord." : "";
      throw new ValidationError([`Discord refused it (${e.status}, code ${e.code}): ${e.message}${e.detail && ` ${e.detail}`}${hint}`]);
    }
  }

  async sendFile(file: SentFile, text: string, { channel, thread }: { channel: string | null; thread: string | null }): Promise<void> {
    if (this.state.status !== "online") throw new ValidationError(["The Discord bot isn't connected right now."]);
    try {
      if (channel) {
        if (!this.server) throw new ValidationError(["The user hasn't picked a Discord server."]);
        await this.#nameOf(channel, this.server.id);
      }
      await this.#ask("POST", `/channels/${channel ?? (thread && !inApp(thread) ? thread : await this.#dm())}/messages`, this.#body({ text }), file);
    } catch (e) {
      if (e instanceof ValidationError) throw e;
      if (!(e instanceof Refused)) throw new ValidationError([`Discord couldn't be reached, so the file may not have arrived. ${(e as Error).message}`]);
      throw new ValidationError([`Discord refused the file (${e.status}, code ${e.code}): ${e.message}`]);
    }
  }

  async about(call: ServerCall): Promise<string> {
    const { server } = this;
    if (!server) return "";
    const { channel, parts } = checkCall(call, server.id);
    if (channel) return `${await this.#nameOf(channel, server.id)} in ${server.name}`;
    if (parts[0] === "roles" && parts[1]) {
      const roles: any[] = await this.#ask("GET", `/guilds/${server.id}/roles`).catch(() => []);
      const role = roles.find((r) => r.id === parts[1]);
      if (role) return `The role ${role.name} in ${server.name}`;
    }
    return server.name;
  }

  async gate(call: ServerCall): Promise<string | null> {
    const { server } = this;
    if (!server) return null;
    const { channels, roles, administrator } = accessOf(call, checkCall(call, server.id));
    const everything = "It lets someone do everything in your server and see all of its channels";
    if (administrator) return everything;
    if (roles.length) {
      const all = (await this.call({ method: "GET", path: `/guilds/${server.id}/roles` })) as { id: string; permissions: string }[];
      if (all.some((r) => roles.includes(r.id) && isAdministrator(r.permissions))) return everything;
    }
    if (!channels.length) return null;
    const chat = chatChannel(this.#d.db);
    for (const id of [server.channel, ...(chat?.server === server.id ? [chat.id] : [])]) {
      const found = await this.#ask("GET", `/channels/${id}`).catch((e) => {
        if (e instanceof Refused && e.status === 404) return null;
        throw new ValidationError([`Nightshift couldn't look up which channels this is about, so nothing was changed. ${e.message}`]);
      });
      if (channels.includes(id) || (found?.parent_id && channels.includes(found.parent_id))) return "It changes who can use Nightshift's log or the channel where you chat with the agent";
    }
    return null;
  }

  // The channel where you chat with the agent

  /** Whether it can read there, going by what Discord says about the bot. */
  #chatState(app: { flags?: number }): DiscordState["chat"] {
    if (!chatChannel(this.#d.db)) return null;
    return !this.#refused && (app.flags === undefined || app.flags & MAY_READ) ? "on" : "unread";
  }

  /** Connects anew, because what it wants to hear can only be said at the start. */
  #renew(): void {
    this.#session = this.#sequence = null;
    this.#socket?.close(4000);
  }

  /** The text channels in the servers that the bot is in, without the log. */
  async channels(): Promise<ChatChannel[]> {
    const servers = await this.servers();
    const lists = await Promise.all(servers.slice(0, 10).map(async (s) => {
      const there: { id: string; name: string; type: number }[] = await this.#ask("GET", `/guilds/${s.id}/channels`);
      return there.filter((c) => c.type === 0 && c.id !== this.server?.channel).map((c) => ({ id: c.id, name: c.name, server: s.id, serverName: s.name }));
    }));
    return lists.flat();
  }

  /** Picks the channel where you can write without a command, or none if there's no id. */
  async useChat(id: string): Promise<ChatChannel | null> {
    const { db } = this.#d;
    const turn = this.#turn;
    const found = id ? (await this.channels()).find((c) => c.id === id) : null;
    if (found === undefined) throw new ValidationError(["The bot doesn't see that text channel in any server it's in."]);
    const app = found ? await this.#ask("GET", "/applications/@me") : {};
    if (turn !== this.#turn) throw new ValidationError(["The bot's settings changed meanwhile. Try again."]);
    db.setSetting("discordChat", JSON.stringify(found));
    this.#threads.clear();
    this.#refused = false;
    const before = this.state.chat;
    this.#set({ ...this.state, chat: this.#chatState(app) });
    if ((before === "on") !== (this.state.chat === "on")) this.#renew();
    return found;
  }

  async #useChatNamed(which: string): Promise<Post> {
    if (["off", "none", "stop"].includes(which.toLowerCase())) {
      await this.useChat("");
      return { text: "I don't listen in a channel of your server any more. Your conversations stay where they are." };
    }
    const all = await this.channels();
    if (!all.length) return { text: `I don't see a text channel in any server yet. Add me to a server first:\n${this.state.invite}` };
    const id = /^(?:<#)?(\d+)>?$/.exec(which)?.[1] ?? (which ? "" : chatChannel(this.#d.db)?.id);
    const found = id ? all.filter((c) => c.id === id) : findRoutine(which, all);
    if (found.length !== 1) return { text: `Which channel? Say **chat** and its name: ${all.slice(0, 40).map((c) => c.name).join(", ")}` };
    const picked = (await this.useChat(found[0].id))!;
    if (this.state.chat === "on") return { text: `Write anything in <#${picked.id}> and I'll answer in a thread there. Each thread is a conversation of its own. It takes me a few seconds to start listening.` };
    return {
      text: `<#${picked.id}> is the channel for chatting now, but Discord doesn't let me read messages there yet. That takes a switch called Message Content Intent. Should I turn it on for myself?\n\nYou can also do it: ${HOW_TO_READ} I notice within a minute or so.`,
      buttons: [{ id: "chat:read", label: "Turn it on", style: "main" }],
    };
  }

  /** Turns on the switch that lets the bot read messages in a server. Only when you ask for it. */
  async allowReading(): Promise<void> {
    try {
      const { flags = 0 } = await this.#ask("GET", "/applications/@me");
      await this.#ask("PATCH", "/applications/@me", { flags: (flags & SWITCHES) | READ_SWITCH });
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      throw new ValidationError([`Discord didn't let the bot turn that on (${e.message}). ${HOW_TO_READ}`]);
    }
    this.#refused = false;
    if (!(await this.#lookAtReading())) throw new ValidationError([`Discord took that, but still doesn't let the bot read messages. ${HOW_TO_READ}`]);
  }

  /** Starts listening in the channel if Discord allows it by now. */
  async #lookAtReading(): Promise<boolean> {
    const turn = this.#turn;
    const app = await this.#ask("GET", "/applications/@me");
    if (turn !== this.#turn || this.#chatState(app) !== "on") return false;
    if (this.state.chat !== "on") {
      this.#set({ ...this.state, chat: "on" });
      this.#renew();
    }
    return true;
  }

  #tick(): void {
    this.look(); // the program that watches the PC may have gone quiet
    this.#type();
    // Not at every change, because Discord only lets a message be edited so often.
    void this.#showBoard();
    // About once a minute.
    if (++this.#ticks % 8 === 0 && this.state.chat === "unread" && !this.#refused && this.state.status === "online") void this.#lookAtReading().catch(() => {});
  }

  /** Shows "is typing" where the agent is at work, but not where it waits for you. */
  #type(): void {
    if (this.state.status !== "online") return;
    const { db, runner } = this.#d;
    const seen = new Set<string>();
    for (const { thread, status, notBefore } of db.activeRuns()) {
      if (!thread || inApp(thread) || seen.has(thread)) continue;
      seen.add(thread);
      if (status === "running" || (status === "queued" && !notBefore && !runner.paused)) void this.#ask("POST", `/channels/${thread}/typing`).catch(() => {});
    }
  }

  /** Something you wrote in your server. In one conversation it's taken in order, and others don't wait for it. */
  #hear(d: any): void {
    const chat = chatChannel(this.#d.db);
    // Other types are Discord's own notices, such as that a thread was started.
    if (!chat || d.guild_id !== chat.server || ![0, 19].includes(d.type ?? 0)) return;
    // Discord gives a thread the ID of the message it starts from.
    const thread: string = d.channel_id === chat.id ? d.id : d.channel_id;
    const now: Promise<void> = (this.#hearing.get(thread) ?? Promise.resolve())
      .then(() => this.#heardInChat(d, chat))
      .catch((e) => this.#chatTrouble(e, d.channel_id))
      .then(() => void (this.#hearing.get(thread) === now && this.#hearing.delete(thread)));
    this.#hearing.set(thread, now);
  }

  async #heardInChat(d: any, chat: ChatChannel): Promise<void> {
    const { db, routines, runner } = this.#d;
    const starts = d.channel_id === chat.id;
    if (!starts && !(await this.#isConversation(d.channel_id, chat))) return;
    if (d.type === 19 && d.referenced_message === undefined && d.message_reference?.message_id) {
      d.referenced_message = await this.#ask("GET", `/channels/${d.message_reference.channel_id ?? d.channel_id}/messages/${d.message_reference.message_id}`).catch(() => null);
    }
    const words = String(d.content ?? "").trim();
    const text = chatText(d, this.#botId, this.#ownerId);
    if (!text) return;
    if (!this.#control) return void (await this.#put(d.channel_id, READ_ONLY));
    if (!starts) {
      if (/^[/!]?stop[.!]?$/i.test(text)) {
        const active = db.activeRuns().filter((r) => r.thread === d.channel_id);
        // The last one first, so that none of them starts because the one before it stopped.
        for (const run of active.reverse()) await runner.stop(run.id);
        if (active.length) return void (await this.#put(d.channel_id, { text: "Stopped." }));
      }
      // If the agent asked something and still waits for it, this is the answer. Later, only a reply to the question is.
      const about = d.message_reference?.message_id ? db.post(d.message_reference.message_id)?.inboxId : null;
      const open = db.inbox().filter((i) => i.kind === "question" && i.answer === "pending" && db.run(i.runId)?.thread === d.channel_id);
      const question = open.find((i) => i.id === about) ?? open.find((i) => !db.run(i.runId)!.endedAt);
      if (question) {
        const all: Question[] = JSON.parse(question.questions!);
        return this.#pass(d, words, (post) => this.#put(d.channel_id, post), (said, pictures) => this.#answered(question.id, all.map(() => ({ chosen: [], other: said })), d.channel_id, pictures));
      }
    }
    if (runner.paused) throw new ValidationError(["Everything is paused. Say **resume** in your direct messages with me first."]);
    let at: string = d.channel_id;
    await this.#pass(d, words, (post) => this.#put(at, post), async (said, pictures) => {
      if (starts) at = await this.#startThread(d, chat);
      runner.chat(askRoutine(db, routines), at, chatText({ ...d, content: said, attachments: [] }, this.#botId, this.#ownerId).slice(0, 10_000), pictures);
      this.#type();
    });
  }

  /**
   * Hands on what you wrote, with the pictures you attached. The ones that can't go along stay links like other files, and
   * you're told why. If "then" doesn't take the pictures, no copies stay behind.
   */
  async #pass(m: any, words: string, say: (post: Post) => Promise<unknown>, then: (said: string, pictures: string[]) => Promise<void>): Promise<void> {
    const files: Attachment[] = m.attachments ?? [];
    if (!files.length) return then(words, []);
    const turn = this.#turn;
    const loaded = await loadPictures(files, this.#testFiles);
    if (turn !== this.#turn) throw new Error("The bot was stopped or changed while it loaded a picture, so that message wasn't taken.");
    const { pictures } = this.#d.runner;
    const ids: string[] = [];
    const taken = new Set<Attachment>();
    const missed: string[] = [];
    try {
      for (const one of loaded) {
        let problem = "problem" in one ? one.problem : "";
        if ("data" in one) {
          try {
            ids.push(pictures.add(one.data, one.file.filename ?? "").id);
            taken.add(one.file);
          } catch (e) {
            if (!(e instanceof ValidationError)) console.error("Couldn't keep a picture from Discord:", e);
            problem = e instanceof ValidationError ? e.message : "Nightshift couldn't save it.";
          }
        }
        if (problem) missed.push(`- \`${String(one.file.filename ?? "picture").replace(/[`\s]+/g, " ").slice(0, 100)}\`: ${problem}`);
      }
      if (!String(m.content ?? "").trim() && missed.length === files.length) return void (await say({ text: `I couldn't pass that on:\n${missed.join("\n")}` }));
      const links = files.filter((f) => !taken.has(f)).map(linkTo);
      await then([words, ...links].filter(Boolean).join("\n") || onlyPictures(ids.length), ids);
    } finally {
      for (const id of ids) if (!this.#kept(id)) pictures.drop(id); // only does something if it wasn't sent or kept for a pick
    }
    if (missed.length) await say({ text: `The agent only got a link to ${missed.length === 1 ? "one of your pictures" : `${missed.length} of your pictures`}:\n${missed.join("\n")}` }).catch((e) => this.#trouble(e));
  }

  /** Whether a channel is a thread where you talk with the agent, also one you made yourself. */
  async #isConversation(id: string, chat: ChatChannel): Promise<boolean> {
    if (this.#d.db.runsInThread(id).length) return true;
    let is = this.#threads.get(id);
    if (is === undefined) {
      const found = await this.#ask("GET", `/channels/${id}`).catch((e) => {
        if (e instanceof Refused) return null;
        throw e;
      });
      is = found?.parent_id === chat.id;
      this.#threads.set(id, is);
    }
    return is;
  }

  async #startThread(d: any, chat: ChatChannel): Promise<string> {
    try {
      // It moves out of the channel list after a week without messages. A new one brings it back.
      return (await this.#ask("POST", `/channels/${chat.id}/messages/${d.id}/threads`, { name: threadName(d), auto_archive_duration: 10_080 })).id;
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      if (e.code === 160004) return d.id; // it has one already
      throw new ValidationError([`I couldn't start a thread for that: ${e.message}.${e.status === 403 ? " In this channel, allow me to create public threads and to send messages in threads. Then write it again." : ""}`]);
    }
  }

  /** Says there that something didn't work, or else in your direct messages. */
  async #chatTrouble(e: Error, channel: string): Promise<void> {
    if (!(e instanceof ValidationError)) console.error("Discord:", inWords(e));
    const text = e instanceof ValidationError ? e.message : "That didn't work. Nightshift's log says why.";
    await this.#put(channel, { text }).catch(() => this.#send({ text: `<#${channel}>: ${text}` })).catch((e) => this.#trouble(e));
  }

  /**
   * With a "key", Discord posts it once: if it got the message but its answer was lost, the next try gets that same message
   * back. It remembers keys for a few minutes.
   */
  async #put(channel: string, post: Post, key = ""): Promise<{ id: string; content: string }> {
    const { picture } = post;
    const data = picture && this.#d.runner.pictures.serve(picture.id)?.data;
    if (picture && !data) return this.#put(channel, { text: `${post.text}\n\nThis picture isn't there any more.`, quiet: true }, key);
    const body = { ...this.#body(post), ...(key && { nonce: key, enforce_nonce: true }) };
    try {
      const { id } = await this.#ask("POST", `/channels/${channel}/messages`, body, picture && data ? { name: `picture.${picture.type.split("/")[1]}`, data: new Uint8Array(data) } : post.file);
      return { id, content: body.content };
    } catch (e) {
      const slow = (e as Error).name === "TimeoutError"; // it would be as slow the next time, and hold up everything else
      if (!picture || (!slow && (!(e instanceof Refused) || passing(e) || e.status === 401))) throw e;
      const why = !(e instanceof Refused) ? "It took too long to send" : e.status === 413 || e.code === FILE_TOO_BIG ? "This picture is too big for Discord" : e.status === 403 ? "I may not attach files here" : `Discord didn't take this picture (${e.message})`;
      return this.#put(channel, { text: `${post.text}\n\n${why}, so it's only in Nightshift.`, quiet: true }, key && `${key}x`);
    }
  }

  /** What an agent attached in a run, each as a message with its description. */
  #attached(runId: string): Post[] {
    return this.#d.runner.pictures.attachedBy(runId).map((picture) => ({ text: picture.name, picture, quiet: true }));
  }

  #kept(pictureId: string): boolean {
    for (const pick of this.#picks.values()) if (pick.pictures.includes(pictureId)) return true;
    return false;
  }

  #dropPick(id: string): void {
    const pick = this.#picks.get(id);
    if (!pick) return;
    this.#picks.delete(id);
    for (const picture of pick.pictures) this.#d.runner.pictures.drop(picture);
  }

  /**
   * Sends an inbox item and the pictures that came with it. With a "key", the next try goes on where the connection failed,
   * so nothing is lost or comes twice.
   */
  async #sendItem(channel: string, item: InboxItem, posts: Post[], key = ""): Promise<void> {
    const run = item.runId ? this.#d.db.run(item.runId) : null;
    const withPictures = !!item.runId && (["report", "changes"].includes(item.kind) || isRunProblem(item, run));
    const all = [...posts, ...(withPictures ? this.#attached(item.runId) : [])];
    const half = key ? this.#half.get(item.id) : undefined;
    const from = half?.channel === channel ? half.sent : 0;
    const turn = this.#turn;
    for (const [i, post] of all.entries()) {
      if (i < from) continue;
      if (turn !== this.#turn) throw new Error("The bot was stopped or changed, so the rest comes once it's back.");
      const once = key && i ? `${key}-${i}` : key;
      const { id, content } = await (channel === this.#channel ? this.#post(channel, post, once) : this.#put(channel, post, once));
      this.#d.db.addPost({ id, channelId: channel, inboxId: item.id, runId: item.runId || null, text: content, open: item.answer === "pending" && !post.picture });
      if (key) this.#half.set(item.id, { channel, sent: i + 1 });
    }
    if (key) this.#half.delete(item.id);
  }

  /** Sends what came in for your conversations: answers, questions, requests and problems. */
  async #chats(): Promise<void> {
    const { db } = this.#d;
    if (this.state.status !== "online") return;
    const turn = this.#turn;
    const last = db.setting("discordChatted");
    if (last === null) return db.setSetting("discordChatted", String(db.newestInbox()));
    for (const item of db.inboxAfter(Number(last))) {
      const thread = item.runId ? db.run(item.runId)?.thread : null;
      if (thread && !inApp(thread)) {
        if (turn !== this.#turn) return;
        await this.#answer(thread, item);
      }
      db.setSetting("discordChatted", String(item.id));
    }
    for (const run of db.activeRuns()) {
      if (!run.thread || inApp(run.thread) || run.status !== "queued" || !run.notBefore || this.#told.get(run.id) === run.notBefore) continue;
      if (turn !== this.#turn) return;
      this.#told.set(run.id, run.notBefore);
      await this.#put(run.thread, { text: `${run.error ?? `It ${this.#d.runner.waitOf(run)?.reason ?? "can't start right now"}.`}\n\nI'll go on by myself <t:${Math.ceil(run.notBefore / 1_000)}:R>. Say **stop** if you don't want that.` });
    }
  }

  async #answer(thread: string, item: InboxItem): Promise<void> {
    const posts = item.kind === "report" ? this.#inParts(item) : [{ ...this.#describe(item), buttons: this.#choices(item) }];
    try {
      await this.#sendItem(thread, item, posts, `answer-${item.id}`);
    } catch (e) {
      if (passing(e) || (e as Refused).status === 401) throw e;
      // The thread is gone or locked. If your direct messages don't work either, it's still in the inbox.
      console.error("Discord didn't take an answer in a thread, so it goes to direct messages:", (e as Error).message);
      return this.#deliver(item, true).catch((e) => {
        if (passing(e)) throw e;
        this.#trouble(e);
      });
    }
    if (item.answer !== "pending") this.#d.db.markRead(item.id);
  }

  #inParts(item: InboxItem): Post[] {
    const text = unlink(item.body).trim() || item.title;
    const parts = splitAnswer(text, LONGEST).map((text): Post => ({ text }));
    return parts.length <= MOST_PARTS ? parts : [...parts.slice(0, MOST_PARTS - 1), { text: "The whole answer is in the file.", file: { name: "answer.md", text } }];
  }

  // What you say there

  #routines(): Routine[] {
    return this.#d.routines.all().flatMap((r) => (r.ok && r.routine.approved ? [r.routine] : []));
  }

  /** Takes your direct messages in the order you wrote them, also while the pictures of one are still being loaded. */
  async #inTurn(m: any): Promise<void> {
    const before = this.#saying;
    let next!: () => void;
    this.#saying = new Promise((r) => (next = r));
    await before;
    // Without pictures, it's passed on before the next one gets its turn, and only the answer to you comes later.
    if (!(m.attachments ?? []).some(isPicture)) next();
    await this.#said(m).finally(next);
  }

  async #said(m: any): Promise<void> {
    const text = String(m.content ?? "").trim();
    const files = !!m.attachments?.length;
    if (!text && !files) return;
    const { db, runner } = this.#d;
    const [, verb, rest] = /^[/!]?(\S+)\s*([\s\S]*)$/.exec(text) ?? ["", "", ""];
    const command = verb.toLowerCase().replace(/[:.,!?]+$/, "");
    const control = this.#control;
    const pass = (words: string, then: (said: string, pictures: string[]) => Promise<void>) => this.#pass(m, words, (post) => this.#send(post), then);
    /** Starts something, or says why not before it loads any pictures for it. */
    const start = async (what: "run" | "ask", words: string, which = "") => {
      if (files && !control) return this.#send(READ_ONLY);
      if (files && runner.paused) throw new ValidationError(["Everything is paused. Say resume first."]);
      return pass(words, async (said, pictures) => this.#send(await (what === "ask" ? this.#do("ask", said, "", pictures) : this.#do("run", which, said, pictures))));
    };

    const about = m.message_reference?.message_id && db.post(m.message_reference.message_id);
    const question = about?.inboxId ? db.inboxItem(about.inboxId) : null;
    if (question?.kind === "question" && question.answer === "pending") {
      if (!control) return this.#send(READ_ONLY);
      // One reply in your own words counts for all of its questions.
      const all: Question[] = JSON.parse(question.questions!);
      return pass(text, (said, pictures) => this.#answered(question.id, all.map(() => ({ chosen: [], other: said })), "", pictures));
    }
    const runId = about?.runId;
    if (runId) {
      if (!control) return this.#send(READ_ONLY);
      if (runner.paused) throw new ValidationError(["Everything is paused. Say resume first."]);
      return pass(text, (said, pictures) => {
        const { id, thread } = runner.reply(runId, said.slice(0, 10_000), pictures);
        this.#asked(id);
        return this.#send({ text: inApp(thread) ? "Passed on. The answer will be in that chat, on Nightshift's Chat page on your PC." : "Passed on. You'll hear what it says." });
      });
    }
    if (["run", "start"].includes(command)) {
      const [asked, ...note] = rest.split(/:|\n/);
      return start("run", note.join(":").trim(), asked);
    }
    if (command === "ask") return start("ask", rest);
    // A routine's name by itself starts it too.
    const [asked, ...note] = text.split(/:|\n/);
    const named = this.#routines().filter((r) => words(r.name).length && words(r.name).join(" ") === words(asked).join(" "));
    if (named.length === 1 && !COMMANDS.some((c) => c.name === command)) return start("run", note.join(":").trim(), named[0].id);
    // A whole sentence that isn't a command is for the agent, and so is a file. A word or two is more likely a typo.
    const known = COMMANDS.some((c) => c.name === command) || command === "list";
    const sentence = files || text.split(/\s+/).length >= 3 || (!!rest && text.endsWith("?"));
    // A channel's name is one word, so "chat with me about birds" isn't about a channel.
    const talk = ["chat", "board"].includes(command) && /\s/.test(rest.trim());
    if (sentence && (!known || talk || (rest && BARE.includes(command)))) return start("ask", text);
    if (["pause", "resume", "limits"].includes(command) && rest) return this.#send(HELP);
    await this.#send(await this.#do(command === "list" ? "routines" : command, rest));
  }

  /** What you picked after typing a slash. */
  async #slash(d: any): Promise<void> {
    // Discord wants to hear something within 3 seconds, and stopping a run can take longer.
    await this.#respond(d, 5);
    const given = (name: string) => String(d.data?.options?.find((o: any) => o.name === name)?.value ?? "").trim();
    let post: Post;
    try {
      post = await this.#do(String(d.data?.name), ["routine", "run", "request", "name", "idea", "switch"].map(given).find(Boolean), given("note"));
    } catch (e) {
      if (!(e instanceof ValidationError)) console.error("Discord:", inWords(e));
      post = { text: e instanceof ValidationError ? e.message : "That didn't work. Nightshift's log says why." };
    }
    const body = this.#body(post);
    const { id } = await this.#ask("PATCH", `/webhooks/${this.#appId}/${d.token}/messages/@original`, body, post.file);
    await this.#sent(post, d.channel_id ?? "", id, body.content);
  }

  /** Names to pick from, while you're typing one. */
  async #suggest(d: any): Promise<void> {
    const typed = d.data?.options?.find((o: any) => o.focused);
    const all = typed?.name === "run" ? this.#active() : this.#routines().map(({ id, name }) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
    const asked = String(typed?.value ?? "");
    const found = words(asked).length ? findRoutine(asked, all) : all;
    await this.#respond(d, 8, { choices: found.slice(0, 25).map((r) => ({ name: r.name.slice(0, 100), value: r.id.slice(0, 100) })) });
  }

  #respond(d: any, type: number, data?: object): Promise<void> {
    return this.#ask("POST", `/interactions/${d.id}/${d.token}/callback`, { type, data });
  }

  get #control(): boolean {
    return discordSettings(this.#d.db).control;
  }

  /** Does what you typed or picked, and says how that went. "which" is a name, or an ID that you picked. Only a run takes pictures. */
  async #do(command: string, which = "", note = "", pictures: string[] = []): Promise<Post> {
    const { runner } = this.#d;
    if (command === "status") return { text: this.#status() };
    if (command === "routines") return this.#list();
    if (command === "inbox") return this.#waiting();
    if (command === "limits") return { text: this.#limits() };
    if (command === "ideas") return this.#ideas();
    if (command === "report") return this.#pick(which, "report", (r) => this.#lastReport(r));
    if (!["ask", "idea", "server", "board", "chat", "run", "stop", "pause", "resume"].includes(command)) return HELP;
    if (!this.#control) return READ_ONLY;
    if (command === "ask") return this.#askClaude(which, pictures);
    if (command === "idea") return this.#addIdea(which);
    if (command === "server") return this.#useNamed(which);
    if (command === "board") return this.#useBoardNamed(which.trim());
    if (command === "chat") return this.#useChatNamed(which.trim().replace(/^#/, ""));
    if (command === "run") return this.#pick(which, "run", (r) => this.#run(r.id, note, pictures), note || pictures.length ? { note, pictures } : undefined);
    if (command === "stop") return this.#stop(which);
    runner.setPaused(command === "pause");
    runner.emit("change");
    return { text: command === "pause" ? "Everything is paused. Runs in progress will finish. Say **resume** to go on." : "Going on again." };
  }

  #pick(which: string, command: string, then: (r: Routine) => Post, waiting?: { note: string; pictures: string[] }): Post {
    const routines = this.#routines();
    const picked = routines.find((r) => r.id === which);
    const found = picked ? [picked] : findRoutine(which, routines);
    if (found.length === 1) return then(found[0]);
    if (found.length > 1 && found.length <= 10) {
      if (command !== "run") return { text: `Which one? ${found.map((r) => r.name).join(", ")}` };
      if (!waiting) return { text: "Which one?", buttons: found.map((r) => ({ id: `run:${r.id}`, label: r.name })) };
      if (this.#picks.size >= 50) this.#dropPick(this.#picks.keys().next().value!);
      const id = randomBytes(6).toString("hex");
      this.#picks.set(id, { ...waiting, routines: found.map((r) => r.id) });
      return { text: "Which one?", buttons: found.map((r) => ({ id: `run:${r.id}:${id}`, label: r.name })) };
    }
    return { text: which ? "I don't know a routine with that name. Say **routines** to see them. If that was meant for the agent, start with **ask**." : `Which one? Say **${command}** and its name, or **routines** to see them.` };
  }

  /** Passes on your answer to a question, and says so in a thread or else in your direct messages. */
  async #answered(id: number, given: Given[], thread = "", pictures: string[] = []): Promise<void> {
    const went = this.#d.runner.respond(id, given, pictures);
    this.#d.runner.emit("change");
    const post = { text: went === null ? "That was already answered." : went === "next run" ? "Saved. Its next run gets your answer." : "Passed on." };
    if (thread) await this.#put(thread, post);
    else await this.#send(post);
  }

  #asked(runId: string): void {
    const { db } = this.#d;
    db.setSetting("discordAsked", JSON.stringify([...new Set([...askedRuns(db), runId])].slice(-ASKED_KEPT)));
  }

  #run(id: string, note: string, pictures: string[] = []): Post {
    const { db, runner } = this.#d;
    if (runner.paused) throw new ValidationError(["Everything is paused. Say resume first."]);
    // A run that waits goes now, with your note, instead of a second one.
    const woken = runner.wake(id);
    const run = woken ?? runner.queue(id, "discord");
    if (!run) throw new ValidationError(["It's already running."]);
    this.#asked(run.id);
    if (note || pictures.length) runner.pictures.claim(pictures, { routineId: id, replyId: db.addReply(id, "this run", (note || onlyPictures(pictures.length)).slice(0, 10_000)) });
    const wait = runner.waitOf(run);
    if (wait) return { text: `**${run.routineName}** hasn't started yet. It ${waitLine(wait)}.${note ? " It gets your note then." : ""}` };
    return { text: `Started **${run.routineName}**${woken ? ", which was waiting" : ""}. You'll hear how it went.` };
  }

  /** Something for the agent that isn't a routine's work. */
  #askClaude(request: string, pictures: string[]): Post {
    const { db, routines, runner } = this.#d;
    if (!request) return { text: "What would you like? Say **ask** and then what it's about." };
    if (runner.paused) throw new ValidationError(["Everything is paused. Say resume first."]);
    const run = runner.queue(askRoutine(db, routines), "discord", { cause: request.slice(0, 10_000), pictures });
    if (!run) throw new ValidationError(["The agent is still busy with what you asked before. Wait for that, or say stop first."]);
    return { text: "On it. You'll get the answer here. To go on about it then, use Discord's Reply on the answer." };
  }

  #active(): { id: string; name: string }[] {
    return this.#d.db.activeRuns().map((r) => ({ id: r.id, name: r.routineName }));
  }

  async #stop(which: string): Promise<Post> {
    const active = this.#active();
    const picked = active.find((r) => r.id === which);
    const found = picked ? [picked] : which ? findRoutine(which, active) : active;
    if (found.length !== 1) return { text: !active.length ? "Nothing is running." : found.length ? `Which one? ${found.map((r) => r.name).join(", ")}` : `That one isn't running. These are: ${active.map((r) => r.name).join(", ")}` };
    await this.#d.runner.stop(found[0].id);
    return { text: `Stopped **${found[0].name}**.` };
  }

  #lastReport(routine: Routine): Post {
    const run = this.#d.db.runsOf(routine.id, 20).find((r) => r.endedAt && (r.summary || r.error));
    if (!run) return { text: `**${routine.name}** hasn't reported anything yet.` };
    const body = unlink([run.error && `It didn't finish: ${run.error}`, run.summary].filter(Boolean).join("\n\n"));
    // Discord shows this time in your own time zone.
    return { ...this.#long(`**${run.headline ?? run.routineName}**\n${run.routineName}, <t:${Math.round(run.endedAt! / 1_000)}:R>\n\n${body}`, "report.md", body), runId: run.id, pictures: this.#attached(run.id) };
  }

  #limits(): string {
    const { db, runner } = this.#d;
    return `${limitsText(db, runner.agyLimits())}\n\nYour routines used ${db.tokensToday().toLocaleString("en-US")} tokens today.`;
  }

  #status(): string {
    const { db, runner } = this.#d;
    const active = runner.active().map(({ run, wait }) => `- **${run.routineName}**: ${wait ? waitLine(wait) : `running${run.provider ? ` on ${NAMES[run.provider]}` : ""} since ${new Date(run.startedAt ?? run.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`}`);
    const last = db.recentRuns(20).filter((r) => r.endedAt).slice(0, 3).map((r) => `- **${r.routineName}**: ${r.status === "succeeded" ? (r.headline ?? "finished") : (r.error ?? r.status)}`);
    const waiting = db.inbox().filter((i) => i.answer === "pending").length;
    return [runner.paused && "Everything is paused.", active.length ? `Now:\n${active.join("\n")}` : "Nothing is running.", last.length && `Last:\n${last.join("\n")}`, waiting && `${plural(waiting, "thing")} waiting for your answer. Say **inbox** to see ${waiting === 1 ? "it" : "them"}.`].filter(Boolean).join("\n\n");
  }

  #list(): Post {
    const routines = this.#routines().sort((a, b) => a.name.localeCompare(b.name));
    if (!routines.length) return { text: "There are no routines yet." };
    const control = this.#control;
    return { text: control ? "Press one to start it." : routines.map((r) => `- ${r.name}`).join("\n"), buttons: control ? routines.slice(0, 25).map((r) => ({ id: `run:${r.id}`, label: r.name })) : [] };
  }

  #waiting(): Post {
    const items = this.#d.db.inbox().filter((i) => i.answer === "pending");
    if (!items.length) return { text: "Nothing is waiting for you." };
    return { text: `${plural(items.length, "thing")} waiting for your answer${items.length > 5 ? ". These are the newest 5" : ""}:`, after: items.slice(0, 5) };
  }

  #addIdea(said: string): Post {
    const { db, routines, runner } = this.#d;
    if (!said) return { text: "What's the idea? Say **idea** and then what should be done. A second line and what's after it becomes the description." };
    const idea = readIdea(said);
    const id = saveIdea(db, routines, null, idea);
    runner.emit("change");
    const seen = this.#routines().some((r) => r.connections.includes(IDEAS));
    return { text: `Saved as idea ${id}: **${idea.title}**\n${seen ? "A routine that sees the board can take it if it fits its task." : "No routine sees the board yet. In Nightshift, turn on **Ideas board** for the ones that may take ideas."}` };
  }

  #ideas(): Post {
    const { db } = this.#d;
    const all = db.ideas();
    const now = [...all.filter((i) => i.status === "taken"), ...all.filter((i) => i.status === "open")];
    const lines = now.slice(0, IDEAS_SHOWN).map((i) => `- **${i.id}** ${i.title.length > 100 ? `${i.title.slice(0, 97)}...` : i.title}${i.status === "taken" ? ` (${i.takenName} has it)` : i.queuedAt ? " (queued)" : ""}${i.status === "open" && waitsFor(db, i) ? ". It needs another idea first" : ""}`);
    const waiting = db.inbox().filter((i) => i.kind === "idea" && i.answer === "pending");
    const text = [
      lines.length ? `On your board:\n${lines.join("\n")}${now.length > lines.length ? `\nAnd ${now.length - lines.length} more.` : ""}` : "There's nothing open on your board. Say **idea** and then what should be done to add something.",
      waiting.length && `${plural(waiting.length, "suggestion")} waiting for your yes${waiting.length > 5 ? ". These are the newest 5" : ""}:`,
    ];
    return { text: text.filter(Boolean).join("\n\n"), after: waiting.slice(0, 5) };
  }

  /** Whether a button is on a message that Nightshift sent there for this item, and not on one that a routine made. */
  async #isOurs(d: any, item: InboxItem): Promise<boolean> {
    const look = () => {
      const post = this.#d.db.post(String(d.message?.id ?? ""));
      return !!post && post.inboxId === item.id && post.channelId === d.channel_id;
    };
    if (look()) return true;
    // You may have pressed it before Discord told us that the message was sent.
    await new Promise((r) => setTimeout(r, 500));
    return look();
  }

  async #pressed(d: any): Promise<void> {
    const answer = (type: number, data?: object) => this.#respond(d, type, data);
    const [first, choice, pick] = String(d.data?.custom_id ?? "").split(":");
    const { db, runner } = this.#d;
    const thread: string = d.guild_id ? d.channel_id : "";
    const say = async (post: Post) => void (await (thread ? this.#put(thread, post) : this.#send(post)));
    if (!this.#control) {
      await answer(6);
      return say(READ_ONLY);
    }
    const forged = async () => {
      await answer(6);
      return say({ text: "That button isn't on one of my own requests, so nothing happened. To see what really waits for you, say **inbox** in your direct messages with me." });
    };
    // These two are only ever in direct messages, where routines can't write.
    if (thread && (first === "chat" || first === "run")) return forged();
    if (first === "chat") {
      await answer(6);
      await this.allowReading();
      const chat = chatChannel(db);
      return say({ text: `Done. ${chat ? `Write anything in <#${chat.id}> and I'll answer in a thread there. Each thread is a conversation of its own. ` : ""}It takes me a few seconds to start listening.` });
    }
    if (first === "run") {
      await answer(6);
      if (pick === undefined) return this.#send(this.#run(choice, ""));
      const pending = this.#picks.get(pick);
      if (!pending || !pending.routines.includes(choice)) return this.#send({ text: "That note isn't waiting any more (it was already used, or Nightshift restarted), so nothing started. Send the command again." });
      if (pending.pictures.length) {
        try {
          runner.pictures.chosen(pending.pictures);
        } catch {
          this.#dropPick(pick);
          return this.#send({ text: "The pictures for that note aren't there any more, so nothing started. Send the command again." });
        }
      }
      const post = this.#run(choice, pending.note, pending.pictures);
      this.#picks.delete(pick);
      return this.#send(post);
    }
    const item = db.inboxItem(Number(first));
    if (!item) return void (await answer(6));
    if (!(await this.#isOurs(d, item))) return forged();
    if (choice === "drop" || choice === "keep") return void (await answer(7, { components: this.#buttons(choice === "keep" ? this.#choices(item) : [{ id: `${item.id}:no`, label: "Throw them away for good", style: "danger" }, { id: `${item.id}:keep`, label: "Keep them" }]) }));
    if (item.kind === "question" && /^q\d$/.test(choice)) {
      await answer(6);
      const option = (JSON.parse(item.questions!) as Question[])[0].options[Number(choice.slice(1))];
      return option && this.#answered(item.id, [{ chosen: [option.label], other: "" }], thread);
    }
    if (choice !== "yes" && choice !== "no") return void (await answer(6));
    await answer(6);
    if (item.answer !== "pending" || !(await runner.answer(item.id, choice === "yes"))) await say({ text: "That was already answered, or it took too long." });
    this.#d.tick();
    runner.emit("change");
  }

  // What it tells you

  #soon(): void {
    clearTimeout(this.#timer);
    clearTimeout(this.#retry); // what comes now tries everything again
    const turn = this.#turn;
    const failed = (e: Error) => {
      this.#trouble(e);
      // You may be waiting for that answer or question, so don't leave it until something else happens. If both fail, it's one more try.
      if (!passing(e) || turn !== this.#turn) return;
      clearTimeout(this.#retry);
      this.#retry = setTimeout(() => this.#soon(), RETRY).unref();
    };
    this.#timer = setTimeout(() => (this.#sending = this.#sending.then(() => this.#chats()).catch(failed).then(() => this.#sync()).catch(failed).then(() => this.#log()).catch(failed)), 500);
  }

  /** Puts what's new in the log in your server: how every run went, and the rest of your inbox. */
  async #log(): Promise<void> {
    const { db } = this.#d;
    const { server } = this;
    if (!server || this.state.status !== "online" || this.state.logProblem) return;
    const turn = this.#turn;
    const from: { inbox: number; at: number } = JSON.parse(db.setting("discordLogged") ?? "null") ?? { inbox: db.newestInbox(), at: Date.now() };
    const save = (inbox: number, at: number) => {
      Object.assign(from, { inbox: Math.max(from.inbox, inbox), at: Math.max(from.at, at) });
      db.setSetting("discordLogged", JSON.stringify(from));
    };
    const items = db.inboxAfter(from.inbox);
    const runs = db.runsEndedSince(from.at + 1);
    /** What a run's own entry says already. */
    const said = (i: InboxItem) => {
      const run = i.runId ? db.run(i.runId) : null;
      return !!run?.endedAt && (i.kind === "report" || i.kind === "changes" || (i.kind === "problem" && !!run.error && i.body.includes(run.error)));
    };
    const all = [
      ...runs.map((r) => ({ at: r.endedAt!, key: logKey("r", r.id), post: () => this.#logRun(r), done: () => save(0, r.endedAt!) })),
      ...items.filter((i) => !said(i)).map((i) => ({ at: i.at, key: logKey("i", i.id), post: () => this.#logItem(i), done: () => save(i.id, 0) })),
    ].sort((a, b) => a.at - b.at);
    const put = (post: Post, key: string) => this.#put(server.channel, post, key);
    try {
      if (all.length > LOG_AT_ONCE) await put({ text: `${plural(all.length - LOG_AT_ONCE, "older entry").replace(/entrys$/, "entries")} left out. Nightshift's own page has everything.` }, logKey("s", `${from.inbox}:${from.at}`));
      for (const entry of all.slice(-LOG_AT_ONCE)) {
        if (turn !== this.#turn || this.server?.channel !== server.channel) return;
        await put(entry.post(), entry.key);
        entry.done();
      }
    } catch (e) {
      if (turn !== this.#turn || this.server?.channel !== server.channel) return;
      if (!this.#isGone(e)) throw e;
      return this.#logStopped(server, e);
    }
    if (items.length || runs.length) save(Math.max(0, ...items.map((i) => i.id)), Math.max(0, ...runs.map((r) => r.endedAt!)));
  }

  /** Whether Discord says that the bot can't write in that channel any more. */
  #isGone(e: unknown): e is Refused {
    return e instanceof Refused && [403, 404].includes(e.status);
  }

  /** It would fail at every change, so the log and the overview stop until you've set the log up again. */
  async #logStopped(server: PickedServer, e: Refused): Promise<void> {
    if (this.state.logProblem) return; // the other one found out first
    this.#set({ ...this.state, logProblem: `The log in ${server.name} stopped: ${e.message}. Set it up again to go on.` });
    await this.#send({ text: `I can't write to the log in **${server.name}** any more (${e.message}). Say **server** to set it up again, or **server off**.` });
  }

  #logRun(run: Run): Post {
    const seconds = run.startedAt ? Math.round((run.endedAt! - run.startedAt) / 1_000) : 0;
    const files = run.changes ? this.#d.db.changes(run.id).length : 0;
    // Others may see this channel, so the pictures themselves only go where the report does.
    const pictures = this.#d.runner.pictures.attachedBy(run.id).length;
    const facts = [run.routineName, run.provider && NAMES[run.provider], seconds < 90 ? `${seconds} s` : `${Math.round(seconds / 60)} min`, plural(run.toolCalls, "tool call"), `${(run.tokensIn + run.tokensOut).toLocaleString("en-US")} tokens`, files && `${plural(files, "file")} changed`, pictures && plural(pictures, "picture")];
    const body = unlink([run.error && `It didn't finish: ${run.error}`, run.summary].filter(Boolean).join("\n\n"));
    const mark = run.status === "succeeded" && run.needsUser ? "⚠️" : (MARKS[run.status] ?? "❌");
    return this.#long(`${mark} **${run.headline ?? (run.status === "succeeded" ? "Finished" : run.status === "stopped" ? "Stopped" : "Didn't finish")}**\n${facts.filter(Boolean).join(", ")}\n\n${body}`, "report.md", body);
  }

  #logItem(item: InboxItem): Post {
    // The buttons are in your direct messages, and so is what they're about.
    const thread = item.runId ? this.#d.db.run(item.runId)?.thread : null;
    if (item.answer === "pending" && item.kind === "idea" && !thread) return { text: `💡 **${item.title}**\nIt waits for your yes. Say **ideas** in your direct messages with me to decide.` };
    if (item.answer === "pending" && !thread && heldItems(this.#d.db).includes(item.id)) return { text: `⏳ **${item.title}**\nThis waits for your answer in Nightshift on your PC. To answer it here, say **inbox** in your direct messages with me.` };
    if (item.answer === "pending") return { text: `⏳ **${item.title}**\nThis waits for your answer ${inApp(thread) ? "on the Chat page on your PC. To answer it here, say **inbox** in your direct messages with me" : `in ${thread ? `<#${thread}>` : "your direct messages"}`}.` };
    const { text, file } = this.#describe(item);
    return { text: `📌 ${text}`, file };
  }

  async #sync(): Promise<void> {
    const { db } = this.#d;
    if (this.state.status !== "online") return;
    const turn = this.#turn;
    for (const post of db.openPosts()) {
      const item = db.inboxItem(post.inboxId!);
      if (item?.answer === "pending") continue;
      const said = { allowed: item?.kind === "changes" ? "Applied." : item?.kind === "proposal" || item?.kind === "update" || item?.kind === "idea" ? "Approved." : item?.kind === "question" ? "Answered." : "Allowed.", denied: item?.kind === "changes" ? "Thrown away." : item?.kind === "question" ? "You skipped this." : "Refused.", expired: "Not answered in time." }[(item?.answer ?? "expired") as "allowed"];
      await this.#ask("PATCH", `/channels/${post.channelId}/messages/${post.id}`, { content: `${post.text.slice(0, LONGEST)}\n\n**${said}**`, components: [] }).catch((e) => {
        if (!(e instanceof Refused)) throw e; // you may have deleted it
      });
      db.closePost(post.id);
    }

    const newest = db.newestInbox();
    const last = db.setting("discordSeen");
    // Nothing from before you set it up.
    if (last === null) return db.setSetting("discordSeen", String(newest));
    const { when } = discordSettings(db);
    const fresh = db.inboxAfter(Number(last));
    /** The rest is in the log then, so this only gets what matters. */
    const logged = when === "needed" && !!this.server && !this.state.logProblem;
    const worth = fresh.filter((i) => {
      const run = i.runId ? db.run(i.runId) : null;
      // It goes to that conversation. From one in the app, a message is what's meant to reach you elsewhere too.
      if (run?.thread) return inApp(run.thread) && i.kind === "message";
      // An idea can wait until you say "ideas" or open the page.
      if (i.kind === "idea") return when === "all";
      const needed = !!run?.needsUser || run?.trigger === "reply" || run?.trigger === "discord";
      return i.answer === "pending" || (logged ? needed || ["problem", "server", "message"].includes(i.kind) : worthTelling(i, needed, when));
    });
    const held = heldItems(db);
    if (discordSettings(db).onlyAway || held.length) {
      // From here on, the list has them, so they're neither lost nor sent twice if this is cut off.
      const list = [...held, ...worth.map((i) => i.id)];
      db.transaction(() => {
        saveHeld(db, list);
        db.setSetting("discordSeen", String(Math.max(Number(last), ...fresh.map((i) => i.id))));
      });
      return this.#sendHeld(turn, list);
    }
    const seen = String(Math.max(Number(last), ...fresh.map((i) => i.id)));
    if (worth.length > AT_ONCE) {
      const each = worth.filter((i) => i.answer === "pending").slice(-AT_ONCE).map((i) => i.id);
      await this.#send({ text: `While I was offline, ${worth.length} things came in. ${each.length ? "These are the ones that wait for you. " : ""}The rest is in Nightshift's inbox.` }, `more-${seen}`);
      // You've been told, so if the connection fails now, only these are left to send.
      db.transaction(() => {
        saveHeld(db, each);
        db.setSetting("discordSeen", seen);
      });
      return this.#sendHeld(turn, each);
    }
    for (const item of worth) {
      if (turn !== this.#turn) return;
      await this.#deliver(item, true);
      db.setSetting("discordSeen", String(item.id));
    }
    db.setSetting("discordSeen", seen);
  }

  /** Sends what's on the list. While you're at the PC, that's only what you asked for on Discord, and the rest goes on waiting. */
  async #sendHeld(turn: number, list: number[]): Promise<void> {
    const { db } = this.#d;
    const asked = new Set(askedRuns(db));
    const wanted = (i: InboxItem) => db.run(i.runId)?.trigger === "discord" || asked.has(i.runId);
    const there = new Set(db.openPosts().map((p) => p.inboxId));
    let left = list.flatMap((id) => {
      const i = db.inboxItem(id);
      // What you've read or answered meanwhile isn't news, and neither is what you already got there by saying "inbox".
      return i && (!there.has(id) || this.#half.has(id)) && (i.answer === "pending" || (i.answer === null && !i.readAt) || wanted(i)) ? [i] : [];
    });
    const keep = (items: InboxItem[]) => saveHeld(db, (left = items).map((i) => i.id));
    keep(left);
    const { presence } = this;
    let due = presence === "here" || presence === "soon" ? left.filter(wanted) : left;
    if (due.length > AT_ONCE) {
      const each = due.filter((i) => i.answer === "pending").slice(-AT_ONCE);
      await this.#send({ text: `${due.length} things came in that you haven't seen yet. ${each.length ? "These are the ones that wait for you. " : ""}The rest is in Nightshift's inbox.` }, `more-${Math.max(...due.map((i) => i.id))}`);
      const rest = new Set(due.filter((i) => !each.includes(i)));
      keep(left.filter((i) => !rest.has(i)));
      due = each;
    }
    for (const item of due) {
      if (turn !== this.#turn) return;
      await this.#deliver(item, true);
      keep(left.filter((i) => i !== item));
    }
  }

  #choices(item: InboxItem): Button[] {
    if (item.answer !== "pending" || !this.#control) return [];
    if (item.kind === "question") {
      const all: Question[] = JSON.parse(item.questions!);
      // Buttons can only answer one simple question. For the rest there's Reply, or the page.
      const options = all.length === 1 && !all[0].multiple ? all[0].options.map((o, i): Button => ({ id: `${item.id}:q${i}`, label: o.label })) : [];
      return [...options, { id: `${item.id}:no`, label: "Skip", style: "danger" }];
    }
    const [yes, no] = { changes: ["Apply", "Discard"], proposal: ["Approve", "Turn down"], idea: ["Approve", "Turn down"], update: ["Install", "Turn down"] }[item.kind as "changes"] ?? ["Allow once", "Refuse"];
    // Changes can't be brought back, so it asks once more.
    return [{ id: `${item.id}:yes`, label: yes, style: "main" }, { id: `${item.id}:${item.kind === "changes" ? "drop" : "no"}`, label: no }];
  }

  /** "once" is for what it sends by itself. If you ask for your inbox, you get the same item again. */
  async #deliver(item: InboxItem, once = false): Promise<void> {
    const post = this.#describe(item);
    if (item.answer === "pending") post.buttons = this.#choices(item);
    await this.#sendItem(await this.#dm(), item, [post], once ? `inbox-${item.id}` : "");
  }

  #describe(item: InboxItem): Post {
    const { db, runner, routines } = this.#d;
    const provider = item.runId ? db.run(item.runId)?.provider : null;
    const from = [!item.title.startsWith(item.routineName) && item.routineName, provider && NAMES[provider]].filter(Boolean).join(", ");
    const title = `**${item.title}**${from ? `\n${from}` : ""}`;
    if (item.kind === "approval") {
      const [reason, ...detail] = item.body.split("\n\n");
      const what = detail.join("\n\n");
      // You have to see all of what you allow, so what doesn't fit comes as a file.
      const fits = !what.includes("```") && title.length + reason.length + what.length < LONGEST - 50;
      return { text: `${title}\n${reason}\n${fits ? code(what) : "It doesn't fit in a message, so all of it is in the file. Read that first."}`, file: fits ? undefined : { name: "request.txt", text: what } };
    }
    if (item.kind === "proposal") {
      const loaded = item.about ? routines.load(item.about) : null;
      const r = loaded?.ok ? loaded.routine : null;
      if (!r) return { text: `${title}\n${item.body}` };
      const rules = describe({ permissions: r.permissions, folder: routines.workingFolder(r), cliTools: r.cliTools, browser: r.browser ? { closed: () => [] } : undefined });
      return this.#long(`${title}\n${item.body}\n\nWhen: ${r.schedule ? `\`${r.schedule}\` (cron)` : "only when you start it"}`, "routine.txt", `${r.name}\n\nWhat it's told to do:\n\n${r.instructions}\n\nWhat it may do:\n\n${rules}`, true);
    }
    if (item.kind === "changes") {
      const { files, project, state } = runner.changesOf(item.runId);
      const lines = files.map((f) => {
        const made = (sign: string) => f.diff?.split("\n").filter((l) => l.startsWith(sign)).length ?? 0;
        return `- \`${f.path}\` ${f.diff === null ? `${f.kind}, can't be shown here` : `${f.kind}, +${made("+")} -${made("-")}`}${f.conflict ? ". **You've changed it too**" : ""}${f.flag ? ". **Look closely**" : ""}`;
      });
      const shown = lines.slice(0, 15);
      const list = `Changes to ${plural(files.length, "file")}${state === "pending" ? `, not in \`${project}\` yet` : ""}:\n${shown.join("\n")}${lines.length > 15 ? `\n- and ${lines.length - 15} more, see the file` : ""}`;
      const diff = files.map((f) => `=== ${f.path} (${f.kind})${f.flag ? `\n!!! ${f.flag}` : ""}\n${f.diff ?? "It isn't text or it's too long to show. Look at it in Nightshift."}`).join("\n\n");
      const body = unlink(item.body);
      const room = Math.max(200, LONGEST - title.length - list.length - 20);
      return { text: `${title}\n\n${body.length > room ? `${body.slice(0, room)}...` : body}\n\n${list}`, file: { name: "changes.diff", text: `${item.body}\n\n${diff}` } };
    }
    if (item.kind === "question") return this.#long(`${title}\n\n${item.body}${item.answer === "pending" ? "\n\nTo say something else, use Discord's Reply on this message." : ""}`, "question.md", item.body);
    if (item.kind === "update" && item.answer === "pending" && item.about) {
      const files = runner.updater?.changes(item.about) ?? [];
      const diff = files.map((f) => `=== ${f.path} (${f.kind})\n${f.diff ?? "It isn't text."}`).join("\n\n");
      const text = `${title}\n\n${item.body}`;
      return { text: text.length > LONGEST ? `${text.slice(0, LONGEST - 60)}...\n\nThe rest is in the file.` : text, file: { name: "update.diff", text: `${item.body}\n\n${diff}` } };
    }
    return this.#long(`${title}\n\n${unlink(item.body)}`, "report.md", unlink(item.body));
  }

  #long(text: string, name: string, whole: string, always = false): Post {
    if (text.length <= LONGEST) return { text, file: always ? { name, text: whole } : undefined };
    return { text: `${text.slice(0, LONGEST - 60)}...\n\nThe rest is in the file.`, file: { name, text: whole } };
  }

  #buttons(buttons: Button[]): object[] {
    const styles = { main: 1, danger: 4 };
    const all = buttons.map((b) => ({ type: 2, style: b.style ? styles[b.style] : 2, label: b.label.slice(0, 80), custom_id: b.id.slice(0, 100) }));
    return Array.from({ length: Math.ceil(all.length / 5) }, (_, i) => ({ type: 1, components: all.slice(i * 5, i * 5 + 5) }));
  }

  /** The direct messages with you. */
  async #dm(): Promise<string> {
    if (this.#channel) return this.#channel;
    const turn = this.#turn;
    const { id } = await this.#ask("POST", "/users/@me/channels", { recipient_id: this.#ownerId });
    // You may have picked another account meanwhile, and this one mustn't get what's meant for that.
    if (turn !== this.#turn) throw new Error("The account it writes to changed, so this wasn't sent.");
    return (this.#channel = id);
  }

  #body(post: Post): { content: string; flags: number; allowed_mentions: object; components: object[]; attachments?: object[] } {
    const content = post.text.length > 2_000 ? `${post.text.slice(0, 1_990)}...` : post.text;
    return {
      content, flags: NO_PREVIEWS | (post.quiet ? SILENT : 0), allowed_mentions: { parse: [] }, components: this.#buttons(post.buttons ?? []),
      // For people who can't see it.
      ...(post.picture && { attachments: [{ id: 0, description: post.picture.name }] }),
    };
  }

  /** Sends something to your direct messages, and notes whether Discord lets it. */
  async #post(channel: string, post: Post, key?: string): Promise<{ id: string; content: string }> {
    try {
      const sent = await this.#put(channel, post, key);
      this.#lastTrouble = "";
      if (this.state.problem) this.#set({ ...this.state, problem: null });
      return sent;
    } catch (e) {
      if (e instanceof Refused && e.status === 403) this.#set({ ...this.state, problem: "Discord doesn't let it write to you yet. Add the bot to a server you're in, and allow direct messages from that server's members." });
      throw e;
    }
  }

  async #send(post: Post, key?: string): Promise<void> {
    const channel = await this.#dm();
    const { id, content } = await this.#post(channel, post, key);
    await this.#sent(post, channel, id, content);
  }

  /** Remembers what a message is about, and sends what comes after it. */
  async #sent(post: Post, channelId: string, id: string, text: string): Promise<void> {
    if (post.runId) this.#d.db.addPost({ id, channelId, inboxId: null, runId: post.runId, text, open: false });
    for (const picture of post.pictures ?? []) {
      const one = await this.#post(channelId, picture);
      this.#d.db.addPost({ id: one.id, channelId, inboxId: null, runId: post.runId ?? null, text: one.content, open: false });
    }
    for (const item of post.after ?? []) await this.#deliver(item);
  }

  /** So you can see that it works. */
  async test(): Promise<void> {
    if (this.state.status !== "online") throw new ValidationError([this.state.problem ?? "It isn't connected yet."]);
    try {
      await this.#send({ text: "Nightshift can reach you here. Say **help** to see what you can do." });
    } catch (e) {
      throw new ValidationError([this.state.problem ?? (e as Error).message]);
    }
  }
}
