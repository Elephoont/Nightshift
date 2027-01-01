// Sign-ins that you give Nightshift itself, such as the token of your Discord bot. Windows encrypts them
// for your account on this PC, so a copy of the data folder is no use to anyone else.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { type Paths, readFile, writeFile } from "./config.ts";

const SCOPE = "[Security.Cryptography.DataProtectionScope]::CurrentUser";
const protect = (way: "Protect" | "Unprotect") =>
  `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $in=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${way}($in,$null,${SCOPE}))`;

function run(way: "Protect" | "Unprotect", input: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", protect(way)], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stdin.on("error", () => {});
    child.once("error", reject);
    child.once("close", (code) => (code === 0 && output.trim() ? resolve(Buffer.from(output.trim(), "base64")) : reject(new Error("Windows couldn't do it."))));
    child.stdin.end(input.toString("base64"));
  });
}

export const SECRETS = ["discord", "github", "gemini"] as const;
export type SecretName = (typeof SECRETS)[number];

export class Secrets {
  readonly #folder: string;
  readonly #known = new Map<SecretName, string>();

  constructor(paths: Paths) {
    this.#folder = path.join(paths.data, "secrets");
  }

  /** Reads what's saved. Returns the ones that can't be read here, such as after moving to another PC. */
  async load(): Promise<SecretName[]> {
    const failed: SecretName[] = [];
    await Promise.all(SECRETS.map(async (name) => {
      const saved = readFile(path.join(this.#folder, name)).trim();
      if (!saved) return;
      try {
        this.#known.set(name, (await run("Unprotect", Buffer.from(saved, "base64"))).toString("utf8"));
      } catch {
        failed.push(name);
      }
    }));
    return failed;
  }

  get(name: SecretName): string | null {
    return this.#known.get(name) ?? null;
  }

  async set(name: SecretName, value: string | null): Promise<void> {
    const file = path.join(this.#folder, name);
    if (!value) {
      fs.rmSync(file, { force: true });
      this.#known.delete(name);
      return;
    }
    writeFile(file, (await run("Protect", Buffer.from(value, "utf8"))).toString("base64"));
    this.#known.set(name, value);
  }
}
