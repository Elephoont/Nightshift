## ADDED Requirements

### Requirement: Reconsider Automatic quota waits

Nightshift SHALL reconsider Automatic runs deferred by provider quota during its regular scheduler tick. Dispatch SHALL use the selected provider's current quota and SHALL preserve deliberately scheduled waits, outage backoffs, continuation provider binding, and existing paid fallback settings.

#### Scenario: Codex becomes ready while Claude is exhausted

- **WHEN** an Automatic run waits for Claude quota and Codex becomes ready with room
- **THEN** the next eligible scheduler tick dispatches the run on Codex while Claude is still blocked

#### Scenario: Providers are unavailable or exhausted

- **WHEN** the available providers have exhausted their quotas or Codex readiness remains unknown
- **THEN** the run remains queued until a usable provider becomes available, without launching extra account checks for the waiting run

#### Scenario: An older database contains a quota wait

- **WHEN** Nightshift restores a queued run with the legacy queue-generated quota message
- **THEN** it reconsiders the wait under the same Automatic dispatch rules

#### Scenario: A retry has a deliberate delay or a provider binding

- **WHEN** a run has a deliberate wait time, is pinned to a provider, or must carry on a conversation
- **THEN** another provider becoming ready does not advance the run
