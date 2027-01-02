# Tasks

- [x] Start a subagent as its own Codex process, with its own token, hands and name in `src/codex.ts` and `src/runner.ts`.
- [x] Offer a subagent only file, command, page and search tools, and refuse the rest also if it's called.
- [x] Count tokens, tool calls and waiting of subagents, and end them with the run.
- [x] Check subagents in `src/probe.ts`, and key approvals of Codex on the code that starts and checks it.
- [x] Offer, log and count Codex's web search only with `cliTools` on and every website allowed.
- [x] Update the routine form, README and specs.
- [x] Test with the real Codex CLI and a pretend model in `test/codex-agents.test.ts`.
