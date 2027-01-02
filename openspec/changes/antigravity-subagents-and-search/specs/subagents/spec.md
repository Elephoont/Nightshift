# Subagents

The full text is in `openspec/specs/subagents/spec.md`, and for the web search in `openspec/specs/native-cli-tools/spec.md`.

## MODIFIED Requirements

### Requirement: It's certain who makes a call

On Codex and Antigravity, each subagent SHALL be a separate process of that program with a token of its own, which only leads to what a subagent may use, and their built-in subagents SHALL stay off.

#### Scenario: Antigravity uses a tool of its own in a subagent

- **WHEN** a subagent on Antigravity does something without asking that it wasn't given
- **THEN** the whole run is stopped, and nothing is started with that copy of Antigravity any more

### Requirement: Subagents count towards the limits of their run

One that's turned away because 3 are at work SHALL NOT count as one of the 10.

#### Scenario: A fourth at once

- **WHEN** a run asks for a fourth subagent while 3 are at work
- **THEN** it's refused, and the run can still start as many as before
