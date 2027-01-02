# Take pull requests into the source

## Why

Versions are made from a source folder with uncommitted work. A pull request merged on GitHub never reaches it, so the next version would undo it. Nothing says either which copy of Nightshift is the main one.

## What changes

- `take_in_pull` merges a pull request with the source in isolation after the user's yes, tests it, writes it to the source and installs it. `list_taken_in` gives what the commit on main has to credit.
- `merge_pull` points there for someone else's pull request to that repository.
- A setting says whether a copy is only used, a contributor's or the main one.
- `list_files` and `search_files` work for routines that have a browser.

The requirements are in `openspec/specs/pull-request-collaboration/spec.md`.

## Not included

A queue for everyone who writes to the source, reminders about old pull requests, a contributor's own fork and routine, and bringing the source folder level with main by itself.
