## ADDED Requirements

### Requirement: Git's own options don't hide a restricted command

Rules that ask or refuse SHALL also be compared with a git command without the options before its subcommand, and with `git.exe` or a full path to it read as `git`. This SHALL NOT make an allow rule fit.

#### Scenario: Options before the subcommand

- **WHEN** `git *` is allowed, `git push *` is refused, and a run asks for `git -C "C:\repo" --no-pager push`
- **THEN** the command is refused
- **AND** `git -C "C:\repo" log` is still allowed

#### Scenario: It isn't certain which command runs

- **WHEN** a git command is restricted, and an option before the subcommand is unknown or can set an alias
- **THEN** the command isn't allowed without approval
