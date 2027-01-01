// Finds outdated and vulnerable packages by asking npm itself, so it uses the registry and sign-in you
// already have. An agent allowed to run "npm audit *" could also run "npm audit fix".
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT, findProgram } from "./config.ts";
import { FilePolicy, type PolicyContext, realPath } from "./policy.ts";
import { ValidationError } from "./store/validate.ts";

const MAX_PROJECTS = 8;
const TIME_LIMIT = 60_000;
const SKIPPED = /^(node_modules|\..*|bin|obj|dist|build|out|vendor|venv)$/i;
/** Projects we can point out but not check. */
const OTHERS: [RegExp, string][] = [
  [/^pnpm-lock\.yaml$/i, "pnpm"], [/^yarn\.lock$/i, "Yarn"], [/^bun\.lockb?$/i, "Bun"], [/\.(csproj|fsproj|vbproj)$/i, ".NET"],
  [/^(requirements.*\.txt|pyproject\.toml|Pipfile)$/i, "Python"], [/^(pom\.xml|build\.gradle(\.kts)?)$/i, "Java"], [/^go\.mod$/i, "Go"], [/^Cargo\.toml$/i, "Rust"], [/^composer\.json$/i, "PHP"], [/^Gemfile$/i, "Ruby"],
];

function npm(cwd: string, args: string[]): Promise<any> {
  const inFolder = path.join("node_modules", "npm", "bin", "npm-cli.js");
  // Your own npm comes first, because it knows your company's registry.
  const cli = findProgram("NIGHTSHIFT_NPM", null, (dir) => [path.join(dir, inFolder)], [path.join(APP_ROOT, "runtime", "node", inFolder)]);
  if (!cli) throw new ValidationError(["npm isn't installed where Nightshift can find it."]);
  // By default it keeps trying for over a minute when the registry can't be reached.
  // A project's .npmrc can name another git program to run, so say which one it is.
  const git = findProgram("NIGHTSHIFT_GIT", null, (dir) => [path.join(dir, process.platform === "win32" ? "git.exe" : "git")]) ?? "git";
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--use-system-ca", cli, ...args, "--json", "--ignore-scripts", "--no-update-notifier", "--fetch-retries=1", "--fetch-retry-mintimeout=1000", "--fetch-retry-maxtimeout=2000", `--git=${git}`],
      { cwd, windowsHide: true, timeout: TIME_LIMIT, maxBuffer: 50_000_000 },
      (error, stdout, stderr) => {
        if (error?.killed) return resolve({ error: { summary: "npm took too long to answer" } });
        try {
          resolve(JSON.parse(stdout || "{}")); // it exits with an error when it has something to report
        } catch {
          resolve({ error: { summary: (stderr || error?.message || "npm gave no answer").trim().split("\n")[0].slice(0, 300) } });
        }
      },
    );
  });
}

const json = (file: string): any => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
const problem = (answer: any): string | null => (answer?.error ? String(answer.error.summary || answer.error.detail || answer.error.code || "npm failed").split("\n")[0] : null);

function step(from: string, to: string): string {
  const [a, b] = [from, to].map((v) => v.replace(/^\D+/, "").split(".").map(Number));
  return a[0] !== b[0] ? "major" : a[1] !== b[1] ? "minor" : "patch";
}

function outdated(answer: any, lock: any): string[] {
  const order = ["major", "minor", "patch"];
  return Object.entries<any>(answer)
    .flatMap(([name, found]) => {
      const each = Array.isArray(found) ? found : [found]; // a list when several workspaces use it
      const now = each[0].current ?? lock?.packages?.[`node_modules/${name}`]?.version ?? each[0].wanted;
      const { latest, type } = each[0];
      if (!now || !latest || now === latest) return [];
      const kind = step(now, latest);
      const users = each.length > 1 ? `, used by ${each.map((e) => e.dependent).join(", ")}` : "";
      return [{ kind, line: `${name}: ${now} to ${latest}, ${kind}${type === "devDependencies" ? ", dev only" : ""}${users}` }];
    })
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.line.localeCompare(b.line))
    .map((e) => e.line);
}

function vulnerable(answer: any, lock: any): string[] {
  const order = ["critical", "high", "moderate", "low", "info"];
  return Object.values<any>(answer.vulnerabilities ?? {})
    .sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity) || Number(b.isDirect) - Number(a.isDirect))
    .map((v) => {
      const why = v.via.map((x: any) => (typeof x === "string" ? `because of ${x}` : `${x.title} (${x.url})`));
      const fix = v.fixAvailable === true ? "Fixed by npm audit fix" : v.fixAvailable ? `Fixed by ${v.fixAvailable.name} ${v.fixAvailable.version}${v.fixAvailable.isSemVerMajor ? ", a major update" : ""}` : "No fix yet";
      const at = lock?.packages?.[v.nodes?.[0]];
      return `${v.name}${at?.version ? ` ${at.version}` : ""}, ${v.severity}, ${v.isDirect ? "used directly" : "used by another package"}${at?.dev ? ", dev only" : ""}: ${why.slice(0, 4).join("; ")}${why.length > 4 ? ` and ${why.length - 4} more` : ""}. ${fix}`;
    });
}

async function checkNpm(dir: string, name: string): Promise<string> {
  const lock = json(path.join(dir, "package-lock.json"));
  const [old, audit] = await Promise.all([npm(dir, ["outdated", "--long"]), lock ? npm(dir, ["audit"]) : null]);
  const section = (title: string, trouble: string | null, lines: string[], none: string) =>
    `${title}: ${trouble ? `couldn't be checked. ${trouble}` : lines.length ? `${lines.length}\n${lines.slice(0, 60).map((l) => `- ${l}`).join("\n")}${lines.length > 60 ? `\n- and ${lines.length - 60} more` : ""}` : none}`;
  return [
    `## ${name} (npm)`,
    section("Known vulnerabilities", audit ? problem(audit) : "There's no package-lock.json", audit ? vulnerable(audit, lock) : [], "none"),
    section("Outdated packages", problem(old), problem(old) ? [] : outdated(old, lock), "none found"),
    ...(fs.existsSync(path.join(dir, "node_modules")) ? [] : ["Its packages aren't installed here. npm then leaves out dev packages and workspaces, so the outdated list is incomplete."]),
  ].join("\n\n");
}

export async function checkPackages(ctx: PolicyContext, folder: string | null): Promise<string> {
  const policy = new FilePolicy(ctx);
  const root = path.resolve(ctx.folder, folder ?? ".");
  const { action, reason } = policy.check(folder ?? ".", "read");
  if (action !== "allow") throw new ValidationError([`Refused: ${reason}.`]);
  const projects: string[] = [];
  const others = new Map<string, string>();
  const name = (dir: string) => path.relative(ctx.folder, dir) || path.basename(dir);
  const look = (dir: string, depth: number, covered: boolean) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // not there, or Windows won't let us look
    }
    const files = entries.filter((e) => e.isFile() && policy.checkReal(path.join(realPath(dir), e.name), "read").action === "allow").map((e) => e.name);
    const kinds = OTHERS.filter(([pattern]) => files.some((f) => pattern.test(f))).map(([, kind]) => kind);
    for (const kind of kinds) if (!others.has(kind)) others.set(kind, name(dir));
    const manifest = files.includes("package.json") ? json(path.join(dir, "package.json")) : null;
    const locked = files.includes("package-lock.json");
    const elsewhere = kinds.some((k) => ["pnpm", "Yarn", "Bun"].includes(k));
    if (manifest && !elsewhere && (locked || (!covered && (manifest.dependencies || manifest.devDependencies || manifest.workspaces)))) projects.push(dir);
    // The root of a set of workspaces already answers for the ones inside it.
    const inside = covered || elsewhere || !!manifest?.workspaces;
    if (depth > 0) for (const e of entries) if (e.isDirectory() && !SKIPPED.test(e.name) && !policy.canSkip(path.join(realPath(dir), e.name))) look(path.join(dir, e.name), depth - 1, inside);
  };
  look(root, 4, false);

  const answers: string[] = [];
  const queue = projects.slice(0, MAX_PROJECTS).entries();
  await Promise.all([1, 2, 3].map(async () => {
    for (const [i, dir] of queue) answers[i] = await checkNpm(dir, name(dir));
  }));
  return [
    ...(answers.length ? answers : ["No npm projects were found here."]),
    ...(projects.length > MAX_PROJECTS ? [`Only the first ${MAX_PROJECTS} projects were checked. Give "folder" for the others: ${projects.slice(MAX_PROJECTS).map(name).join(", ")}.`] : []),
    ...(others.size ? [`This tool only checks npm. It also saw ${[...others].map(([kind, dir]) => `${kind} (${dir})`).join(", ")}, which it can't check.`] : []),
  ].join("\n\n");
}
