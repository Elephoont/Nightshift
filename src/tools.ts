// The tools a running agent can call, served to it over MCP (JSON-RPC on HTTP).
import { MODELS, type Wanted } from "./create.ts";
import { DIFFICULTIES, MEANING } from "./difficulty.ts";
import { ATTACHED_PER_RUN, MOST_PICTURES, type PictureData } from "./pictures.ts";
import { APPROVE_TOOL } from "./policy.ts";
import { parseQuestions } from "./questions.ts";
import { ValidationError } from "./store/validate.ts";
import type { Question } from "./types.ts";

export interface Tool {
  name: string;
  description: string;
  inputSchema: object;
  /** Throws a ValidationError for something the agent can put right. */
  run(args: any): Promise<string> | string;
}

/** What a tool gives back if that's more than words. */
export interface WithImage {
  text: string;
  /** In base64. */
  image?: PictureData;
  /** The rest, if there are several. */
  more?: PictureData[];
}
export type Output = string | WithImage;

/** A tool that can also show something. */
export interface ShowingTool extends Omit<Tool, "run"> {
  run(args: any): Promise<Output>;
}

export interface RunTools {
  /** The browser's (see browser.ts). Missing unless it's turned on for this routine. */
  browser?: ShowingTool[];
  addMemory(note: string): void;
  replaceMemory(content: string): void;
  /** Lists files, or searches them when there's text to look for. */
  search(query: { folder: string | null; pattern: string | null; text: string | null }): Promise<string>;
  finish(report: { headline: string; summary: string; needsUser: boolean }): void;
  /** What its connections add (see connections.ts). */
  connected: Tool[];
  /** Creates a routine and says what happens to it next. Missing unless this routine may do that. */
  create?(wanted: Wanted): string;
  /** The routines this one has created. */
  created?(): string;
  /** Asks the user, and waits for the answer. */
  ask?(questions: Question[]): Promise<Output>;
  /** Shows pictures of its own conversation, by id. Missing if there are none, or if its model can't see them. */
  view?(ids: string[]): Output;
  /** Copies a picture file into the conversation, for the user. */
  attach?(file: string, description: string): string;
  /** Tells the user something before the run is over. */
  message?(title: string, text: string): string;
  /** Installs a new version of Nightshift, or asks the user to. Missing unless this routine may do that. */
  update?(notes: string): string;
  /** Starts another routine, now or once the 5-hour limit starts again. Missing unless this routine may start any. */
  start?(name: string, note: string, wait: boolean, about: StartedFor): string;
  /** Has its task count as harder from the next try on. Missing if it has no rating that can be raised. */
  raise?(difficulty: string, why: string): string;
  /** How much of your plan is used. */
  plan?(): string | Promise<string>;
}

/** What an agent says about the work that it starts a routine for. All of it can be left out. */
export interface StartedFor {
  idea: number | null;
  difficulty: string | null;
  why: string | null;
}

/** Answers a permission prompt. */
export type Gate = (args: unknown) => Promise<string>;

/** For a program that doesn't ask by itself: every call goes through here, also of the tools below. */
export interface Hands {
  tools: Omit<Tool, "run">[];
  /** The only ones of the tools below that are on offer. All of them if it's left out. */
  only?: string[];
  /** Asks, and only then does it. "own" runs one of the tools below. */
  call(name: string, args: unknown, own: () => Promise<Output>): Promise<{ ok: boolean } & WithImage>;
}

/** An answer the way MCP wants it. */
const contentOf = (output: Output): object[] => {
  const { text, image, more = [] }: WithImage = typeof output === "string" ? { text: output } : output;
  return [{ type: "text", text }, ...(image ? [image, ...more] : []).map((i) => ({ type: "image", ...i }))];
};

export const text = (description: string) => ({ type: "string", description });

const WHERE = {
  folder: text("Folder to look in. Leave out for the working folder."),
  pattern: text("Only files matching this, such as *.ts or src/**/*.cs."),
};

const TOOLS = [
  {
    name: "list_files",
    description: "List the files you may read in a folder and the folders inside it.",
    inputSchema: { type: "object", properties: WHERE },
  },
  {
    name: "search_files",
    description: "Search inside the files you may read. Returns matching lines with their file and line number.",
    inputSchema: { type: "object", properties: { text: text("A regular expression. Upper and lower case are treated the same."), ...WHERE }, required: ["text"] },
  },
  {
    name: "add_memory",
    description: "Save one short fact for future runs of this routine. It's dated for you.",
    inputSchema: { type: "object", properties: { note: text("One fact, in a sentence or two.") }, required: ["note"] },
  },
  {
    name: "replace_memory",
    description: "Rewrite this routine's whole memory. Include everything worth keeping, because the old text is replaced.",
    inputSchema: { type: "object", properties: { content: text("The full new memory, in Markdown.") }, required: ["content"] },
  },
  {
    name: "finish_run",
    description: "Report the result of this run. Call it once, as your last step.",
    inputSchema: {
      type: "object",
      properties: {
        headline: text("The result in one line, under 100 characters."),
        summary: text("The full report, in Markdown."),
        needs_user: { type: "boolean", description: "True only if the user has to decide or do something." },
      },
      required: ["headline", "summary", "needs_user"],
    },
  },
];

const CREATE_TOOLS = [
  {
    name: "create_routine",
    description: "Create another routine that runs by itself later. It works in the same folder as you and never gets more access than you have. Only use this when your task or the user asks for it, or when the same work clearly needs doing regularly.",
    inputSchema: {
      type: "object",
      properties: {
        name: text("A short name that says what it does."),
        instructions: text("What it should do each time. Its agent sees only this and its own memory, not your conversation, so include everything it needs."),
        why: text("Why it's worth having, in a sentence or two. The user reads this when deciding."),
        schedule: text("When to run, as a five-part cron expression in local time, such as 0 9 * * MON. Once an hour at most. Leave out to have the user start it by hand."),
        after_me: { type: "boolean", description: "True to start it each time you finish. It gets your report." },
        read_only: { type: "boolean", description: "True if it doesn't need to change files or run commands." },
        model: text(`Another model: ${MODELS.join(", ")}. Leave out to use the same one as you.`),
      },
      required: ["name", "instructions", "why"],
    },
  },
  {
    name: "list_routines",
    description: "List the routines you've created, with their state and latest result. Check this before you create one.",
    inputSchema: { type: "object", properties: {} },
  },
];

const ASK = {
  name: "ask_user",
  description: "Ask the user up to 4 questions with answers to pick from, and wait for what they say. They get it in their inbox and can always write something else. Waiting can take long, so only ask what you can't find out yourself and what changes what you do next. Ask everything at once. Put the answer you'd recommend first.",
  inputSchema: {
    type: "object",
    properties: {
      questions: {
        type: "array", minItems: 1, maxItems: 4,
        items: {
          type: "object",
          properties: {
            question: text("The whole question. The user may not remember what you're working on, so say what it's about."),
            options: {
              type: "array", minItems: 2, maxItems: 6,
              items: { type: "object", properties: { label: text("The answer, in a few words."), description: text("What it means or leads to, in a sentence.") }, required: ["label"] },
            },
            multiple: { type: "boolean", description: "True if more than one answer can be picked." },
          },
          required: ["question", "options"],
        },
      },
    },
    required: ["questions"],
  },
};

const MESSAGE = {
  name: "message_user",
  description: "Tell the user something right away. It goes to their inbox, and to their phone if they've connected Discord. Only for something important or that can't wait for your report, which reaches them by itself. You don't get an answer. To ask something, use ask_user.",
  inputSchema: { type: "object", properties: { title: text("What it's about in one line, under 100 characters."), message: text("The message, in Markdown. Keep it short.") }, required: ["title", "message"] },
};

const VIEW = {
  name: "view_pictures",
  description: "Look at pictures of this conversation, such as what the user sent. Your instructions list their ids.",
  inputSchema: { type: "object", properties: { pictures: { type: "array", minItems: 1, maxItems: MOST_PICTURES, items: { type: "string" }, description: "Their ids." } }, required: ["pictures"] },
};

const ATTACH = {
  name: "attach_picture",
  description: `Show the user a picture file, such as a screenshot or a chart you made. It appears with your report and is copied, so the file can go afterwards. If your report also goes to Discord, the picture goes along. PNG, JPEG or WebP, up to ${ATTACHED_PER_RUN} in a run. It needs the same permission as reading that file.`,
  inputSchema: { type: "object", properties: { path: text("The full path of the file."), description: text("What's on it, in a sentence. It's read out to people who can't see it.") }, required: ["path", "description"] },
};

const UPDATE = {
  name: "install_update",
  description: "Install Nightshift from its source folder, once your changes there are finished. Nightshift takes a copy of the source as it is now, runs its tests and installs it when no routine is running, so not before this run is over. If anything goes wrong, the version that's running stays. Your next run is told how it went.",
  inputSchema: { type: "object", properties: { notes: text("What's new and why, for the user, in Markdown. Mention anything you're unsure about.") }, required: ["notes"] },
};

const START_TOOLS = [
  {
    name: "start_routine",
    description: "Start another routine that the user lets you start. It runs by itself, so you don't get its result. If an update of Nightshift is being installed, it starts after that. It uses the user's plan, so only do it if there's something worth doing.",
    inputSchema: {
      type: "object",
      properties: {
        name: text("The routine's name."),
        note: text("Why you're starting it and what you'd like it to do. It sees this and nothing else from you."),
        wait_for_limit: { type: "boolean", description: "True to start it when the user's 5-hour limit starts again, instead of now." },
        idea: { type: "integer", description: "The number of the idea on the user's board that this is about, if it is. Its difficulty counts then." },
        difficulty: { type: "string", enum: DIFFICULTIES, description: `How hard what you ask for is for a coding agent, not for a person. It helps to choose who does it, and a rating of the user's goes before yours. ${MEANING}` },
        difficulty_why: text("Why it has that difficulty, in a sentence. Needed with a difficulty."),
      },
      required: ["name", "note"],
    },
  },
  {
    name: "plan_limits",
    description: "How much of the 5-hour and weekly limits of the user's Claude plan is used, and when they start again. Also of Codex and Antigravity, if they use those.",
    inputSchema: { type: "object", properties: {} },
  },
];

const RAISE = {
  name: "raise_difficulty",
  description: "Say that your task turns out harder for a coding agent than it was rated. This run goes on as it is, and the next try for it may be done by another provider.",
  inputSchema: { type: "object", properties: { difficulty: { type: "string", enum: DIFFICULTIES.slice(1), description: MEANING }, why: text("What makes it harder, in a sentence.") }, required: ["difficulty", "why"] },
};

const APPROVE = {
  name: APPROVE_TOOL,
  description: "Asks Nightshift whether a tool call may run.",
  inputSchema: { type: "object", properties: { tool_name: text("Tool"), input: { type: "object" }, tool_use_id: text("Id") } },
};

export function required(args: any, key: string): string {
  const value = args?.[key];
  if (typeof value !== "string" || !value.trim()) throw new ValidationError([`"${key}" is required and must be text.`]);
  return value;
}

export function whole(args: any, key: string, fallback: number | null, max: number): number {
  const value = args?.[key] ?? fallback;
  if (!Number.isInteger(value) || value < 1 || value > max) throw new ValidationError([`"${key}" must be a whole number from 1 to ${max}.`]);
  return value;
}

export const optional = (args: any, key: string) => (args?.[key] === undefined || args[key] === null || args[key] === "" ? null : required(args, key));

async function callTool(name: string, args: any, run: RunTools): Promise<Output> {
  const browsing = run.browser?.find((t) => t.name === name);
  if (browsing) return browsing.run(args);
  if (name === "list_files" || name === "search_files") {
    return run.search({ folder: optional(args, "folder"), pattern: optional(args, "pattern"), text: name === "search_files" ? required(args, "text") : null });
  }
  if (name === "add_memory") {
    run.addMemory(required(args, "note"));
    return "Saved.";
  }
  if (name === "replace_memory") {
    run.replaceMemory(required(args, "content"));
    return "Memory replaced.";
  }
  if (name === "finish_run") {
    run.finish({ headline: required(args, "headline"), summary: required(args, "summary"), needsUser: args.needs_user === true });
    return "Report received. You're done, so end your turn now.";
  }
  const connected = run.connected.find((t) => t.name === name);
  if (connected) return connected.run(args);
  if (name === "create_routine" && run.create) {
    return run.create({
      name: required(args, "name"), instructions: required(args, "instructions"), why: required(args, "why"),
      schedule: optional(args, "schedule"), model: optional(args, "model"), readOnly: args.read_only === true, afterMe: args.after_me === true,
    });
  }
  if (name === "list_routines" && run.created) return run.created();
  if (name === "ask_user" && run.ask) return run.ask(parseQuestions(args?.questions));
  if (name === "message_user" && run.message) return run.message(required(args, "title"), required(args, "message"));
  if (name === "view_pictures" && run.view) {
    const ids = args?.pictures;
    if (!Array.isArray(ids) || !ids.length || ids.length > MOST_PICTURES || !ids.every((id) => typeof id === "string")) throw new ValidationError([`"pictures" must be a list of 1 to ${MOST_PICTURES} ids.`]);
    return run.view(ids);
  }
  if (name === "attach_picture" && run.attach) return run.attach(required(args, "path"), required(args, "description"));
  if (name === "install_update" && run.update) return run.update(required(args, "notes"));
  if (name === "start_routine" && run.start) return run.start(required(args, "name"), required(args, "note"), args.wait_for_limit === true, { idea: args.idea === undefined || args.idea === null ? null : whole(args, "idea", null, Number.MAX_SAFE_INTEGER), difficulty: optional(args, "difficulty"), why: optional(args, "difficulty_why") });
  if (name === "raise_difficulty" && run.raise) return run.raise(required(args, "difficulty"), required(args, "why"));
  if (name === "plan_limits" && run.plan) return run.plan();
  throw new ValidationError([`There's no tool called "${name}".`]);
}

/** Answers one JSON-RPC message, or returns null for a notification. */
export async function handleMcp(message: any, run: RunTools, gate?: Gate, hands?: Hands): Promise<object | null> {
  const id = message?.id;
  if (id === undefined || id === null) return null;
  const reply = (result: object) => ({ jsonrpc: "2.0", id, result });
  switch (message.method) {
    case "initialize":
      return reply({
        protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "nightshift", version: "1" },
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({
        tools: [
          ...(hands?.tools ?? []),
          ...[
            ...TOOLS, ...run.connected.map(({ run: _, ...tool }) => tool), ...(run.browser ?? []).map(({ run: _, ...tool }) => tool),
            ...(run.create ? CREATE_TOOLS : []), ...(run.ask ? [ASK] : []), ...(run.message ? [MESSAGE] : []), ...(run.view ? [VIEW] : []), ...(run.attach ? [ATTACH] : []), ...(run.update ? [UPDATE] : []), ...(run.start ? START_TOOLS : []), ...(run.raise ? [RAISE] : []),...(gate ? [APPROVE] : []),
          ].filter((tool) => !hands?.only || hands.only.includes(tool.name)),
        ],
      });
    case "tools/call":
      if (gate && message.params?.name === APPROVE_TOOL) return reply({ content: [{ type: "text", text: await gate(message.params.arguments) }] });
      if (hands) {
        const name = String(message.params?.name);
        const args = message.params?.arguments;
        const { ok, ...output } = await hands.call(name, args, () => callTool(name, args, run));
        return reply({ isError: !ok, content: contentOf(output) });
      }
      try {
        return reply({ content: contentOf(await callTool(message.params?.name, message.params?.arguments, run)) });
      } catch (e) {
        if (!(e instanceof ValidationError)) throw e;
        return reply({ isError: true, content: [{ type: "text", text: e.message }] });
      }
    default:
      return { jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown method ${message.method}` } };
  }
}
