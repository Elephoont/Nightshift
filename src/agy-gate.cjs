// Antigravity runs this before every tool call (see agy.ts). Only Nightshift's own tools may pass, and those ask
// Nightshift themselves. Antigravity goes ahead if this fails, so whatever goes wrong in here has to end as a no.
//
// The one exception is its web search, in a run that was started with it. This file is the same for all runs, but each
// has an environment of its own, which this inherits.
const REASON = "Nightshift doesn't allow Antigravity's own tools. Use the tools whose names start with mcp_nightshift_ instead.";

let raw = "";
let answered = false;
const answer = () => {
  if (answered) return;
  answered = true;
  let allowed = false;
  try {
    const { name } = JSON.parse(raw).toolCall;
    allowed = /^mcp_nightshift_\w+$/.test(name) || (name === "search_web" && process.env.NIGHTSHIFT_AGY_SEARCH === "yes");
  } catch {}
  process.stdout.write(JSON.stringify(allowed ? { decision: "allow" } : { decision: "deny", reason: REASON }));
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => (raw += d));
for (const event of ["end", "error", "close"]) process.stdin.on(event, answer);
