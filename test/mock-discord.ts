// A pretend Discord: its web address and its live connection. Only what the bot uses.
import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";

export const OWNER = "1001";
/** Someone else, whose ID you can enter. */
export const OTHER = "200000000000000002";
export interface Sent {
  id: string;
  content: string;
  buttons: { label: string; custom_id: string }[];
  file: string | null;
  /** If that's a picture: what it's called, its bytes, and its description. */
  picture?: { name: string; data: Buffer; about: string };
  /** Whether it makes no sound. */
  quiet?: boolean;
  channel: string;
}
/** The direct messages with each account. */
const DMS: Record<string, string> = { [OWNER]: "77", [OTHER]: "78" };

export async function startMockDiscord() {
  const sent: Sent[] = [];
  const callbacks: any[] = [];
  const hellos: any[] = [];
  /** Messages that came with a key of their own, which makes Discord post each only once. */
  const nonces = new Map<string, string>();
  let socket: Duplex | null = null;
  let ids = 5000;
  let sequence = 0;
  /** Whether the bot has said who it is on this connection. Before that, it gets no events. */
  let ready = false;
  /** What happened in this session, by number. The real Discord sends what a bot missed once it's back, so this does too. */
  const past: { s: number; text: string }[] = [];
  /** What's on the host for attached files, by path. */
  const files = new Map<string, Buffer | ((res: http.ServerResponse) => void)>();
  const mock = {
    filesUrl: "",
    /** What was asked of that host. */
    fetched: [] as { path: string; headers: http.IncomingHttpHeaders }[],
    /** What Discord says to every picture, if it takes none. */
    refusesPictures: null as { status: number; code: number; message: string } | null,
    /** Puts a file on that host, and returns how a message describes it. With a function, it answers as it likes. */
    attach(filename: string, is: Buffer | ((res: http.ServerResponse) => void), more: object = {}) {
      const at = `/${++ids}/${filename}`;
      files.set(at, is);
      return { id: String(ids), filename, url: `${mock.filesUrl}${at}`, size: Buffer.isBuffer(is) ? is.length : 100, ...(filename.endsWith(".png") && { content_type: "image/png" }), ...more };
    },
    url: "", sent, callbacks, hellos, token: "good-token-good-token", closed: false,
    /** The bot itself, and its slash commands. */
    app: "42", commands: [] as any[], registered: 0,
    /** A server that the bot is in. It may do nothing there at first. */
    guild: { id: "900", name: "My place", permissions: "0", channels: [{ id: "901", type: 0, name: "general", guild_id: "900" }] as any[] },
    /** The bot's switches, and whether Discord refuses it messages in servers whatever those say. */
    flags: 0, refuses: false,
    threads: [] as { id: string; name: string; parent_id: string; guild_id: string }[],
    /** Where it showed that it's typing. */
    typed: [] as string[],
    /** Messages that were pinned. */
    pinned: [] as string[],
    /** Channels whose permissions were changed, and the server's roles. */
    opened: [] as string[],
    roles: [{ id: "900", name: "@everyone", permissions: "0" }, { id: "950", name: "Boss", permissions: "8" }, { id: "951", name: "Reader", permissions: "1024" }],
    /** Keeps the answer to opening direct messages waiting until this is over. */
    hold: null as Promise<void> | null, holding: 0,
    /** For each next message to a channel: whether the connection breaks before it arrives, or after, so that only the answer is lost. */
    breaks: [] as ("before" | "after" | null)[],
    /** How often the bot tried to post, also if that broke. */
    posts: 0,
    /** Whether Discord says no to every message. */
    refusesPosts: false,
    slash(name: string, options: Record<string, string> = {}, more: object = {}) {
      mock.event("INTERACTION_CREATE", { id: String(++ids), token: "tok", type: 2, channel_id: "77", user: { id: OWNER }, data: { name, options: Object.entries(options).map(([name, value]) => ({ name, type: 3, value })) }, ...more });
    },
    typing(command: string, name: string, value: string) {
      mock.event("INTERACTION_CREATE", { id: String(++ids), token: "tok", type: 4, channel_id: "77", user: { id: OWNER }, data: { name: command, options: [{ name, type: 3, value, focused: true }] } });
    },
    get online() {
      return socket !== null;
    },
    event(t: string, d: object) {
      const s = ++sequence;
      const text = JSON.stringify({ op: 0, t, s, d });
      past.push({ s, text });
      if (ready) write(text);
    },
    say(content: string, more: object = {}): string {
      const id = String(++ids);
      mock.event("MESSAGE_CREATE", { id, type: 0, channel_id: "77", author: { id: OWNER }, content, ...more });
      return id;
    },
    /** Presses a button on the newest message about the same thing, or on the one you name. */
    press(custom_id: string, more: object = {}) {
      const about = (id?: string) => id?.split(":")[0];
      const on = sent.findLast((m) => m.buttons.some((b) => about(b.custom_id) === about(custom_id)));
      mock.event("INTERACTION_CREATE", { id: String(++ids), token: "tok", type: 3, channel_id: on?.channel ?? "77", message: { id: on?.id ?? "1" }, user: { id: OWNER }, data: { custom_id }, ...more });
    },
    drop() {
      socket?.destroy();
    },
    async close() {
      socket?.destroy();
      for (const one of [server, fileHost]) {
        one.closeAllConnections();
        await new Promise((r) => one.close(r));
      }
    },
  };
  function write(text: string) {
    const body = Buffer.from(text);
    const head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255]);
    socket?.write(Buffer.concat([head, body]));
  }
  const fileHost = http.createServer((req, res) => {
    mock.fetched.push({ path: req.url!, headers: req.headers });
    const is = files.get(req.url!);
    if (typeof is === "function") return is(res);
    res.writeHead(is ? 200 : 404).end(is);
  });
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const json = (status: number, value?: object) => res.writeHead(status, { "content-type": "application/json" }).end(value ? JSON.stringify(value) : undefined);
    if (req.headers.authorization !== `Bot ${mock.token}` && !req.url!.startsWith("/interactions")) return json(401, { code: 0, message: "401: Unauthorized" });
    let body: any = {};
    let file: string | null = null;
    let picture: Sent["picture"];
    if (req.headers["content-type"]?.startsWith("multipart/")) {
      const form = await new Response(raw, { headers: { "content-type": req.headers["content-type"] } }).formData();
      body = JSON.parse(String(form.get("payload_json")));
      const given = form.get("files[0]") as File;
      file = await given.text();
      if (given.name.startsWith("picture.")) picture = { name: given.name, data: Buffer.from(await given.arrayBuffer()), about: body.attachments?.[0].description };
    } else if (raw.length) body = JSON.parse(raw.toString());
    const buttons = (body.components ?? []).flatMap((r: any) => r.components);
    if (req.url === `/applications/${mock.app}/commands`) {
      if (req.method === "PUT") (mock.commands = body), mock.registered++;
      return json(200, mock.commands);
    }
    const { guild } = mock;
    const [where, , what] = req.url!.split("?")[0].split("/").slice(1);
    if (req.url === "/users/@me/guilds") return json(200, [{ id: guild.id, name: guild.name, permissions: guild.permissions }] as any);
    if (where === "guilds") {
      if (!req.url!.startsWith(`/guilds/${guild.id}`)) return json(404, { code: 10004, message: "Unknown Guild" });
      if (what === "roles") return json(200, mock.roles);
      if (what !== "channels") return json(200, { id: guild.id, name: guild.name, approximate_member_count: 2 });
      if (req.method === "GET") return json(200, guild.channels);
      const channel = { id: String(++ids), guild_id: guild.id, ...body };
      guild.channels.push(channel);
      return json(201, channel);
    }
    const channelId = where === "channels" ? req.url!.split("/")[2] : "";
    const dm = Object.values(DMS).includes(channelId);
    const inGuild = [...guild.channels, ...mock.threads].find((c) => c.id === channelId);
    if (where === "channels" && !dm && !inGuild) return json(404, { code: 10003, message: "Unknown Channel" });
    if (where === "channels" && !what) {
      if (req.method === "DELETE") guild.channels = guild.channels.filter((c) => c !== inGuild);
      return json(200, inGuild ?? { id: channelId, type: 1 });
    }
    if (where === "channels" && what === "permissions") return mock.opened.push(channelId), json(204);
    if (where === "channels" && what === "typing") return mock.typed.push(channelId), json(204);
    if (where === "channels" && req.url!.endsWith("/threads")) {
      const thread = { id: req.url!.split("/")[4], name: body.name, parent_id: channelId, guild_id: guild.id };
      mock.threads.push(thread);
      return json(201, thread);
    }
    if (req.url === "/applications/@me" && req.method === "PATCH") mock.flags = body.flags;
    if (req.url === `/users/${OTHER}`) return json(200, { id: OTHER, username: "another" });
    if (req.url!.startsWith("/users/") && req.method === "GET") return json(404, { code: 10013, message: "Unknown User" });
    if (req.url === `/webhooks/${mock.app}/tok/messages/@original`) {
      const message = { id: String(++ids), content: body.content, buttons, file, channel: "77" };
      sent.push(message);
      return json(200, { id: message.id });
    }
    if (req.url === "/applications/@me") return json(200, { id: mock.app, name: "Night Owl", flags: mock.flags, owner: { id: OWNER, username: "someone" }, team: null });
    if (req.url === "/gateway/bot") return json(200, { url: mock.url.replace("http", "ws") });
    if (req.url === "/users/@me/channels") {
      if (mock.hold) mock.holding++;
      await mock.hold;
      return json(200, { id: DMS[body.recipient_id] });
    }
    if (req.url!.endsWith("/callback")) return callbacks.push(body), json(204);
    if (req.method === "PUT" && req.url!.includes("/messages/pins/")) return mock.pinned.push(req.url!.split("/").at(-1)!), json(204);
    if (req.method === "DELETE" && what === "messages") {
      const at = sent.findIndex((m) => req.url!.endsWith(`/${m.id}`));
      if (at >= 0) sent.splice(at, 1);
      return json(at >= 0 ? 204 : 404, at >= 0 ? undefined : { code: 10008, message: "Unknown Message" });
    }
    if (req.method === "POST") {
      mock.posts++;
      const breaks = mock.breaks.shift();
      if (breaks === "before") return void req.socket.destroy();
      if (mock.refusesPosts) return json(400, { code: 50007, message: "Cannot send messages to this user" });
      if (picture && mock.refusesPictures) return json(mock.refusesPictures.status, mock.refusesPictures);
      if (body.content.length > 2000) return json(400, { code: 50035, message: "Too long" });
      if (String(body.nonce ?? "").length > 25) return json(400, { code: 50035, message: "The nonce is too long" });
      const key = body.enforce_nonce && body.nonce ? `${channelId} ${body.nonce}` : "";
      const id = nonces.get(key) ?? String(++ids);
      if (!nonces.has(key)) sent.push({ id, content: body.content, buttons, file, channel: channelId, picture, quiet: !!(body.flags & (1 << 12)) });
      if (key) nonces.set(key, id);
      return breaks === "after" ? void req.socket.destroy() : json(200, { id });
    }
    const old = sent.find((m) => req.url!.endsWith(`/${m.id}`));
    if (!old) return json(404, { code: 10008, message: "Unknown Message" });
    Object.assign(old, { content: body.content, buttons });
    json(200, { id: old.id });
  });
  server.keepAliveTimeoutBuffer = 60_000; // see main.ts
  server.on("upgrade", (req, s) => {
    socket = s;
    ready = false;
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    s.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    s.on("error", () => {});
    s.on("close", () => socket === s && (socket = null));
    let left = Buffer.alloc(0);
    s.on("data", (d) => {
      left = Buffer.concat([left, d]);
      while (left.length >= 6) {
        const short = left[1] & 127;
        const at = short === 126 ? 4 : 2;
        const length = short === 126 ? left.readUInt16BE(2) : short;
        if (left.length < at + 4 + length) return;
        const mask = left.subarray(at, at + 4);
        const text = Buffer.from(left.subarray(at + 4, at + 4 + length).map((b, i) => b ^ mask[i % 4]));
        const kind = left[0] & 15;
        left = left.subarray(at + 4 + length);
        if (kind === 8) return void s.end();
        const { op, d } = JSON.parse(text.toString());
        if (op === 1) write(JSON.stringify({ op: 11 }));
        if (op === 2 || op === 6) {
          hellos.push({ op, ...d });
          // 4014: it asked to read messages and may not.
          if (op === 2 && d.intents & (1 << 15) && (mock.refuses || !(mock.flags & (1 << 19)))) return void s.end(Buffer.from([0x88, 2, 4014 >> 8, 4014 & 255]));
          // A new session starts with nothing. One that's picked up again first gets what it missed.
          if (op === 2) past.length = 0;
          else for (const missed of past.filter((e) => e.s > d.seq)) write(missed.text);
          ready = true;
          mock.event(op === 2 ? "READY" : "RESUMED", op === 2 ? { session_id: "s1", resume_gateway_url: mock.url.replace("http", "ws") } : {});
        }
      }
    });
    write(JSON.stringify({ op: 10, d: { heartbeat_interval: 200 } }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => fileHost.listen(0, "127.0.0.1", r));
  mock.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  mock.filesUrl = `http://127.0.0.1:${(fileHost.address() as AddressInfo).port}`;
  return mock;
}
