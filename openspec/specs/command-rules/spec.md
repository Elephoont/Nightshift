# Command rules

## Requirements

### Requirement: Quotes don't hide a restricted command

Rules that ask or refuse SHALL be compared with a command as written and with the words PowerShell would pass on. The strictest answer SHALL win, and the unquoted reading SHALL NOT make an allow rule fit.

#### Scenario: A quoted subcommand

- **WHEN** `git *` is allowed, `git push *` is refused, and a run asks for `git "push" origin`
- **THEN** the command is refused

#### Scenario: A command that can't be read with certainty

- **WHEN** some command is restricted and a command uses `--%`, splatting, a comment, an open quote or text stuck to a quoted word
- **THEN** it isn't allowed without approval

### Requirement: Literal characters in allowed git commands don't ask

Characters that are plain text inside quotes SHALL NOT count as chaining, redirects or variables in git commands that take their arguments literally.

#### Scenario: A log format

- **WHEN** a rule allows `git log *` and a run asks for `git log --format="%an <%ae> | %s"`
- **THEN** it starts without an approval request
- **AND** without a matching allow rule, the answer for other commands applies

#### Scenario: Something could still run

- **WHEN** a special character is outside quotes, `$` or a backtick is inside double quotes, an argument contains a double quote, the text has line breaks or typographic quotes, or the program or git command isn't on the literal list
- **THEN** the command never matches an allow rule

#### Scenario: Always allow

- **WHEN** a command asks for approval
- **THEN** Always allow is only offered if its new rule would allow that exact command, and never for a command with a star
