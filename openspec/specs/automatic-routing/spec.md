# Automatic routing

## Requirements

### Requirement: Automatic can use the Gemini preference

Automatic routing SHALL consider signed-in Antigravity when Claude and Codex are unavailable or limited. It SHALL prefer eligible Antigravity to the Gemini API and SHALL only select the API automatically when the existing paid API opt-in is enabled and an API key is set.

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
