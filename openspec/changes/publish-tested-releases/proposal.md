# Publish tested releases

## Why

The updater keeps a tested release file that no routine can read, so nobody can publish it. Updating from releases depends on an environment variable that is hard to find.

## What changes

- The GitHub connection gets operations for labels and releases, including publishing a kept version. The rules are in `openspec/specs/release-publishing/spec.md`.
- The files of the last five publishable versions are kept.
- New files that Git doesn't ignore belong to the release file, which makes the staged smoke test complete.
- Settings has a switch for updates from GitHub releases.
- The license is part of the source, the installer and the release.

## Limits

A version before 1.18.44 leaves the license out of the copy it tests, so the first version that can be published is the one after 1.18.44. Versions before 1.18.44 refuse a release with a license and need one update by hand.
