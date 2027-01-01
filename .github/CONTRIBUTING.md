# Contributing

Report a bug or suggest an idea with an [issue](https://github.com/Elephoont/Nightshift/issues/new/choose). For a larger change, open an issue before you write code, so that the work doesn't go to waste.

## Working on the code

Nightshift runs on Windows. You need Git and Node 22.21 or newer. TypeScript runs directly, so there's no build step.

```powershell
npm ci
npm test
npm run typecheck
```

The tests use pretend providers, so they don't use your plan. [PLAN.md](../PLAN.md) explains why things work the way they do and where to add things.

## Pull requests

- Start from `main`, and keep to one change per pull request.
- Add or change a test when behavior changes. Don't remove or weaken a test to get past it.
- Update `README.md` if people will notice the change.
- Leave the version number alone. It's raised when a version is made.
- Contributions are licensed under the repository's [GPL 3.0 license](../LICENSE). Only send code you may share that way.

This repository is public. Keep tokens, email addresses, names of your own PCs and files from your Nightshift data folder out of commits, issues and logs. `server-watch/watch.json` is ignored by Git for the same reason.
