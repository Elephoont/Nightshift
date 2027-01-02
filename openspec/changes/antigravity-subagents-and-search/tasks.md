# Tasks

- [x] Find out with the real CLI whether the hook inherits the environment, whether calls go side by side, and how its own search and subagents are reported.
- [x] Share the code for subagents between Codex and Antigravity in `src/subagents.ts`.
- [x] Start a subagent as its own Antigravity process, with its own token and folder, in `src/agy.ts`.
- [x] Let `search_web` through in `src/agy-gate.cjs` only for a run that has it, and log and count it.
- [x] Check both in `src/probe.ts`, and key approvals on all code they depend on.
- [x] Tell a refused built-in subagent from one that started.
- [x] Update the routine form, README and specs.
- [x] Test in `test/agy-agents.test.ts` and `test/agy.test.ts`, and run the checks against the real CLI with a pretend Google.
