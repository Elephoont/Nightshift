// Ready-made routines. Each is a file in the templates folder, so you can change them or add your own.
import fs from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { APP_ROOT } from "./config.ts";
import { Reader } from "./store/validate.ts";

export interface Template {
  id: string;
  title: string;
  about: string;
  /** Only for a Nightshift with this role (see role.ts). Null if it's for everyone. */
  for: "contributor" | null;
  /** Anything a routine.yaml can hold. What's missing keeps its usual value. */
  settings: Record<string, unknown>;
  instructions: string;
}

export function templates(dir = path.join(APP_ROOT, "templates")): Template[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith(".yaml")).flatMap((file) => {
    try {
      const raw = parse(fs.readFileSync(path.join(dir, file), "utf8"));
      const r = new Reader(raw).known("title", "about", "for", "settings", "instructions");
      const role = r.optional("for");
      if (role !== null && role !== "contributor") r.fail("for", "can only be contributor");
      const template = { id: path.basename(file, ".yaml"), title: r.text("title"), about: r.text("about"), for: role === null ? null : ("contributor" as const), settings: raw.settings ?? {}, instructions: r.text("instructions") };
      r.done();
      return [template];
    } catch (e) {
      console.error(`Skipped the template ${file}: ${(e as Error).message}`);
      return [];
    }
  });
}
