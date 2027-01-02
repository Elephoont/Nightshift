# Discord messages only while away, and named files when update tests time out

## Why

At the PC, every inbox item came twice: as a Windows notification and on the phone. And when the tests of an update were stopped after 20 minutes, nothing said which test file had hung.

## What changes

- A setting, off by default, holds direct messages back while the user is at the PC. Idle minutes or a lock count as away.
- Held items survive a restart, and are sent once when the user leaves, unless they were read or answered.
- One watcher process serves both this and the routines that start on something at the PC.
- The preinstall tests record which files began, ended and failed as it happens. A timeout names the unfinished files and is told apart from a failed test.

## Not included

Push to a phone without Discord, other signs of presence, quiet hours and pictures through Discord.
