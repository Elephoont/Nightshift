# One line for everyone who changes the source

## Why

A pull request could only be taken in while nothing else was changing the source, so the user had to find the right moment. Two writers at once would also undo each other's work. And an author didn't hear about a conflict that only they could solve.

## What changes

- An accepted pull request waits for its turn, also across a restart. Work that has begun finishes first, and work that hasn't begun waits for the pull request.
- Everything the yes depended on is checked again at its turn.
- Settings, Updates shows what waits and why, and can take it out.
- The author is told about a conflict with main, once per commit. A conflict with unpublished work stays on this PC.
- The ready-made routine for contributors can't reset a branch with `git switch -C` unasked.

The requirements are in `openspec/specs/pull-request-collaboration/spec.md`.

## Not included

A list of pull requests that wait too long, and the main side skipping what contributors work on.
