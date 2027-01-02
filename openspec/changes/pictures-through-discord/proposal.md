# Pictures through Discord

## Why

Pictures work both ways in the app, but on Discord the agent only got a link to what the user attached, and the user never saw what an agent attached. That's where a phone with a camera is.

## What changes

- Pictures attached to a message on Discord are stored and passed on as in the app.
- Pictures that an agent attached follow its report in threads and direct messages.
- Each message of a report has a key and is counted, so a failed connection neither loses nor repeats any. A busy or broken Discord is now tried again after 15 seconds too, like a failed connection.

The requirements are in `openspec/specs/pictures/spec.md`.

## Not included

Making pictures, browser screenshots as pictures on Antigravity, other kinds of files, and making large pictures from Discord smaller.
