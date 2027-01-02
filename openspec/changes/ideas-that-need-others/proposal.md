# Ideas that need others first

## Why

Some ideas build on others. The board only had an order, so a queued idea could start before the one it builds on was done.

## What changes

- An idea can name others that have to be done first, in its form or by asking an agent in a conversation.
- Until then no routine can take it, and it waits in the queue without holding up what's behind it.
- Cards show their number, what they need and what needs them.

The behavior is in the spec `ideas-board`.

## Choices

- Start on such an idea queues it. To do it anyway, the user removes the need.
- A dropped idea keeps the next one waiting, with a reason. A deleted one doesn't count.
- A routine that already has an idea keeps it if one that it needs is opened again.

## Not in this change

Several runs for one routine at once.
