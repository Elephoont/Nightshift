// Antigravity runs this before every tool call (see agy.ts). Only Nightshift's own tools may pass, and those ask
// Nightshift themselves. Antigravity goes ahead if this fails, so whatever goes wrong in here has to end as a no.
const REASON = "Nightshift doesn't allow Antigravity's own tools. Use the tools whose names start with mcp_nightshift_ instead.";

let raw = "";
let answered = false;
const answer = () => {
  if (answered) return;
  answered = true;
  let own = false;
  try {
    own = /^mcp_nightshift_\w+$/.test(JSON.parse(raw).toolCall.name);
  } catch {}
  process.stdout.write(JSON.stringify(own ? { decision: "allow" } : { decision: "deny", reason: REASON }));
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => (raw += d));
for (const event of ["end", "error", "close"]) process.stdin.on(event, answer);
