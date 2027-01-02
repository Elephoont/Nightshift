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

### Requirement: Take a pull request into the source

On the main Nightshift, a pull request SHALL only get into the source after the user's yes for its head SHA, and nothing of it SHALL be fetched or run before that. It SHALL be merged with the source as it is, including uncommitted work, in an isolated Git folder that ignores the settings and attributes of the PC and the pull request. The source SHALL only be written after all tests passed on the merged copy, while no run is active, and only if it's still what was merged. Otherwise it SHALL be merged and tested again, 3 times at most. The source's own Git SHALL only be read. A source whose HEAD isn't the newest commit of main SHALL be refused before the user is asked.

#### Scenario: A stale branch without conflicts

- **WHEN** a branch from an older main is taken in and its tests pass
- **THEN** the source has both changes, the version is installed, the notice names pull request, SHA and author, and the next own version still has the change

#### Scenario: A conflict or a failed test

- **WHEN** both sides changed the same lines, or a test fails on the merged copy
- **THEN** the source is unchanged, the notice or answer says why, and no repair run starts

#### Scenario: A crash while the source is written

- **WHEN** Nightshift starts again after only some files were written
- **THEN** the source is put back, or completed if that version is running, and a file that someone else changed since is left alone and named

#### Scenario: A hostile pull request

- **WHEN** it changes Git's own settings files, or has links, submodules or a file that the source ignores
- **THEN** it's refused, and nothing changes

### Requirement: Let one change into the source at a time

The user SHALL be able to accept a pull request at any time. An accepted one SHALL wait while a run that may change the source without asking is at work, while an update is on its way, and while a failed update is being fixed. Runs that haven't begun and may change the source SHALL wait for it and say so, except in conversations. Other runs SHALL go on. If what it waits for sleeps itself, such as for a usage limit, no run SHALL be held back. At its turn, the role, the routine's access, the pull request's state, base and head SHA and the source folder SHALL be checked again. The line SHALL survive a restart and SHALL NOT hold a token. If GitHub can't be reached or the source isn't level with main, it SHALL stay in line, be tried again, and hold no other run back. If main and the source move on during its tests, it SHALL go back in line without a second yes, and its tests SHALL begin 3 times at most. After 3 days without a turn, or if another check fails, the pull request SHALL leave the line with a notice that says why. The user SHALL be able to take it out until its tests begin. The same commit SHALL NOT be queued or asked about twice.

#### Scenario: Accepted while a feature is being built

- **WHEN** the user accepts a pull request while one run changes the source and another is queued
- **THEN** the first run finishes and its update is installed, then the pull request is taken in, and then the queued run starts

#### Scenario: It changed while it waited

- **WHEN** the pull request gets a new commit or is closed before its turn
- **THEN** nothing of it is taken in, and the notice says why

#### Scenario: Main moved on while it waited

- **WHEN** its turn comes and the source isn't level with main
- **THEN** it stays in line and says so, other runs go on, and it's taken in once the source is level

#### Scenario: Nightshift restarts

- **WHEN** Nightshift restarts while a pull request waits or is being tested
- **THEN** it's still in line and the user isn't asked again, but tests that were cut off 3 times aren't started again

### Requirement: Know what others are working on

Only the main Nightshift with GitHub management on SHALL read the main repository's open pull requests and open issues titled `Working on:`, at most every 15 minutes, leaving out the token's account and bots. The ideas board SHALL show them, and agents SHALL get them with the board and when they take an idea. Taking an idea SHALL NOT be refused for it. Each title and name SHALL be one short line without control characters, limited in number and marked as information. The last list SHALL survive a restart and a GitHub failure, with its age.

#### Scenario: A friend opens a draft

- **WHEN** a friend has a draft pull request
- **THEN** the board shows it, and an agent that lists or takes ideas is told not to start the same thing

#### Scenario: The role changes

- **WHEN** the role isn't main any more, or management is turned off
- **THEN** nothing is read or shown

### Requirement: Notice pull requests that wait too long

A listed pull request SHALL count as waiting from the first commit or text of its author after the last text from the token's account. A review of its head SHALL answer that commit. After 24 hours it SHALL be marked, with one notice per head SHA. A draft, and a commit that's in line, being tested or taken in, SHALL NOT be marked. A pull request that hasn't changed SHALL cost no request of its own.

#### Scenario: It waits for its author

- **WHEN** the token's account wrote last
- **THEN** it isn't marked, however long that takes

### Requirement: Tell the author about a conflict once

A conflict SHALL change nothing and name the files to the user. If the pull request conflicts with main too, its author SHALL get one comment per head SHA, which SHALL count towards the limits for agents' posts and only name files of the pull request. If it only conflicts with work that isn't published, the author SHALL NOT be told. If GitHub reports the conflict beforehand, the user SHALL NOT be asked.

#### Scenario: A conflict with unpublished work

- **WHEN** the pull request fits main but not the source
- **THEN** nothing is posted on GitHub, and the notice says that it can be tried again later

### Requirement: Know what this Nightshift is for

Nightshift SHALL be for use only, a contributor's or the main one, and only the user SHALL set that. A new database SHALL start as use only. An older one SHALL stay without a role and be asked once. Without a role, pull requests SHALL NOT be taken in, and someone else's pull request to the repository of its own source SHALL NOT be merged on GitHub. Only the main one or one without a role SHALL publish releases. A copy that isn't the main one SHALL NOT merge into the main repository through the GitHub tool.

#### Scenario: A contributor uses the main one's routines

- **WHEN** a routine on a contributor's Nightshift publishes a release or merges into the main repository
- **THEN** it's refused, and the answer says why

### Requirement: Open a pull request from a fork

The head of a new pull request SHALL be a branch or `owner:branch`, with account and branch each checked before anything is sent. Its base SHALL be a plain branch of the routine's repository. A contributor's setting SHALL hold their fork, which belongs to another account than the main repository. It SHALL only be suggested until the user saves it, and SHALL be kept when the role changes. With a fork saved, a contributor's pull request into the main repository SHALL come from the fork's owner. Without one, and in every other role, heads SHALL NOT be limited further. The prompt, the app's settings for agents and the tool SHALL name the fork and the form of the head.

#### Scenario: A contributor sends a feature

- **WHEN** the fork is `friend/app` and a routine opens a pull request from `friend:feature`
- **THEN** GitHub gets exactly that head, and a plain branch as base

#### Scenario: The head isn't from the fork

- **WHEN** a contributor's routine gives a plain branch or another owner for the main repository
- **THEN** nothing is sent, and the answer names the right form

### Requirement: Send only recent branches

Before a contributor with a saved fork opens a pull request into the main repository, GitHub SHALL be asked which commits of the base the branch lacks. Commits from the last 6 hours MAY be missing. If an older one is missing, the branch isn't on GitHub, or GitHub can't answer, nothing SHALL be sent, each with its own message. Every other role and repository SHALL go on without that question.

#### Scenario: Main moved on while the feature was built

- **WHEN** the branch lacks only commits from the last 6 hours
- **THEN** the pull request is sent

#### Scenario: A stale branch

- **WHEN** the branch lacks an older commit of the base
- **THEN** nothing is sent, and the answer says how many commits are missing and how to merge them

### Requirement: Offer a contributor a ready-made routine

The list of ready-made routines SHALL recommend the one for contributors if that's the role, and SHALL leave it out on the main Nightshift. Otherwise it SHALL say what to set first. The main repository, and a source folder that's a clone of the fork, SHALL be filled in. Only the user's press on the form SHALL create it. Its rules SHALL allow the Git commands that it needs, ask for each push, and refuse a force push and `git reset --hard`.

#### Scenario: The fork isn't saved

- **WHEN** a contributor without a saved fork opens the list
- **THEN** the routine says to enter the fork first
