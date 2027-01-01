// What a routine can do in your Discord server, through your bot. It asks for one of Discord's own
// requests, and Nightshift sends it, so the agent never sees the bot's token. It only reaches the one
// server you picked, and what can't be undone or lets others in waits for your yes. So does changing who
// can use the log or the channel for chatting. Nothing it sends can pass for one of Nightshift's requests.
import fs from "node:fs";
import path from "node:path";
import { FilePolicy, type PolicyContext, realPath } from "./policy.ts";
import { ValidationError } from "./store/validate.ts";
import { optional, required, text, type Tool } from "./tools.ts";

export interface ServerCall {
  method: string;
  /** What comes after /api/v10 in Discord's documentation, such as /guilds/123/channels. */
  path: string;
  body?: unknown;
}

export interface SentFile {
  name: string;
  data: Uint8Array<ArrayBuffer>;
}

/** The bot, as far as routines get to use it. */
export interface ServerAccess {
  /** Sends a file to a channel in that server, or else to you: in the thread you're talking in, or in your direct messages. */
  sendFile(file: SentFile, text: string, to: { channel: string | null; thread: string | null }): Promise<void>;
  /** The server you picked, or null. */
  readonly server: { id: string; name: string } | null;
  /** Sends a request. It only does so for something in that server. */
  call(call: ServerCall): Promise<unknown>;
  /** The name of what a request is about, so you know what you're asked. */
  about(call: ServerCall): Promise<string>;
  /** Why a request waits for your yes because of what it's about: the log, the channel for chatting, or a powerful role. */
  gate(call: ServerCall): Promise<string | null>;
}

const ADMINISTRATOR = 1n << 3n;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const LONGEST = 30_000;
/** What Discord takes from a bot in a server without boosts. */
const BIGGEST = 10 * 1024 * 1024;
/** So a run can't flood your phone. */
const FILES_PER_RUN = 10;

/** Whether there's something in it, at any depth, that tells Nightshift when you press or pick it. */
function hasControls(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  return Object.hasOwn(value, "custom_id") || Object.values(value).some(hasControls);
}

/** Whether permissions, as Discord writes them, include all others. If they can't be read, they might. */
export function isAdministrator(permissions: any): boolean {
  if (permissions === null || permissions === undefined) return false;
  try {
    return (BigInt(permissions) & ADMINISTRATOR) !== 0n;
  } catch {
    return true;
  }
}

/** Whose access a request changes: the channels it opens or closes, the roles it gives to someone, and whether it makes a role an administrator. */
export function accessOf({ method, body }: ServerCall, { channel, parts }: { channel: string | null; parts: string[] }): { channels: string[]; roles: string[]; administrator: boolean } {
  const none = { channels: [], roles: [], administrator: false };
  if (method === "GET") return none;
  const given: any = body ?? {};
  const plain = (id: unknown) => String(id).trim().replace(/^0+/, "");
  if (channel) {
    const changes = parts[0] === "permissions" || (!parts.length && ("permission_overwrites" in given || !!given.lock_permissions));
    return { ...none, channels: changes ? [channel] : [] };
  }
  // Moving channels can also give them the permissions of the category they end up in.
  if (parts[0] === "channels" && Array.isArray(given)) return { ...none, channels: given.filter((c) => c?.lock_permissions).map((c) => plain(c.id)) };
  if (parts[0] === "roles") return { ...none, administrator: isAdministrator(given.permissions) };
  if (parts[0] === "members" && method !== "DELETE") return { ...none, roles: parts[2] === "roles" ? [plain(parts[3])] : Array.isArray(given.roles) ? given.roles.map(plain) : [] };
  return none;
}

/** The parts of a path after the server or channel, or a problem. Nothing in it may lead somewhere else. */
export function checkCall({ method, path, body }: ServerCall, server: string): { channel: string | null; parts: string[] } {
  if (!METHODS.includes(method)) throw new ValidationError([`"method" must be one of: ${METHODS.join(", ")}.`]);
  if (hasControls(body)) throw new ValidationError(["Messages can't have buttons or menus that do something, because those could pass for Nightshift's own. Leave out everything with a \"custom_id\". Buttons that open a link are fine."]);
  const [, kind, id, rest] = /^\/(guilds|channels)\/([1-9]\d{0,19})((?:\/[\w@%:~-]+)*)(?:\?[\w=&%,.-]*)?$/.exec(path) ?? [];
  if (!kind) throw new ValidationError([`"path" must start with /guilds/${server} or /channels/ and a channel's id, as in Discord's documentation.`]);
  let parts: string[];
  try {
    parts = rest.split("/").slice(1).map(decodeURIComponent);
  } catch {
    throw new ValidationError(['"path" has a % in it that stands for nothing.']);
  }
  if (parts.some((p) => /[./\\?#]/.test(p))) throw new ValidationError(['"path" has a character in it that it can\'t have.']);
  if (kind === "guilds" && id !== server) throw new ValidationError([`That's another server. You may only use ${server}.`]);
  return { channel: kind === "channels" ? id : null, parts };
}

/** Why a request waits for your yes, or null if it doesn't. */
export function needsYes(call: ServerCall, parts: string[]): string | null {
  const { method, body } = call;
  if (method === "GET") return null;
  const has = (...names: string[]) => parts.some((p) => names.includes(p));
  if (has("bans", "bulk-ban", "prune")) return "It removes or bans people";
  if (method === "DELETE") {
    // These can simply be put back.
    if (has("reactions", "pins", "permissions", "thread-members") || (parts[0] === "members" && parts[2] === "roles")) return null;
    return parts[0] === "members" ? "It removes someone from your server" : "It deletes something, and that can't be undone";
  }
  if (has("bulk-delete")) return "It deletes messages, and that can't be undone";
  if (has("invites", "templates", "widget", "vanity-url")) return "It can let others into your server or show them what's in it";
  if (has("webhooks", "followers", "integrations")) return "It lets something else write in your server";
  if (typeof body === "object" && body !== null && "owner_id" in body) return "It hands your server to someone else";
  return null;
}

/** An answer of Discord's as text, without the keys that would let someone write through a webhook. */
function show(value: unknown): string {
  if (value === null || value === undefined) return "Done.";
  const said = JSON.stringify(value, (key, v) => (key === "token" || (key === "url" && typeof v === "string" && v.includes("/webhooks/")) ? "[hidden]" : v));
  return said.length > LONGEST ? `${said.slice(0, LONGEST)}\n[cut short]` : said;
}

function bodyOf(args: any): unknown {
  let body = args?.body ?? undefined;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      throw new ValidationError(['"body" must be a JSON object or list.']);
    }
  }
  if (body !== undefined && (typeof body !== "object" || body === null)) throw new ValidationError(['"body" must be a JSON object or list.']);
  return body;
}

export interface ServerToolsContext {
  discord?: ServerAccess | null;
  /** Asks you, and waits for the answer. "wants" goes after the routine's name. */
  confirm?(reason: string, input: object, wants?: string): Promise<boolean>;
  /** The routine's rules. A file is only sent if it may read it. */
  rules: PolicyContext;
  /** The conversation it's in, if you're talking with it. */
  thread?: string | null;
  /** The routine's name, so you can see who sent a file. */
  from?: string;
}

/** A file as it is now, so that what you say yes to is what's sent. */
function readWhole(file: string, shown: string): SentFile {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat) throw new ValidationError([`There's no file at ${shown}. If you work in a copy of the folder, a file you've just made there isn't in the user's folder yet.`]);
  if (!stat.isFile()) throw new ValidationError([`${shown} isn't a file. A folder has to be packed into one file first.`]);
  if (!stat.size) throw new ValidationError([`${shown} is empty.`]);
  if (stat.size > BIGGEST) throw new ValidationError([`${shown} is ${(stat.size / 1024 / 1024).toFixed(1)} MB, and Discord takes 10 MB at most.`]);
  try {
    return { name: path.basename(file), data: new Uint8Array(fs.readFileSync(file)) };
  } catch (e) {
    throw new ValidationError([`${shown} can't be read: ${(e as Error).message}`]);
  }
}

export function serverTools({ discord, confirm, rules, thread, from }: ServerToolsContext): Tool[] {
  let files = 0;
  const picked = () => {
    if (!discord?.server) throw new ValidationError(["The user hasn't picked a Discord server yet. They can say \"server\" to the bot in Discord, or pick one in Nightshift under Settings, Discord. Say so in your report."]);
    return { discord, server: discord.server };
  };
  return [
    {
      name: "discord_server",
      description: "The user's Discord server as it is now: its id, channels (type 0 text, 2 voice, 4 category, 5 announcements, 13 stage, 15 forum) and roles. Look at it before you change anything.",
      inputSchema: { type: "object", properties: {} },
      run: async () => {
        const { discord, server } = picked();
        const get = (path: string): Promise<any> => discord.call({ method: "GET", path: `/guilds/${server.id}${path}` });
        const [about, channels, roles] = await Promise.all([get("?with_counts=true"), get("/channels"), get("/roles")]);
        return show({
          id: about.id, name: about.name, description: about.description, owner_id: about.owner_id, members: about.approximate_member_count, features: about.features,
          channels: channels.map((c: any) => ({ id: c.id, type: c.type, name: c.name, parent_id: c.parent_id, position: c.position, topic: c.topic, permission_overwrites: c.permission_overwrites })),
          roles: roles.map((r: any) => ({ id: r.id, name: r.name, position: r.position, permissions: r.permissions, color: r.color, hoist: r.hoist, managed: r.managed })),
        });
      },
    },
    {
      name: "discord_request",
      description: "Send one request of Discord's API (v10) as the user's bot, for anything in their server: make, change, move or delete channels, roles, permissions, messages, emoji, rules and settings. Deleting, removing people, invites, webhooks, giving out Administrator, and permissions of the log, of the channel for chatting and of their category wait for the user's yes, so leave those until last. Messages can have buttons with a link, but no others. Look up a request at docs.discord.com/developers if you aren't sure of it.",
      inputSchema: {
        type: "object",
        properties: {
          method: { type: "string", enum: METHODS },
          path: text("What comes after /api/v10, such as /guilds/SERVER_ID/channels or /channels/CHANNEL_ID/messages?limit=20."),
          body: { description: "The JSON body, if the request has one: an object, or a list where Discord wants one." },
          why: text("What this does and why, in a sentence. The user reads it if they're asked."),
        },
        required: ["method", "path"],
      },
      run: async (args) => {
        const { discord, server } = picked();
        const call: ServerCall = { method: required(args, "method").toUpperCase(), path: required(args, "path").trim(), body: bodyOf(args) };
        const why = optional(args, "why");
        const reason = needsYes(call, checkCall(call, server.id).parts) ?? (await discord.gate(call));
        if (reason) {
          const about = await discord.about(call);
          const input = { ...(about && { about }), request: `${call.method} ${call.path}`, ...(call.body !== undefined && { body: call.body }), ...(why && { "what the agent says about it": why }) };
          if (!confirm || !(await confirm(`${reason}.`, input))) throw new ValidationError(["The user didn't approve this. Don't try it another way."]);
        }
        return show(await discord.call(call));
      },
    },
    {
      name: "discord_send_file",
      description: `Send the user one file from this PC on Discord, up to 10 MB and ${FILES_PER_RUN} times a run. It goes to the thread you're talking in, or else to their direct messages. It only sends files you may read, and asks the user first if your rules say so. Only use it if your task or the user calls for it.`,
      inputSchema: {
        type: "object",
        properties: {
          file: text("The file's full path."),
          message: text("What to say with it, in a sentence or two. Leave out if the name says enough."),
          channel: text("The id of a channel in the user's server, to send it there instead."),
        },
        required: ["file"],
      },
      run: async (args) => {
        if (!discord) throw new ValidationError(["Discord isn't available right now."]);
        const file = required(args, "file");
        const message = optional(args, "message") ?? "";
        const channel = optional(args, "channel")?.trim() ?? null;
        if (message.length > 1_500) throw new ValidationError(["The message is limited to 1,500 characters."]);
        if (files >= FILES_PER_RUN) throw new ValidationError([`You've sent ${FILES_PER_RUN} files in this run, which is the limit.`]);
        // This also makes sure that the channel is in the user's server.
        const place = channel ? (picked(), await discord.about({ method: "POST", path: `/channels/${channel}/messages` })) : "the user";

        const policy = new FilePolicy(rules);
        const bad = policy.precheck(file); // before anything looks at the path
        if (bad) throw new ValidationError([`${bad.reason}, so it can't be sent.`]);
        const real = realPath(path.resolve(rules.folder, file));
        const { action, reason } = policy.checkReal(real, "read", file);
        if (action === "refuse") throw new ValidationError([`You may not read that file, so you can't send it either. ${reason}.`]);
        const whole = readWhole(real, file);
        if (action === "ask") {
          const input = { file: real, size: `${Math.ceil(whole.data.length / 1024).toLocaleString("en-US")} KB`, "sent to": channel ? place : "you", ...(message && { "what it says with it": message }) };
          if (!confirm || !(await confirm(`${reason}. Sending it passes it through Discord.`, input, channel ? "send a file to your Discord server" : "send you a file on Discord"))) throw new ValidationError(["The user didn't approve this. Don't try it another way."]);
        }
        files++;
        await discord.sendFile(whole, [`📎 **${whole.name}**${from ? ` from ${from}` : ""}`, message].filter(Boolean).join("\n"), { channel, thread: thread ?? null });
        return `Sent ${whole.name} to ${place}.`;
      },
    },
  ];
}
