# Provider display

## Purpose

Describe how Nightshift names the provider that did, or will do, something.

## Requirements

### Requirement: Name the recorded provider

Where a run, wait, error or message of a run is shown, Nightshift SHALL use the provider recorded for that run, or the one it waits for. The app SHALL show the name with its shared icon. Discord and Windows notifications SHALL show the name.

#### Scenario: A run on Codex asks for permission

- **WHEN** a run recorded on Codex asks for permission
- **THEN** the inbox, the Windows notification and the Discord message name Codex

#### Scenario: An old run has no provider

- **WHEN** a run without a recorded provider waits to try again
- **THEN** the reason says "its provider" and names nobody

### Requirement: Stay neutral where nobody specific is meant

Text about the agent in general, including prompts, SHALL NOT name a provider. Claude SHALL be named where the text is about Claude itself, such as its sign-in, plan, models and apps.

#### Scenario: A run carries on after an outage

- **WHEN** a run that was cut off carries on
- **THEN** its prompt gives the reason without naming a provider

### Requirement: Say which plan is used up

The app SHALL show a notice with the provider's name for each used-up plan that the default setting or a routine that's on can use.

#### Scenario: Only Codex is used up

- **WHEN** the Codex plan is used up and Automatic is the default
- **THEN** the notice names Codex and when it can be tried again
