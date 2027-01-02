# Subagents

Runs on Claude, Codex and Antigravity have subagents. Runs on the Gemini API don't, and aren't told about them.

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

### Requirement: It's certain who makes a call

Nightshift SHALL know for each tool call whether the run or which subagent made it, and refuse a call if it can't tell. On Codex and Antigravity, each subagent SHALL be a separate process of that program with a token of its own, which only leads to what a subagent may use, and their built-in subagents SHALL stay off. On Antigravity each subagent SHALL also have a folder of its own, which is removed when it ends, and its conversation SHALL NOT be one that a run can carry on.

#### Scenario: A subagent on Codex or Antigravity calls a tool for the run

- **WHEN** a call with a subagent's token names a tool that isn't for subagents
- **THEN** Nightshift refuses it, whether or not that tool was offered

#### Scenario: Codex uses a tool of its own in a subagent

- **WHEN** a subagent on Codex does something without asking that it wasn't given
- **THEN** the whole run is stopped

#### Scenario: Antigravity uses a tool of its own in a subagent

- **WHEN** a subagent on Antigravity does something without asking that it wasn't given
- **THEN** the whole run is stopped, and nothing is started with that copy of Antigravity any more

#### Scenario: Antigravity tries its built-in subagents

- **WHEN** Antigravity asks for a subagent of its own and the hook refuses it
- **THEN** the run goes on
- **AND** if one starts all the same, the run is stopped and that copy isn't used again

### Requirement: Subagents count towards the limits of their run

Tool calls and tokens of subagents SHALL count towards the run's limits and the daily limit, also in a conversation that's carried on. At most 3 SHALL work at once, and a run SHALL start at most 10. One that's turned away because 3 are at work SHALL NOT count as one of the 10. Antigravity makes one tool call at a time, so its subagents work one after another, and the prompt SHALL say so.

#### Scenario: A limit or Stop

- **WHEN** the run reaches a limit or the user stops it while a subagent works
- **THEN** the subagent and the programs it started end too

#### Scenario: Nearly at a limit

- **WHEN** a run with a busy subagent is nearly at a limit
- **THEN** the subagent is told once to finish, and so is the run itself
- **AND** the tokens kept in reserve for that grow with the number of subagents at work, up to half of the limit

#### Scenario: Waiting for the user

- **WHEN** a subagent waits for the user's answer
- **THEN** the run's time goes on as long as another subagent works, and stands still when all of them wait or the run itself waits

### Requirement: The run keeps its own result

The run SHALL wait for its subagents and get their results. What a subagent says, or an error that ends it, SHALL NOT become the run's report or error.

#### Scenario: A subagent fails

- **WHEN** a subagent is cut off by an error and the run itself can go on
- **THEN** the run goes on and reports itself

### Requirement: A version of the CLI is checked before it gets subagents

Nightshift SHALL check each version of the Claude CLI, Codex and Antigravity against a pretend API before its runs get subagents, and again when the code that starts or checks it changes.

#### Scenario: The check fails

- **WHEN** a version doesn't ask for everything a subagent does, does something that was refused, or gives a subagent other tools
- **THEN** runs go on without subagents, and the log of each one says why
- **AND** that version isn't checked again until Nightshift restarts
