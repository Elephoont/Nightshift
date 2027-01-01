#!/usr/bin/env node
// Tells Nightshift how the bots that pm2 runs on this Linux server are doing. It only looks: it never
// restarts or changes a bot, and what it prints has nothing from logs or settings in it.
//   node linux.mjs --allow "<key from Nightshift>" [bot ...]   lets Nightshift run this script, and nothing else
//   node linux.mjs --remove                                    takes that away again
//   node linux.mjs                                             prints the report
// Run it as the user that pm2 runs under. Without names, it watches everything pm2 has at that moment.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const CONFIG = path.join(path.dirname(SELF), "linux-watch.json");
const MARK = "nightshift-server-watch";
const KEY = /^ssh-ed25519 [A-Za-z0-9+/]+={0,2}$/;
const MINUTE = 60_000;
const LEAST_FREE_GB = 2;

const proc = { list: (p) => fs.readdirSync(p), read: (p) => fs.readFileSync(p, "utf8"), link: (p) => fs.readlinkSync(p) };
const attempt = (what, otherwise) => {
  try {
    return what();
  } catch {
    return otherwise; // processes come and go while we look
  }
};

/** Whether this process or one it started has an open connection to a web address, such as Discord's. */
export function online(pid, { list, read, link } = proc) {
  const parents = new Map();
  for (const p of list("/proc")) {
    if (!/^\d+$/.test(p)) continue;
    // The name comes in brackets and can hold anything, so read from the last one.
    const stat = attempt(() => read(`/proc/${p}/stat`), "");
    parents.set(Number(p), Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]));
  }
  const tree = new Set([pid]);
  for (let size = 0; size !== tree.size; ) {
    size = tree.size;
    for (const [p, parent] of parents) if (tree.has(parent)) tree.add(p);
  }
  const open = new Set();
  for (const file of ["tcp", "tcp6"]) {
    for (const line of attempt(() => read(`/proc/${pid}/net/${file}`), "").split("\n").slice(1)) {
      const [, , remote, state, , , , , , inode] = line.trim().split(/\s+/);
      if (state === "01" && remote?.endsWith(":01BB")) open.add(`socket:[${inode}]`);
    }
  }
  return [...tree].some((p) => attempt(() => list(`/proc/${p}/fd`), []).some((fd) => open.has(attempt(() => link(`/proc/${p}/fd/${fd}`), ""))));
}

/** What's wrong with a bot, or null. "seen" is what the earlier looks remembered about it. */
export function judge(app, seen, now, isOnline = online) {
  if (!app) return "pm2 doesn't have it any more.";
  const restarts = app.pm2_env.restart_time ?? 0;
  seen.restarts = [...(seen.restarts ?? []).filter((r) => now - r.at < 60 * MINUTE && r.count <= restarts), { at: now, count: restarts }];
  if (app.pm2_env.status !== "online") return `It isn't running. pm2 says: ${app.pm2_env.status}.`;
  const lately = restarts - seen.restarts[0].count;
  if (lately >= 5) return `It keeps restarting: ${lately} times in the last hour.`;
  if (now - app.pm2_env.pm_uptime < 3 * MINUTE) return null; // it's still starting
  return isOnline(app.pid) ? null : "It's running, but it has no connection to Discord.";
}

/** pm2 may print notes before its list. The list also holds the bots' settings, so it never leaves this script. */
export function parseList(output) {
  const start = output.search(/\[(\{"|\]\s*$)/);
  if (start < 0) throw new Error("pm2 gave no list.");
  return JSON.parse(output.slice(start));
}

function apps(config) {
  // Asking pm2 for its list would start it if it isn't running, and this script only looks.
  const daemon = Number(attempt(() => proc.read(path.join(config.pm2Home, "pm2.pid")), "0"));
  if (!daemon || !fs.existsSync(`/proc/${daemon}`)) return null;
  return parseList(execFileSync(process.execPath, [config.pm2, "jlist"], { encoding: "utf8", timeout: 15_000, maxBuffer: 64 << 20, env: { ...process.env, PM2_HOME: config.pm2Home }, stdio: ["ignore", "pipe", "ignore"] }));
}

function report() {
  const config = JSON.parse(proc.read(CONFIG));
  const now = Date.now();
  const memoryFile = path.join(path.dirname(SELF), "linux-memory.json");
  const memory = attempt(() => JSON.parse(proc.read(memoryFile)), {});
  let list = null;
  let trouble = "pm2 isn't running.";
  try {
    list = apps(config);
  } catch {
    trouble = "pm2 didn't answer.";
  }
  const checks = config.programs.map((name) => {
    const problem = list ? judge(list.find((a) => a.name === name), (memory[name] ??= {}), now) : trouble;
    return { name, ok: !problem, text: problem ?? "It runs and is online." };
  });
  const disk = fs.statfsSync("/");
  const free = Math.floor((disk.bavail * disk.bsize) / 2 ** 30);
  checks.push({ name: `Disk of ${os.hostname()}`, ok: free >= LEAST_FREE_GB, text: `${free} GB free` });
  fs.writeFileSync(memoryFile, JSON.stringify(memory));
  console.log(JSON.stringify({ name: os.hostname(), at: now, everyMinutes: 5, checks }));
}

/** The file with who may sign in, with our line replaced or left out. */
export function withKey(file, line) {
  const others = file.split("\n").filter((l) => l.trim() && !l.trimEnd().endsWith(` ${MARK}`));
  return [...others, ...(line ? [line] : [])].map((l) => `${l}\n`).join("");
}

function setKey(line) {
  const folder = path.join(os.homedir(), ".ssh");
  const file = path.join(folder, "authorized_keys");
  if (!line && !fs.existsSync(file)) return;
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const temp = `${file}.nightshift`;
  fs.writeFileSync(temp, withKey(attempt(() => proc.read(file), ""), line), { mode: 0o600 });
  fs.renameSync(temp, file);
}

function allow(key, names) {
  if (!KEY.test(key ?? "")) throw new Error("That isn't Nightshift's key. Copy the whole command from Nightshift, under Settings, Other devices.");
  if (/["\\\n]/.test(process.execPath + SELF)) throw new Error("Put this script in a folder without quotes or backslashes in its name.");
  const found = (process.env.PATH ?? "").split(":").map((d) => path.join(d, "pm2")).find((f) => fs.existsSync(f));
  if (!found) throw new Error("pm2 isn't on this user's PATH. Run this as the user that runs the bots.");
  const config = { pm2: fs.realpathSync(found), pm2Home: process.env.PM2_HOME ?? path.join(os.homedir(), ".pm2"), programs: [] };
  const list = apps(config);
  if (!list?.length) throw new Error("pm2 runs nothing for this user. Run this as the user that runs the bots.");
  const running = [...new Set(list.map((a) => a.name))];
  config.programs = names.length ? names.map((n) => running.find((r) => r.toLowerCase() === n.toLowerCase()) ?? n) : running;
  const unknown = config.programs.filter((n) => !running.includes(n));
  if (unknown.length) throw new Error(`pm2 doesn't know ${unknown.join(", ")}. It has: ${running.join(", ")}`);
  fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2));
  // "restrict" and "command" mean this key can run this script and do nothing else here.
  setKey(`restrict,command="'${process.execPath}' '${SELF}'" ${key} ${MARK}`);
  console.log(`Nightshift can now ask how these are doing: ${config.programs.join(", ")}. Leave this script where it is.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const [what, ...rest] = process.argv.slice(2);
  try {
    if (what === "--allow") allow(rest[0]?.trim(), rest.slice(1));
    else if (what === "--remove") setKey(null), console.log("Nightshift can't ask any more.");
    else report();
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
