## ADDED Requirements

### Requirement: Automatic goes by how hard a task is

A run that an agent starts SHALL keep the difficulty it was given: that of the idea if the user rated it, or else the agent's, or else the idea's. Automatic SHALL go by it, and a pinned provider, a routine's own model, a conversation or interrupted run, plan left over and the opt-in of the paid API SHALL keep their rules.

#### Scenario: A small task

- **WHEN** Antigravity can work and is known to have more than 30% left of both its limits
- **THEN** it goes first, also while Claude has used less than 80%, and the run waits for a new report from it if the last one is old
- **AND** otherwise the choice is the same as without a rating

#### Scenario: A large task

- **WHEN** Claude or Codex can work
- **THEN** Antigravity is not chosen

#### Scenario: Nobody rated it

- **WHEN** a run is started without a rating
- **THEN** Nightshift may take it for medium or large by its words, and never for small

#### Scenario: A small task was too much

- **WHEN** a run with a small task fails or hits one of its own limits after it began, or its agent says that the task is harder
- **THEN** the next try counts as at least medium, and the run at hand keeps its provider
- **AND** a rating by the user stays visible as it was, can't be raised by an agent, and can be given again to undo this

#### Scenario: The choice is explained

- **WHEN** Automatic chooses for a run with a rating
- **THEN** the log's line says what it was rated, by whom, and whether that changed the choice
