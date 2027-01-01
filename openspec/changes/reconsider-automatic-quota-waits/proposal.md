# Reconsider Automatic quota waits

## Why

An unattended Automatic run can wait for Claude's reset even after Codex reports available capacity. Startup can expose this when the queue is restored before Codex finishes checking sign-in.

## What changes

Persist the provider behind a quota wait and reconsider eligible Automatic runs during the normal scheduler tick. Recognize the previous queue-generated quota message on older rows. Retry inconclusive Codex account checks in the background using the account's existing cooldown. Name the correct provider in the quota report. Preserve deliberate delays, outage backoffs, provider-bound retries, and the current fallback and updater rules.

## Impact

The runner and SQLite run records change. The queue's quota message names the provider. Verify dispatch with a mock model and the normal idle-install gate.
