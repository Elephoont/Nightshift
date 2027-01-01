# Native CLI tools

A routine can opt in to letting Claude runs and their subagents use Claude Code's built-in `Grep`, `Glob`, and `WebSearch` tools alongside Nightshift's own search tools. The option is off by default and for existing routines.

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

`Grep` and `Glob` SHALL resolve relative paths, `..`, and symlinks or junctions before applying read rules. Any search whose folder contains Nightshift's data, Claude, Codex, or Antigravity sign-ins, the original folder of a copy, a folder or file the routine may not read (including name rules), or a link to one SHALL be refused with a hint to use `search_files`, without naming the hidden entry. Scans that exceed their entry or time limit SHALL fail closed. `Glob` patterns and `Grep` `glob` filters that are absolute, odd, or contain `..` segments SHALL be refused.

#### Scenario: Refused folder, parent of protected data, link, or subagent

- **WHEN** a run or subagent searches a refused folder, a folder above protected data or sign-ins, a folder containing a file blocked by a name rule, or a link leading outside allowed folders
- **THEN** the call is refused and logged under the caller

### Requirement: WebSearch follows website rules

`WebSearch` SHALL only be offered when website rules do not refuse every site. An unfiltered search SHALL follow `otherSites`; a search with `allowed_domains` SHALL check each domain against the website rules; combining `allowed_domains` and `blocked_domains` SHALL be refused. The routine form SHALL state on its own line that search words go to Anthropic and that `WebSearch` follows website rules.

### Requirement: Other providers stay unchanged

The routine form SHALL say that the option only counts on Claude for now. On another provider, including when Automatic picks another provider, the run SHALL behave as before and log a note saying so.
