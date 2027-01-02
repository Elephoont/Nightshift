# Discord messages and presence

## Purpose

Send inbox items as direct messages only when the user isn't at the PC, if they choose so.

## Requirements

### Requirement: Hold direct messages at the PC

With the setting on, Nightshift SHALL hold inbox items that would go to direct messages while the user is at the PC. The setting SHALL be off by default. A locked PC SHALL count as away at once, and an unlocked one after the chosen minutes, 1 to 240, without keyboard or mouse. Which items count SHALL stay a setting of its own.

#### Scenario: The user leaves with something unread

- **WHEN** an item was held and the user locks the PC before reading or answering it
- **THEN** it is sent once
- **AND** items that were read or answered meanwhile are not sent

#### Scenario: Many items were held

- **WHEN** more than 8 items are due at once
- **THEN** one message says how many, and only items that need an answer follow, 8 at most

#### Scenario: A restart

- **WHEN** Nightshift restarts while items are held
- **THEN** they are still held, and none is sent twice

### Requirement: Never lose a message over presence

If presence isn't known, Nightshift SHALL send. It MAY first wait up to 30 seconds for the first look after the watcher starts. Turning the setting off SHALL send what is still held.

#### Scenario: The watcher stops

- **WHEN** the program that watches the PC stops
- **THEN** held and new items are sent, and Settings says why presence isn't known

### Requirement: Answer what was asked on Discord

Conversations, commands and replies on Discord, the server log, the overview and the test message SHALL NOT be held.

#### Scenario: A reply from Discord while at the PC

- **WHEN** the user replies to a report on Discord while at the PC
- **THEN** the answer is sent there at once

### Requirement: Watch with one process

One watcher SHALL serve both this setting and routines that start on something at the PC. Changing the setting SHALL NOT restart it while such routines need it.

#### Scenario: The setting is switched while the user is away

- **WHEN** an idle routine has started and the setting is switched off and on
- **THEN** the routine doesn't start again for the same absence
