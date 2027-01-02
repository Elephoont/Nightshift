import { timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { type Context, Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { streamSSE } from "hono/streaming";
import type { Account } from "./account.ts";
import { type AgyAccount, validAgyModel } from "./agy.ts";
import { boardOn } from "./board.ts";
import { briefSettings } from "./brief.ts";
import { APP_ROOT, type Paths, readFile, writeFile } from "./config.ts";
import { CONNECTIONS } from "./connections.ts";
import type { CodexAccount } from "./codex.ts";
import type { Controls } from "./control.ts";
import { MODELS } from "./create.ts";
import { chatChannel } from "./chat.ts";
import { type Discord, discordServer, discordSettings, discordUser, parseUser } from "./discord.ts";
import { friendsWork } from "./friends.ts";
import type { GitHub } from "./github.ts";
import { parseGitHubRepo } from "./github-management.ts";
import { checkLogin, distrust, ignorePerson, peopleOf, setTrust, trustedRepos, trustPerson, trustSetting } from "./github-trust.ts";
import { deleteIdea, rankIdea, saveIdea, setIdea } from "./ideas.ts";
import type { Link } from "./link.ts";
import { LAN_PORT,type Outside } from "./network.ts";
import { type SecretName, type Secrets } from "./secrets.ts";
import { openOnPc } from "./open.ts";
import { parseProviderSettings, providerSettings } from "./providers.ts";
import type { Remotes } from "./remotes.ts";
import type { Servers } from "./servers.ts";
import { type Period, PERIODS, usageReport } from "./usage.ts";
import type { Runner } from "./runner.ts";
import { nextRun, type Scheduler } from "./scheduler.ts";
import type { Db } from "./store/db.ts";
import { googleModels, validModel } from "./gemini.ts";
import { checkPc } from "./check.ts";
import { claudeSettings, currentPlan, parseClaudeSettings } from "./settings.ts";
import { beforeContributing, sameRepo } from "./role.ts";
import type { LoadedRoutine, Routines } from "./store/routines.ts";
import { Reader, ValidationError } from "./store/validate.ts";
import { developmentHandoff, DEVELOPMENT_HANDOFF_SETTING } from "./start.ts";
import { MOST_BYTES, onlyPictures, shown } from "./pictures.ts";
import { hasShortcut, PLACES, setShortcut } from "./shortcuts.ts";
import { listChats, markChatRead, readChat, sayInChat, stopChat } from "./talk.ts";
import { originOf } from "./take-in.ts";
import { type Template, templates } from "./templates.ts";
import { tips } from "./tips.ts";
import { notifyMe } from "./tray.ts";
import { type BriefSettings, NOTIFY_ME, type Routine } from "./types.ts";
import type { Updater } from "./updates.ts";

export interface ServerDeps {
  paths: Paths;
  db: Db;
  routines: Routines;
  account: Account;
  codex: CodexAccount;
  antigravity: AgyAccount;
  runner: Runner;
  scheduler: Scheduler;
  uiToken: string;
  secrets: Secrets;
  servers: Servers;
  remotes: Remotes;
  github: GitHub;
  outside: Outside;
  discord: Discord;
  updater: Updater;
  controls: Controls;
  link: Link;
  port(): number;
  hasTray(): boolean;
  /** Stops the whole app, a moment from now. */
  quit(): void;
}

const VERSION: string = JSON.parse(readFile(path.join(APP_ROOT, "package.json"))).version;

const COOKIE = "nightshift";
const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

async function body(c: Context): Promise<Record<string, unknown>> {
  const value: unknown = await c.req.json().catch(() => null);
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ValidationError(["The request wasn't valid JSON."]);
  return value as Record<string, unknown>;
}

export function createServer(d: ServerDeps): Hono {
  const app = new Hono();

  // Only this PC can connect, but any web page you visit could try. The Host check stops DNS
  // rebinding, the Origin check stops cross-site requests, and the cookie proves it's you.
  app.use(async (c, next) => {
    const hosts = [`127.0.0.1:${d.port()}`, `localhost:${d.port()}`];
    if (!hosts.includes(c.req.header("host") ?? "")) return c.text("Wrong host", 403);
    const origin = c.req.header("origin");
    if (origin && !hosts.some((h) => origin === `http://${h}`)) return c.text("Wrong origin", 403);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'");
    await next();
  });

  // Agents use their own per-run token here, never the UI's cookie.
  app.post("/mcp", async (c) => {
    const token = c.req.header("authorization")?.replace(/^Bearer /, "") ?? "";
    const message = await body(c).catch(() => null);
    const reply = await d.runner.mcp(token, message);
    if (reply === undefined) return c.text("Unknown run", 401);
    return reply === null ? c.body(null, 202) : c.json(reply);
  });
  app.all("/mcp", (c) => c.body(null, 405));

  // The Claude apps on this PC, through bridge.cjs, with a key of their own.
  app.post("/claude", async (c) => {
    if (!d.link.on) return c.text("The user has turned this connection off, in Nightshift's settings.", 403);
    if (!d.link.knows(c.req.header("authorization")?.replace(/^Bearer /, "") ?? "")) return c.text("Wrong key. Nightshift may use another data folder than this connection was set up for.", 401);
    const reply = await d.link.handle(await body(c).catch(() => null));
    d.scheduler.tick(); // a schedule may be new
    return reply === null ? c.body(null, 202) : c.json(reply);
  });

  // Scripts and gadgets on this PC start a routine here, with the key in its address.
  app.on(["GET", "POST"], "/start/:id", async (c) => {
    const text = c.req.method === "POST" ? (await c.req.text()).slice(0, 10_000) : c.req.query("text");
    const answer = d.outside.start(c.req.param("id"), c.req.query("key") ?? "", text ?? null, "on this PC");
    return c.text(answer.text, answer.status as 202);
  });
  app.use(async (c, next) => {
    const offered = c.req.query("token");
    if (offered && c.req.method === "GET" && same(offered, d.uiToken)) {
      setCookie(c, COOKIE, d.uiToken, { httpOnly: true, sameSite: "Strict", path: "/", maxAge: 60 * 60 * 24 * 365 });
      const page = c.req.query("page") ?? "";
      return c.redirect(/^\/[\w/-]*$/.test(page) ? `/#${page}` : "/");
    }
    if (!same(getCookie(c, COOKIE) ?? "", d.uiToken)) {
      return c.text("Open Nightshift with its icon next to the clock, the Start menu or nightshift.cmd. That signs this browser in.", 401);
    }
    await next();
  });

  app.onError((e, c) => {
    if (e instanceof ValidationError) return c.json({ problems: e.problems }, 400);
    console.error(e);
    return c.json({ problems: [e.message] }, 500);
  });

  const missing = (what: string) => new ValidationError([`That ${what} doesn't exist any more.`]);
  const ok = (c: Context) => (d.runner.emit("change"), c.json({ ok: true }));
  const changed = (c: Context) => (d.scheduler.tick(), d.runner.emit("change"), c.json({ ok: true }));

  /** Things worth fixing that don't stop the routine. */
  const notes = (r: Routine): string[] => {
    const unwatched = d.scheduler.unwatched.get(r.id);
    return [
      d.routines.chainTrouble(r, r.id),
      ...(r.enabled && r.pc && d.scheduler.pc.problem ? [`This PC can't be watched right now: ${d.scheduler.pc.problem}`] : []),
      ...(r.enabled && r.github && d.github.trouble.get(r.id) ? [d.github.trouble.get(r.id)!] : []),
      ...(r.enabled && r.spare && !currentPlan(d.db, Date.now(), d.runner.spareProvider(r))?.windows.length ? ["It isn't known yet how much of your plan is left. Nightshift hears that whenever another routine runs."] : []),
      ...(unwatched ? [`Its files can't be watched right now: ${unwatched}`] : []),
      ...d.routines.missingPaths(r).map((p) => `A rule names ${p}, which doesn't exist right now.`),
    ].filter((n) => n !== null);
  };
  /** Reads a routine from the form. Where it came from and whether you've approved it isn't the form's to say. */
  const fromForm = async (c: Context, id: string | null) => {
    const old = id ? d.routines.load(id) : null;
    const { instructions, ...form } = await body(c);
    const settings = { ...form, createdBy: old?.ok ? old.routine.createdBy : null, approved: old?.ok ? old.routine.approved : true };
    const text = String(instructions ?? "");
    const checked = d.routines.check(settings, text);
    const trouble = d.routines.chainTrouble(checked, id);
    if (trouble) throw new ValidationError([trouble]);
    return [settings, text] as const;
  };
  const nameOf = (id: string) => {
    const loaded = d.routines.load(id);
    return loaded?.ok ? loaded.routine.name : null;
  };

  const describeRoutine = (loaded: LoadedRoutine) => {
    const id = loaded.ok ? loaded.routine.id : loaded.id;
    const base = { id, paused: d.db.pauseOf(id)?.reason ?? null, lastRun: d.db.runsOf(id, 1)[0] ?? null };
    return loaded.ok
      ? { ...loaded.routine, ...base, creatorName: loaded.routine.createdBy && nameOf(loaded.routine.createdBy), afterName: loaded.routine.after && nameOf(loaded.routine.after), startNames: loaded.routine.starts.map(nameOf).filter((n) => n !== null), problems: [], notes: notes(loaded.routine), nextRun: nextRun(loaded.routine) }
      : { ...base, name: id, problems: loaded.problems, notes: [], nextRun: null };
  };
  const usage = (period: Period) => {
    const routines = d.routines.all();
    return { ...usageReport({ db: d.db, routines, dailyTokens: claudeSettings(d.db).dailyTokens, period, now: Date.now() }), tips: tips(routines, d.db) };
  };

  // Everything the main screens need, in one request.
  app.get("/api/state", (c) =>
    c.json({
      version: VERSION,
      developmentHandoff: developmentHandoff(d.db),
      /** Changes with every installation, so an open page knows it's out of date. */
      build: path.basename(APP_ROOT),
      hasTray: d.hasTray(),
      notifyMe: notifyMe(d.db),
      shortcuts: Object.fromEntries(PLACES.map((p) => [p, hasShortcut(p)])),
      paused: d.runner.paused,
      claude: { ...claudeSettings(d.db), account: d.account.state, plan: currentPlan(d.db), models: MODELS, tokensToday: d.db.tokensToday() },
      gemini: { has: !!d.secrets.get("gemini"), models: JSON.parse(d.db.setting("geminiModels") ?? "[]"),
        model: d.db.setting("geminiModel"), auto: d.db.setting("geminiAuto") === "yes", plan: currentPlan(d.db, Date.now(), "gemini") },
      codex: { ...providerSettings(d.db), account: d.codex.state, plan: currentPlan(d.db, Date.now(), "codex") },
      antigravity: { account: d.antigravity.state, model: d.db.setting("antigravityModel") || null, limits: d.runner.agyLimits() },
      connections: CONNECTIONS.map(({ id, label, hint }) => ({ id, label, hint })),
      brief: briefSettings(d.db),
      discord: { ...discordSettings(d.db), ...d.discord.state, user: discordUser(d.db), server: discordServer(d.db), chatChannel: chatChannel(d.db), board: boardOn(d.db), hasToken: !!d.secrets.get("discord"), presence: d.discord.presence, presenceProblem: d.scheduler.pc.problem },
      claudeLink: { on: d.link.on, folder: d.link.folder },
      github: { management: d.db.setting("githubManagement") === "yes", hasToken: !!d.secrets.get("github"), login: d.db.setting("githubLogin") || null, trust: trustSetting(d.db) },
      network: { on: d.outside.enabled, port: LAN_PORT, problem: d.outside.problem, code: d.outside.port ? `http://${hostname()}:${d.outside.port}/report#${d.servers.key}` : null, servers: d.servers.all().map((s) => ({ ...s, trouble: d.servers.trouble.get(s.name) ?? null, address: d.remotes.all().find((r) => r.name === s.name)?.address ?? null })), key: d.remotes.publicKey(), folder: path.join(APP_ROOT, "server-watch") },
      routines: d.routines.all().map(describeRoutine),
      runs: d.db.recentRuns(100).map(({ summary: _, ...run }) => run),
      runsToday: d.db.runsToday(),
      /** Runs that aren't at work yet or right now. Only some can be started early: not ones that only need room or your answer. */
      waits: d.runner.active().flatMap(({ run, wait }) => (wait ? [{ id: run.id, routineId: run.routineId, routineName: run.routineName, ...wait, needsAnswer: run.status === "waiting", canTry: run.status === "queued" && !!run.notBefore && !run.thread && !d.runner.paused }] : [])),
      inbox: d.db.inbox().map((item) => ({ ...item, provider: item.runId ? d.db.run(item.runId)?.provider ?? null : null, pictures: item.runId && ["report", "changes"].includes(item.kind) ? shown(d.runner.pictures.ofRun(item.runId).filter((p) => !p.fromUser)) : [] })),
    }),
  );
  app.put("/api/paused", async (c) => {
    d.runner.setPaused((await body(c)).paused === true);
    return ok(c);
  });

  app.put("/api/notify-me", async (c) => {
    const when = new Reader(await body(c)).oneOf("when", NOTIFY_ME, "needed");
    if (!NOTIFY_ME.includes(when)) throw new ValidationError(["That isn't one of the choices."]);
    d.db.setSetting("notifyMe", when);
    return ok(c);
  });
  app.post("/api/check-pc", async (c) => c.json(await checkPc(d.account, d.codex, !!d.secrets.get("gemini"), d.antigravity)));
  app.put("/api/shortcuts/:place", async (c) => {
    const place = PLACES.find((p) => p === c.req.param("place"));
    if (!place) throw missing("place");
    await setShortcut(place, (await body(c)).on === true);
    return ok(c);
  });
  app.post("/api/open", async (c) => c.json({ opened: await openOnPc(String((await body(c)).path ?? "")) }));
  app.post("/api/quit", (c) => {
    d.quit();
    return c.json({ ok: true });
  });

  // Routines
  app.post("/api/routines", async (c) => {
    const routine = d.routines.create(...(await fromForm(c, null)));
    d.scheduler.tick(); // register it now, so a time a few seconds away isn't missed
    d.runner.emit("change");
    return c.json({ id: routine.id });
  });
  app.get("/api/routines/:id", (c) => {
    const id = c.req.param("id");
    const loaded = d.routines.load(id);
    if (!loaded) throw missing("routine");
    return c.json({ ...describeRoutine(loaded), memory: d.routines.memory(id), address: loaded.ok && loaded.routine.web ? { here: `http://127.0.0.1:${d.port()}/start/${id}?key=${d.outside.startKey(id)}`, network: d.outside.port && `http://${hostname()}:${d.outside.port}/start/${id}?key=${d.outside.startKey(id)}` } : null, runs: d.db.runsOf(id, 50), usage: usage("month").routines.find((r) => r.id === id) ?? null, followers: d.routines.all().flatMap((r) => (r.ok && r.routine.after === id ? [{ id: r.routine.id, name: r.routine.name }] : [])), folderPath: loaded.ok ? d.routines.workingFolder(loaded.routine) : null });
  });
  app.put("/api/routines/:id", async (c) => {
    if (!d.routines.load(c.req.param("id"))) throw missing("routine");
    d.routines.update(c.req.param("id"), ...(await fromForm(c, c.req.param("id"))));
    return changed(c);
  });
  app.delete("/api/routines/:id", async (c) => {
    d.runner.remove(c.req.param("id"));
    return changed(c);
  });
  // What agents that control Nightshift changed about them
  app.get("/api/controls", (c) => c.json({ changes: d.db.controls(50).map(({ was: _, became: __, trash: ___, ...change }) => change) }));
  app.post("/api/controls/:id/undo", async (c) => {
    const said = await d.controls.undo(Number(c.req.param("id")), null);
    d.scheduler.tick();
    return c.json({ said });
  });
  const runNow = (id: string) => {
    if (d.runner.paused) throw new ValidationError(["Everything is paused. Resume first."]);
    const run = d.runner.queue(id, "manual");
    if (!run) throw new ValidationError(["It's already running or waiting to start."]);
    return { id: run.id, wait: d.runner.waitOf(run) };
  };
  app.post("/api/routines/:id/run", (c) => c.json(runNow(c.req.param("id"))));
  app.post("/api/routines/:id/approve", (c) => {
    if (!d.routines.load(c.req.param("id"))) throw missing("routine");
    d.runner.approve(c.req.param("id"));
    d.scheduler.tick();
    return ok(c);
  });
  app.put("/api/routines/:id/enabled", async (c) => {
    d.routines.change(c.req.param("id"), { enabled: (await body(c)).enabled === true });
    return changed(c);
  });
  app.post("/api/routines/:id/resume", (c) => {
    d.runner.resume(c.req.param("id"));
    return ok(c);
  });
  app.put("/api/routines/:id/memory", async (c) => {
    if (!d.routines.load(c.req.param("id"))) throw missing("routine");
    d.routines.setMemory(c.req.param("id"), String((await body(c)).memory ?? ""));
    return ok(c);
  });
  /** What you wrote and the pictures with it. Either will do. */
  const message = (text: unknown, ids: unknown): { text: string; pictures: string[] } => {
    const pictures = d.runner.pictures.chosen(ids);
    const words = typeof text === "string" ? text.trim().slice(0, 10_000) : "";
    if (!words && !pictures.length) throw new ValidationError(["Write something first."]);
    return { text: words || onlyPictures(pictures.length), pictures };
  };
  app.post("/api/routines/:id/reply", async (c) => {
    const id = c.req.param("id");
    if (!d.routines.load(id)) throw missing("routine");
    const { text, about, run, pictures } = await body(c);
    const said = message(text, pictures);
    // The run only reads its notes after this, and if it can't start, you still have what you wrote.
    if (run === true) runNow(id);
    d.runner.pictures.claim(said.pictures, { routineId: id, replyId: d.db.addReply(id, String(about ?? "your last report").slice(0, 200), said.text) });
    return ok(c);
  });

  // Runs
  /** What the Runs page can filter by. */
  const RUN_KINDS: Record<string, string[]> = { working: ["queued", "running", "waiting"], finished: ["succeeded"], trouble: ["failed", "limit", "interrupted"], stopped: ["stopped"] };
  app.get("/api/runs", (c) => {
    const { routine, kind, provider, from, to, offset } = c.req.query();
    const number = (name: string, text: string | undefined) => {
      if (text === undefined) return undefined;
      const n = Number(text);
      if (!Number.isSafeInteger(n) || n < 0) throw new ValidationError([`"${name}" has to be a whole number.`]);
      return n;
    };
    if (kind && !Object.hasOwn(RUN_KINDS, kind)) throw new ValidationError(["That isn't one of the results to filter by."]);
    const found = d.db.findRuns({ routineId: routine, statuses: kind ? RUN_KINDS[kind] : undefined, provider, from: number("from", from), to: number("to", to) }, 50, number("offset", offset) ?? 0);
    return c.json({ total: found.total, runs: found.runs.map(({ summary: _, ...run }) => run) });
  });
  app.get("/api/runs/:id", (c) => {
    const run = d.db.run(c.req.param("id"));
    if (!run) throw missing("run");
    const next = d.db.continuationOf(run.id);
    return c.json({ ...run, wait: d.runner.waitOf(run), added: JSON.parse(run.added ?? "[]"), pictures: shown(d.runner.pictures.ofRun(run.id)), events: d.db.events(run.id), routineExists: d.routines.load(run.routineId) !== null, continuedBy: next && { id: next.id, headline: next.headline } });
  });
  app.post("/api/runs/:id/reply", async (c) => {
    const { text, pictures, again } = await body(c);
    if (d.runner.paused) throw new ValidationError(["Everything is paused. Resume first."]);
    // "again" is the run that got this before, so the pictures go along once more.
    const copies = typeof again === "string" ? d.runner.pictures.again(again) : undefined;
    try {
      const said = message(text, copies ?? pictures);
      return c.json({ id: d.runner.reply(c.req.param("id"), said.text, said.pictures).id });
    } finally {
      for (const id of copies ?? []) d.runner.pictures.drop(id); // does nothing once they're sent
    }
  });

  // Pictures in conversations. The body is the file itself, so nothing about it has to be believed.
  app.post("/api/pictures", async (c) => {
    const tooBig = () => new ValidationError([`That picture is too big. The limit is ${(MOST_BYTES / 1_000_000).toFixed(1)} MB.`]);
    if (Number(c.req.header("content-length") ?? 0) > MOST_BYTES) throw tooBig();
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of c.req.raw.body ?? []) {
      if ((size += part.length) > MOST_BYTES) throw tooBig();
      parts.push(part);
    }
    return c.json(shown([d.runner.pictures.add(Buffer.concat(parts), c.req.query("name") ?? "")])[0]);
  });
  app.get("/api/pictures/:id", (c) => {
    const picture = d.runner.pictures.serve(c.req.param("id"));
    if (!picture) return c.json({ problems: ["That picture isn't there any more."] }, 404);
    c.header("Content-Type", picture.type);
    c.header("Cache-Control", "private, max-age=86400, immutable");
    c.header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    return c.body(new Uint8Array(picture.data));
  });
  app.delete("/api/pictures/:id", (c) => {
    d.runner.pictures.drop(c.req.param("id"));
    return c.json({ ok: true });
  });
  app.post("/api/runs/:id/stop", async (c) => {
    await d.runner.stop(c.req.param("id"));
    return ok(c);
  });

  app.get("/api/runs/:id/changes", (c) => c.json(d.runner.changesOf(c.req.param("id"))));
  app.post("/api/runs/:id/changes", async (c) => {
    const { apply, overwrite } = await body(c);
    if (typeof apply !== "boolean") throw new ValidationError(["Apply them or not?"]);
    await d.runner.decideChanges(c.req.param("id"), apply, overwrite === true);
    return ok(c);
  });
  app.get("/api/runs/:id/edits", (c) => c.json({ files: d.runner.editsOf(c.req.param("id")) }));
  app.post("/api/runs/:id/undo", async (c) => {
    const { file, overwrite } = await body(c);
    if (file !== null && typeof file !== "string") throw new ValidationError(["Undo which file? Send null for all of them."]);
    return c.json({ files: d.runner.undoEdits(c.req.param("id"), file, overwrite === true) });
  });

  // Chat
  app.get("/api/chats", (c) => c.json({ chats: listChats(d.db) }));
  app.post("/api/chats", async (c) => {
    const { id, text, pictures } = await body(c);
    if (typeof text !== "string" || (id !== null && typeof id !== "string")) throw new ValidationError(["Send a text, and the id of a chat or null."]);
    return c.json({ id: sayInChat(d, id, text, d.runner.pictures.chosen(pictures)) });
  });
  app.get("/api/chats/:id", (c) => {
    const found = readChat(d.db, c.req.param("id"));
    if (!found) throw missing("chat");
    return c.json(found);
  });
  app.post("/api/chats/:id/read", (c) => {
    markChatRead(d.db, c.req.param("id"));
    return ok(c);
  });
  app.post("/api/chats/:id/stop", async (c) => {
    await stopChat(d, c.req.param("id"));
    return ok(c);
  });

  // Ideas
  app.get("/api/ideas", (c) => c.json({ ideas: d.db.ideas().map((i) => ({ ...i, work: i.status === "open" || i.status === "taken" ? d.runner.ideaWork(i) : null })), others: friendsWork(d.db, (...pull) => d.updater.handles(...pull)) }));
  app.post("/api/ideas/:id/start", async (c) => {
    const id = Number(c.req.param("id"));
    const run = d.runner.startIdea(id, (await body(c)).queue !== true);
    d.runner.emit("change");
    return c.json(run ? { run: run.id, wait: d.runner.waitOf(run), why: null } : { run: null, wait: null, why: d.runner.ideaWork(d.db.idea(id)!).why });
  });
  app.delete("/api/ideas/:id/queue", (c) => c.json({ out: d.runner.unqueueIdea(Number(c.req.param("id"))) }));
  app.post("/api/ideas/:id/move", async (c) => {
    rankIdea(d.db, Number(c.req.param("id")), (await body(c)).where);
    return ok(c);
  });
  app.post("/api/ideas", async (c) => {
    const id = saveIdea(d.db, d.routines, null, await body(c));
    d.runner.emit("change");
    return c.json({ id });
  });
  app.put("/api/ideas/:id", async (c) => {
    saveIdea(d.db, d.routines, Number(c.req.param("id")), await body(c));
    return ok(c);
  });
  app.post("/api/ideas/:id/status", async (c) => {
    setIdea(d.db, Number(c.req.param("id")), (await body(c)).status);
    return ok(c);
  });
  app.delete("/api/ideas/:id", (c) => {
    deleteIdea(d.db, Number(c.req.param("id")));
    return ok(c);
  });

  // Inbox
  app.post("/api/inbox/read-all", (c) => {
    d.db.markRead("all");
    return ok(c);
  });
  app.post("/api/inbox/:id/read", (c) => {
    d.db.markRead(Number(c.req.param("id")));
    return ok(c);
  });
  app.post("/api/inbox/:id/answer", async (c) => {
    const { allow, always } = await body(c);
    if (typeof allow !== "boolean") throw new ValidationError(["Answer yes or no."]);
    if (!(await d.runner.answer(Number(c.req.param("id")), allow, always === true))) throw new ValidationError(["That request has already been answered or has timed out."]);
    d.scheduler.tick(); // it may have been a new routine
    return ok(c);
  });

  app.post("/api/inbox/:id/respond", async (c) => {
    const went = d.runner.respond(Number(c.req.param("id")), (await body(c)).answers);
    if (!went) throw new ValidationError(["That question has already been answered."]);
    d.runner.emit("change");
    return c.json({ went });
  });

  // New versions of Nightshift
  app.get("/api/update", (c) => c.json(d.updater.look()));
  app.get("/api/update/:id", (c) => c.json({ files: d.updater.changes(c.req.param("id")) }));
  app.post("/api/update", (c) => {
    if (d.updater.busy) throw new ValidationError(["An update is being installed already."]);
    d.updater.start(d.updater.prepare(c.req.query("older") === "yes").id, null);
    return ok(c);
  });
  app.post("/api/update/releases/replace", async (c) => {
    d.updater.replaceOwn((await body(c)).version);
    return ok(c);
  });
  app.post("/api/update/pulls/take-out", async (c) => {
    const { number, sha } = await body(c);
    d.updater.pulls.takeOut(number, sha);
    return ok(c);
  });
  app.put("/api/update/fixes", async (c) => {
    d.updater.fixes = (await body(c)).on === true;
    return ok(c);
  });
  app.put("/api/update/releases", async (c) => {
    const { on, repo } = await body(c);
    d.updater.setReleases(on === true, String(repo ?? "").trim());
    return ok(c);
  });
  app.post("/api/update/releases/retry", (c) => {
    d.updater.retryRelease();
    return ok(c);
  });
  app.post("/api/update/releases/check", async (c) => {
    const { install } = await body(c);
    if (install !== undefined && typeof install !== "string") throw new ValidationError(["Say which version to install."]);
    await d.updater.lookNow(install);
    return ok(c);
  });
  app.put("/api/update/development-handoff", async (c) => {
    const { on } = await body(c);
    if (typeof on !== "boolean") throw new ValidationError(["Choose whether to remove the handoff limit."]);
    d.db.setSetting(DEVELOPMENT_HANDOFF_SETTING, on ? "yes" : "no");
    return ok(c);
  });
  app.put("/api/update/role", async (c) => {
    const { role, repo, fork } = await body(c);
    d.updater.setStanding(role, repo, fork);
    return ok(c);
  });
  app.put("/api/update/source", async (c) => {
    d.updater.setSource(String((await body(c)).folder ?? "").trim());
    return ok(c);
  });

  // Claude
  app.put("/api/claude",async (c) => {
    d.db.setSetting("claude", JSON.stringify(parseClaudeSettings(new Reader(await body(c)))));
    return ok(c);
  });
  app.put("/api/claude-link", async (c) => {
    d.link.set((await body(c)).on === true);
    return ok(c);
  });
  app.post("/api/claude/look", async (c) => c.json(await d.account.look()));
  app.post("/api/claude/sign-in", (c) => {
    d.account.signIn();
    return ok(c);
  });

  // Codex, and which of the two does the work
  app.put("/api/providers", async (c) => {
    d.db.setSetting("providers", JSON.stringify(parseProviderSettings(new Reader(await body(c)))));
    return ok(c);
  });
  app.post("/api/codex/look", async (c) => c.json(await d.codex.look()));
  app.post("/api/codex/sign-in", (c) => {
    d.codex.signIn();
    return ok(c);
  });
  app.post("/api/antigravity/look", async (c) => c.json(await d.antigravity.look()));
  app.post("/api/antigravity/sign-in", (c) => {
    d.antigravity.signIn();
    return ok(c);
  });
  app.put("/api/antigravity", async (c) => {
    const { model } = await body(c);
    if (model !== null && (typeof model !== "string" || !validAgyModel(model))) throw new ValidationError(["That doesn't look like the ID of a model. Leave it empty for Antigravity's own default."]);
    d.db.setSetting("antigravityModel", model ?? "");
    return ok(c);
  });

  // Discord, GitHub and other devices
  const saveToken = async (c: Context, name: SecretName, check?: (token: string) => Promise<void>) => {
    const { token } = await body(c);
    const text = typeof token === "string" ? token.trim().replace(/^Bot /, "") : "";
    if (text && !/^[\w.-]{20,300}$/.test(text)) throw new ValidationError(["That doesn't look like a token."]);
    try {
      if (text) await check?.(text);
      await d.secrets.set(name, text || null);
    } catch (e) {
      throw new ValidationError([(e as Error).message]);
    }
  };
  const rememberModels = (models: string[]) => {
    d.db.setSetting("geminiModels", JSON.stringify(models));
    if (!d.db.setting("geminiModel") && models.length)
      d.db.setSetting("geminiModel", models.find(m => /-flash$/.test(m)) ?? models[0]);
  };
  app.put("/api/gemini/token", async (c) => {
    let models: string[] = [];
    await saveToken(c, "gemini", async key => { models = await googleModels(key); });
    rememberModels(models);
    d.db.setSetting("geminiAuto", "no");
    return ok(c);
  });
  app.post("/api/gemini/look", async (c) => {
    const key = d.secrets.get("gemini");
    if (!key) throw new ValidationError(["Save a Gemini key first."]);
    try { rememberModels(await googleModels(key)); }
    catch { throw new ValidationError(["Could not list models. Check your Google API key and network."]); }
    return ok(c);
  });
  app.put("/api/gemini", async (c) => {
    const { model, auto } = await body(c);
    if (typeof model !== "string" || !validModel(model) || !d.secrets.get("gemini"))
      throw new ValidationError(["Save a key and choose a gemini- model first."]);
    d.db.setSetting("geminiModel", model);
    d.db.setSetting("geminiAuto", auto === true ? "yes" : "no");
    return ok(c);
  });
  app.put("/api/discord/token", async (c) => {
    await saveToken(c, "discord");
    if (d.db.setting("discordSeen") === null) d.db.setSetting("discordSeen", String(d.db.newestInbox()));
    d.discord.start();
    if (!d.secrets.get("discord")) d.discord.close();
    return changed(c);
  });
  app.put("/api/discord", async (c) => {
    const r = new Reader(await body(c)).known("when", "control", "onlyAway", "awayMinutes");
    const now = discordSettings(d.db);
    const settings = {
      when: r.oneOf("when", ["needed", "all"] as const, "needed"), control: r.bool("control", true),
      // A page that was open since before these existed doesn't send them, and that must not change them.
      onlyAway: r.bool("onlyAway", now.onlyAway), awayMinutes: r.number("awayMinutes", now.awayMinutes, 1, 240),
    };
    r.done();
    d.db.setSetting("discord", JSON.stringify(settings));
    return changed(c); // it may have to start or stop watching this PC
  });
  // On its own, so that saving another setting can't change whom it listens to.
  app.put("/api/discord/user", async (c) => {
    d.db.setSetting("discordUser", parseUser((await body(c)).id));
    d.discord.start();
    return ok(c);
  });
  app.get("/api/discord/servers", async (c) => c.json({ servers: await d.discord.servers() }));
  app.put("/api/discord/server", async (c) => c.json({ server: await d.discord.useServer(String((await body(c)).id ?? "")) }));
  app.put("/api/discord/board", async (c) => {
    await d.discord.useBoard((await body(c)).on === true);
    return ok(c);
  });
  app.get("/api/discord/channels",async (c) => c.json({ channels: await d.discord.channels() }));
  app.put("/api/discord/chat", async (c) => c.json({ channel: await d.discord.useChat(String((await body(c)).id ?? "")) }));
  app.post("/api/discord/chat/reading", async (c) => {
    await d.discord.allowReading();
    return ok(c);
  });
  app.post("/api/discord/test", async (c) => {
    await d.discord.test();
    return ok(c);
  });
  app.put("/api/github/management", async (c) => {
    d.db.setSetting("githubManagement", (await body(c)).on === true ? "yes" : "no");
    return ok(c);
  });
  // Whose words an AI may read. Only this page changes it, and no agent has a tool for that.
  app.get("/api/github/people", (c) => {
    const routines = d.routines.all().flatMap((r) => (r.ok ? [r.routine] : []));
    const { role, repo: main } = d.updater.standing;
    const repos = new Map<string, string>();
    const add = (repo: string | null | undefined) => void (repo && !repos.has(repo.toLowerCase()) && repos.set(repo.toLowerCase(), repo));
    add(role === "main" || role === "contributor" ? main : null);
    for (const r of routines) add(r.github?.repo), add(r.connections.includes("github-manage") ? r.githubManageRepo : null);
    trustedRepos(d.db).forEach(add);
    const others = friendsWork(d.db, (...pull) => d.updater.handles(...pull));
    return c.json({
      on: trustSetting(d.db),
      repos: [...repos.values()].map((repo) => peopleOf(d.db, repo, [
        ...routines.flatMap((r) => (sameRepo(r.github?.repo, repo) ? (r.github!.people ?? []).map((login) => ({ login, did: `named in ${r.name}` })) : [])),
        ...(sameRepo(others?.repo, repo) ? others!.items.map((i) => ({ login: i.who, did: `opened ${i.kind === "pull" ? "pull request" : "issue"} #${i.number}` })) : []),
        ...(role === "contributor" && sameRepo(main, repo) ? [{ login: repo.split("/")[0], did: "owns the main repository" }] : []),
      ])),
    });
  });
  app.get("/api/github/account/:login", async (c) => c.json(await d.github.account(checkLogin(c.req.param("login")))));
  app.put("/api/github/trust", async (c) => {
    setTrust(d.db, (await body(c)).on === true);
    d.runner.emit("change");
    return ok(c);
  });
  app.put("/api/github/people", async (c) => {
    const { repo: given, login, id, to } = await body(c);
    const repo = parseGitHubRepo(given);
    if (!repo) throw new ValidationError(["Enter the repository as owner/repository."]);
    if (to === "remove" && typeof id === "number") distrust(d.db, repo, id);
    else if (to === "ignore") ignorePerson(d.db, repo, checkLogin(login));
    else if (to === "trust") {
      const found = await d.github.account(checkLogin(login));
      if (found.id !== id) throw new ValidationError([`The name ${found.login} belongs to another account now, so nobody was added. Look at it again.`]);
      trustPerson(d.db, repo, found);
    } else throw new ValidationError(["Choose what to do with this person."]);
    d.runner.emit("change");
    return ok(c);
  });
  app.put("/api/github/token", async (c) => {
    let login = "";
    await saveToken(c, "github", async (token) => void (login = await d.github.whoIs(token)));
    d.db.setSetting("githubLogin", login);
    return ok(c);
  });
  app.put("/api/network", async (c) => {
    d.db.setSetting("lan", (await body(c)).on === true ? "yes" : "no");
    await d.outside.sync();
    return ok(c);
  });
  app.delete("/api/servers/:name", (c) => {
    d.remotes.forget(c.req.param("name"));
    d.servers.forget(c.req.param("name"));
    return ok(c);
  });
  app.post("/api/remotes/key", async (c) => {
    await d.remotes.makeKey();
    d.runner.emit("change");
    return ok(c);
  });
  app.post("/api/remotes", async (c) => {
    const r = new Reader(await body(c)).known("address", "port");
    const [address, port] = [r.text("address"), r.number("port", 22, 1, 65535)];
    r.done();
    await d.remotes.add(address, port);
    return ok(c);
  });

  app.get("/api/usage", (c) => {
    const period = PERIODS.find((p) => p === c.req.query("period")) ?? "week";
    return c.json(usage(period));
  });

  app.put("/api/brief", async (c) => {
    const r = new Reader(await body(c)).known("enabled", "time", "days");
    const brief: BriefSettings = { enabled: r.bool("enabled", true), time: r.text("time"), days: r.oneOf("days", ["weekdays", "daily"] as const, "weekdays") };
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(brief.time)) r.fail("time", "must be a time, like 08:00");
    r.done();
    d.db.setSetting("brief", JSON.stringify(brief));
    return ok(c);
  });

  /** Ready to fill in the form with. The folder is left for you to choose, and so are a repository and people on GitHub. */
  const unfilled = ({ github, githubManageRepo }: Routine) => ({ github: github && { ...github, repo: "", ...(github.people && { people: [] }) }, githubManageRepo: githubManageRepo && "" });
  app.get("/api/templates", (c) => {
    const { standing, source } = d.updater;
    const [origin, upstream] = [source && originOf(source), source && originOf(source, "upstream")];
    const contributor = standing.role === "contributor";
    const github = d.db.setting("githubManagement") === "yes" && !!d.secrets.get("github");
    /** What a contributor has chosen already. The source folder only if it's a clone of their fork. */
    const known = () => ({ githubManageRepo: (contributor && standing.repo) || "", folder: contributor && sameRepo(origin, standing.fork) ? source! : "" });
    const shown = templates().filter((t) => !t.for || standing.role !== "main");
    // What's made for this role comes first, and what's made for another one last.
    const place = (t: Template) => (!t.for ? 1 : contributor ? 0 : 2);
    return c.json(
      shown.sort((a, b) => place(a) - place(b)).flatMap(({ id, title, about, for: role, settings, instructions }) => {
        try {
          const routine = d.routines.check({ name: title, ...settings }, instructions);
          return [{
            id, title, about, recommended: !!role && contributor, before: role ? beforeContributing(standing, { origin, upstream, github }) : [],
            routine: { ...routine, ...unfilled(routine), folder: settings.folder === "sandbox" ? "sandbox" : "", ...(role && known()) },
          }];
        } catch (e) {
          console.error(`Skipped the template ${id}: ${(e as Error).message}`);
          return [];
        }
      }),
    );
  });

  app.get("/api/about-me", (c) => c.json({ text: readFile(d.paths.aboutMe) }));
  app.put("/api/about-me", async (c) => {
    writeFile(d.paths.aboutMe, String((await body(c)).text ?? "").slice(0, 10_000));
    return ok(c);
  });

  // Tells open pages to refresh. Bursts are merged so a busy run doesn't flood them.
  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      let wake = () => {};
      let changed = true;
      const onChange = () => ((changed = true), wake());
      d.runner.on("change", onChange);
      stream.onAbort(() => (d.runner.off("change", onChange), wake()));
      while (!stream.aborted) {
        if (changed) {
          changed = false;
          await stream.writeSSE({ event: "change", data: "" });
          await stream.sleep(400);
        } else {
          const timer = setTimeout(() => wake(), 25_000);
          await new Promise<void>((r) => (wake = r));
          clearTimeout(timer);
          if (!changed && !stream.aborted) await stream.writeSSE({ event: "ping", data: "" });
        }
      }
    }),
  );
  app.all("/api/*", (c) => c.json({ problems: ["Not found"] }, 404));

  // The UI is a handful of files, listed so nothing else can be served.
  const files: Record<string, string> = {
    "/": "ui/index.html",
    "/app.js": "ui/app.js",
    "/markdown.js": "ui/markdown.js",
    "/paths.js": "ui/paths.js",
    "/pictures.js": "ui/pictures.js",
    "/schedule.js": "ui/schedule.js",
    "/chart.js": "ui/chart.js",
    "/providers.js": "ui/providers.js",
    "/kit.js": "ui/kit.js",
    "/style.css": "ui/style.css",
    "/icon.svg": "ui/icon.svg",
    "/preact.js": "node_modules/htm/preact/standalone.module.js",
  };
  app.get("*", (c) => {
    const file = files[c.req.path];
    if (!file) return c.text("Not found", 404);
    c.header("Content-Type", `${MIME[path.extname(file)]}; charset=utf-8`);
    c.header("Cache-Control", "no-cache");
    return c.body(fs.readFileSync(path.join(APP_ROOT, file), "utf8"));
  });
  return app;
}
