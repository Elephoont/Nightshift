# Release publishing

## Purpose

Publish a version that was tested and installed on one PC as a GitHub release, and let other PCs update from it.

## Requirements

### Requirement: Publish only what was tested

Nightshift SHALL publish a release only from the file it kept of a version whose preinstall tests and staged smoke passed and which was installed. The caller SHALL only name the version, the full commit SHA and the notes. Before anything is written, Nightshift SHALL check that the kept file matches its digest, that the commit is on the default branch, and that the commit has exactly the release files, comparing Git blob hashes and allowing for CRLF stored as LF.

#### Scenario: The commit differs from the tested version

- **WHEN** a release file is changed, missing or extra in the commit, or the commit isn't on the default branch
- **THEN** nothing is written to GitHub
- **AND** the answer names up to 20 files that differ and counts the rest

#### Scenario: The version can't be published

- **WHEN** no file of the version is kept, its smoke didn't pass or its bytes changed
- **THEN** the call is refused before GitHub is asked anything

### Requirement: Never leave a wrong or second release

Nightshift SHALL create a draft, upload the file, compare GitHub's digest and size, and only then publish. It SHALL NOT change a published release or replace its file.

#### Scenario: An upload is cut off

- **WHEN** the same call is made again after an interruption at any step
- **THEN** it goes on with the draft or finds the finished release
- **AND** there is one release with the tested file

#### Scenario: An older version is published after a newer one

- **WHEN** a newer version is published already
- **THEN** the older one doesn't become the latest release

### Requirement: Keep to the grant

Every request SHALL go to the granted repository on api.github.com, or uploads.github.com for the file, with access checked again before each one. Redirects SHALL be refused, and the token SHALL NOT appear in results, logs or errors.

### Requirement: Keep the files of recent versions

Nightshift SHALL keep the release files of the last five versions that can be published, and that of the latest install whatever its outcome. New files that Git doesn't ignore SHALL be part of a release file.

### Requirement: Choose updates from releases

The user SHALL be able to turn updates from a repository's releases on and off under Settings. They SHALL be off by default, and the page SHALL show the last check or its error.

#### Scenario: It's off

- **WHEN** updates from releases are off
- **THEN** no request for releases is made

#### Scenario: A release can't be made ready

- **WHEN** a release fails before its tests begin, such as when its packages can't be downloaded
- **THEN** it is tried again after 30 minutes and after 3 hours, at most three times in all, also across restarts

#### Scenario: A release fails its tests or doesn't start

- **WHEN** the tests of a release fail or its installation is undone
- **THEN** it is not tried again by itself and no repair run starts
- **AND** the user can try it again under Settings

#### Scenario: Nightshift restarts or updates

- **WHEN** Nightshift restarts or installs a release
- **THEN** the choice, the routines and their memory stay as they were
