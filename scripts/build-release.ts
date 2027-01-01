import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ASSET, buildRelease, trackedReleasePaths } from "../src/release-update.ts";

const root = path.resolve(import.meta.dirname, "..");
const output = path.resolve(process.argv[2] ?? ASSET);
const bundle = buildRelease(root, trackedReleasePaths(root));
fs.writeFileSync(output, bundle, { flag: "wx" });
console.log(`${output}\nSHA-256 ${createHash("sha256").update(bundle).digest("hex")}`);
