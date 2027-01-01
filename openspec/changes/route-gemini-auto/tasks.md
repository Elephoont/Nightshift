## 1. Routing

- [x] Apply the Gemini preference to initial Auto routing and pre-work fallback.
- [x] Update Settings copy for Automatic and the Gemini API opt-in.
- [x] Add routing and dispatch coverage for provider choices, opt-in, quota, and usage.
- [x] Run the authorized Antigravity suite (19 passed) and Settings JavaScript syntax check.
- [x] Verify 1.18.34 preinstall (318 passed, one skipped) and installed restart.
- [x] Use Antigravity availability and safety-check results in Auto selection and quota reconsideration.
- [x] Run the Antigravity regression suite (19 passed, zero skipped).
- [x] Verify the 1.18.35 full preinstall (318 passed, one skipped) and restart.

## 2. Quota-wait follow-up

- [x] Reproduce the immediate Antigravity recheck and blocked Gemini API dispatch in fixtures.
- [x] Back off after a failed check that returns an Auto run to the queue. Verify retry after the file settles.
- [x] Queue an API-only Auto run for its reset with opt-in and verify API exclusion with opt-in off.
- [x] Run `test/agy.test.ts` (21 passed, zero skipped), including pins, unsafe and failed copies, and dispatch and launch checks.
- [x] Let **Run now** start a run at once that waits after a failed check, with a test.
- [x] Verify the full preinstall (331 passed, one skipped) and restart of 1.18.38, which replaces the uninstalled 1.18.37.
- [x] Merge the requirements into `openspec/specs/automatic-routing/spec.md`.
- [ ] Move this folder to `openspec/changes/archive`.
