# Difficulty ratings for Automatic

## Why

Claude goes first below 80% used. Small, well-specified tasks don't need that, and could save Claude's limits by going to Antigravity.

## What changes

- Ideas and runs started by an agent can have a rating: small, medium or large, by how hard the work is for a coding agent, with a reason and who gave it.
- The user's rating wins over an agent's. An agent can rate an idea without changing its words.
- On Automatic, small tasks go to Antigravity first if it is known to have more than 30% left. Large ones do not go there while Claude or Codex can work.
- Without a rating, Nightshift may guess medium or large, never small.
- After a small task fails or hits a limit of the run, or its agent finds it harder, the next try counts as at least medium.
- An update runs its test files on half of the cores, because a fully loaded PC made sound tests fail.

## Not included

Cheaper models within a provider, a ranking of models, starting work from the board, and a rating per subagent.
