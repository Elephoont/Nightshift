# Open pull requests from a contributor's fork

## Why

A contributor can't push to the main repository, so their pull requests come from a fork. The GitHub tool refused such a head.

## What changes

- `create_pull` takes `owner:branch` as head.
- A contributor saves their fork next to the main repository. Their pull requests into the main repository then only come from there.
- The README has a guide for contributors, with what their token can reach.

The requirements are in `openspec/specs/pull-request-collaboration/spec.md`.

## Not included

Keeping a contributor's own changes through release updates, and a ready-made routine for contributors.
