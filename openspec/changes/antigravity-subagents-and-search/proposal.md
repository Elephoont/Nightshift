# Subagents and web search on Antigravity

## Why

Runs on Claude and Codex can hand pieces of their work to subagents and search the web with the program's own tool. Runs on Antigravity can't.

## What changes

- Runs on Antigravity get the same `Agent` tool, with the same rules and limits. Each subagent is a separate Antigravity process with its own token and folder. The code for this is shared with Codex in `src/subagents.ts`.
- Antigravity 1.6.7 makes one tool call at a time, so its subagents work one after another. The prompt says so.
- With `cliTools` on and every website allowed, runs get Antigravity's `search_web`. The hook is the same file for all runs and learns from the run's environment whether the search may pass.
- Two more checks with a pretend Google, one for subagents and one for the search. If one fails, runs go on without that part. If Antigravity really gets around the rules in one, that copy is blocked.
- A subagent of Antigravity's own that the hook refused no longer counts as one that got around the rules.
- A subagent that's turned away because 3 are at work no longer uses up one of the 10.

## Not included

- Antigravity's own file, command and page tools. It goes ahead if its hook fails, so the hook can't safely wait for an approval.
