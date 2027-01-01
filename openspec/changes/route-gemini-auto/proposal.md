## Why

Automatic can select the separately billed Gemini API, but it overlooks a signed-in Antigravity plan. Both should satisfy the Gemini preference with the signed-in plan first.

## Scope

Apply the same provider order to initial Auto selection and fallback after a quota or sign-in rejection before work starts. Keep the existing Claude and Codex priority and paid API opt-in. Update Settings copy and verify dispatch with a mocked Antigravity account and API.

The follow-up covers two quota-wait cases. A temporary executable check failure can repeatedly wake a queued run, and Auto can miss a known reset when the opted-in Gemini API is its only eligible provider. Back off the retry for the affected run and queue the API-only run for its reset.

## Impact

Runs continue to record the concrete provider. Quota state and usage stay scoped to the account used. Explicit provider choices, continuation after work starts, and spare-plan scheduling keep their existing rules.
