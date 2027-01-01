# Antigravity quota

## Purpose

Describe how Connections reports quota from the Antigravity CLI for Nightshift's signed-in profile.

## Requirements

### Requirement: Show the latest quota report

Nightshift SHALL show the sanitized human-readable Antigravity usage report from its signed-in profile, including reset information when the CLI provides it. Nightshift SHALL record when it receives that report.

#### Scenario: Models take longer than usage

- **WHEN** the usage command returns a nonempty report while the models command is still running
- **THEN** the refresh shows the report with the time Nightshift received it

### Requirement: Clear unavailable quota

Nightshift SHALL clear any previously displayed quota report and its check time when usage fails, returns an empty report, or the profile loses sign-in.

#### Scenario: The usage command fails or returns an empty report

- **WHEN** a refresh produces no usable quota report
- **THEN** Connections shows quota as unavailable without a previous check time
