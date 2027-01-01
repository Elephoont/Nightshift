## ADDED Requirements

### Requirement: Explicit GitHub repository access

Nightshift SHALL require a persisted Settings opt-in and an explicit routine grant for one GitHub repository before exposing authenticated repository operations.

#### Scenario: Default settings and existing routines

- **WHEN** a routine lacks the repository grant or Settings opt-in is off
- **THEN** the routine has no authenticated GitHub management tool and existing GitHub polling keeps working

#### Scenario: A routine gains or changes a repository grant

- **WHEN** an agent requests a new grant or a different repository by creating or editing a routine or undoing an edit
- **THEN** Nightshift requests approval and identifies the repository in the approval

#### Scenario: A routine is duplicated or creates a child

- **WHEN** a user duplicates a routine or an agent creates a child through the child creation tool
- **THEN** the new routine starts without the source routine’s GitHub management grant

#### Scenario: The grant changes before a request

- **WHEN** a tool call is about to send a request, including after an approval wait or while completing a multi-request operation
- **THEN** Nightshift rechecks the opt-in and current grant and refuses to send if either no longer authorizes it

### Requirement: Repository-bound GitHub requests

Nightshift SHALL construct requests at the GitHub API origin from the approved repository and fixed operation inputs. It SHALL keep the token out of agent environments, prompts, tool results, errors and logs, and refuse redirects.

#### Scenario: Maintenance workflow

- **WHEN** an authorized routine manages issues or a pull request
- **THEN** it can read repository metadata, branches, issues, comments, pull requests, changed files, reviews, checks and commit statuses, and create or update issues, comments and pull requests

#### Scenario: Mark a draft pull request ready

- **WHEN** an authorized routine asks to mark a pull request ready
- **THEN** Nightshift resolves its ID in the granted repository and sends the fixed ready-for-review mutation after rechecking access

#### Scenario: Merge a pull request

- **WHEN** an authorized routine asks to merge a pull request
- **THEN** Nightshift requires the full head SHA and supplies it to GitHub for the merge

#### Scenario: Out-of-scope input

- **WHEN** the routine supplies an unsupported operation or malformed identifier
- **THEN** Nightshift rejects it before sending a request

#### Scenario: GitHub refuses the request

- **WHEN** GitHub rejects the token or its permissions
- **THEN** the tool returns a safe status-based error without including the credential or raw error response

#### Scenario: Large GitHub results

- **WHEN** the serialized tool output would exceed 12,000 UTF-16 code units
- **THEN** Nightshift returns bounded JSON marked as shortened, prioritizing identifiers and keeping retained commit SHAs whole
- **AND** shortened issue lists prioritize number, state, title and the REST pull request marker
- **AND** shortened pull results prioritize the REST draft flag, mergeability fields and both commit SHAs ahead of body text and branch refs
- **AND** shortened results warn that bodies and patches may be incomplete and must not be used to rewrite a body

#### Scenario: Comment and patch continuation

- **WHEN** comment or pull file pages must be shortened
- **THEN** they prioritize comment IDs, file names and SHAs, and body or patch excerpts over incidental metadata
- **AND** GitHub-omitted patches are explicitly identified
- **WHEN** shortening omits a filename
- **THEN** tool guidance explains how to relist the same range with one file per page and reuse the exact recovered filename and its pagination for patch reads
- **WHEN** a routine reads a comment body or pull file patch in chunks
- **THEN** Nightshift uses fixed read-only routes in the granted repository, returns bounded redacted text and a next offset, and detects text changes between chunks

#### Scenario: Paginated lists

- **WHEN** a routine requests a page
- **THEN** Nightshift reports the page, page size and next page number or null, without forwarding GitHub's Link URLs
- **AND** issue and pull request lists accept open, closed or all, defaulting to all

#### Scenario: Review a repository grant

- **WHEN** a user views routine permissions or a grant approval
- **THEN** the permissions summary shows the configured repository alongside the GitHub connection

#### Scenario: Sensitive mutation

- **WHEN** the routine requests repository deletion, transfer, archiving, rename or a visibility change, or a change to collaborators, deploy keys, webhooks or secrets
- **THEN** the first slice refuses it
