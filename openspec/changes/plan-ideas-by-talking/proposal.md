# Plan the ideas board by talking

## Why

The user plans in a chat, but could only order, start and queue ideas on the Ideas page.

## What changes

- An agent with the ideas board has tools to order open ideas, to start or queue one, and to take one out of the queue.
- They only work in a run that answers the user in a conversation, and the code checks that.
- Starting and queueing go through the same functions as the board, and need the right to start that routine.

The behavior is in the spec `ideas-board`.

## Choices

- A reply to a routine's report has no thread, so it isn't a conversation. The routine still does its own task then, often with text from elsewhere in its context.
- A routine that controls Nightshift may also start its own routine for an idea. Ideas for nobody in particular go to the one that answers the user, and that run has the same access.
- Taking an idea out of the queue starts nothing, so it needs no right to start the routine.

## Not in this change

Ideas that depend on others, and several runs for one routine at once.
