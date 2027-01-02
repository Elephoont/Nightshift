// Nightshift's own versions of the tools that the Claude CLI has built in, for programs whose own tools can't
// be held to your rules. They have the same names and inputs, so the same rules decide about them. Nothing in
// here checks a rule: whoever calls useHand must have asked first (see codex.ts).
import { spawn } from "node:child_process";
import dns from "node:dns/promises";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { killTree } from "./claude.ts";
import { type Abilities, AGENT_TOOL, isLocalName, SUBAGENT } from "./policy.ts";
import { ValidationError } from "./store/validate.ts";

export const HANDS = ["Read", "Edit", "Write", "PowerShell", "WebFetch"];

const LINES = 2_000;
const TEXT = 60_000;
const OUTPUT = 30_000;
const BIGGEST_FILE = 20_000_000;
const BIGGEST_PAGE = 5_000_000;
const REDIRECTS = 5;

const text = (description: string) => ({ type: "string", description });
const count = (description: string) => ({ type: "integer", description });
const shape = (properties: object, ...required: string[]) => ({ type: "object", properties, required });

const FILE = text("The file's full path, or one inside your working folder.");
const ALL: { name: string; needs: keyof Abilities | null; description: string; inputSchema: object }[] = [
  { name: "Read", needs: null, description: `Read a text file, with line numbers. Up to ${LINES} lines at a time.`, inputSchema: shape({ file_path: FILE, offset: count("The line to start from. Leave out for the first."), limit: count("How many lines.") }, "file_path") },
  {
    name: "Edit", needs: "change",
    description: "Replace text in a file. The old text must be exactly what's in the file, without line numbers, and appear only once, unless replace_all is true.",
    inputSchema: shape({ file_path: FILE, old_string: text("The text to replace."), new_string: text("What it becomes."), replace_all: { type: "boolean", description: "Replace it everywhere in the file." } }, "file_path", "old_string", "new_string"),
  },
  { name: "Write", needs: "change", description: "Write a whole file. Whatever was in it is replaced, so read it first if it exists.", inputSchema: shape({ file_path: FILE, content: text("Everything that should be in it.") }, "file_path", "content") },
  {
    name: "PowerShell", needs: "command",
    description: "Run a command in Windows PowerShell 5.1, in your working folder. Each call starts fresh there. Nobody can answer a command that asks something.",
    inputSchema: shape({ command: text("The command."), description: text("What it does, in a few words."), timeout: count("Milliseconds until it's ended. 120000 unless you say otherwise, 600000 at most.") }, "command"),
  },
  { name: "WebFetch", needs: "site", description: "Get the text of a web page.", inputSchema: shape({ url: text("The full address."), offset: count("The character to start from, to read on in a long page.") }, "url") },
];

/** Starts a subagent, for a program whose own ones are switched off. It has the same name and input as Claude's. */
export const AGENT_HAND = {
  name: AGENT_TOOL,
  description: "Hand a separate piece of your work to a subagent, and get back what it says last. It sees only the prompt.",
  inputSchema: shape({ description: text("What it does, in 3 to 5 words."), prompt: text("The whole task, with everything it needs to know and what it should give back."), subagent_type: { type: "string", enum: [SUBAGENT] } }, "description", "prompt", "subagent_type"),
  // Codex only makes calls at the same time that say this. Starting one changes nothing by itself, and each of its own calls asks.
  annotations: { readOnlyHint: true },
};

/** The ones these rules could ever allow. */
export const handTools = (can: Abilities) => ALL.filter((t) => !t.needs || can[t.needs]).map(({ needs: _, ...tool }) => tool);

const wrong = (message: string) => new ValidationError([message]);

function textOf(args: any, key: string): string {
  if (typeof args?.[key] !== "string") throw wrong(`"${key}" is required and must be text.`);
  return args[key];
}

function numberOf(args: any, key: string, otherwise: number, max: number): number {
  const value = args?.[key] ?? otherwise;
  if (!Number.isInteger(value) || value < 0 || value > max) throw wrong(`"${key}" must be a whole number, ${max} at most.`);
  return value;
}

// Files

function load(file: string): string {
  const info = fs.statSync(file, { throwIfNoEntry: false });
  if (!info) throw wrong(`${file} doesn't exist.`);
  if (info.isDirectory()) throw wrong(`${file} is a folder. Use list_files to see what's in it.`);
  if (!info.isFile()) throw wrong(`${file} isn't a file.`);
  if (info.size > BIGGEST_FILE) throw wrong(`${file} is too big to read.`);
  const raw = fs.readFileSync(file);
  // ignoreBOM keeps the mark in the text, so that saving the file again doesn't drop it.
  const decode = (encoding: string) => new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(raw);
  try {
    const content = raw[0] === 0xff && raw[1] === 0xfe ? null : decode("utf-8");
    if (content !== null && !content.includes("\0")) return content;
  } catch {} // not UTF-8
  throw wrong(`${file} isn't text in UTF-8, so these tools can't open it.`);
}

function read(file: string, args: any): string {
  const lines = load(file).replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  if (!lines.length) return "The file is empty.";
  const from = Math.max(numberOf(args, "offset", 1, Number.MAX_SAFE_INTEGER), 1);
  if (from > lines.length) throw wrong(`The file has only ${lines.length} lines.`);
  const wanted = Math.max(numberOf(args, "limit", LINES, 1_000_000), 1);
  let out = "";
  let at = from;
  for (; at <= lines.length && at < from + wanted; at++) {
    const line = `${at}\t${lines[at - 1]}\n`;
    if (out && out.length + line.length > TEXT) break;
    out += line.length > TEXT ? `${line.slice(0, TEXT)} [line cut short]\n` : line;
  }
  return at <= lines.length ? `${out}\n[Lines ${from} to ${at - 1} of ${lines.length}. Use offset to read on.]` : out;
}

function edit(file: string, args: any): string {
  let [before, after] = [textOf(args, "old_string"), textOf(args, "new_string")];
  if (!before) throw wrong('"old_string" is empty. To make a new file, use Write.');
  if (before === after) throw wrong("The old and the new text are the same.");
  const content = load(file);
  if (!content.includes(before) && content.includes("\r\n")) {
    const windows = (s: string) => s.replace(/\r?\n/g, "\r\n");
    [before, after] = [windows(before), windows(after)];
  }
  const parts = content.split(before);
  const found = parts.length - 1;
  if (!found) throw wrong("The old text isn't in the file. Read the file again, and copy it exactly.");
  if (found > 1 && args.replace_all !== true) throw wrong(`The old text is in the file ${found} times. Give more of the text around it, or set replace_all.`);
  fs.writeFileSync(file, parts.join(after));
  return `Changed ${file}${found > 1 ? ` in ${found} places` : ""}.`;
}

function write(file: string, args: any): string {
  const content = textOf(args, "content");
  if (fs.statSync(file, { throwIfNoEntry: false })?.isDirectory()) throw wrong(`${file} is a folder.`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return `Wrote ${file}.`;
}

// Commands

/** Your own environment, without what belongs to the programs that run agents, such as a key or a token. */
export function plainEnvironment(): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|NIGHTSHIFT|MCP|OPENAI|CODEX)_/i.test(k) && !/^(no_proxy|claudecode)$/i.test(k));
  return { ...Object.fromEntries(inherited), NO_PROXY: [process.env.NO_PROXY ?? process.env.no_proxy, "127.0.0.1", "localhost"].filter(Boolean).join(",") };
}

/** The start and the end matter most. */
const middleOut = (s: string) => (s.length > OUTPUT ? `${s.slice(0, OUTPUT / 2)}\n[${s.length - OUTPUT} characters left out]\n${s.slice(-OUTPUT / 2)}` : s);

/** How long the output may take to end once PowerShell itself has. After that, something it started still holds it. */
const GRACE = 1_000;

/**
 * Ends what a PowerShell that's gone had started, and what that started. Windows only remembers who started what
 * by number, and numbers are used again, so the times have to fit too. A program whose own starter is gone as
 * well, as with "cmd /c start /b", can't be found this way.
 */
function endLeftovers(pid: number, from: number, to: number): void {
  const script = `$all = @(Get-CimInstance Win32_Process | Where-Object { $_.CreationDate })
function Stop-Started($starter, $from, $to) {
  foreach ($p in $all) {
    $at = ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds()
    if ($p.ParentProcessId -ne $starter -or $p.ProcessId -eq $starter -or $at -lt $from -or $at -gt $to) { continue }
    Stop-Started $p.ProcessId $at ([long]::MaxValue)
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  }
}
Stop-Started ${pid} ${from - 1_000} ${to + 1_000}`;
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { windowsHide: true, stdio: "ignore" });
  child.once("error", (e) => console.error("Couldn't end what a command had left running:", e));
  child.unref();
}

function powershell(folder: string, args: any, signal: AbortSignal): Promise<string> {
  const command = textOf(args, "command");
  const time = Math.max(numberOf(args, "timeout", 120_000, 600_000), 1_000);
  const script = `$ProgressPreference = 'SilentlyContinue'; try { [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false) } catch {}\n${command}\n$nightshiftOk = $?; if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }; if (-not $nightshiftOk) { exit 1 }`;
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(wrong("The run is ending."));
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { cwd: folder, env: plainEnvironment(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const began = Date.now();
    let exited = 0;
    let output = "";
    let late = false;
    let settled = false;
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8");
      stream.on("data", (d: string) => {
        if (settled) return; // still read, because a program left running would otherwise get stuck on it
        output += d;
        if (output.length > 4 * OUTPUT) output = `${output.slice(0, OUTPUT)}\n[left out]\n${output.slice(-2 * OUTPUT)}`;
      });
    }
    /** Gives the answer, once. "left" is whether something it started still runs. */
    const settle = (code: number | null, left = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const said = [middleOut(output.trim()), left && "[Something it started is still running in the background. Nightshift tries to end it when your run is over.]"].filter(Boolean).join("\n");
      if (late) reject(wrong(`It took longer than ${time / 1000} seconds, so it was ended.\n${said}`.trim()));
      else if (signal.aborted) reject(wrong("The run is ending."));
      else if (code !== 0) reject(wrong(`It ended with code ${code}.\n${said}`.trim()));
      else resolve(said || "It worked, and printed nothing.");
    };
    const end = () => {
      if (exited) endLeftovers(child.pid!, began, exited);
      else killTree(child);
      // Whatever happens to those programs, the run doesn't wait for them.
      setTimeout(() => {
        settle(null);
        child.stdout.destroy();
        child.stderr.destroy();
      }, GRACE);
    };
    const timer = setTimeout(() => ((late = true), end()), time);
    signal.addEventListener("abort", end, { once: true });
    child.once("error", (e) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      reject(wrong(`PowerShell didn't start: ${e.message}`));
    });
    // "close" only comes when nothing holds its output any more, and that can be a program it left running.
    child.once("exit", (code) => {
      exited = Date.now();
      clearTimeout(timer);
      setTimeout(() => settle(code, true), GRACE);
    });
    child.once("close", (code) => {
      signal.removeEventListener("abort", end);
      settle(code);
    });
  });
}

// Web pages

/** Addresses inside your own network or PC. A web page could otherwise lead an agent to your router. */
export function isPrivate(ip: string): boolean {
  const v4 = /^(?:::ffff:)?(\d+)\.(\d+)\.\d+\.\d+$/i.exec(ip);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b < 128);
  }
  return !/^[23]/.test(ip); // what's public in IPv6 starts with 2 or 3
}

/** Gives the addresses of a public website, so that whoever connects can be sure to get to one of those. */
export async function checkHost(host: string): Promise<string[]> {
  const no = wrong(`${host} isn't a public website, and only those can be read.`);
  if (isLocalName(host) || net.isIP(host)) throw no;
  const found = await dns.lookup(host, { all: true }).catch(() => {
    throw wrong(`There's no website at ${host}, or this PC is offline.`);
  });
  if (!found.length || found.some((a) => isPrivate(a.address))) throw no;
  return found.map((a) => a.address);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "-", mdash: "-", hellip: "...", rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"' };

/** The words of a page, with its links. Good enough to read, and it needs no browser. */
export function pageText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<a\b[^>]*?\bhref\s*=\s*["']?(https?:[^"'\s>]+)[^>]*>([\s\S]*?)<\/a\s*>/gi, "$2 ($1)")
    .replace(/<h([1-6])\b[^>]*>/gi, (_, n) => `\n\n${"#".repeat(Number(n))} `)
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/?(p|div|br|tr|table|ul|ol|pre|section|article|header|footer|h[1-6]|blockquote)\b[^>]*>/gi, "\n")
    .replace(/<\/t[dh]\s*>/gi, " | ")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x?[\da-f]+|\w+);/gi, (whole, name: string) => {
      if (!name.startsWith("#")) return ENTITIES[name.toLowerCase()] ?? whole;
      const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function webFetch(args: any, signal: AbortSignal): Promise<string> {
  let url = URL.parse(textOf(args, "url"));
  if (!url || !/^https?:$/.test(url.protocol)) throw wrong("That isn't a web address.");
  const offset = numberOf(args, "offset", 0, Number.MAX_SAFE_INTEGER);
  const bare = (host: string) => host.replace(/^www\./, "");
  const until = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  for (let hops = 0; ; hops++) {
    url.protocol = "https:";
    await checkHost(url.hostname);
    const at: URL = url;
    const response = await fetch(at, { redirect: "manual", signal: until, headers: { "user-agent": "Mozilla/5.0 (compatible)", accept: "text/html, text/*, application/json;q=0.9, */*;q=0.1" } }).catch((e) => {
      throw wrong(`Couldn't read ${at.href}: ${(e.cause ?? e).message}`);
    });
    if (response.status >= 300 && response.status < 400 && response.headers.get("location")) {
      await response.body?.cancel();
      const next = URL.parse(response.headers.get("location")!, at);
      if (!next || !/^https?:$/.test(next.protocol) || hops >= REDIRECTS) throw wrong(`${at.href} leads to an address that can't be read.`);
      // Your rules are about the site that was asked for, so another one needs a call of its own.
      if (bare(next.hostname) !== bare(at.hostname)) return `This address leads to another site: ${next.href}\nCall WebFetch again with that address if you need it.`;
      url = next;
      continue;
    }
    const kind = response.headers.get("content-type") ?? "";
    if (kind && !/^text\/|json|xml|javascript/i.test(kind)) {
      await response.body?.cancel();
      throw wrong(`That isn't a page with text, but ${kind}.`);
    }
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of response.body ?? []) {
      parts.push(part);
      if ((size += part.length) > BIGGEST_PAGE) break;
    }
    const raw = Buffer.concat(parts).toString("utf8");
    const words = /html/i.test(kind) || /^\s*<(!doctype|html)/i.test(raw) ? pageText(raw) : raw;
    if (!response.ok) throw wrong(`The site answered with ${response.status}.\n${words.slice(0, 2_000)}`);
    const shown = words.slice(offset, offset + TEXT);
    const left = words.length - offset - shown.length;
    return `${shown || "There's no text there."}${left > 0 ? `\n\n[${left} more characters. Use offset ${offset + shown.length} to read on.]` : ""}`;
  }
}

/** Does what a call asks for. Throws a ValidationError with what went wrong. */
export async function useHand(name: string, args: any, { folder, signal }: { folder: string; signal: AbortSignal }): Promise<string> {
  if (name === "PowerShell") return powershell(folder, args, signal);
  if (name === "WebFetch") return webFetch(args, signal);
  const file = path.resolve(folder, textOf(args, "file_path"));
  try {
    return (name === "Read" ? read : name === "Edit" ? edit : write)(file, args);
  } catch (e) {
    throw e instanceof ValidationError ? e : wrong((e as Error).message);
  }
}
