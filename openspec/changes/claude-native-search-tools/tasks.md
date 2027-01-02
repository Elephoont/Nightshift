# Tasks

- [x] Add `cliTools` to `Routine`, `parseRoutine`, `Routines.update`, `childOf`, `wider`, and `control.ts` `SETTINGS`.
- [x] Add `cliTools` to `AgentRequest` and `offeredTools` in `src/claude.ts` (for both main run and subagents).
- [x] Add `~/.gemini` to `forbidden` in `src/runner.ts`, wire `rules.cliTools`, log non-Claude fallback note, and add `ASKS.search`.
- [x] Add `Grep`, `Glob`, and `WebSearch` validation, subtree/symlink/name-rule checks, website checks, `alwaysAllow` suppression, and updated `describe()` in `src/policy.ts`.
- [x] Pass `cliTools` in `src/discord.ts` proposal summary and add the checkbox, explanation, and `query` log hint in `ui/app.js`.
- [x] Update `README.md` and bump version to `1.18.45` in `package.json` and `package-lock.json`.
- [x] Add unit and real-CLI tests (off, on, refused folder/parent/link/name-rule/subagent, ask inbox resume, save/restart/old yaml, widen/control approval, prompt/subagent tool list, Auto fallback note).
- [x] Run covering tests, the syntax check of `ui/app.js` and the type check, and queue the update.
- [x] Look at the new checkbox in the routine form, wide and at phone width (done after 1.18.45 was installed, nothing to fix).
