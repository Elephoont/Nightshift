// Routines that agents create. The rule that matters: a new one never has more access than its creator.
// That holds by construction, because it starts as a copy of the creator's settings and the agent can
// only ask for less.
import { Cron } from "croner";
import { readOnly } from "./policy.ts";
import { ValidationError } from "./store/validate.ts";
import type { Routine } from "./types.ts";

export const MAX_CREATED = 10;
export const MAX_WAITING = 3;
/** Short names the Claude CLI knows. Each stands for the newest model of its kind. */
export const MODELS = ["fable", "opus", "sonnet", "haiku"];
const HOUR = 3_600_000;

export interface Wanted {
  name: string;
  instructions: string;
  /** Why it's worth having, for the person who approves it. */
  why: string;
  /** Cron expression, or null to run by hand only. */
  schedule: string | null;
  /** Whether it starts each time its creator finishes, and gets that report. */
  afterMe?: boolean;
  readOnly: boolean;
  /** One of the short names below, or null for the creator's model. */
  model: string | null;
}

export function childOf(creator: Routine, wanted: Wanted): Omit<Routine, "id" | "instructions"> {
  if (wanted.name.length > 100) throw new ValidationError(["The name is limited to 100 characters."]);
  if (wanted.instructions.length > 10_000) throw new ValidationError(["The instructions are limited to 10,000 characters."]);
  if (wanted.model && !MODELS.includes(wanted.model)) throw new ValidationError([`There's no model called "${wanted.model}". Choose from: ${MODELS.join(", ")}.`]);
  const { id, instructions: _, ...settings } = creator;
  return {
    ...settings,
    name: wanted.name.trim(),
    schedule: wanted.schedule,
    after: wanted.afterMe ? id : null,
    afterWhen: "finished",
    watch: null,
    spare: null,
    pc: null,
    github: null,
    web: false,
    enabled: true,
    // The short names are all Claude's.
    provider: wanted.model ? "claude" : creator.provider,
    model: wanted.model ?? creator.model,
    permissions: wanted.readOnly ? readOnly(creator.permissions) : creator.permissions,
    // Control and GitHub grants are specific to the routine. Discord can change your server.
    connections: creator.connections.filter((c) => c !== "control" && c !== "github-manage" && !(wanted.readOnly && c === "discord")),
    githubManageRepo: null,
    createRoutines: "refuse", // so they can't multiply
    updates: "refuse", // you give that to one routine, not to whatever it makes
    starts: [], // and the same goes for this
    cliTools: false, // turning on the CLI's own tools is wider access
    browser: false, // and so is a browser, which can change things on websites
    createdBy: id,
    approved: creator.createRoutines === "allow",
  };
}

/** Refuses a schedule that would spend tokens around the clock. You can still set one yourself. */
export function checkPace(schedule: string | null): void {
  const times = schedule ? new Cron(schedule).nextRuns(50).map((t) => t.getTime()) : [];
  if (times.some((t, i) => i > 0 && t - times[i - 1] < HOUR)) throw new ValidationError(["A routine you create can run once an hour at most."]);
}
