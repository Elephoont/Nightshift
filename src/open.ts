// Opens a file or folder that a report mentions. An agent wrote the path, so a click must never run anything:
// only kinds of files that can't hold a program are opened, and Explorer shows where the rest is.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ValidationError } from "./store/validate.ts";

const HARMLESS = new Set([".txt", ".md", ".log", ".pdf", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]);

export interface Opening {
  /** What Explorer gets, quoted the way it wants it. */
  args: string;
  /** Opened itself, instead of shown in its folder. */
  opened: boolean;
}

const onDrive = (p: string) => /^[a-z]:\\/i.test(p);

/** A letter that Windows connects to a folder on another computer. */
function isNetworkDrive(root: string): boolean {
  try {
    return !onDrive(fs.realpathSync.native(root));
  } catch {
    return false; // some drives have no answer to this. If it isn't there at all, that shows later
  }
}

/** Where a path leads, or null if that's another computer. Each link is read before anything follows it. */
function follow(file: string): string | null {
  let todo = file;
  let hops = 0;
  next: for (;;) {
    if (!onDrive(todo)) return null;
    let at = path.parse(todo).root;
    if (isNetworkDrive(at)) return null;
    const parts = todo.slice(at.length).split("\\").filter(Boolean);
    for (const [i, part] of parts.entries()) {
      const here = path.join(at, part);
      if (fs.lstatSync(here).isSymbolicLink()) {
        if (++hops > 40) throw new Error("These links go round in circles");
        todo = path.resolve(at, fs.readlinkSync(here), ...parts.slice(i + 1));
        continue next;
      }
      at = here;
    }
    return at;
  }
}

export function opening(file: string): Opening {
  // Only drives. Looking at a network address would already send that computer your Windows sign-in.
  if (!/^[a-z]:[\\/][^:*?"<>|\x00-\x1f]*$/i.test(file)) throw new ValidationError(["Only files and folders on this PC can be opened, with their full path."]);
  let real: string | null;
  let folder = false;
  try {
    real = follow(path.resolve(file)); // a link counts as what it leads to
    if (real) folder = fs.statSync(real).isDirectory();
  } catch {
    throw new ValidationError([`${file} isn't there, or it can't be read. It may have been moved or deleted.`]);
  }
  if (!real) throw new ValidationError([`${file} leads to another computer, so it isn't opened from here.`]);
  const opened = folder || HARMLESS.has(path.extname(real).toLowerCase());
  return { args: opened ? `"${real}"` : `/select,"${real}"`, opened };
}

export async function openOnPc(file: string): Promise<boolean> {
  const { args, opened } = opening(file);
  await new Promise<void>((resolve, reject) => {
    // Explorer reads its own command line and ends with code 1 even when all went well.
    const child = spawn(path.join(process.env.SystemRoot ?? "C:\\Windows", "explorer.exe"), [args], { windowsVerbatimArguments: true, detached: true, stdio: "ignore" });
    child.once("error", (e) => reject(new Error(`Windows couldn't open it. ${e.message}`)));
    child.once("spawn", () => (child.unref(), resolve()));
  });
  return opened;
}
