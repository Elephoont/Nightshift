import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ASSET, buildRelease } from "../src/release-update.ts";

const root = path.resolve(import.meta.dirname, "..");
const output = path.resolve(process.argv[2] ?? ASSET);
const tracked = execFileSync("git", ["ls-files", "--cached", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
const bundle = buildRelease(root, tracked);
fs.writeFileSync(output, bundle, { flag: "wx" });
console.log(`${output}\nSHA-256 ${createHash("sha256").update(bundle).digest("hex")}`);
