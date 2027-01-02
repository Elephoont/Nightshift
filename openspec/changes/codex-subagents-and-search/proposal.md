# Subagents and web search on Codex

## Why

Runs on Claude can hand pieces of their work to subagents and search the web with the CLI's own tool. Runs on Codex can't.

## What changes

- Runs on Codex get the same `Agent` tool as runs on Claude, with the same rules and limits: 3 at once, 10 per run, no nesting.
- Each subagent is a separate Codex process that Nightshift starts, with a token of its own. Codex's built-in subagents share the run's connection to Nightshift, so they stay off.
- A check with a pretend model decides whether a version of Codex gets subagents. Approvals of Codex now also depend on the code that starts and checks it.
- With `cliTools` on and every website allowed, runs on Codex get its web search. It doesn't ask, so it's logged and counted afterwards.

## Not included

- Codex's own shell and patch tools. They stay off until a check shows that every call asks first, harmless ones too, and that a refusal holds.
- Antigravity.
