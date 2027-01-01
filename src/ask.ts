// What you ask Claude, from Discord or on the Chat page, without a routine for it. It's done by a routine too, which is made
// the first time. That way it has rules, a log and a memory like any other, and you can change all of it.
import { CONTROL } from "./control.ts";
import { IDEAS } from "./ideas.ts";
import type { Db } from "./store/db.ts";
import type { Routines } from "./store/routines.ts";
import type { Answer, Permissions } from "./types.ts";

const both = (answer: Answer) => ({ read: answer, change: answer });

/** It can look things up on the web and work in its own folder. For your files and for commands it asks. */
const PERMISSIONS: Permissions = { ownFolder: both("allow"), files: [], elsewhere: both("ask"), commands: [], otherCommands: "ask", sites: [], otherSites: "allow" };

const INSTRUCTIONS = `The user talks to you through their private Discord bot or on Nightshift's Chat page, and asks for whatever they need at that moment: a question, something to look up, something to do on this PC or in their Discord server. What they want this time is under "What the user asks", or in a note they left. If there's neither, say that there was nothing to do.

- Do what they ask, and only that. If something is unclear, take the most likely meaning and say what you assumed. Ask only if a wrong guess would do harm.
- Your report is your answer. Put the answer first and leave out how you got there. Use short paragraphs and lists. Unless you're told they're on the Chat page, they read it on Discord, probably on a phone, where tables don't show.
- The headline is the answer in one line, if it fits.
- If they ask for something that should happen regularly, make a routine for it. If they only mention it, suggest one.
- Keep in memory what they'd expect you to remember, such as preferences and what you set up for them.`;

/**
 * Connections that came later, with the setting that remembers they were given. A routine from before one
 * existed gets it once. If you turn it off afterwards, it stays off.
 */
const GIVEN = [["askControl", CONTROL], ["askIdeas", IDEAS]] as const;

/** The id of the routine that answers you, made anew if there's none. */
export function askRoutine(db: Db, routines: Routines): string {
  const saved = db.setting("askRoutine");
  const loaded = saved ? routines.load(saved) : null;
  if (saved && loaded) {
    if (loaded.ok) {
      const { connections } = loaded.routine;
      const fresh = GIVEN.filter(([key]) => db.setting(key) === null);
      const missing = fresh.map(([, id]) => id).filter((id) => !connections.includes(id));
      if (missing.length) routines.change(saved, { connections: [...connections, ...missing] });
      for (const [key] of fresh) db.setSetting(key, "given");
    }
    return saved;
  }
  const { id } = routines.create(
    { name: "Ask Claude", folder: "sandbox", changes: "direct", permissions: PERMISSIONS, connections: ["runs", "discord", CONTROL, IDEAS], createRoutines: "ask", limits: { minutes: 30, toolCalls: 200 }, notify: "always" },
    INSTRUCTIONS,
  );
  db.setSetting("askRoutine", id);
  for (const [key] of GIVEN) db.setSetting(key, "given");
  return id;
}
