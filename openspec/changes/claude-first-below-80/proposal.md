# Claude first below 80% used

Automatic compares remaining room from the start, so Claude loses work to another provider while it still has most of its plan left.

## Change

- Claude goes first while less than 80% of its tightest known limit is used. From 80%, or if its room is unknown, task fit and room decide as before.
- A routine with a model of another maker keeps the old comparison. Pinned providers, conversations, interrupted runs, plan left over and the paid API opt-in don't change.
- The log line says which of the two rules decided.
- If Antigravity's report gives only one of its two limits, the log's detail names the missing one and shows the start of the report. Why a report can lack one isn't known.
- Antigravity's known limits count for whether one routine may start another, and agents can see them.

## Affected specs

`automatic-routing`
