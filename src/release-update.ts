import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const ASSET = "nightshift-source.json";
/** What install.ps1 copies. A test makes sure the two lists stay the same. */
export const ITEMS = ["package.json", "package-lock.json", "nightshift.cmd", "README.md", "PLAN.md", "src", "ui", "templates", "scripts", "server-watch", "test"];
export const ALSO = ["install.cmd", "tsconfig.json"];
export const MAX_FILES = 2_000;
export const SMOKE = "test/release-smoke.test.ts";
const MAX_BYTES = 16 * 1024 * 1024;

export function readReleaseAsset(file: string, digest: string): Buffer {
  const fd = fs.openSync(file, "r");
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error("Invalid release asset size.");
    const data = Buffer.alloc(stat.size + 1);
    const size = fs.readSync(fd, data);
    const asset = data.subarray(0, size);
    if (size !== stat.size || createHash("sha256").update(asset).digest("hex") !== digest) {
      throw new Error("The staged release asset did not match its SHA-256 digest.");
    }
    return asset;
  } finally {
    fs.closeSync(fd);
  }
}
const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

interface Release {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  assets: { name: string; id: number; digest: string }[];
}

function newer(tag: string, current: string): string | null {
  const version = tag.replace(/^v/, "");
  if (!VERSION.test(version) || !VERSION.test(current)) return null;
  const old = current.split(".").map(Number);
  for (const [i, part] of version.split(".").map(Number).entries()) {
    if (part !== old[i]) return part > old[i] ? version : null;
  }
  return null;
}

async function bytes(response: Response, limit: number): Promise<Buffer> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`GitHub Releases returned HTTP ${response.status}.`);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.length;
      if (size > limit) throw new Error("The GitHub release response is too large.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
}

export async function releaseUpdate(repo: string, current: string, attempted: string, signal: AbortSignal, testBase?: string) {
  if (!/^[\w-]+\/[\w.-]+$/.test(repo) || /\/\.{1,2}$/.test(repo)) throw new Error("Use owner/repository for Nightshift releases.");
  const base = `${testBase ?? "https://api.github.com"}/repos/${repo}/releases`;
  const get = (url: string, accept: string) => fetch(url, {
    headers: { accept, "user-agent": "Nightshift", "x-github-api-version": "2022-11-28" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  });
  const response = await get(`${base}/latest`, "application/vnd.github+json");
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  const release = JSON.parse((await bytes(response, 1024 * 1024)).toString("utf8")) as Release;
  if (release.draft !== false || release.prerelease !== false || typeof release.tag_name !== "string") return null;
  const version = newer(release.tag_name, current);
  if (!version) return null;
  const assets = release.assets.filter((asset) => asset.name === ASSET);
  const asset = assets[0];
  if (assets.length !== 1 || !Number.isSafeInteger(asset.id) || asset.id <= 0 || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) {
    throw new Error(`The GitHub release needs one ${ASSET} asset with a SHA-256 digest.`);
  }
  const key = `${repo}@${version}:${asset.digest}`;
  if (key === attempted) return null;
  const data = await bytes(await get(`${base}/assets/${asset.id}`, "application/octet-stream"), MAX_BYTES);
  if (`sha256:${createHash("sha256").update(data).digest("hex")}` !== asset.digest) {
    throw new Error("The GitHub release download did not match its SHA-256 digest.");
  }
  return { version, key, files: JSON.parse(data.toString("utf8")) as unknown };
}

function invalidPath(parts: string[]): boolean {
  return parts.some((part) => !/^[\w.-]+$/.test(part) || part.endsWith(".") || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part));
}

export function releasePaths(tracked: readonly string[]): string[] {
  const allowed = new Set([...ITEMS, ...ALSO]);
  return [...new Set(tracked)].filter((name) => {
    const item = name.split("/")[0];
    return allowed.has(item) && (item !== "test" || name === SMOKE);
  }).sort();
}

export function trackedReleasePaths(root: string): string[] {
  if (!fs.existsSync(path.join(root, ".git"))) return [];
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const files = execFileSync("git", ["ls-files", "--cached", "-z"], {
    cwd: root, env, encoding: "utf8", timeout: 5_000, maxBuffer: 1024 * 1024,
    windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  });
  return releasePaths(files.split("\0"));
}

/** Builds a release from the tracked paths in the checkout. */
export function buildRelease(root: string, tracked: readonly string[]): Buffer {
  const names = releasePaths(tracked);
  if (names.length > MAX_FILES) throw new Error("The release contains too many files.");
  const roots = new Set(names.map((name) => name.split("/")[0]));
  const missing = ITEMS.filter((item) => item !== "test" && !roots.has(item));
  if (!names.includes(SMOKE)) missing.push(SMOKE);
  if (missing.length) throw new Error(`Missing tracked release inputs: ${missing.join(", ")}`);

  const entries: [string, string][] = [];
  const seen = new Set<string>();
  let encodedBytes = 0;
  for (const name of names) {
    const parts = name.split("/");
    if (invalidPath(parts) || seen.has(name.toLowerCase())) throw new Error(`Invalid release input: ${name}`);
    seen.add(name.toLowerCase());
    let file = root;
    for (const part of parts.slice(0, -1)) {
      file = path.join(file, part);
      if (!fs.lstatSync(file).isDirectory()) throw new Error(`Expected a real directory: ${file}`);
    }
    file = path.join(file, parts.at(-1)!);
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) throw new Error(`Expected a regular file: ${file}`);
    encodedBytes += 4 * Math.ceil(stat.size / 3);
    if (encodedBytes > MAX_BYTES) throw new Error("The release bundle is too large.");
    entries.push([name, fs.readFileSync(file).toString("base64")]);
  }

  const bundle = Buffer.from(JSON.stringify(Object.fromEntries(entries)));
  if (bundle.length > MAX_BYTES) throw new Error("The release bundle is too large.");
  return bundle;
}

/** Source bundles are JSON maps of relative paths to base64 file contents. */
export function stageRelease(folder: string, files: unknown, allowed: readonly string[], maxFiles: number): void {
  if (!files || typeof files !== "object" || Array.isArray(files)) throw new Error("Expected a GitHub release source file map.");
  const entries = Object.entries(files);
  const seen = new Set<string>();
  if (entries.length > maxFiles) throw new Error("The release contains too many files.");
  for (const [name, content] of entries) {
    const parts = name.split("/");
    if (!allowed.includes(parts[0]) || typeof content !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(content) || content.length % 4 !== 0 || seen.has(name.toLowerCase()) ||
      invalidPath(parts)) {
      throw new Error("The GitHub release contains an invalid source file.");
    }
    seen.add(name.toLowerCase());
    const file = path.join(folder, ...parts);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(content, "base64"), { flag: "wx" });
  }
}
