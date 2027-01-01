# Nightshift, personal: design and plans

Started 2026-12-29 as a copy of the work version (0.8.0, in `..\nightshift`), which goes its own way from here. See [README.md](README.md) to use it.

## Why a copy and not a rewrite

The scheduler, permissions, memory, inbox and run handling worked well and don't depend on the work PC. What did depend on it could be cut out: API keys and providers, the relay that passed on model calls, Cline, Outlook, Teams, and the zips. About a third of the code is gone.

## Decisions

| Decision | Choice | Why |
|---|---|---|
| Agent | Your own, unmodified Claude CLI, run as `claude -p` with `stream-json` | You have a Claude plan and no API key. |
| Sign-in | The CLI's own. Nightshift only asks it whether it's signed in. | Anthropic doesn't allow other programs to collect or pass on Claude sign-ins. |
| Configuration | The CLI's usual folder, with `--setting-sources ""` and only our settings and tool server | A separate folder would need a second sign-in. |
| Permissions | Every tool call is checked by Nightshift through `--permission-prompt-tool` | Same rules as in the work version. |
| Token counts | From the CLI's own output | Nothing sits between the CLI and Anthropic any more. |
| Plan limits | Wait until the time Anthropic gives, then resume the conversation | Starting over would do things twice and use the plan twice. |
| Left out: "Have Windows enforce it" | Commands aren't held to folder rules | At that low trust level the CLI couldn't write to its own folder, which would probably break the sign-in and the conversations. |
| Changes | A run works in a copy, compared with your folder as plain files. Git is only ever run on your own folder. | Commands in a copy can change its `.git`, and a changed `.git` can make git run programs. |
| Start at sign-in | A shortcut in the Startup folder, and a small program (`src/keep.ts`) that starts it again after a crash | The switch under Settings and in Task Manager both work. A scheduled task's own restart is less predictable, and a service couldn't show the icon. |
| Installing | One folder per version, side by side | An update that doesn't start can be undone. |
| Updating itself | From a private copy of the source, tested, once nothing is running, with the normal installer in a process of its own (`src/updates.ts`) | What you approve is what gets installed, and the installer already knows the way back. |
| New CLI versions | Checked with a pretend Claude before the first run (`src/probe.ts`) | Everything depends on the CLI asking first, and it's updated often. |
| Discord | Its own small client, and only one account, in direct messages and one channel you pick: the bot's owner, or the user ID you enter. A thread there is a chain of ordinary runs (`thread` in `Run`) | No extra package, no public address, and no list of users to get wrong. An ID is enough, so it never takes your account's token. |
| Watching servers | PCs at home report to Nightshift. Servers on the internet are asked over SSH. | A server on the internet can't reach your PC, and opening your router for it isn't worth it. |
| Text from GitHub | Only from people who work on the repository, unless you say otherwise | An issue from a stranger can hold instructions meant for the agent. |
| Port | 4848 | The work version uses 4747, so both can run. |

## Where to add things

- **A connection** (something a routine can use): one entry in `src/connections.ts`. The form, the prompt, `routine.yaml` and the tool server all go by that list. If it can change something outside this PC, its tool should go through your inbox first. Your own Discord server is the one exception: only what can't be undone or lets others in is asked there (`needsYes` in `src/guild.ts`).
- **A trigger** (something that starts a routine): see `src/scheduler.ts` for the time, files, GitHub, this PC and plan left over, and `#startNext` in `src/runner.ts` for one routine after another. A new one calls `runner.queue(id, trigger, { cause })`, and needs a name in `Trigger` in `src/types.ts` and a sentence in `WHY` in `src/prompt.ts`.

Which triggers and connections come first is up to you.

## Next: commands in a container

A command you allow can still reach your whole PC. The next step is to run commands in a throwaway Linux container that sees only the copy, with PowerShell 7 in it, so that commands written for PowerShell work. That needs a PC with virtualization turned on. If a routine turns out to need Windows itself, such as for .NET Framework, separate Windows accounts can be a second kind.

## Things to know about the CLI

Found by running 2.1.358 against a pretend API:

- An API key in the environment is used instead of the plan, so it's taken out. `--bare` skips the plan's sign-in, so it isn't used.
- A limit that's used up arrives as a `rate_limit_event` with the time it's over, then an error `usage_limit_reached`.
- In a conversation that's carried on, `modelUsage` includes everything from before. `usage` is only this run's.
- Without `permissions: { ask: ["*"] }` it reads files and runs harmless-looking commands without asking.
- It saves long command output to a file and reads it from there, so a run may read its own such files.
- The desktop app comes with its own copy, whose folder changes with every update, so it's looked up for each run.

## Still unknown

1. **A real run.** Everything so far used a pretend Claude. The first run after you sign in is the real test.
2. **How much of your plan a routine takes.** Look at **Usage** after a few days.
