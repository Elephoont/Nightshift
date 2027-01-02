# Start, queue and order ideas from the board

## Why

An idea on the board was only done if a routine happened to pick it. The user couldn't start one, line several up, or say which comes first.

## What changes

- An open idea has Start if its routine is free, and Queue. The routine is the one the idea is meant for, or else the one that answers the user.
- A queued idea is saved on the idea itself and starts once its routine is free, one at a time for each routine, in the board's order.
- The card shows the routine, the place in the queue, the reason it waits, the run, or how the last run ended.
- Open ideas have a saved order, which agents and Discord see too.
- Stopping a run ends the commands of its subagents first, and a program is ended directly if taskkill fails.

## Choices

- Start and Queue differ when the plan is used up: Start tries anyway, like Run now, and Queue waits for the limit.
- Queued ideas wait while an update is being tested, because they would otherwise hold it up.

## Not in this change

Ranking by the Chat agent, ideas that depend on others, and several runs for one routine at once.
