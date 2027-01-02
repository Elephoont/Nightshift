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

### Requirement: Say why the staged smoke didn't pass

When the staged smoke of a release fails or takes too long, the update notice SHALL say why in at most 500 characters, without keys, addresses or temporary paths. The reason SHALL NOT be part of the release asset or its evidence, and SHALL NOT block a local install.

#### Scenario: A file is missing from the release

- **WHEN** the staged release can't load a source file
- **THEN** the notice names the missing file
- **AND** the local install goes on
