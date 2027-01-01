// The two places Windows can start Nightshift from. Both belong to your account, so neither needs admin rights.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT } from "./config.ts";

export const PLACES = ["startup", "menu"] as const;
export type Place = (typeof PLACES)[number];

function linkIn(place: Place): string {
  const menu = process.env.NIGHTSHIFT_TEST_SHORTCUTS ?? path.join(process.env.APPDATA ?? "", "Microsoft", "Windows", "Start Menu", "Programs");
  return path.join(menu, ...(place === "startup" ? ["Startup"] : []), "Nightshift.lnk");
}

export const hasShortcut = (place: Place): boolean => fs.existsSync(linkIn(place));

export async function setShortcut(place: Place, on: boolean): Promise<void> {
  const link = linkIn(place);
  if (!on) return fs.rmSync(link, { force: true });
  await new Promise<void>((resolve, reject) =>
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(APP_ROOT, "scripts", "shortcut.ps1"), "-Link", link, ...(place === "startup" ? ["-Background"] : [])],
      { windowsHide: true, timeout: 30_000 },
      (e, _, stderr) => (e ? reject(new Error(`Windows didn't make the shortcut. ${stderr.trim().split("\n")[0]}`)) : resolve()),
    ),
  );
}
