# Update validation

## Purpose

Record the preinstall outcome for each Nightshift update attempt.

## Requirements

### Requirement: Keep bounded preinstall evidence

Nightshift SHALL attach completed preinstall evidence to the attempted version's update notice with its unique attempt ID. The evidence SHALL include outcome counts, named results for the installer and long-filename verification cases when reported, bounded case rows, and an omission count when rows are capped. Case evidence SHALL exclude test diagnostics, console output, arbitrary test names, and skip reasons.

#### Scenario: A candidate passes with a skipped case

- **WHEN** the preinstall suite exits successfully with a skipped case
- **THEN** the pass and skip outcomes are distinguishable in the notice after installation
- **AND** installation waits for active routines to finish

#### Scenario: A candidate fails preinstall

- **WHEN** the preinstall suite exits unsuccessfully and reports a failed case
- **THEN** the failed attempt carries the completed evidence when available
- **AND** the candidate is not installed
