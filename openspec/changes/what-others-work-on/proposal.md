# Show what others are working on

## Why

A routine could build what a contributor is building already, and a contributor's pull request could wait for days without anyone noticing. An accepted pull request was also dropped whenever main moved on before its turn.

## What changes

- The main Nightshift reads others' open pull requests and `Working on:` issues, shows them on the ideas board and gives them to agents with it.
- A pull request that has waited over 24 hours for this side is marked, with one notice per head commit.
- An accepted pull request stays in line while the source folder isn't level with main.

The requirements are in `openspec/specs/pull-request-collaboration/spec.md`.

## Not in this change

Comments in which someone says they take an issue, and comparing ideas with the list by their words.
