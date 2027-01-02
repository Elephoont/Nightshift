# Update validation

## Purpose

Record the preinstall outcome for each Nightshift update attempt.

## Requirements

### Requirement: Keep bounded preinstall evidence

Nightshift SHALL attach completed preinstall evidence to the attempted version's update notice with its unique attempt ID. The evidence SHALL include outcome counts, named results for the installer and long-filename verification cases when reported, bounded case rows, and an omission count when rows are capped. Evidence for cases that passed or were skipped SHALL exclude test diagnostics, console output, arbitrary test names, and skip reasons. Failed cases SHALL come first, each with its name, file, and a bounded error.

#### Scenario: A candidate passes with a skipped case

- **WHEN** the preinstall suite exits successfully with a skipped case
- **THEN** the pass and skip outcomes are distinguishable in the notice after installation
- **AND** installation waits for active routines to finish

#### Scenario: A candidate fails preinstall

- **WHEN** the preinstall suite exits unsuccessfully and reports a failed case
- **THEN** the inbox notice and the repair run's prompt name the failed case with its error, ahead of cases that passed
- **AND** the code of the error behind it is included if there is one, such as for "fetch failed"
- **AND** the end of the test log is only included when no failed case could be named
- **AND** the candidate is not installed

### Requirement: Tell a timeout from a failed test

When the preinstall tests are stopped because they took too long, the inbox notice and the repair run's prompt SHALL say that it was a timeout, name the test files that weren't done with how long each had been running, and give the elapsed time. Partial evidence SHALL NOT count as passed or make a release publishable.

#### Scenario: One test file hangs

- **WHEN** a test file doesn't end before the limit
- **THEN** the notice names it, apart from files that were done and files that hadn't begun
- **AND** the candidate is not installed

### Requirement: Retry a repair run that did nothing

Nightshift SHALL start a repair run again when it fails before its agent did anything. Each start SHALL count towards the limit of three tries in a row, and later tries SHALL wait a few minutes.

#### Scenario: The provider times out

- **WHEN** a repair run fails before its agent did anything and fewer than three tries were made
- **THEN** a new repair run with the same failure details is queued for a few minutes later
- **AND** the failure does not count towards pausing the routine

#### Scenario: The third try also did nothing

- **WHEN** the third repair run fails before its agent did anything
- **THEN** the inbox says once that the update wasn't fixed
- **AND** no further repair run starts by itself

#### Scenario: The repair had begun, or repairs are off

- **WHEN** a repair run fails after its agent began, or the user has turned repairs off
- **THEN** it is not started again by itself

#### Scenario: Another update begins while a repair waits

- **WHEN** a repair run is queued and hasn't begun, and another update from the source folder starts
- **THEN** the repair run ends with that reason, and a failure of the new update gets a repair of its own
- **AND** a repair run that is at work or was cut off halfway stays

#### Scenario: A GitHub release is installed while a repair waits

- **WHEN** an update from a GitHub release starts while a repair run waits
- **THEN** the repair run stays, also if the release fails
- **AND** it ends once the release is installed, if that is the version the repair was for or a newer one

### Requirement: Keep own changes through release updates

Before a release is installed, the installed version SHALL be compared with the release of its own number. Line ends, private and ignored files, and tests on their own SHALL NOT count as changes. Without changes, the release SHALL be installed as it is, without needing Git or a source folder. With changes, they SHALL be merged three ways with the new release in an isolated Git folder, and the merged version SHALL pass all tests before it's installed. Both tags SHALL have exactly the files of their published releases. The source folder, its branch and its index SHALL NOT be read for the merge or changed. The notice and the settings SHALL name the files with own changes.

#### Scenario: A clean merge

- **WHEN** the installed version and a new release changed different lines
- **THEN** the installed result has both, with the release's version number, and unfinished work in the source folder isn't in it

#### Scenario: A conflict

- **WHEN** both changed the same lines
- **THEN** nothing is installed, one notice names the files and how to solve it, and nothing is fetched or tested again until there's a newer release or another installed version

#### Scenario: It can't be told what's their own

- **WHEN** there's no release of the installed version, Git is missing, or a tag differs from its release
- **THEN** nothing is replaced, and the reason is given once
- **AND** only the user can choose that this release replaces the changes, for the version that's installed now

#### Scenario: GitHub is out of reach

- **WHEN** a release or its code can't be fetched
- **THEN** nothing is changed, there's no notice, and it's tried at the next look

#### Scenario: The merged version fails its tests

- **WHEN** a test fails on the merged version
- **THEN** the installed version stays, no repair run starts, and the notice says that own changes were in it

#### Scenario: Everything is in the release

- **WHEN** a release has all own changes, also through another commit
- **THEN** the release is installed as it was published, and the settings say that nothing of their own is left

### Requirement: Don't undo an update from an older source

Installing from a source folder with an older version than the installed one SHALL need the user's confirmation. An update by a routine SHALL be refused then, also if it was prepared before, and the answer SHALL say how to merge the newest version.

#### Scenario: A routine installs from an older clone

- **WHEN** a release was installed and the clone still has the version before it
- **THEN** `install_update` is refused, and nothing is tested or installed

### Requirement: Say why the staged smoke didn't pass

When the staged smoke of a release fails or takes too long, the update notice SHALL say why in at most 500 characters, without keys, addresses or temporary paths. The reason SHALL NOT be part of the release asset or its evidence, and SHALL NOT block a local install.

#### Scenario: A file is missing from the release

- **WHEN** the staged release can't load a source file
- **THEN** the notice names the missing file
- **AND** the local install goes on
