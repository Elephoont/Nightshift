# Automatic routing

## Requirements

### Requirement: Claude goes first below 80% used

Automatic SHALL choose Claude when it can work and less than 80% of its tightest known limit is used, however much room others have. This does not apply to a routine with a model of another maker, a pinned provider, a conversation or interrupted run that another provider has, plan left over, or a small task that Antigravity has clearly enough room for.

#### Scenario: Claude has used 79% of its tightest limit

- **WHEN** Codex and Antigravity have far more room
- **THEN** Automatic selects Claude, and the log says that it goes first below 80%
- **AND** the run starts without waiting for a new report from Antigravity, unless it goes on with a conversation that Antigravity has

#### Scenario: Claude has used 80% or more, or its room is unknown

- **WHEN** Automatic chooses a provider
- **THEN** task fit and room decide

#### Scenario: Claude turned the run away

- **WHEN** Claude refuses a run for its limit or sign-in before work starts
- **THEN** the run goes to another provider and not back to Claude

### Requirement: Automatic chooses by task fit and room

When Claude does not go first, Automatic SHALL choose between ready Claude, Codex and Antigravity at dispatch by the routine's structured settings and the room in each provider's tightest limit. It SHALL prefer Claude when suitable candidates are within 10 points.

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
- **AND** both sentences ("80% left, resets in 2h") and its table with the word before the number and a full reset time can be read

#### Scenario: Antigravity's report lacks one of its two limits

- **WHEN** its report gives only the 5-hour or only the weekly limit for the model that would run
- **THEN** the limit it gives counts, and the detail of the choice names the missing one and shows the start of the report

#### Scenario: A routine wants to start another one

- **WHEN** Antigravity would do the other routine's work
- **THEN** its known limits count for whether that routine may start, as Claude's and Codex's do
- **AND** the agent can see them, or why they're unknown

#### Scenario: Antigravity couldn't say whether it's signed in

- **WHEN** a check of Antigravity took too long or failed without an answer, and it has been used here before
- **THEN** Automatic asks it again at a start at least two minutes later, and can choose it again without a restart
- **AND** it isn't asked when it's missing, signed out, or a copy that is known to be unsafe

#### Scenario: A reply in a conversation

- **WHEN** the provider that has the conversation is known, isn't Antigravity and can work
- **THEN** the reply starts without waiting for Antigravity

#### Scenario: Paid API

- **WHEN** any provider on a plan can still work
- **THEN** Automatic does not select the Gemini API, also with its opt-in enabled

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

### Requirement: Automatic can use the Gemini preference

Automatic routing SHALL consider signed-in Antigravity next to Claude and Codex. It SHALL prefer eligible Antigravity to the Gemini API and SHALL only select the API automatically when the existing paid API opt-in is enabled and an API key is set.

#### Scenario: Initial Auto selection

- **WHEN** Claude and Codex cannot work and Antigravity is signed in with no known quota block
- **THEN** Auto selects Antigravity, regardless of the API opt-in

#### Scenario: Antigravity rejects before work starts

- **WHEN** an Auto run receives a quota or sign-in rejection from Antigravity before work starts and Claude and Codex remain unavailable
- **THEN** it can switch to the Gemini API only if the API is enabled and available
- **AND** an Antigravity quota rejection does not block the Gemini API account

#### Scenario: Antigravity is unavailable for safety or installation reasons

- **WHEN** the installed Antigravity copy is missing, recorded as unsafe, or has failed Nightshift's safety check
- **THEN** Auto excludes that copy and can select the opted-in API or wait for an eligible provider's quota to reset
- **AND** a failed check does not trigger repeated automatic probes of the same copy during the app session
- **AND** a replacement copy is eligible for its own check
- **AND** an explicit Antigravity selection still reports the safety or installation error

#### Scenario: Antigravity is the only eligible provider but is quota-blocked

- **WHEN** Claude and Codex are unavailable, the API cannot be selected, and eligible Antigravity has a known quota reset
- **THEN** Auto queues the run for that reset

#### Scenario: A transient Antigravity check failure during quota reconsideration

- **WHEN** a queued Auto run tries Antigravity and the executable check cannot complete while the copy is changing or temporarily unreadable
- **THEN** the run pauses briefly before retrying the check
- **AND** Nightshift checks the executable before starting it once it settles

#### Scenario: The Gemini API is the only eligible provider but is quota-blocked

- **WHEN** Claude, Codex, and Antigravity are unavailable and the opted-in Gemini API has a known quota reset
- **THEN** Auto queues the run for that reset
- **AND** Auto excludes the API when its opt-in is off

#### Scenario: Explicit provider choice or work already started

- **WHEN** a routine pins a provider, or an existing run must resume work it has begun
- **THEN** the selected provider is retained and usage is attributed to that provider
