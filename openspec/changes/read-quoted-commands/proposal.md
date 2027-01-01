## Why

Command rules compared the text of a command without reading its quotes. That had two effects:

- `git "push" origin` runs `git push`, but a rule that refuses `git push *` didn't cover it, so a broader allow rule let it through.
- An allowed `git log --format="%an <%ae> | %s"` asked for approval, because of characters that are plain text inside the quotes.

## Scope

Read a command the way Windows PowerShell 5.1 does, for the command rules of every provider. Rules that ask or refuse also cover the unquoted reading. Special characters inside quotes stop counting as chaining for a short list of git commands that take their arguments literally.

Out of scope: chains of allowed commands, other programs, new settings, and the rules for files and websites.

## Rules

- The unquoted reading can only make an answer stricter. It never makes an allow rule fit.
- Any doubt keeps the earlier answer, or asks if some command is restricted.
- A program only goes on the literal list if it's shown not to read its arguments as code.

## Impact

Fewer approval requests for everyday git commands. Some commands with unusual quoting now ask or are refused where a stricter rule was meant to cover them.
