## ADDED Requirements

### Requirement: Automatic chooses by task fit and room

Automatic SHALL choose between ready Claude, Codex and Antigravity at dispatch by the routine's structured settings and the room in each provider's tightest limit. It SHALL prefer Claude when suitable candidates are within 10 points.

#### Scenario: Claude is nearly out

- **WHEN** Claude has used 95% of a limit and suitable Codex or signed-in Antigravity has more room
- **THEN** Automatic selects the other provider

#### Scenario: Room is unknown

- **WHEN** a provider's remaining quota is missing, or an Antigravity report is old, undated or unreadable
- **THEN** its room is called unknown, ranks below healthy known room and above a nearly full provider

#### Scenario: Antigravity reports limits

- **WHEN** its report names limits per model
- **THEN** only limits that cover the model that would run count
- **AND** with several full limits the block lasts until the latest reset, and a missing reset is not invented

#### Scenario: Paid API

- **WHEN** any provider on a plan can still work
- **THEN** Automatic does not select the Gemini API, also with its opt-in enabled

### Requirement: Automatic explains its choice

The run log SHALL say in one line which provider Automatic chose and why, also for Claude, with each candidate's room and fit in the detail.

#### Scenario: Automatic selects Claude

- **WHEN** Automatic starts a run on Claude
- **THEN** the log has the same kind of line as for any other provider

### Requirement: Temporary Codex errors before work are outages

Nightshift SHALL treat known temporary connection errors from Codex as an outage only before its turn has begun.

#### Scenario: Codex cannot be reached

- **WHEN** Codex turns down a request with a known temporary error before the turn began
- **THEN** a run that started by itself is retried with the outage delays
- **AND** sign-in, limit, settings and unknown errors, and any error after the turn began, keep their outcome
- **AND** the updater alone repeats the repair run of an update, up to three tries in all
