# Native CLI tools

A routine can opt in to letting Claude runs and their subagents use Claude Code's built-in `Grep`, `Glob`, and `WebSearch` tools alongside Nightshift's own search tools, and runs on Codex and Antigravity the web search of that program. The option is off by default and for existing routines.

## Requirements

### Requirement: Opt-in per routine and treated as wider access

Each routine SHALL have a `cliTools` setting that defaults to `false`. It SHALL only be written to `routine.yaml` when `true`, so older Nightshift versions can still read files where it is off. Turning it on SHALL count as wider access and require user approval when an agent creates or edits a routine through control tools. Routines created through `create_routine` SHALL start with `cliTools` off.

#### Scenario: Existing and default routines

- **WHEN** a routine has no `cliTools` field in `routine.yaml`
- **THEN** `cliTools` is `false`, and the tools offered to Claude are unchanged

#### Scenario: An agent turns it on

- **WHEN** an agent creates or edits a routine with `cliTools: true` and the routine did not already have it
- **THEN** Nightshift asks the user for approval before saving the change

### Requirement: Every native search call is checked and logged

When `cliTools` is `true` on a Claude run, `Grep`, `Glob`, and (when website rules can allow any site) `WebSearch` SHALL be offered to the run and its subagents, and every call SHALL pass through Nightshift's approval gate, log, limits, and inbox.

#### Scenario: Allowed search

- **WHEN** a Claude run or subagent calls `Grep` or `Glob` on an allowed folder that contains no protected paths, unreadable files or folders, or links to them
- **THEN** the search runs, its result reaches the agent, and it is logged and counted

#### Scenario: Ask rule

- **WHEN** a routine's read or website rules return `ask` for a `Grep`, `Glob`, or `WebSearch` call
- **THEN** the request waits in the inbox and the user's answer resumes that exact call

### Requirement: Protected places, unreadable entries, and escaping patterns stay blocked

`Grep` and `Glob` SHALL resolve relative paths, `..`, and symlinks or junctions before applying read rules. Any search whose folder contains Nightshift's data, Claude, Codex, or Antigravity sign-ins, the original folder of a copy, a folder or file the routine may not read (including name rules), or a link to one SHALL be refused with a hint to use `search_files`, without naming the hidden entry. Scans that exceed their entry or time limit SHALL fail closed, and the routine form and the prompt SHALL say that large folders are refused. `Glob` patterns and `Grep` `glob` filters that are absolute, odd, or contain `..` segments SHALL be refused.

#### Scenario: Refused folder, parent of protected data, link, or subagent

- **WHEN** a run or subagent searches a refused folder, a folder above protected data or sign-ins, a folder containing a file blocked by a name rule, or a link leading outside allowed folders
- **THEN** the call is refused and logged under the caller

### Requirement: WebSearch follows website rules

`WebSearch` SHALL only be offered when website rules do not refuse every site. An unfiltered search SHALL follow `otherSites` and any stricter (`ask` or `refuse`) website rule not covered by plain domains in `blocked_domains` (upgrading `otherSites: "ask"` to refusal when a refused site is uncovered); a search with `allowed_domains` SHALL check each domain against the website rules and any overlapping stricter rule; open-ended wildcard rules such as `admin.*` SHALL NOT be treated as excluded by `blocked_domains`; combining `allowed_domains` and `blocked_domains` SHALL be refused. The routine form SHALL state on its own line that search words go to Anthropic and that `WebSearch` follows website rules.

### Requirement: Codex's web search only where every website is allowed

Codex doesn't ask before it searches the web. With `cliTools` on, a run on Codex and its subagents SHALL get Codex's web search only if the website rules allow every site without exceptions. Each search SHALL be logged under who made it and count as a tool call. Codex's own shell and file editing SHALL stay off.

#### Scenario: Not every website is allowed

- **WHEN** a routine with `cliTools` on runs on Codex, and a website rule asks or refuses
- **THEN** web search stays off, and the log says why

#### Scenario: A search although it's off

- **WHEN** Codex searches the web in a run that doesn't have web search
- **THEN** the run is stopped

### Requirement: Antigravity's web search only where every website is allowed and a check has passed

Antigravity doesn't ask before it searches the web either. With `cliTools` on, a run on Antigravity and its subagents SHALL get its web search only if the website rules allow every site without exceptions, and only if a check with a pretend Google shows that the hook lets through exactly that tool and refuses the others. The hook SHALL learn this from the environment of the run's own process, and SHALL refuse the search if that isn't clear. Each search SHALL be logged under who made it and count as a tool call. Its own file, command and page tools SHALL stay off.

#### Scenario: Two runs at once

- **WHEN** a run with web search and one without work at the same time
- **THEN** only the first one can search

#### Scenario: The check of the search fails

- **WHEN** a version of Antigravity doesn't pass the check of its web search, without getting around the rules
- **THEN** runs go on without that search, and the log of each one says why

#### Scenario: Another tool of its own

- **WHEN** Antigravity uses any other tool of its own in a run that may search
- **THEN** the run is stopped, and that copy isn't used again

### Requirement: The Gemini API stays unchanged

The routine form SHALL say what the option does on each provider. On the Gemini API, including when Automatic picks it, the run SHALL behave as before and log a note saying so.
