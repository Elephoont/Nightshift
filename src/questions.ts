// Questions that agents ask you in the inbox, with answers to pick from.
import { ValidationError } from "./store/validate.ts";
import type { Question } from "./types.ts";

export interface Given {
  chosen: string[];
  /** What you wrote yourself. */
  other: string;
}

const MAX_QUESTIONS = 4;
const MAX_OPTIONS = 6;

/** Checks what an agent wants to ask. */
export function parseQuestions(raw: unknown): Question[] {
  const wrong = (why: string) => new ValidationError([why]);
  const words = (value: unknown, what: string, max: number): string => {
    if (typeof value !== "string" || !value.trim()) throw wrong(`${what} is required and must be text.`);
    if (value.trim().length > max) throw wrong(`${what} is limited to ${max} characters.`);
    return value.trim();
  };
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_QUESTIONS) throw wrong(`"questions" must be a list of 1 to ${MAX_QUESTIONS} questions.`);
  return raw.map((q, i) => {
    const name = `Question ${i + 1}`;
    if (!Array.isArray(q?.options) || q.options.length < 2 || q.options.length > MAX_OPTIONS) throw wrong(`${name} needs 2 to ${MAX_OPTIONS} options. The user can always write something else.`);
    const options = q.options.map((o: any) => ({ label: words(o?.label, `${name}: each option's "label"`, 80), description: o?.description ? words(o.description, `${name}: an option's "description"`, 300) : null }));
    if (new Set(options.map((o: { label: string }) => o.label)).size < options.length) throw wrong(`${name} has the same option twice.`);
    return { question: words(q.question, `${name}: "question"`, 500), options, multiple: q.multiple === true };
  });
}

/** The questions in Markdown, for places without buttons. */
export const questionText = (questions: Question[]): string =>
  questions.map((q) => `**${q.question}**\n\n${q.options.map((o) => `- ${o.label}${o.description ? `: ${o.description}` : ""}`).join("\n")}`).join("\n\n");

/** Checks your answers, and puts them in words for the agent. */
export function answerText(questions: Question[], given: unknown): string {
  if (!Array.isArray(given) || given.length !== questions.length) throw new ValidationError(["Answer every question."]);
  return questions
    .map((q, i) => {
      const chosen: unknown = given[i]?.chosen ?? [];
      const other = String(given[i]?.other ?? "").trim().slice(0, 5_000);
      if (!Array.isArray(chosen) || !chosen.every((c) => q.options.some((o) => o.label === c))) throw new ValidationError(["That isn't one of the answers."]);
      if (!chosen.length && !other) throw new ValidationError([`Answer this one too: ${q.question}`]);
      if (chosen.length > 1 && !q.multiple) throw new ValidationError([`Pick one answer: ${q.question}`]);
      return `${q.question}\nAnswer: ${[...chosen, other && `(in their own words) ${other}`].filter(Boolean).join(", ")}`;
    })
    .join("\n\n");
}
