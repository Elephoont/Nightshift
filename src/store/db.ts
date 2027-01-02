import { randomUUID } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Picture } from "../pictures.ts";
import type { FileChange, Idea, IdeaStatus, InboxItem, InboxKind, Run, RunEvent, RunEventKind, Trigger } from "../types.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, routineId TEXT NOT NULL, routineName TEXT NOT NULL, trigger TEXT NOT NULL, status TEXT NOT NULL,
  model TEXT NOT NULL, createdAt INTEGER NOT NULL, startedAt INTEGER, endedAt INTEGER,
  headline TEXT, summary TEXT, error TEXT, needsUser INTEGER NOT NULL DEFAULT 0,
  tokensIn INTEGER NOT NULL DEFAULT 0, tokensOut INTEGER NOT NULL DEFAULT 0,
  tokensCached INTEGER NOT NULL DEFAULT 0, toolCalls INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0,
  sessionId TEXT, folder TEXT, continues TEXT, reply TEXT, cause TEXT,
  tries INTEGER NOT NULL DEFAULT 0, notBefore INTEGER, carryOn INTEGER NOT NULL DEFAULT 0, unreached INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS runs_routine ON runs (routineId, createdAt);
CREATE INDEX IF NOT EXISTS runs_created ON runs (createdAt);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, runId TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, detail TEXT
);
CREATE INDEX IF NOT EXISTS events_run ON events (runId, id);
CREATE TABLE IF NOT EXISTS inbox (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, runId TEXT NOT NULL, routineId TEXT NOT NULL, routineName TEXT NOT NULL,
  at INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, readAt INTEGER, answer TEXT, always TEXT, about TEXT
);
CREATE TABLE IF NOT EXISTS replies (
  id INTEGER PRIMARY KEY, routineId TEXT NOT NULL, at INTEGER NOT NULL, about TEXT NOT NULL, text TEXT NOT NULL, usedBy TEXT
);
CREATE TABLE IF NOT EXISTS schedules (
  routineId TEXT PRIMARY KEY, schedule TEXT NOT NULL, checkedAt INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pauses (
  routineId TEXT PRIMARY KEY, at INTEGER NOT NULL, reason TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS changes (
  runId TEXT NOT NULL, path TEXT NOT NULL, kind TEXT NOT NULL, hash TEXT, was TEXT, diff TEXT, flag TEXT, PRIMARY KEY (runId, path)
);
CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY, channelId TEXT NOT NULL, inboxId INTEGER, runId TEXT, text TEXT NOT NULL, open INTEGER NOT NULL, at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS controls (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, runId TEXT NOT NULL, byName TEXT NOT NULL, routineId TEXT NOT NULL, routineName TEXT NOT NULL,
  kind TEXT NOT NULL, words TEXT NOT NULL, was TEXT, became TEXT, trash TEXT, undoneAt INTEGER
);
CREATE TABLE IF NOT EXISTS ideas (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, title TEXT NOT NULL, about TEXT NOT NULL, status TEXT NOT NULL,
  routineId TEXT, byRun TEXT, byName TEXT, takenBy TEXT, takenName TEXT, runId TEXT, note TEXT, changedAt INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pictures (
  id TEXT PRIMARY KEY, at INTEGER NOT NULL, type TEXT NOT NULL, bytes INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
  name TEXT NOT NULL, fromUser INTEGER NOT NULL, routineId TEXT, runId TEXT, replyId INTEGER, note TEXT, goneAt INTEGER
);
CREATE INDEX IF NOT EXISTS pictures_run ON pictures (runId);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

/** Columns added since the first version, by table, so an older database gets them too. */
const ADDED: Record<string, Record<string, string>> = {
  runs: { copy: "TEXT", project: "TEXT", changes: "TEXT", thread: "TEXT", provider: "TEXT", quotaWait: "TEXT", waitFor: "TEXT", added: "TEXT", rating: "TEXT" },
  ideas: { rating: "TEXT", rank: "INTEGER", queuedAt: "INTEGER", startedRun: "TEXT", needs: "TEXT" },
  inbox: { questions: "TEXT", response: "TEXT" },
  events: { agent: "TEXT" },
};

const RUN_FIELDS = new Set<keyof Run>([
  "status", "model", "startedAt", "endedAt", "headline", "summary", "error",
  "needsUser", "tokensIn", "tokensOut", "tokensCached", "toolCalls", "blocked", "sessionId", "folder", "tries", "notBefore", "carryOn", "unreached",
  "copy", "project", "changes", "continues", "provider", "quotaWait", "waitFor", "added", "rating",
]);

const IDEA_FIELDS = ["title", "about", "status", "routineId", "takenBy", "takenName", "runId", "note", "rating", "needs"] as const;
/** The place after all others in your order of ideas. */
const LAST_RANK = "(SELECT COALESCE(MAX(rank), 0) + 1 FROM ideas)";

const toRun = (row: any): Run => ({ ...row, needsUser: !!row.needsUser, carryOn: !!row.carryOn, unreached: !!row.unreached });

const toPicture = (row: any): Picture => ({ ...row, fromUser: !!row.fromUser });

/** What a run used, and when it started. */
export type Spent = Pick<Run, "routineId" | "routineName" | "trigger" | "tokensIn" | "tokensOut" | "tokensCached"> & { at: number };

export interface Reply {
  id: number;
  at: number;
  about: string;
  text: string;
}

/** Something sent to you on Discord. It's open while it has buttons that wait for you. */
export interface Post {
  id: string;
  channelId: string;
  inboxId: number | null;
  runId: string | null;
  text: string;
  open: boolean;
}

/** A change that an agent made to a routine, with what it takes to undo it (see control.ts). */
export interface Control {
  id: number;
  at: number;
  runId: string;
  /** The routine whose agent did it. */
  byName: string;
  routineId: string;
  routineName: string;
  /** "resumed" is after Nightshift had paused it by itself. */
  kind: "created" | "changed" | "deleted" | "resumed";
  words: string;
  /** The whole routine before and after it, as JSON. For "resumed", "was" is why it was paused. For "deleted", "became" is that, if it was. */
  was: string | null;
  became: string | null;
  /** Where a deleted one is in the trash folder. */
  trash: string | null;
  undoneAt: number | null;
}

export class Db {
  readonly #db: DatabaseSync;

  constructor(file: string) {
    this.#db = new DatabaseSync(file);
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 3000;");
    const isNew = !this.#get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'");
    this.#db.exec(SCHEMA);
    // A new installation is never the main one by itself. One from before there were roles is asked (see role.ts).
    if (isNew) this.setSetting("role", "use");
    for (const [table, columns] of Object.entries(ADDED)) {
      const existing = this.#all<{ name: string }>(`PRAGMA table_info(${table})`).map((c) => c.name);
      for (const [name, type] of Object.entries(columns)) if (!existing.includes(name)) this.#db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
    // Ideas from before there was an order, or from an older version that was put back for a while, keep the one they showed.
    for (const { id } of this.#all<{ id: number }>("SELECT id FROM ideas WHERE rank IS NULL AND status IN ('open', 'taken') ORDER BY changedAt DESC, id DESC")) this.#run(`UPDATE ideas SET rank = ${LAST_RANK} WHERE id = ?`, id);
  }

  close(): void {
    this.#db.close();
  }

  #all<T>(sql: string, ...args: SQLInputValue[]): T[] {
    return this.#db.prepare(sql).all(...args) as T[];
  }

  #get<T>(sql: string, ...args: SQLInputValue[]): T | undefined {
    return this.#db.prepare(sql).get(...args) as T | undefined;
  }

  #run(sql: string, ...args: SQLInputValue[]): number {
    return Number(this.#db.prepare(sql).run(...args).lastInsertRowid);
  }

  // Runs

  addRun(run: { routineId: string; routineName: string; trigger: Trigger; model: string; continues?: string; reply?: string; cause?: string; thread?: string; rating?: string }): Run {
    const id = randomUUID();
    this.#run(
      "INSERT INTO runs (id, routineId, routineName, trigger, status, model, createdAt, continues, reply, cause, thread, rating) VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?)",
      id, run.routineId, run.routineName, run.trigger, run.model, Date.now(), run.continues ?? null, run.reply ?? null, run.cause ?? null, run.thread ?? null, run.rating ?? null,
    );
    return this.run(id)!;
  }

  /** What was said in one conversation, on Discord or in the app. Newest first. */
  runsInThread(thread: string): Run[] {
    return this.#all("SELECT * FROM runs WHERE thread = ? ORDER BY createdAt DESC, rowid DESC", thread).map(toRun);
  }

  /** Conversations whose name begins like this, with their first and last message. The one you wrote in last comes first. */
  threads(prefix: string, limit: number): { first: Run; last: Run }[] {
    const at = (row: number) => toRun(this.#get("SELECT * FROM runs WHERE rowid = ?", row));
    return this.#all<{ a: number; b: number }>("SELECT MIN(rowid) a, MAX(rowid) b FROM runs WHERE substr(thread, 1, ?) = ? GROUP BY thread ORDER BY b DESC LIMIT ?", prefix.length, prefix, limit).map(({ a, b }) => ({ first: at(a), last: at(b) }));
  }

  /** Everything in your inbox that came from one conversation. Oldest first. */
  inboxInThread(thread: string): InboxItem[] {
    return this.#all("SELECT inbox.* FROM inbox JOIN runs ON runs.id = inbox.runId WHERE runs.thread = ? ORDER BY inbox.id", thread);
  }

  run(id: string): Run | null {
    const row = this.#get("SELECT * FROM runs WHERE id = ?", id);
    return row ? toRun(row) : null;
  }

  updateRun(id: string, change: Partial<Run>): void {
    const keys = Object.keys(change).filter((k) => RUN_FIELDS.has(k as keyof Run)) as (keyof Run)[];
    if (!keys.length) return;
    const values = keys.map((k) => (typeof change[k] === "boolean" ? Number(change[k]) : (change[k] as SQLInputValue)));
    this.#run(`UPDATE runs SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`, ...values, id);
  }

  recentRuns(limit = 100): Run[] {
    return this.#all("SELECT * FROM runs ORDER BY createdAt DESC, rowid DESC LIMIT ?", limit).map(toRun);
  }

  /** A page of the runs that fit, newest first, and how many fit in all. */
  findRuns(f: { routineId?: string; statuses?: readonly string[]; provider?: string; from?: number; to?: number }, limit: number, offset: number): { runs: Run[]; total: number } {
    const rules: [string, SQLInputValue[]][] = [];
    if (f.routineId) rules.push(["routineId = ?", [f.routineId]]);
    if (f.statuses) rules.push([`status IN (${f.statuses.map(() => "?").join(",")})`, [...f.statuses]]);
    if (f.provider) rules.push(["provider = ?", [f.provider]]);
    if (f.from !== undefined) rules.push(["createdAt >= ?", [f.from]]);
    if (f.to !== undefined) rules.push(["createdAt < ?", [f.to]]);
    const where = rules.length ? ` WHERE ${rules.map(([sql]) => sql).join(" AND ")}` : "";
    const values = rules.flatMap(([, v]) => v);
    return {
      runs: this.#all(`SELECT * FROM runs${where} ORDER BY createdAt DESC, rowid DESC LIMIT ? OFFSET ?`, ...values, limit, offset).map(toRun),
      total: this.#get<{ n: number }>(`SELECT COUNT(*) n FROM runs${where}`, ...values)!.n,
    };
  }

  activeRuns(): Run[] {
    return this.#all("SELECT * FROM runs WHERE status IN ('queued','running','waiting') ORDER BY createdAt, rowid").map(toRun);
  }

  /** Newest first. */
  runsEndedSince(at: number): Run[] {
    return this.#all("SELECT * FROM runs WHERE endedAt >= ? ORDER BY createdAt DESC, rowid DESC", at).map(toRun);
  }

  /** The newest reply that carried on this run, if there is one. */
  continuationOf(runId: string): Run | null {
    const row = this.#get("SELECT * FROM runs WHERE continues = ? ORDER BY createdAt DESC, rowid DESC LIMIT 1", runId);
    return row ? toRun(row) : null;
  }

  runsOf(routineId: string, limit: number): Run[] {
    return this.#all("SELECT * FROM runs WHERE routineId = ? ORDER BY createdAt DESC, rowid DESC LIMIT ?", routineId, limit).map(toRun);
  }

  /** When it last started for this reason, or 0. */
  lastStart(routineId: string, trigger: Trigger): number {
    return this.#get<{ at: number | null }>("SELECT MAX(createdAt) at FROM runs WHERE routineId = ? AND trigger = ?", routineId, trigger)?.at ?? 0;
  }

  /** Tokens used since local midnight. */
  tokensToday(): number {
    const midnight = new Date().setHours(0, 0, 0, 0);
    return this.#get<{ n: number }>("SELECT COALESCE(SUM(tokensIn + tokensOut), 0) n FROM runs WHERE startedAt >= ?", midnight)!.n;
  }

  /** How many runs started since local midnight finished or didn't (matching RUN_KINDS in server.ts). */
  runsToday(now = Date.now()): { finished: number; trouble: number } {
    const midnight = new Date(now).setHours(0, 0, 0, 0);
    const row = this.#get<{ finished: number; trouble: number }>(
      "SELECT COALESCE(SUM(status = 'succeeded'), 0) finished, COALESCE(SUM(status IN ('failed','limit','interrupted')), 0) trouble FROM runs WHERE createdAt >= ?",
      midnight,
    )!;
    return { finished: row.finished, trouble: row.trouble };
  }

  spentSince(at: number): Spent[] {
    return this.#all("SELECT routineId, routineName, trigger, startedAt at, tokensIn, tokensOut, tokensCached FROM runs WHERE startedAt >= ? ORDER BY startedAt", at);
  }

  /** When this routine first ran, or any of them. */
  firstRun(routineId: string | null = null): number | null {
    return this.#get<{ at: number | null }>("SELECT MIN(startedAt) at FROM runs WHERE ? IS NULL OR routineId = ?", routineId, routineId)!.at;
  }

  /** Every conversation that was a run and not yours. */
  sessionIds(): string[] {
    return this.#all<{ id: string }>("SELECT DISTINCT sessionId id FROM runs WHERE sessionId IS NOT NULL").map((r) => r.id);
  }

  /** Runs that worked in this copy. */
  runsIn(copy: string): Run[] {
    return this.#all("SELECT * FROM runs WHERE copy = ?", copy).map(toRun);
  }

  /** The copies that are still needed: a run uses them, or you haven't decided about their changes. */
  copiesInUse(): string[] {
    return this.#all<{ copy: string }>("SELECT DISTINCT copy FROM runs WHERE copy IS NOT NULL AND (changes = 'pending' OR status IN ('queued','running','waiting'))").map((r) => r.copy);
  }

  saveChanges(runId: string, changes: FileChange[]): void {
    this.#db.exec("BEGIN");
    try {
      for (const c of changes) this.#run("INSERT OR REPLACE INTO changes (runId, path, kind, hash, was, diff, flag) VALUES (?, ?, ?, ?, ?, ?, ?)", runId, c.path, c.kind, c.hash, c.was, c.diff, c.flag);
      this.#db.exec("COMMIT");
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
  }

  changes(runId: string): FileChange[] {
    return this.#all("SELECT path, kind, hash, was, diff, flag FROM changes WHERE runId = ? ORDER BY path", runId);
  }

  /** Drops the logs of old runs and what you've read of the inbox. Results and reports stay. */
  cleanUp(before: number): void {
    this.#run("DELETE FROM events WHERE runId IN (SELECT id FROM runs WHERE endedAt < ?)", before);
    this.#run("DELETE FROM changes WHERE runId IN (SELECT id FROM runs WHERE endedAt < ? AND changes IS NOT 'pending')", before);
    this.#run("DELETE FROM inbox WHERE at < ? AND readAt IS NOT NULL AND answer IS NOT 'pending'", before);
    this.#run("DELETE FROM posts WHERE at < ? AND open = 0", before);
  }

  // Run log

  /** "agent" is the subagent that did it, if it wasn't the run itself. */
  addEvent(runId: string, kind: RunEventKind, text: string, detail: string | null = null, agent: string | null = null): void {
    this.#run("INSERT INTO events (runId, at, kind, text, detail, agent) VALUES (?, ?, ?, ?, ?, ?)", runId, Date.now(), kind, text, detail, agent);
  }

  events(runId: string): RunEvent[] {
    return this.#all("SELECT * FROM events WHERE runId = ? ORDER BY id", runId);
  }

  // Inbox

  addInbox(run: Run | null, kind: InboxKind, title: string, body: string, more: Partial<Pick<InboxItem, "answer" | "always" | "about" | "questions">> = {}): number {
    return this.#run(
      "INSERT INTO inbox (kind, runId, routineId, routineName, at, title, body, answer, always, about, questions) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      kind, run?.id ?? "", run?.routineId ?? "", run?.routineName ?? "", Date.now(), title, body, more.answer ?? null, more.always ?? null, more.about ?? null, more.questions ?? null,
    );
  }

  /** Saves your answer to a question. Returns false if it was already answered. */
  respond(id: number, response: string): boolean {
    return this.#db.prepare("UPDATE inbox SET answer = 'allowed', response = ?, readAt = ? WHERE id = ? AND answer = 'pending'").run(response, Date.now(), id).changes === 1;
  }

  /**
   * Drops the questions that earlier runs of a routine still wait for, because a newer run asks again. Only in the
   * same conversation, or outside of any if there's no thread, because others are about something else.
   */
  expireQuestions(routineId: string, thread: string | null): void {
    this.#run("UPDATE inbox SET answer = 'expired', readAt = ? WHERE kind = 'question' AND routineId = ? AND answer = 'pending' AND runId IN (SELECT id FROM runs WHERE endedAt IS NOT NULL AND thread IS ?)", Date.now(), routineId, thread);
  }

  /** The same for updates of Nightshift. A newer one takes the place of all others. */
  expireUpdates(routineId: string): void {
    this.#run("UPDATE inbox SET answer = 'expired', readAt = ? WHERE kind = 'update' AND routineId = ? AND answer = 'pending' AND runId IN (SELECT id FROM runs WHERE endedAt IS NOT NULL)", Date.now(), routineId);
  }

  inbox(limit = 100): InboxItem[] {
    // Anything waiting for your answer always shows, however old.
    return this.#all("SELECT * FROM inbox ORDER BY answer IS 'pending' DESC, id DESC LIMIT ?", limit);
  }

  inboxItem(id: number): InboxItem | null {
    return this.#get<InboxItem>("SELECT * FROM inbox WHERE id = ?", id) ?? null;
  }

  markRead(id: number | "all"): void {
    if (id === "all") this.#run("UPDATE inbox SET readAt = ? WHERE readAt IS NULL AND answer IS NOT 'pending'", Date.now());
    else this.#run("UPDATE inbox SET readAt = ? WHERE id = ? AND readAt IS NULL", Date.now(), id);
  }

  /** Returns false if it was already answered, so two clicks can't both count. */
  answer(id: number, answer: "allowed" | "denied" | "expired"): boolean {
    return this.#db.prepare("UPDATE inbox SET answer = ?, readAt = ? WHERE id = ? AND answer = 'pending'").run(answer, Date.now(), id).changes === 1;
  }

  pendingApprovals(runId?: string): InboxItem[] {
    return this.#all<InboxItem>("SELECT * FROM inbox WHERE kind = 'approval' AND answer = 'pending'").filter((i) => !runId || i.runId === runId);
  }

  /** The unanswered question about the files a run changed. */
  pendingChanges(runId: string): InboxItem | null {
    return this.#get<InboxItem>("SELECT * FROM inbox WHERE kind = 'changes' AND answer = 'pending' AND runId = ?", runId) ?? null;
  }

  /** The unanswered request to approve a routine that an agent created. */
  pendingProposal(routineId: string): InboxItem | null {
    return this.#get<InboxItem>("SELECT * FROM inbox WHERE kind = 'proposal' AND answer = 'pending' AND about = ?", routineId) ?? null;
  }

  newestInbox(): number {
    return this.#get<{ id: number | null }>("SELECT MAX(id) id FROM inbox")?.id ?? 0;
  }

  /** Oldest first. */
  inboxAfter(id: number): InboxItem[] {
    return this.#all("SELECT * FROM inbox WHERE id > ? ORDER BY id", id);
  }

  // What was sent to Discord

  addPost(p: Post): void {
    this.#run("INSERT OR REPLACE INTO posts (id, channelId, inboxId, runId, text, open, at) VALUES (?, ?, ?, ?, ?, ?, ?)", p.id, p.channelId, p.inboxId, p.runId, p.text, Number(p.open), Date.now());
  }

  post(id: string): Post | null {
    return this.#get<Post>("SELECT * FROM posts WHERE id = ?", id) ?? null;
  }

  openPosts(): Post[] {
    return this.#all("SELECT * FROM posts WHERE open = 1 ORDER BY at");
  }

  closePost(id: string): void {
    this.#run("UPDATE posts SET open = 0 WHERE id = ?", id);
  }

  // Replies to a routine, delivered with its next run

  addReply(routineId: string, about: string, text: string): number {
    return this.#run("INSERT INTO replies (routineId, at, about, text) VALUES (?, ?, ?, ?)", routineId, Date.now(), about, text);
  }

  unusedReplies(routineId: string): Reply[] {
    return this.#all("SELECT id, at, about, text FROM replies WHERE routineId = ? AND usedBy IS NULL ORDER BY id", routineId);
  }

  /** Called once a run has finished, so replies aren't lost if it crashes first. */
  useReplies(replies: Reply[], runId: string): void {
    for (const r of replies) this.#run("UPDATE replies SET usedBy = ? WHERE id = ?", runId, r.id);
  }

  // Pictures in conversations (see pictures.ts)

  addPicture(p: Picture): void {
    this.#run(
      "INSERT INTO pictures (id, at, type, bytes, width, height, name, fromUser, routineId, runId, replyId, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      p.id, p.at, p.type, p.bytes, p.width, p.height, p.name, Number(p.fromUser), p.routineId, p.runId, p.replyId, p.note,
    );
  }

  picture(id: string): Picture | null {
    const row = this.#get("SELECT * FROM pictures WHERE id = ?", id);
    return row ? toPicture(row) : null;
  }

  updatePicture(id: string, change: Partial<Pick<Picture, "routineId" | "runId" | "replyId" | "note" | "goneAt">>): void {
    const keys = (["routineId", "runId", "replyId", "note", "goneAt"] as const).filter((k) => change[k] !== undefined);
    if (keys.length) this.#run(`UPDATE pictures SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`, ...keys.map((k) => change[k]!), id);
  }

  removePicture(id: string): void {
    this.#run("DELETE FROM pictures WHERE id = ?", id);
  }

  /** Those of these runs, also in notes that they read, and of these notes. Oldest first. */
  pictures({ runs, replies = [] }: { runs: string[]; replies?: number[] }): Picture[] {
    const [these, those] = [JSON.stringify(runs), JSON.stringify(replies)];
    return this.#all(
      "SELECT * FROM pictures WHERE runId IN (SELECT value FROM json_each(?)) OR replyId IN (SELECT value FROM json_each(?)) OR replyId IN (SELECT id FROM replies WHERE usedBy IN (SELECT value FROM json_each(?))) ORDER BY at, rowid",
      these, those, these,
    ).map(toPicture);
  }

  /** Every one, and whether what it belonged to is gone. */
  allPictures(): (Picture & { orphan: boolean })[] {
    return this.#all<any>("SELECT *, (runId IS NOT NULL AND runId NOT IN (SELECT id FROM runs)) OR (replyId IS NOT NULL AND replyId NOT IN (SELECT id FROM replies)) orphan FROM pictures").map((row) => ({ ...toPicture(row), orphan: !!row.orphan }));
  }

  // Schedule bookkeeping

  schedule(routineId: string): { schedule: string; checkedAt: number } | null {
    return this.#get("SELECT schedule, checkedAt FROM schedules WHERE routineId = ?", routineId) ?? null;
  }

  setSchedule(routineId: string, schedule: string, checkedAt: number): void {
    this.#run("INSERT OR REPLACE INTO schedules (routineId, schedule, checkedAt) VALUES (?, ?, ?)", routineId, schedule, checkedAt);
  }

  clearSchedule(routineId: string): void {
    this.#run("DELETE FROM schedules WHERE routineId = ?", routineId);
  }

  pause(routineId: string, reason: string): void {
    this.#run("INSERT OR REPLACE INTO pauses (routineId, at, reason) VALUES (?, ?, ?)", routineId, Date.now(), reason);
  }

  unpause(routineId: string): void {
    this.#run("DELETE FROM pauses WHERE routineId = ?", routineId);
  }

  pauseOf(routineId: string): { at: number; reason: string } | null {
    return this.#get("SELECT at, reason FROM pauses WHERE routineId = ?", routineId) ?? null;
  }

  // What agents changed about routines

  addControl(c: Omit<Control, "id" | "at" | "undoneAt">): number {
    return this.#run(
      "INSERT INTO controls (at, runId, byName, routineId, routineName, kind, words, was, became, trash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      Date.now(), c.runId, c.byName, c.routineId, c.routineName, c.kind, c.words, c.was, c.became, c.trash,
    );
  }

  control(id: number): Control | null {
    return this.#get<Control>("SELECT * FROM controls WHERE id = ?", id) ?? null;
  }

  /** Newest first. */
  controls(limit: number): Control[] {
    return this.#all("SELECT * FROM controls ORDER BY id DESC LIMIT ?", limit);
  }

  undoControl(id: number): void {
    this.#run("UPDATE controls SET undoneAt = ? WHERE id = ?", Date.now(), id);
  }

  // The ideas board

  addIdea(i: Pick<Idea, "title" | "about" | "status" | "routineId" | "byRun" | "byName" | "rating"> & { needs?: string | null }): number {
    const now = Date.now();
    return this.#run(`INSERT INTO ideas (at, title, about, status, routineId, byRun, byName, rating, needs, changedAt, rank) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${i.status === "open" ? LAST_RANK : "NULL"})`, now, i.title, i.about, i.status, i.routineId, i.byRun, i.byName, i.rating, i.needs ?? null, now);
  }

  idea(id: number): Idea | null {
    return this.#get<Idea>("SELECT * FROM ideas WHERE id = ?", id) ?? null;
  }

  /** Open ones in your order. Of the others, what changed last comes first. */
  ideas(): Idea[] {
    return this.#all("SELECT * FROM ideas ORDER BY CASE WHEN status = 'open' THEN rank END, changedAt DESC, id DESC");
  }

  /**
   * Changes one that still has this status. Returns false if it hasn't, so two routines can't both take it. One that
   * isn't open any more leaves the queue, and one that you open anew goes to the end of your order.
   */
  changeIdea(id: number, from: IdeaStatus, change: Partial<Idea>): boolean {
    const keys = IDEA_FIELDS.filter((k) => change[k] !== undefined);
    const more = [...(change.status && change.status !== "open" ? ["queuedAt = NULL"] : []), ...(change.status === "open" && from !== "open" && from !== "taken" ? [`rank = ${LAST_RANK}`] : [])];
    return this.#db.prepare(`UPDATE ideas SET ${[...[...keys, "changedAt"].map((k) => `${k} = ?`), ...more].join(", ")} WHERE id = ? AND status = ?`).run(...keys.map((k) => change[k] as SQLInputValue), Date.now(), id, from).changes === 1;
  }

  /** Gives an open idea another place, without counting that as a change to it. */
  rankIdea(id: number, rank: number): void {
    this.#run("UPDATE ideas SET rank = ? WHERE id = ?", rank, id);
  }

  /** Notes which ideas have to be done before one, without counting that as a change to it. */
  setNeeds(id: number, needs: string | null): void {
    this.#run("UPDATE ideas SET needs = ? WHERE id = ?", needs, id);
  }

  /** Queues an open idea, or takes it out. Returns false if it was like that already or isn't open, so two clicks can't both count. */
  queueIdea(id: number, queued: boolean): boolean {
    return this.#db.prepare(`UPDATE ideas SET queuedAt = ? WHERE id = ? AND status = 'open' AND queuedAt IS ${queued ? "NULL" : "NOT NULL"}`).run(queued ? Date.now() : null, id).changes === 1;
  }

  /** Notes the run that was started for an idea, which takes it out of the queue. Returns false if it isn't open any more. */
  startIdea(id: number, runId: string): boolean {
    return this.#db.prepare("UPDATE ideas SET queuedAt = NULL, startedRun = ? WHERE id = ? AND status = 'open'").run(runId, id).changes === 1;
  }

  /** Forgets that run, because you've opened the idea anew. */
  forgetIdeaRun(id: number): void {
    this.#run("UPDATE ideas SET startedRun = NULL WHERE id = ?", id);
  }

  removeIdea(id: number): void {
    this.#run("DELETE FROM ideas WHERE id = ?", id);
  }

  /** Opens what a routine had taken, because it's gone. */
  freeIdeas(routineId: string): void {
    this.#run("UPDATE ideas SET status = 'open', takenBy = NULL, takenName = NULL, runId = NULL, changedAt = ? WHERE status = 'taken' AND takenBy = ?", Date.now(), routineId);
  }

  /** The unanswered request to approve an idea. */
  pendingIdea(id: number): InboxItem | null {
    return this.#get<InboxItem>("SELECT * FROM inbox WHERE kind = 'idea' AND answer = 'pending' AND about = ?", String(id)) ?? null;
  }

  transaction(write: () => void): void {
    this.#run("BEGIN IMMEDIATE");
    try {
      write();
      this.#run("COMMIT");
    } catch (error) {
      this.#run("ROLLBACK");
      throw error;
    }
  }

  // Settings

  setting(key: string): string | null {
    return this.#get<{ value: string }>("SELECT value FROM settings WHERE key = ?", key)?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.#run("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", key, value);
  }
}
