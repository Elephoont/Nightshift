# Pull request collaboration

## Purpose

Let a routine review and discuss other people's pull requests, without endless talk between AIs and without merging anyone's code unasked.

## Requirements

### Requirement: Choose whose news counts

A GitHub trigger SHALL count members, members and named accounts, or anyone. For news on an open pull request, both its author and the author of the comment or review MUST count.

#### Scenario: A stranger comments on a friend's pull request

- **WHEN** only members and a named friend count, and a stranger comments on the friend's pull request
- **THEN** no run starts

### Requirement: Follow open pull requests

New commits, comments and reviews SHALL start the routine once each. When nothing changed, a look SHALL cost one request once the token's account is known. Turning this on or updating Nightshift SHALL NOT bring old items. One pull request SHALL start a routine at most 12 times in 24 hours, and later news SHALL wait.

#### Scenario: The routine is busy

- **WHEN** news arrives while the routine can't start
- **THEN** the same news is offered at the next look

### Requirement: Mark what agents write

Comments and reviews posted on a pull request through the GitHub tool SHALL start with a visible line and a hidden mark. A mark SHALL only count on texts from the token's account. Such posts SHALL NOT start a run, also if the mark was removed from one that Nightshift recorded.

#### Scenario: Someone else copies the mark

- **WHEN** a friend's comment carries the mark
- **THEN** it counts as the friend's

### Requirement: Limit what agents write

After 3 posts in a row on a pull request, another SHALL need the user to write there or to allow more. There SHALL be at most 10 in 24 hours. Both SHALL survive a restart.

#### Scenario: A friend keeps answering

- **WHEN** 3 posts were made and only the friend has written since
- **THEN** the user is asked, and without a yes nothing is posted

### Requirement: Bind reviews and merges to a commit

A review SHALL be refused if the head isn't the given full SHA, and SHALL NOT approve. Merging from a fork, another account or an unknown origin SHALL ask the user with title, author, files and SHA. The yes SHALL count for that SHA only. The token account's pull requests from the repository's own branches SHALL merge without asking, unless a commit's author is another known account or the commits can't all be read. A commit without a known account SHALL NOT make it ask.

#### Scenario: A friend's branch in the user's own pull request

- **WHEN** a routine merges a pull request that it opened from a branch with a commit by another account
- **THEN** the user is asked with those commits listed, and without a yes nothing is merged

#### Scenario: New commits arrive while the user decides

- **WHEN** the head changes before the user says yes
- **THEN** nothing is merged, and the new commit needs a yes of its own
