## Why

Automatic compares Claude and Codex by remaining quota, treats unknown quota as all of it, and only reaches Antigravity once both are blocked. It doesn't say why it chose a provider. A plan can run out while another one has room.

## Scope

Choose between Claude, Codex and signed-in Antigravity at dispatch, by the routine's structured settings and the room in each provider's tightest limit. Log the choice with its reason. Keep pins, continuations, conversation replies, plan left over, the paid API opt-in and the Antigravity safety checks.

In the same version, retry known temporary Codex connection errors from before a turn began, and leave retries of an update's repair run to the updater, which counts them.

Model ranking, cheaper models, night pacing and the quota display are out of scope.

## Rules

- With more than 10% left, room counts in full, less 20 points for work that suits another provider better. Within 10 points of the best, a provider that suits the work goes first, then Claude, Codex and Antigravity in that order.
- Unknown room comes after that, and before providers with 10% or less.
- With everyone at 10% or less, the most room decides.

## Impact

Some Automatic runs go to another provider than before: Claude now keeps runs when Codex has up to 10 points more room, unknown room no longer wins from healthy known room, and Antigravity takes runs while Claude or Codex could still work.
