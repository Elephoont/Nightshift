// Each routine is a folder of plain files you can read, edit and keep in git:
//   routine.yaml, instructions.md, memory.md, runs/<time>/summary.md
import fs from "node:fs";
import path from "node:path";
import { Cron } from "croner";
import { parse, stringify } from "yaml";
import { CONNECTIONS } from "../connections.ts";
import { type Paths, readFile, writeFile } from "../config.ts";
import { GITHUB_MANAGE, parseGitHubRepo } from "../github-management.ts";
import { isInside, isName, isOddPath } from "../policy.ts";
import { AFTER_WHEN, type Answer, CHANGES, type FileAnswers, GITHUB_EVENTS, GITHUB_FROM, type GitHubTrigger, type MatchRule, PC_EVENTS, type PcTrigger, type Permissions, PROVIDER_CHOICES, type Routine, type Watch } from "../types.ts";
import { Reader, ValidationError } from "./validate.ts";

export const MEMORY_LIMIT = 8_000;
const HISTORY_KEPT = 30;

export type LoadedRoutine = { ok: true; routine: Routine } | { ok: false; id: string; problems: string[] };

const ANSWERS = ["allow", "ask", "refuse"] as const;

function parsePermissions(r: Reader): Permissions {
  r.known("ownFolder", "files", "elsewhere", "commands", "otherCommands", "sites", "otherSites");
  const both = (x: Reader, read: Answer, change: Answer): FileAnswers => ({ read: x.oneOf("read", ANSWERS, read), change: x.oneOf("change", ANSWERS, change) });
  const matches = (key: string, clean: (match: string) => string): MatchRule[] =>
    r.children(key).map((x) => ({ match: clean(x.known("match", "answer").text("match")), answer: x.oneOf("answer", ANSWERS, "ask") }));

  return {
    ownFolder: both(r.child("ownFolder").known("read", "change"), "allow", "refuse"),
    files: r.children("files").map((x) => {
      const rule = { path: x.known("path", "read", "change").text("path"), ...both(x, "refuse", "refuse") };
      if (isName(rule.path)) {
        if (rule.read === "allow" && rule.change === "allow") x.fail("path", `is a file name (${rule.path}), and those rules can only make things stricter. To allow something, give its folder`);
      } else if (rule.path.includes("*")) x.fail("path", "can only use * in a plain file name, like *.pem");
      else if (isOddPath(rule.path)) x.fail("path", `"${rule.path}" isn't a path it can use`);
      return rule;
    }),
    elsewhere: both(r.child("elsewhere").known("read", "change"), "refuse", "refuse"),
    commands: matches("commands", (m) => m),
    otherCommands: r.oneOf("otherCommands", ANSWERS, "refuse"),
    // People paste whole addresses. The rule is about the site.
    sites: matches("sites", (m) => m.replace(/^https?:\/\//i, "").replace(/[/?#:].*$/, "").toLowerCase()),
    otherSites: r.oneOf("otherSites", ANSWERS, "refuse"),
  };
}

function parseWatch(r: Reader, dataDir: string): Watch {
  r.known("folder", "files", "gapMinutes");
  const watch: Watch = { folder: r.optional("folder"), files: r.optional("files"), gapMinutes: r.number("gapMinutes", 60, 5, 10_080) };
  const { folder } = watch;
  if (folder === null) return watch;
  if (!path.isAbsolute(folder)) r.fail("folder", `needs a full path, not "${folder}"`);
  else if (path.parse(path.resolve(folder)).root === path.resolve(folder)) r.fail("folder", "can't be a whole drive");
  else if (isInside(folder, dataDir)) r.fail("folder", "can't be inside Nightshift's own data folder");
  else if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) r.fail("folder", `points to a folder that doesn't exist: ${folder}`);
  return watch;
}

function parsePc(r: Reader): PcTrigger {
  r.known("event", "idleMinutes", "program", "gapMinutes");
  const pc: PcTrigger = { event: r.oneOf("event", PC_EVENTS, "idle"), idleMinutes: r.number("idleMinutes", 15, 1, 1_440), program: r.optional("program"), gapMinutes: r.number("gapMinutes", 60, 5, 10_080) };
  if (pc.event === "close" && !pc.program) r.fail("program", "is required, such as blender.exe");
  if (pc.program && !/^[^\\/:*?"<>|]+$/.test(pc.program)) r.fail("program", "must be a file name without its folder, such as blender.exe");
  return pc;
}

function parseGitHub(r: Reader): GitHubTrigger {
  r.known("repo", "events", "from", "people", "skipOwn");
  // People paste the address of the page.
  const repo = r.text("repo").replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "").replace(/(\.git)?\/?$/, "");
  if (repo && !/^[\w-]+\/[\w.-]+$/.test(repo)) r.fail("repo", "must be the owner and the name, like octocat/hello-world");
  const events = r.list("events");
  if (!events.length || events.some((e) => !(GITHUB_EVENTS as readonly string[]).includes(e))) r.fail("events", `needs at least one of: ${GITHUB_EVENTS.join(", ")}`);
  const from = r.oneOf("from", GITHUB_FROM, "members");
  const people = [...new Map(r.list("people").map((p) => p.replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "").replace(/^@|\/$/g, "")).map((p) => [p.toLowerCase(), p])).values()];
  const wrong = people.filter((p) => p.length > 50 || !/^[a-z\d]([a-z\d_-]*[a-z\d])?(\[bot\])?$/i.test(p));
  if (wrong.length) r.fail("people", `can only have names of GitHub accounts, like octocat, not ${wrong.join(", ")}`);
  if (people.length > 20) r.fail("people", "can have 20 names at most");
  if (from === "named" && !people.length) r.fail("people", "needs at least one GitHub account");
  const skipOwn = r.bool("skipOwn", false);
  // The last two are only there if they count, so that what was saved before them still reads the same.
  return { repo, events: GITHUB_EVENTS.filter((e) => events.includes(e)), from, ...(from === "named" && { people }), ...(skipOwn && { skipOwn }) };
}

export function parseRoutine(id: string, raw: unknown, instructions: string, dataDir: string): Routine {
  const r = new Reader(raw).known(
    "name", "schedule", "after", "afterWhen", "watch", "spare", "pc", "github", "web", "enabled", "ifMissed", "provider", "model", "folder", "changes", "permissions", "connections",
    "githubManageRepo", "createRoutines", "updates", "starts", "cliTools", "browser", "limits", "notify", "createdBy", "approved",
  );
  const connections = CONNECTIONS.map((c) => c.id);
  const wrong = r.list("connections").filter((s) => !connections.includes(s));
  if (wrong.length) r.fail("connections", `can only have ${connections.join(", ")}, not ${wrong.join(", ")}`);
  const repoText = r.optional("githubManageRepo");
  const githubManageRepo = parseGitHubRepo(repoText);
  if (repoText && !githubManageRepo) r.fail("githubManageRepo", "must be owner/repository, like octocat/hello-world");
  const l = r.child("limits").known("minutes", "toolCalls", "tokens", "approvalMinutes");

  const routine: Routine = {
    id,
    name: r.text("name"),
    schedule: r.optional("schedule"),
    after: r.optional("after"),
    afterWhen: r.oneOf("afterWhen", AFTER_WHEN, "finished"),
    watch: r.has("watch") ? parseWatch(r.child("watch"), dataDir) : null,
    spare: r.has("spare") ? { gapHours: r.child("spare").known("gapHours").number("gapHours", 24, 1, 720) } : null,
    pc: r.has("pc") ? parsePc(r.child("pc")) : null,
    github: r.has("github") ? parseGitHub(r.child("github")) : null,
    web: r.bool("web", false),
    enabled: r.bool("enabled", true),
    ifMissed: r.oneOf("ifMissed", ["run-once", "skip"] as const, "run-once"),
    provider: r.has("provider") ? r.oneOf("provider", PROVIDER_CHOICES, "claude") : null,
    model: r.optional("model"),
    folder: r.text("folder", "sandbox"),
    // One made before copies existed goes on as it was.
    changes: r.oneOf("changes", CHANGES, "direct"),
    permissions: parsePermissions(r.child("permissions")),
    connections: connections.filter((s) => r.list("connections").includes(s)),
    githubManageRepo: r.list("connections").includes(GITHUB_MANAGE) ? githubManageRepo ?? null : null,
    createRoutines: r.oneOf("createRoutines", ANSWERS, "refuse"),
    updates: r.oneOf("updates", ANSWERS, "refuse"),
    starts: r.list("starts"),
    cliTools: r.bool("cliTools", false),
    browser: r.bool("browser", false),
    limits: {
      minutes: l.number("minutes", 20, 1, 1440),
      toolCalls: l.number("toolCalls", 150, 1, 10_000),
      tokens: l.number("tokens", 2_000_000, 0, 1_000_000_000),
      approvalMinutes: l.number("approvalMinutes", 60, 1, 1440),
    },
    notify: r.oneOf("notify", ["always", "only-if-needed", "never"] as const, "only-if-needed"),
    createdBy: r.optional("createdBy"),
    approved: r.bool("approved", true),
    instructions: instructions.trim(),
  };

  if (!routine.instructions) r.fail("instructions", "are required");
  if (routine.after === id) r.fail("after", "can't be the routine itself");
  if (routine.starts.includes(id)) r.fail("starts", "can't have the routine itself");
  if (routine.schedule) {
    try {
      if (routine.schedule.split(/\s+/).length !== 5) throw new Error();
      if (!new Cron(routine.schedule).nextRun()) r.fail("schedule", "never comes around");
    } catch {
      r.fail("schedule", 'must be a five-part cron expression, like "0 9 * * MON"');
    }
  }
  const { folder } = routine;
  if (folder !== "sandbox") {
    if (!path.isAbsolute(folder)) r.fail("folder", `needs a full path, not "${folder}"`);
    else if (isInside(folder, dataDir)) r.fail("folder", "can't be inside Nightshift's own data folder");
    else if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) r.fail("folder", `points to a folder that doesn't exist: ${folder}`);
  }
  r.done();
  return routine;
}

function slug(name: string): string {
  return name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "routine";
}

/** Local time, safe in a folder name, and sorts correctly. */
export function stamp(at: number | Date = Date.now()): string {
  const d = new Date(at);
  const n = (v: number, size = 2) => String(v).padStart(size, "0");
  return `${d.getFullYear()}-${n(d.getMonth() + 1)}-${n(d.getDate())}T${n(d.getHours())}${n(d.getMinutes())}${n(d.getSeconds())}`;
}

export class Routines {
  readonly #paths: Paths;

  constructor(paths: Paths) {
    this.#paths = paths;
  }

  #at(id: string, ...rest: string[]): string {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new ValidationError([`"${id}" isn't a valid routine id.`]);
    return path.join(this.#paths.routines, id, ...rest);
  }

  load(id: string): LoadedRoutine | null {
    const file = this.#at(id, "routine.yaml");
    if (!fs.existsSync(file)) return null;
    try {
      return { ok: true, routine: parseRoutine(id, parse(readFile(file)), readFile(this.#at(id, "instructions.md")), this.#paths.data) };
    } catch (e) {
      return { ok: false, id, problems: e instanceof ValidationError ? e.problems : [`routine.yaml can't be read: ${(e as Error).message.split("\n")[0]}`] };
    }
  }

  all(): LoadedRoutine[] {
    return fs
      .readdirSync(this.#paths.routines, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^[a-z0-9][a-z0-9-]*$/.test(d.name))
      .map((d) => this.load(d.name))
      .filter((r) => r !== null);
  }

  /** Checks settings without saving them. */
  check(raw: Record<string, unknown>, instructions: string, id = "new"): Routine {
    return parseRoutine(id, raw, instructions, this.#paths.data);
  }

  /** Whether the routine it comes after exists, and doesn't come after this one itself. Null if all is well. */
  chainTrouble(r: Routine, id: string | null): string | null {
    if (r.after && r.after === id) return "It can't start after itself.";
    const names: string[] = [];
    for (let at = r.after; at; ) {
      const loaded = this.load(at);
      if (!loaded) return names.length ? null : "The routine it starts after doesn't exist any more.";
      if (!loaded.ok) return null;
      names.push(loaded.routine.name);
      if (at === id) return `That would go round in circles, because ${names.at(-1)} already comes before ${names[0]}.`;
      if (names.length > 50) return null; // a circle further up, made by hand
      at = loaded.routine.after;
    }
    return null;
  }

  create(raw: Record<string, unknown>, instructions: string): Routine {
    const base = slug(String(raw.name ?? ""));
    let id = base;
    // A deleted routine leaves its history, conversations and private folder behind. A new one with
    // the same name must not pick those up.
    const used = (id: string) => [this.#at(id), path.join(this.#paths.homes, id), path.join(this.#paths.sandboxes, id)].some((p) => fs.existsSync(p));
    for (let n = 2; used(id); n++) id = `${base}-${n}`;
    return this.update(id, raw, instructions);
  }

  update(id: string, raw: Record<string, unknown>, instructions: string): Routine {
    const { id: _, instructions: __, ...settings } = parseRoutine(id, raw, instructions, this.#paths.data);
    writeFile(this.#at(id, "instructions.md"), instructions.trim() + "\n");
    // Only there if it's set, because versions from before this setting can't read a file that has it.
    const { provider, githubManageRepo, cliTools, browser, ...others } = settings;
    writeFile(this.#at(id, "routine.yaml"), stringify({ ...others, ...(provider && { provider }), ...(githubManageRepo && { githubManageRepo }), ...(cliTools && { cliTools }), ...(browser && { browser }) }));
    return { id, instructions: instructions.trim(), ...settings };
  }

  /** Deleting moves the routine, its memory and its reports to data/trash. Returns the name of its folder there. */
  delete(id: string): string {
    const name = `${id}-${stamp()}`;
    fs.renameSync(this.#at(id), path.join(this.#paths.trash, name));
    return name;
  }

  /** Brings a deleted routine back. */
  restore(name: string, id: string): void {
    const from = path.join(this.#paths.trash, path.basename(name));
    if (fs.existsSync(this.#at(id))) throw new ValidationError([`There's a routine with the id "${id}" already.`]);
    if (!fs.existsSync(from)) throw new ValidationError(["It isn't in the trash folder any more."]);
    fs.renameSync(from, this.#at(id));
  }

  workingFolder(routine: Routine): string {
    if (routine.folder !== "sandbox") return path.resolve(routine.folder);
    const folder = path.join(this.#paths.sandboxes, routine.id);
    fs.mkdirSync(folder, { recursive: true });
    return folder;
  }

  /** Changes some settings and leaves the rest as they are now. */
  change(id: string, change: Partial<Routine>): Routine {
    const loaded = this.load(id);
    if (!loaded?.ok) throw new ValidationError(["The routine's settings can't be read, so nothing was saved."]);
    const { id: _, instructions, ...settings } = { ...loaded.routine, ...change };
    return this.update(id, settings, instructions);
  }

  /** Paths in the rules that don't exist, which usually means a typo. */
  missingPaths(routine: Routine): string[] {
    const folder = this.workingFolder(routine);
    return routine.permissions.files.map((f) => f.path).filter((p) => !isName(p) && !fs.existsSync(path.resolve(folder, p)));
  }

  memory(id: string): string {
    return readFile(this.#at(id, "memory.md")).trim();
  }

  /** Every overwrite keeps the previous version, so a bad rewrite can be undone. */
  setMemory(id: string, content: string): void {
    const text = content.trim();
    if (text.length > MEMORY_LIMIT) {
      throw new ValidationError([`Memory is limited to ${MEMORY_LIMIT} characters and this would be ${text.length}. Rewrite it shorter, keeping what matters most.`]);
    }
    const previous = this.memory(id);
    if (previous === text) return;
    if (previous) {
      const history = this.#at(id, "memory-history");
      let file = path.join(history, `${stamp()}.md`);
      for (let n = 2; fs.existsSync(file); n++) file = path.join(history, `${stamp()}-${n}.md`);
      writeFile(file, previous + "\n");
      for (const old of fs.readdirSync(history).sort().slice(0, -HISTORY_KEPT)) fs.rmSync(path.join(history, old));
    }
    writeFile(this.#at(id, "memory.md"), text + "\n");
  }

  addMemory(id: string, note: string): void {
    const text = note.trim().replace(/\s*\n\s*/g, " ");
    const memory = this.memory(id);
    if (memory.split("\n").some((l) => l.replace(/^- (\([\d-]+\) )?/, "") === text)) return; // knows it already
    this.setMemory(id, [memory, `- (${stamp().slice(0, 10)}) ${text}`].filter(Boolean).join("\n"));
  }

  saveSummary(id: string, at: number, text: string): void {
    // The routine may have been deleted while it was running.
    if (!fs.existsSync(this.#at(id))) return;
    // Two conversations can start in the same second.
    let folder = this.#at(id, "runs", stamp(at));
    for (let n = 2; fs.existsSync(folder); n++) folder = this.#at(id, "runs", `${stamp(at)}-${n}`);
    writeFile(path.join(folder, "summary.md"), text.trim() + "\n");
  }
}
