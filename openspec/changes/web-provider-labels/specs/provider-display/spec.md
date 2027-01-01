## ADDED Requirements

### Requirement: Display the provider in the web app

Nightshift SHALL display a provider label with a bundled icon in run history, routine summaries and provider plan cards. Running and finished runs SHALL display the stored provider or Provider unknown if there is no recognized provider. A queued Automatic run SHALL display Automatic even after a provider attempt, unless it is carrying on with a stored provider. A queued run without a bound continuation SHALL prefer the current configured provider and fall back to the stored provider when configuration is unavailable. Run details SHALL show the stored model only alongside its stored provider. Chat turn labels SHALL follow the same rules as Runs for queued turns, bound continuations, and recorded history. Run-linked inbox cards SHALL show the recorded provider or Provider unknown. Chat composition and provider-independent prompts SHALL use neutral wording. Routine summaries SHALL reflect the routine override or the app default.

#### Scenario: Routine form displays the configured provider

- **WHEN** a user opens the form to create, edit or copy a routine
- **THEN** the inherited provider option displays the Settings choice with its full name
- **AND** a spare-plan notice for Gemini or Antigravity displays the corresponding full name
