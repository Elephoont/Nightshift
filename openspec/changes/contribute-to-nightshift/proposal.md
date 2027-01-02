# A ready-made routine for contributors, and only recent pull requests

## Why

Main moves several times a day, so a contributor's pull request from an old branch costs the main side work. Two people could also build the same thing. Each contributor had to put a routine for this together by hand.

## What changes

- A ready-made routine, "Contribute to Nightshift", says what it takes on, builds on the newest main, tests, asks before it pushes, and answers reviews before it starts anything new.
- The list recommends it to a contributor, fills in what Settings knows and says what's missing.
- `create_pull` refuses a contributor's branch that lacks commits of the base older than 6 hours.

The requirements are in `openspec/specs/pull-request-collaboration/spec.md`.

## Not included

One queue for everyone who writes to the source, pull requests that wait too long, asking a contributor once about a conflict, and the main side skipping what contributors work on.
