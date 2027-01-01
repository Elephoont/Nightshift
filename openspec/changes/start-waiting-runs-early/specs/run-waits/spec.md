## ADDED Requirements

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
