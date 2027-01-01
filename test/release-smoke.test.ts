import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { APP_ROOT } from "../src/config.ts";
import { parseRoutine } from "../src/store/routines.ts";

test("the release loads a routine and its desktop UI parses", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(APP_ROOT, "package.json"), "utf8"));
  const lock = JSON.parse(fs.readFileSync(path.join(APP_ROOT, "package-lock.json"), "utf8"));
  assert.equal(lock.version, manifest.version);
  assert.equal(lock.packages[""].version, manifest.version);
  const routine = parseRoutine("smoke", { name: "Release smoke test" }, "Check the release", APP_ROOT);
  assert.equal(routine.name, "Release smoke test");
  execFileSync(process.execPath, ["--check", path.join(APP_ROOT, "ui", "app.js")]);
});
