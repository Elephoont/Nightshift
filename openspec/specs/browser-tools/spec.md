# Browser tools

## Requirements

### Requirement: Offer a browser only where the user turned it on

Nightshift SHALL offer browser tools to runs of a routine whose browser setting is on and whose rules could allow a website, on every provider. The setting SHALL be off by default and count as more access when an agent turns it on. Subagents and routines created by a routine SHALL NOT get it.

#### Scenario: The setting is off

- **WHEN** a run of a routine without the setting starts, or calls a browser tool anyway
- **THEN** the tools aren't offered, and the call is refused

#### Scenario: There is no browser

- **WHEN** neither Chrome nor Edge is on the PC
- **THEN** opening a page fails with a message that says so

### Requirement: Hold pages and everything they load to the website rules

Opening a page SHALL be decided by the website rules, including asking. Every connection of the browser SHALL be held to the same rules, and a page's parts that aren't allowed SHALL be blocked and listed for the run.

#### Scenario: A page leads elsewhere

- **WHEN** a page redirects to, opens, frames, fetches from or connects to a website that isn't allowed
- **THEN** nothing reaches that website, and the run is told what was blocked

#### Scenario: A page needs approval

- **WHEN** the rules ask about a website
- **THEN** the run waits for the user, and a yes counts for that website until the run is over
- **AND** Always allow adds a rule for that website

### Requirement: Keep private addresses closed

The browser SHALL refuse private addresses, also if a public name leads to one. A page on this PC SHALL need a rule that names it, and Nightshift's own ports SHALL always be refused. Files, browser pages, extensions, downloads, uploads and free JavaScript SHALL NOT be available.

#### Scenario: A public name leads to a private address

- **WHEN** a name that the rules allow resolves to a private address
- **THEN** the connection is refused

#### Scenario: Any website is allowed

- **WHEN** the rules allow any other website but don't name this PC
- **THEN** a page on `localhost` is refused

### Requirement: Leave nothing behind

Each run SHALL have its own browser with an empty profile. Nightshift SHALL end all its processes and delete the profile when the run finishes, is stopped or reaches a limit. What a crash left SHALL be deleted at the next start.

#### Scenario: Two runs at once

- **WHEN** two runs use a browser at the same time
- **THEN** they share no cookies and no pages

### Requirement: Log steps and show pictures honestly

Each browser call SHALL be logged and count as a tool call, without the typed text. A screenshot SHALL be saved in the run's folder with a size limit, and be given to the model as a picture where its provider takes one.

#### Scenario: The model can't see pictures

- **WHEN** a run on Antigravity or a Gemini model before version 3 takes a screenshot
- **THEN** it gets the path, and is told that it can't see the picture
