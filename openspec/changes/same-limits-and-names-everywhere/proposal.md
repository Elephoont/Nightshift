# Same limits and names everywhere

## Why

Antigravity's limits were only shown as raw text in Settings, and not at all on the Usage page or Discord. Several texts also named Claude where another provider did the work.

## What changes

- Antigravity's limits are shown like those of Claude and Codex, in Settings, on the Usage page, in the limits command and in the pinned overview.
- What a report doesn't say is named instead of guessed.
- Runs, waits, errors and notifications name the recorded provider. General text is neutral.

Specs: `antigravity-quota` (changed), `provider-display` (new). Both are merged into `openspec/specs`.

## Not included

How Automatic chooses, new sources for limits, and new icons.
