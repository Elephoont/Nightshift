import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { makePaths } from "../src/config.ts";
import type { FileAnswers, MatchRule, Permissions } from "../src/types.ts";

/** The folders this process made, which go when it ends. One listener for all: Node warns about a leak from the eleventh on. */
const made: string[] = [];

function removeMade(): void {
  for (const dir of made) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {} // Windows may still hold a file for a moment. It's only a temp folder, and the others still go.
  }
}

export function tempDir(): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nightshift-test-")));
  if (!made.length) process.once("exit", removeMade);
  made.push(dir);
  return dir;
}

export const tempPaths = () => makePaths(tempDir());

export function permissions(change: Partial<Permissions> = {}): Permissions {
  return { ownFolder: only("allow"), files: [], elsewhere: only("refuse"), commands: [], otherCommands: "refuse", sites: [], otherSites: "refuse", ...change };
}

/** Answers for reading and changing. Changing is refused unless given. */
export const only = (read: FileAnswers["read"], change: FileAnswers["change"] = "refuse"): FileAnswers => ({ read, change });
export const EDIT: Partial<Permissions> = { ownFolder: only("allow", "allow") };
export const ASK: Partial<Permissions> = { ownFolder: only("allow", "ask"), elsewhere: only("ask", "ask"), otherCommands: "ask", otherSites: "ask" };
export const allowing = (...matches: string[]): MatchRule[] => matches.map((match) => ({ match, answer: "allow" }));

/** A real picture of one color, which makes each of them different. "extra" makes its file larger. */
export function png(color: number, { width = 8, height = 8, extra = 0 } = {}): Buffer {
  const part = (name: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(name, "latin1"), data]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 0], 8); // one byte of gray for each pixel
  const rows = Buffer.alloc((width + 1) * height, color);
  for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0;
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), part("IHDR", head), ...(extra ? [part("teXt", Buffer.concat([Buffer.from("x\0"), Buffer.alloc(extra, 120)]))] : []), part("IDAT", deflateSync(rows)), part("IEND", Buffer.alloc(0))]);
}

/** What may explain why something didn't happen, such as an error that the app printed. */
export const clues = new Set<() => string>();

/**
 * Waits for something that should happen. The time only ends a test that hangs, and says nothing about how fast
 * the app is: all test files run at once, each with several Claude programs, so on a busy PC a run that normally
 * takes a few seconds can take more than 30.
 */
export async function until<T>(what: string | (() => string), check: () => T | Promise<T>, timeout = 120_000): Promise<NonNullable<T>> {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value as NonNullable<T>;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${typeof what === "string" ? what : what()}${[...clues].map((clue) => clue()).join("")}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
