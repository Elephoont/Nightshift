# Run waits

## Requirements

### Requirement: Settle waits when an agent attempt ends

Nightshift SHALL expire pending tool approvals and deny the waiting calls when the agent attempt ends. Resolving or timing out a wait after that point SHALL preserve the recorded outcome or retry state.

#### Scenario: Agent finishes with a pending approval

- **WHEN** the agent exits after reporting while a tool approval is pending
- **THEN** Nightshift expires the approval, rejects a late approval, and preserves the result and end time
- **AND** the routine can run again and an app restart preserves the completed run

#### Scenario: Agent queues a retry with a pending approval

- **WHEN** the agent exits and Nightshift queues the run for retry
- **THEN** Nightshift expires the previous attempt's approval and preserves the queued retry

#### Scenario: User approves a live request

- **WHEN** the user approves a request while its agent is still working
- **THEN** the waiting call can carry on

### Requirement: Deliver answers after agent exit

Nightshift SHALL release a pending question's live wait when the agent exits. The question SHALL remain answerable through the existing continuation or next-run reply path, except when an explicit stop expires it.

#### Scenario: User answers after ordinary completion

- **WHEN** the user answers a question left open by a completed run
- **THEN** Nightshift queues a continuation or saves the answer for the routine's next run

#### Scenario: User leaves an answer or note during a queued retry

- **WHEN** the interrupted run resumes
- **THEN** its carry-on prompt includes the pending replies, with update failure diagnostics fenced as information
- **AND** any repeated replies are labeled as context the agent may have already acted on
- **AND** Nightshift consumes that prompt's replies only after success, leaving later arrivals and replies from failed attempts pending

### Requirement: Reconsider Automatic quota waits

Nightshift SHALL reconsider Automatic runs deferred by provider quota during its regular scheduler tick. Dispatch SHALL use the selected provider's current quota and SHALL preserve deliberately scheduled waits, outage backoffs, continuation provider binding, and existing paid fallback settings.

#### Scenario: Codex becomes ready while Claude is exhausted

- **WHEN** an Automatic run waits for Claude quota and Codex becomes ready with room
- **THEN** the next eligible scheduler tick dispatches the run on Codex while Claude is still blocked

#### Scenario: Providers are unavailable or exhausted

- **WHEN** the available providers have exhausted their quotas or Codex readiness remains unknown
- **THEN** the run remains queued until a usable provider becomes available

#### Scenario: An Automatic quota wait follows an inconclusive Codex check

- **WHEN** scheduling is active, a quota-deferred Automatic run is eligible to retry early, and a previously used Codex installation has unknown sign-in status
- **THEN** the scheduler requests a background refresh through the existing cooldown and shared account check
- **AND** a later tick can use the refreshed status to dispatch the run before the original reset

#### Scenario: An older database contains a quota wait

- **WHEN** Nightshift restores a queued run with the legacy queue-generated quota message
- **THEN** it reconsiders the wait under the same Automatic dispatch rules

#### Scenario: A retry has a deliberate delay or a provider binding

- **WHEN** a run has a deliberate wait time, is pinned to a provider, or must carry on a conversation
- **THEN** another provider becoming ready does not advance the run
