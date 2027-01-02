# Keep own changes through release updates

## Why

A release replaced the installed version, with everything a contributor had changed in it. So contributors had to leave release updates off and merge each version by hand.

## What changes

- Own changes are how the installed version differs from its own release. They're merged with the new release, tested in full and installed.
- A conflict, or anything that leaves it unclear what's their own, installs nothing and is said once. Only the user can have a release replace the changes.
- Installing from a source folder that's older than the installed version needs the user's confirmation, and is refused to routines.

The requirements are in `openspec/specs/update-validation/spec.md`.

## Not in this change

Solving conflicts by an agent, and bringing the contributor's clone up to date.
