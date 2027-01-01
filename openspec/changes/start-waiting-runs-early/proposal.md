# Start waiting runs early, and show why they wait

## Why

Only Try now in the app could start a waiting run early. Discord and run_routine refused with "already running or waiting to start", without saying why it waited or until when. The run history listed ended runs only, so an agent had to guess whether a retry was still queued.

Rules that ask or refuse also missed git commands with options before the subcommand, such as `git -C x push`.

## What changes

- Discord's run command, and run_routine when the user is behind it, start the waiting run. It stays one run and keeps its original note. A note from an agent is added under that agent's name, apart from the user's own words.
- One function says why a run waits and until when. The Runs page, a run's page, past_runs, Discord's status, the pinned overview and the answers to a start all use it.
- Rules that ask or refuse are also compared with a git command without its global options.
- The details of an Automatic choice show the start of an Antigravity report that couldn't be read.

## Not in this change

The order of the queue, and starting work from the ideas board.
