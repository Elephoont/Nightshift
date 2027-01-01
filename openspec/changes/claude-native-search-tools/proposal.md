# Claude native search tools

## Why

Routines on Claude can't use Claude Code's built-in `Grep`, `Glob`, or `WebSearch`, even when a user wants faster native search alongside Nightshift's own tools.

## What changes

- Add an opt-in `cliTools` routine setting (default `false`), saved to `routine.yaml` only when `true`.
- Treat turning `cliTools` on as wider access in `widen.ts`, and keep `create_routine` children at `false`.
- Offer `Grep`, `Glob`, and (when website rules do not refuse every site) `WebSearch` on Claude runs and their subagents, still behind `permissions.ask: ["*"]` and the approval gate.
- Add Antigravity's default `~/.gemini` directory to `forbidden` alongside Nightshift's data and Claude and Codex sign-ins.
- Check `Grep` and `Glob` inputs, patterns, target paths, links, and folder subtrees against read rules, name rules, and protected places; refuse unsafe searches with a hint to use `search_files` and fail closed on large or unreadable scans.
- Check `WebSearch` against website rules (`otherSites` or `allowed_domains`), and note in the routine form that search words go to Anthropic and that it counts toward the Claude plan (not extra API billing).
- Update the prompt description, Discord proposal summary, routine form, and log line hint (`query`), and log a note when Automatic or another provider runs a routine with `cliTools: true`.
- Update `README.md` in the same version so the commit matches the tested release.

## Limits

- Only Claude runs support this option; Codex and Antigravity are separate follow-ups.
- Skills, hooks, user settings, `CLAUDE.md`, and user MCP servers stay off.
- `WebSearch` pricing on subscription plans is confirmed included in plan limits from Anthropic's docs; API pricing ($10/1,000 searches) applies only to the Claude API, which Nightshift strips from Claude runs.
