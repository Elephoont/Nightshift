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
