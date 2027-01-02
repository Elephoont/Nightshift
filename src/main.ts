import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { serve } from "@hono/node-server";
import { Account } from "./account.ts";
import { AgyAccount } from "./agy.ts";
import { boardOn } from "./board.ts";
import { briefSettings } from "./brief.ts";
import { chatChannel } from "./chat.ts";
import { CodexAccount } from "./codex.ts";
import { makePaths, readFile, writeFile } from "./config.ts";
import { Controls } from "./control.ts";
import { Discord, discordServer, discordSettings, discordUser } from "./discord.ts";
import { Friends } from "./friends.ts";
import { GitHub } from "./github.ts";
import { GITHUB_MANAGE } from "./github-management.ts";
import { settleTrust } from "./github-trust.ts";
import { Link } from "./link.ts";
import { Outside } from "./network.ts";
import { Remotes } from "./remotes.ts";
import { standingSettings } from "./role.ts";
import { Runner } from "./runner.ts";
import { Scheduler } from "./scheduler.ts";
import { Secrets } from "./secrets.ts";
import { createServer } from "./server.ts";
import { Servers } from "./servers.ts";
import { providerSettings } from "./providers.ts";
import { claudeSettings, currentPlan, savePlan } from "./settings.ts";
import { developmentHandoff } from "./start.ts";
import { Db } from "./store/db.ts";
import { Routines } from "./store/routines.ts";
import { notifyMe, Tray } from "./tray.ts";
import { Updater } from "./updates.ts";

const PORT = Number(process.env.NIGHTSHIFT_PORT ?? 4848);
const OPEN = process.argv.includes("--open");
/** Started without a window, so there's an icon next to the clock instead. NIGHTSHIFT_TRAY=off leaves it out. */
const TRAY = process.argv.includes("--tray");
const paths = makePaths();
if (!readFile(paths.uiToken)) writeFile(paths.uiToken, randomBytes(24).toString("hex"));
const uiToken = readFile(paths.uiToken).trim();

let port = PORT;
const db = new Db(paths.db);
const routines = new Routines(paths);
const account = new Account(() => runner.emit("change"));
const codex = new CodexAccount(paths.codex, () => runner.emit("change"), (plan) => savePlan(db, plan, "codex"));
const antigravity = new AgyAccount(paths.antigravity, () => runner.emit("change"));
const runner: Runner = new Runner({
  paths, db, routines, account, codex, antigravity, geminiKey: () => secrets.get("gemini"), githubToken: () => secrets.get("github"),
  url: () => `http://127.0.0.1:${port}`, outsidePort: () => outside.port,
});
const updater = (runner.updater = new Updater({ paths, db, runner, routines, githubToken: () => secrets.get("github") }));
const secrets = new Secrets(paths);
const servers = new Servers(db, uiToken, () => runner.emit("change"));
const remotes = new Remotes(paths, db, servers);
const github = new GitHub(db, secrets);
const friends = new Friends({ db, github, handled: (...pull) => updater.handles(...pull), changed: () => runner.emit("change") });
const outside = new Outside({ db, routines, runner, servers, uiToken });
const scheduler = new Scheduler(db, routines, runner, { github, friends, servers, remotes, presence: () => discordSettings(db).onlyAway && !!secrets.get("discord") });
const discord = (runner.discord = new Discord({ db, routines, runner, secrets, tick: () => scheduler.tick(), seen: () => scheduler.pc.seen }));
scheduler.pc.onLook = () => discord.look();
const controls = (runner.controls = new Controls({
  paths, db, routines, runner,
  settings: () => ({
    paused: runner.paused, claude: claudeSettings(db), plan: currentPlan(db), account: { signedIn: account.state.signedIn }, codex: { ...providerSettings(db), plan: currentPlan(db, Date.now(), "codex"), signedIn: codex.state.signedIn, models: codex.state.models },
    antigravity: { installed: !antigravity.state.missing, version: antigravity.state.version, signedIn: antigravity.state.signedIn, problem: antigravity.state.problem, model: db.setting("antigravityModel") || null, models: antigravity.state.models, limits: runner.agyLimits() }, notifications: notifyMe(db), brief: briefSettings(db),
    discord: { ...discordSettings(db), ...discord.state, user: discordUser(db), server: discordServer(db), chatChannel: chatChannel(db), board: boardOn(db) },
    developmentHandoff: developmentHandoff(db),
    reachableFromTheNetwork: outside.enabled, updates: { ...standingSettings(updater.standing), source: updater.source, failedOnesStartAFix: updater.fixes, fromGitHubReleases: updater.releases, installing: updater.busy, pullRequestsInLine: updater.pulls.list().map(({ title: _, ...pull }) => pull) }, aboutTheUser: readFile(paths.aboutMe),
  }),
}));
const link = new Link({ paths, db, routines, runner, controls, uiToken, patience: Number(process.env.NIGHTSHIFT_TEST_PATIENCE) || undefined });
/** Signs in to what you've given it a token for. Windows takes a moment to decrypt them. */
const signIn = async () => {
  for (const name of await secrets.load()) db.addInbox(null, "problem", `The ${name === "discord" ? "Discord" : name === "gemini" ? "Gemini" : "GitHub"} token can't be read any more`, "Windows only decrypts it for the account and PC it was saved on. Enter it again under Settings.");
  discord.start();
};
const tray = TRAY && process.env.NIGHTSHIFT_TRAY !== "off" ? new Tray({ db, runner, open: (page) => openBrowser(page), quit: () => void shutdown() }) : null;
const app = createServer({
  paths, db, routines, account, codex, antigravity, runner, scheduler, uiToken, secrets, servers, remotes, github, outside, discord, updater, controls, link,
  port: () => port,
  hasTray: () => !!tray?.running,
  quit: () => void setTimeout(shutdown, 200), // so the page gets its answer first
});

const address = (page = "/") => `http://127.0.0.1:${port}/?token=${uiToken}${page === "/" ? "" : `&page=${encodeURIComponent(page)}`}`;
// Started from your home folder, because a browser left open would otherwise lock this one.
const openBrowser = (page = "/") => spawn("rundll32.exe", ["url.dll,FileProtocolHandler", address(page)], { detached: true, stdio: "ignore", cwd: homedir() }).unref();

/** Is the program holding our port another copy of Nightshift? */
async function alreadyRunning(): Promise<boolean> {
  const response = await fetch(`http://127.0.0.1:${PORT}/`, { signal: AbortSignal.timeout(3_000) }).catch(() => null);
  return response?.status === 401 && (await response.text()).includes("Open Nightshift with");
}

const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: PORT }, (info) => {
  // Nothing starts until we hold the port, so two copies can't both run your routines.
  port = info.port;
  void account.look();
  void codex.start().catch((e) => console.error("Couldn't look for Codex:", e));
  void antigravity.start().catch((e) => console.error("Couldn't look for Antigravity:", e));
  settleTrust(db, routines.all().some((r) => !r.ok || !!r.routine.github || r.routine.connections.includes(GITHUB_MANAGE)));
  runner.start();
  updater.started(); // after that, because it may start a run, which would look like one that was cut off
  void signIn().catch((e) => console.error("Couldn't read the saved tokens:", e)).then(() => {
    if (closing) return;
    scheduler.start();
    updater.pulls.open(); // it needs the tokens
  });
  void outside.sync();
  tray?.start();
  try {
    if (link.on) link.save(); // an update may have changed them
  } catch (e) {
    console.error("Couldn't write the files for the Claude apps:", e);
  }
  // With --tray this goes to the log, which has no business holding the address you sign in with.
  console.log(`${new Date().toLocaleString("sv")} Nightshift is running at ${TRAY ? `port ${port}` : address()}`);
  if (OPEN) openBrowser();
});
// An idle connection stays open for a minute longer than it's promised. While this program is busy for a moment, such as
// while it ends another one, it would otherwise close connections that a request has just arrived on.
if ("keepAliveTimeoutBuffer" in server) server.keepAliveTimeoutBuffer = 60_000;
server.on("error", async (e: NodeJS.ErrnoException) => {
  if (e.code === "EADDRINUSE" && (await alreadyRunning())) {
    console.log("Nightshift is already running.");
    if (OPEN) openBrowser();
    process.exit(0);
  }
  console.error(e.code === "EADDRINUSE" ? `Another program is using port ${PORT}. Set NIGHTSHIFT_PORT to a free one.` : e.message);
  process.exit(1);
});

let closing = false;
async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  console.log("Stopping...");
  tray?.close();
  updater.close();
  discord.close();
  await outside.close();
  scheduler.stop();
  await runner.shutdown();
  account.close();
  codex.close();
  antigravity.close();
  db.close();
  process.exit(0);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"] as const) process.on(signal, () => void shutdown());
