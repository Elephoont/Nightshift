import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makePaths } from "../src/config.ts";
import type { FileAnswers, MatchRule, Permissions } from "../src/types.ts";

export function tempDir(): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nightshift-test-")));
  process.once("exit", () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {} // Windows may still hold a file for a moment. It's only a temp folder.
  });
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
