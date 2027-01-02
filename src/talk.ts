// The Chat page: conversations with an agent in the app itself. The "Ask Claude" routine answers there too, so it
// has the same tools and rules as on Discord. Each message is a run, and a conversation is the runs with the
// same thread (see chat.ts).
import { randomBytes } from "node:crypto";
import { askRoutine } from "./ask.ts";
import { APP_CHAT, inApp, threadName } from "./chat.ts";
import { onlyPictures, shown } from "./pictures.ts";
import type { Runner } from "./runner.ts";
import type { Db } from "./store/db.ts";
import type { Routines } from "./store/routines.ts";
import { ValidationError } from "./store/validate.ts";
import type { InboxItem, Question, Run, RunEvent, RunEventKind } from "./types.ts";

export interface TalkDeps {
  db: Db;
  routines: Routines;
  runner: Runner;
}

/** How much you can say at once. An answer to a question is saved with the question, and that has less room. */
const LONGEST = 50_000;
const LONGEST_ANSWER = 5_000;
const LISTED = 50;
/** What you see of its work while you wait. */
const STEPS: RunEventKind[] = ["text", "tool", "blocked", "asked", "error"];
const STEPS_SHOWN = 4;

const said = (run: Run) => run.reply ?? run.cause ?? "";
const title = (first: Run) => threadName({ content: said(first) });
const unseen = (items: InboxItem[]) => items.filter((i) => !i.readAt && i.answer !== "pending");

/** Your conversations in the app. The one you wrote in last comes first. */
export function listChats(db: Db): { id: string; title: string; at: number; status: Run["status"]; notBefore: number | null; headline: string | null; unread: boolean }[] {
  const active = db.activeRuns();
  return db.threads(APP_CHAT, LISTED).map(({ first, last }) => {
    const id = first.thread!;
    const now = active.filter((r) => r.thread === id);
    // What you wrote last may still be waiting for what you wrote before it.
    const { status, notBefore } = now.find((r) => r.status === "waiting") ?? now[0] ?? last;
    return { id, title: title(first), at: last.createdAt, status, notBefore, headline: last.headline, unread: unseen(db.inboxInThread(id)).length > 0 };
  });
}

export interface Turn extends Pick<Run, "id" | "status" | "notBefore" | "createdAt" | "startedAt" | "endedAt" | "error" | "changes" | "tokensIn" | "tokensOut" | "provider" | "routineId" | "carryOn"> {
  said: string;
  answer: string | null;
  /** Its latest steps, while it's at work. */
  steps: RunEvent[];
  /** Requests that wait for you, its questions, and messages it sent before it was done. */
  items: InboxItem[];
  /** What you sent along, and what the agent attached. */
  pictures: ReturnType<typeof shown>;
}

/** One conversation, oldest message first. Null if there's none with that id in the app. */
export function readChat(db: Db, id: string): { id: string; title: string; unread: boolean; turns: Turn[] } | null {
  const runs = inApp(id) ? db.runsInThread(id).reverse() : [];
  if (!runs.length) return null;
  const items = db.inboxInThread(id);
  const turns = runs.map((run): Turn => {
    const { status, notBefore, createdAt, startedAt, endedAt, error, changes, tokensIn, tokensOut } = run;
    return {
      id: run.id, routineId: run.routineId, carryOn: run.carryOn, provider: run.provider, status, notBefore, createdAt, startedAt, endedAt, error, changes, tokensIn, tokensOut,
      said: said(run),
      answer: run.summary,
      steps: endedAt ? [] : db.events(run.id).filter((e) => STEPS.includes(e.kind)).slice(-STEPS_SHOWN),
      // Changed files have a place of their own there.
      items: items.filter((i) => i.runId === run.id && i.kind !== "changes" && (i.answer === "pending" || i.kind === "question" || i.kind === "message")),
      pictures: shown(db.pictures({ runs: [run.id] })),
    };
  });
  return { id, title: title(runs[0]), unread: unseen(items).length > 0, turns };
}

/** Passes on what you wrote, in a new conversation if there's no id. Returns the conversation's id. */
export function sayInChat({ db, routines, runner }: TalkDeps, id: string | null, message: string, pictures: string[] = []): string {
  const text = message.trim() || (pictures.length ? onlyPictures(pictures.length) : "");
  if (!text) throw new ValidationError(["Write something first."]);
  if (text.length > LONGEST) throw new ValidationError([`That's more than ${LONGEST.toLocaleString("en-US")} characters. Save it as a file and say where it is.`]);
  if (id !== null && !readChat(db, id)) throw new ValidationError(["That chat doesn't exist any more."]);

  // If the agent asked something and is waiting for it, this is the answer, as on Discord.
  const question = id !== null && db.inboxInThread(id).find((i) => i.kind === "question" && i.answer === "pending" && !db.run(i.runId)!.endedAt);
  if (question) {
    if (text.length > LONGEST_ANSWER) throw new ValidationError([`Your answer to the pending question is limited to ${LONGEST_ANSWER.toLocaleString("en-US")} characters.`]);
    const all: Question[] = JSON.parse(question.questions!);
    if (runner.respond(question.id, all.map(() => ({ chosen: [], other: text })), pictures)) {
      runner.emit("change");
      return id!;
    }
  }
  if (runner.paused) throw new ValidationError(["Everything is paused. Resume first."]);
  const thread = id ?? `${APP_CHAT}${randomBytes(6).toString("hex")}`;
  runner.chat(askRoutine(db, routines), thread, text, pictures);
  return thread;
}

/** Stops what the agent is doing in a conversation, and what you wrote there that it hasn't started on. */
export async function stopChat({ db, runner }: TalkDeps, id: string): Promise<void> {
  if (!inApp(id)) return;
  // The last one first, so that none of them starts because the one before it stopped.
  for (const run of db.activeRuns().filter((r) => r.thread === id).reverse()) await runner.stop(run.id);
}

/** You've seen it there, so it isn't new in your inbox any more. */
export function markChatRead(db: Db, id: string): void {
  if (inApp(id)) for (const item of unseen(db.inboxInThread(id))) db.markRead(item.id);
}
