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

#### Scenario: An Automatic quota wait follows an inconclusive Antigravity check

- **WHEN** such a run waits, and Antigravity was used here before but couldn't say whether it's signed in
- **THEN** the scheduler asks it again in the background, at most once every two minutes
- **AND** a later tick can start the run on it

#### Scenario: An older database contains a quota wait

- **WHEN** Nightshift restores a queued run with the legacy queue-generated quota message
- **THEN** it reconsiders the wait under the same Automatic dispatch rules

#### Scenario: A retry has a deliberate delay or a provider binding

- **WHEN** a run has a deliberate wait time, is pinned to a provider, or must carry on a conversation
- **THEN** another provider becoming ready does not advance the run

### Requirement: Start a waiting run early

Discord's run command, and run_routine from a run that the user started or is talking to, SHALL start a routine's queued run instead of refusing or adding a second one. The run SHALL keep what it was started for.

#### Scenario: The user starts it in a conversation

- **WHEN** a run waits for the 5-hour limit and the user has an agent start that routine with a note
- **THEN** the same run starts, and its prompt has the original note and the new one
- **AND** the new note is under the name of the agent that left it, and isn't presented as the user's words

#### Scenario: The run carries on halfway

- **WHEN** the waiting run had already begun
- **THEN** its carry-on prompt includes the added notes

#### Scenario: Something else is in its way

- **WHEN** the plan is used up, or an update is being installed and the run was started by an agent
- **THEN** the run stays queued with the note, and the answer says that it hasn't started, why and until when

#### Scenario: No early start

- **WHEN** an unattended routine asks for it, or the run is at work or waits for an answer
- **THEN** the request is refused, and nothing is started twice

#### Scenario: Another question for Claude on Discord

- **WHEN** an earlier question still waits and the user asks something else
- **THEN** the new question is refused with the reason, and doesn't start the earlier one

### Requirement: Tell why a run waits

Nightshift SHALL tell why each queued or waiting run isn't at work and the earliest time it can start, if that's known. The app, past_runs, Discord's status and the pinned overview SHALL use the same reason. past_runs SHALL NOT show notes or prompts.

#### Scenario: Reasons

- **WHEN** a run waits for a provider's usage limit, was asked to wait for the 5-hour limit, tries an unreachable provider again, or waits for an update, for everything to be resumed, for other runs, for an earlier message in its conversation or for an answer
- **THEN** that reason is told, with the provider and the number of the next try where they apply
- **AND** it's the same after a restart
