## ADDED Requirements

### Requirement: Claude goes first below 80% used

Automatic SHALL choose Claude when it can work and less than 80% of its tightest known limit is used, however much room others have. This does not apply to a routine with a model of another maker, a pinned provider, a conversation or interrupted run that another provider has, or plan left over.

#### Scenario: Claude has used 79% of its tightest limit

- **WHEN** Codex and Antigravity have far more room
- **THEN** Automatic selects Claude, and the log says that it goes first below 80%

#### Scenario: Claude has used 80% or more, or its room is unknown

- **WHEN** Automatic chooses a provider
- **THEN** task fit and room decide

#### Scenario: Claude turned the run away

- **WHEN** Claude refuses a run for its limit or sign-in before work starts
- **THEN** the run goes to another provider and not back to Claude
