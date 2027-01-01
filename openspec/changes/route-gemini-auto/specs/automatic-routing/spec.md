## ADDED Requirements

### Requirement: Automatic can use the Gemini preference

Automatic routing SHALL consider signed-in Antigravity when Claude and Codex are unavailable or limited. It SHALL prefer eligible Antigravity to the Gemini API and SHALL only select the API automatically when the existing paid API opt-in is enabled and an API key is set.

#### Scenario: Initial Auto selection

- **WHEN** Claude and Codex cannot work and Antigravity is signed in with no known quota block
- **THEN** Auto selects Antigravity, regardless of the API opt-in

#### Scenario: Antigravity rejects before work starts

- **WHEN** an Auto run receives a quota or sign-in rejection from Antigravity before work starts and Claude and Codex remain unavailable
- **THEN** it can switch to the Gemini API only if the API is enabled and available
- **AND** an Antigravity quota rejection does not block the Gemini API account

#### Scenario: Explicit provider choice or work already started

- **WHEN** a routine pins a provider, or an existing run must resume work it has begun
- **THEN** the selected provider is retained and usage is attributed to that provider
