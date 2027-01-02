# Antigravity quota

## Purpose

Describe how Nightshift shows the limits of the user's Google plan, as the Antigravity CLI reports them for Nightshift's signed-in profile.

## Requirements

### Requirement: Show the latest limits

Nightshift SHALL show each Antigravity limit in Settings and on the Usage page with the share used, its reset time and the time of the report, from the same reading that Automatic uses. It SHALL keep the sanitized report available in the CLI's own words. Nightshift SHALL record when it receives that report.

#### Scenario: Models take longer than usage

- **WHEN** the usage command returns a nonempty report while the models command is still running
- **THEN** the refresh shows the limits with the time Nightshift received the report

### Requirement: Say what isn't known

Nightshift SHALL NOT show a share or reset time that the report doesn't give. It SHALL name a missing limit, a missing reset time and the reason a report can't be used.

#### Scenario: One limit is missing

- **WHEN** the report gives only the weekly limit
- **THEN** that limit is shown with a sentence that the 5-hour limit isn't in the report

#### Scenario: The report is old

- **WHEN** the report is too old for Automatic to go by
- **THEN** its limits that haven't started again are shown with the age of the report
- **AND** a limit without a reset time isn't shown

### Requirement: Clear unavailable quota

Nightshift SHALL clear any previously displayed report and its check time when usage fails, returns an empty report, or the profile loses sign-in.

#### Scenario: The usage command fails or returns an empty report

- **WHEN** a refresh produces no usable quota report
- **THEN** the limits are shown as not known, without a previous check time

### Requirement: Show the same limits on Discord

The limits command and the pinned overview SHALL show the limits of Claude, Codex and Antigravity with the provider's name on each line. They SHALL NOT start the CLI to do so. The overview SHALL fit in one Discord message and SHALL shorten or leave out other entries before limits.

#### Scenario: Six limits and long names

- **WHEN** all three providers have two limits and routine names are long
- **THEN** the overview stays within one message and shows all six limits
