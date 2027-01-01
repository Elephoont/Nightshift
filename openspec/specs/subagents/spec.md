# Subagents

Only runs on Claude have subagents. Runs on Codex, Antigravity and the Gemini API don't, and aren't told about them.

## Requirements

### Requirement: Subagents follow the rules of their run

Every tool call of a subagent SHALL be decided by the same rules as a call of the run itself. A subagent SHALL only get file, command and web tools that the run has, and the tools that list and search files.

#### Scenario: A refused call

- **WHEN** a subagent asks for something that the routine's rules refuse
- **THEN** it doesn't happen, and the log shows it under the subagent's name

#### Scenario: Two approvals at once

- **WHEN** two subagents each wait for an answer
- **THEN** each request names its subagent, and each answer reaches the call it's about, in any order

#### Scenario: Tools that are for the run itself

- **WHEN** a subagent tries to report, save to memory, ask or message the user, start a routine or another subagent, or use a connection
- **THEN** it can't

#### Scenario: Unknown options

- **WHEN** a run starts a subagent of another kind, or with an option besides description, prompt and subagent_type
- **THEN** it's refused

### Requirement: Subagents count towards the limits of their run

Tool calls and tokens of subagents SHALL count towards the run's limits and the daily limit, also in a conversation that's carried on. At most 3 SHALL work at once, and a run SHALL start at most 10.

#### Scenario: A limit or Stop

- **WHEN** the run reaches a limit or the user stops it while a subagent works
- **THEN** the subagent and the programs it started end too

#### Scenario: Nearly at a limit

- **WHEN** a run with a busy subagent is nearly at a limit
- **THEN** the subagent is told once to finish, and so is the run itself

### Requirement: The run keeps its own result

The run SHALL wait for its subagents and get their results. What a subagent says, or an error that ends it, SHALL NOT become the run's report or error.

#### Scenario: A subagent fails

- **WHEN** a subagent is cut off by an error and the run itself can go on
- **THEN** the run goes on and reports itself

### Requirement: A version of the CLI is checked before it gets subagents

Nightshift SHALL check each version of the Claude CLI against a pretend API before its runs get subagents, and again when the code that starts or checks it changes.

#### Scenario: The check fails

- **WHEN** a version doesn't ask for everything a subagent does, does something that was refused, or gives a subagent other tools
- **THEN** runs go on without subagents, and the log of the first one says why
