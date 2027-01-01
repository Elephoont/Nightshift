# Changes

Versions here are versions of the source. Being listed doesn't mean that a version was published on GitHub. This list starts at 1.18.5, and earlier versions aren't reconstructed.

## 1.18.14

Only in the source, and not verified. On 1 January 2027 one of its preinstall tests failed, the one for this change, so it wasn't installed.

- Meant to change: a **Plan left over** run on **Automatic** that stops because nothing is left over after all no longer uses up its **At most once every** interval. See [`src/runner.ts`](../src/runner.ts) and [`src/scheduler.ts`](../src/scheduler.ts).

## 1.18.11 to 1.18.13

- Only tests changed: the Antigravity quota check, and the development handoff after an update and at its start cap.

## 1.18.10

- The time shown with the Antigravity quota is when Nightshift received the report, also if the list of models takes longer. See the [spec](../openspec/specs/antigravity-quota/spec.md) and [`src/agy.ts`](../src/agy.ts).

## 1.18.9

- **Settings** shows the quota report of the Antigravity CLI, with reset times if the CLI gives them. A failed or empty answer, or a lost sign-in, clears the old report.

## 1.18.8

- [`scripts/build-release.ts`](../scripts/build-release.ts) builds the GitHub release asset from the tracked files and prints its SHA-256.
- The message after an update says whether preinstall tests ran.

## 1.18.7

- A GitHub release whose update was interrupted before installation began can be offered again. One that failed during installation still isn't retried.

## 1.18.6

- Opt-in updates from a public GitHub repository, through `NIGHTSHIFT_RELEASE_REPO`. See [GitHub release updates](../README.md#github-release-updates).

## 1.18.5

- A setting to remove the 24-hour start cap for the development handoff. See [Routines that start other routines](../README.md#routines-that-start-other-routines).
