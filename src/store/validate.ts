/** Collects every problem at once, so a form can show them all instead of one at a time. */
export class ValidationError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(problems.join(" "));
    this.problems = problems;
  }
}

export class Reader {
  readonly problems: string[] = [];
  readonly #raw: Record<string, unknown>;
  readonly #prefix: string;

  constructor(raw: unknown, prefix = "", problems: string[] = []) {
    this.#raw = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    this.#prefix = prefix;
    this.problems = problems;
  }

  /** A typo in a permission name must not silently fall back to a default. */
  known(...keys: string[]): this {
    for (const k of Object.keys(this.#raw)) if (!keys.includes(k)) this.fail(k, "isn't a setting Nightshift knows");
    return this;
  }

  fail(key: string, why: string): void {
    this.problems.push(`"${this.#prefix}${key}" ${why}.`);
  }

  has(key: string): boolean {
    return (this.#raw[key] ?? null) !== null;
  }

  child(key: string): Reader {
    return new Reader(this.#raw[key], `${this.#prefix}${key}.`, this.problems);
  }

  /** A reader for each entry of a list, numbered from 1 in messages. */
  children(key: string): Reader[] {
    const v = this.#raw[key] ?? [];
    if (!Array.isArray(v)) {
      this.fail(key, "must be a list");
      return [];
    }
    return v.map((item, i) => new Reader(item, `${this.#prefix}${key} ${i + 1}.`, this.problems));
  }

  text(key: string, fallback: string | null = null): string {
    const v = this.#raw[key];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (v === undefined || v === null || v === "") {
      if (fallback === null) this.fail(key, "is required");
      return fallback ?? "";
    }
    this.fail(key, "must be text");
    return "";
  }

  optional(key: string): string | null {
    return this.text(key, "") || null;
  }

  bool(key: string, fallback: boolean): boolean {
    const v = this.#raw[key] ?? fallback;
    if (typeof v !== "boolean") this.fail(key, "must be true or false");
    return v === true;
  }

  number(key: string, fallback: number, min: number, max: number): number {
    const v = this.#raw[key] ?? fallback;
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
      this.fail(key, `must be a whole number from ${min} to ${max}`);
      return fallback;
    }
    return v;
  }

  oneOf<T extends string>(key: string, options: readonly T[], fallback: T): T {
    const v = this.#raw[key] ?? fallback;
    if (!options.includes(v as T)) this.fail(key, `must be one of: ${options.join(", ")}`);
    return v as T;
  }

  list(key: string): string[] {
    const v = this.#raw[key] ?? [];
    if (!Array.isArray(v) || !v.every((i) => typeof i === "string")) {
      this.fail(key, "must be a list of text");
      return [];
    }
    return v.map((i) => i.trim()).filter(Boolean);
  }

  map(key: string): Record<string, string> {
    const v = this.#raw[key] ?? {};
    if (typeof v !== "object" || Array.isArray(v) || !Object.values(v as object).every((i) => typeof i === "string")) {
      this.fail(key, "must be a set of name and value pairs");
      return {};
    }
    return v as Record<string, string>;
  }

  done(): void {
    if (this.problems.length) throw new ValidationError(this.problems);
  }
}
