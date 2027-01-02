# Nightshift: design and plans

See [README.md](README.md) to use it.

## Decisions

| Decision | Choice | Why |
|---|---|---|
| Agent | Your own, unmodified Claude CLI, run as `claude -p` with `stream-json` | You have a Claude plan and no API key. |
| Sign-in | The CLI's own. Nightshift only asks it whether it's signed in. | Anthropic doesn't allow other programs to collect or pass on Claude sign-ins. |
| Configuration | The CLI's usual folder, with `--setting-sources ""` and only our settings and tool server | A separate folder would need a second sign-in. |
| Permissions | Every tool call is checked by Nightshift through `--permission-prompt-tool` | Your rules are checked in one place, before a tool does anything. |
| Token counts | From the CLI's own output | Nothing sits between the CLI and Anthropic. |
| Plan limits | Wait until the time Anthropic gives, then resume the conversation | Starting over would do things twice and use the plan twice. |
| Left out: "Have Windows enforce it" | Commands aren't held to folder rules | At that low trust level the CLI couldn't write to its own folder, which would probably break the sign-in and the conversations. |
| Changes | A run works in a copy, compared with your folder as plain files. Git is only ever run on your own folder. | Commands in a copy can change its `.git`, and a changed `.git` can make git run programs. |
| Start at sign-in | A shortcut in the Startup folder, and a small program (`src/keep.ts`) that starts it again after a crash | The switch under Settings and in Task Manager both work. A scheduled task's own restart is less predictable, and a service couldn't show the icon. |
| Installing | One folder per version, side by side | An update that doesn't start can be undone. |
| Updating itself | From a private copy of the source, tested, once nothing is running, with the normal installer in a process of its own (`src/updates.ts`) | What you approve is what gets installed, and the installer already knows the way back. |
| New CLI versions | Checked with a pretend Claude before the first run (`src/probe.ts`) | Everything depends on the CLI asking first, and it's updated often. |
| Discord | Its own small client, and only one account, in direct messages and one channel you pick: the bot's owner, or the user ID you enter. A thread there is a chain of ordinary runs (`thread` in `Run`) | No extra package, no public address, and no list of users to get wrong. An ID is enough, so it never takes your account's token. |
| Direct messages only while you're away | The same small program that watches this PC for routines (`src/events.ps1`), and a list in the database of what waits (`discordHeld`) | One program for both, and a restart loses nothing. If it can't tell whether you're there, everything is sent, because a message too many is better than one too few. |
| Watching servers | PCs at home report to Nightshift. Servers on the internet are asked over SSH. | A server on the internet can't reach your PC, and opening your router for it isn't worth it. |
| Text from GitHub | Only from people who work on the repository, unless you say otherwise | An issue from a stranger can hold instructions meant for the agent. |
| Whose words on GitHub an AI reads | One list for each repository, by account number, that only the page can change. Triggers, the GitHub tool and the ideas board all ask `src/github-trust.ts` | Telling a model to ignore a text doesn't work reliably, so it never gets it. Names can change hands, and others can edit a text, so both are checked. What can't be checked is left out. Answers are built from known fields, so a new one from GitHub can't slip through. |
| Agents on pull requests | Nightshift marks and counts what they write, and asks before it merges someone else's code (`src/github-posts.ts`, `src/github-management.ts`) | They share the user's account, so only a mark tells them apart, and it only counts on texts from that account. The limits are in code and in the database, because two AIs that answer each other can't be trusted to stop. |
| Taking in a pull request | Merged with the source in a Git folder of its own, tested as a copy, and only then written to the source (`src/take-in.ts`, `takeIn` in `src/updates.ts`) | The source has work that isn't committed, so GitHub can't merge with it. That Git folder has no settings of the PC or the pull request, so nothing in it can run or hide a conflict. What was there before is kept until the version is installed, so a crash can be put right. An accepted one waits in the database until nothing else changes the source (`src/pull-line.ts`), because two writers at once would undo each other's work. |
| Own changes and releases | The installed version is compared with its own release, and the difference is merged with the new one in a Git folder of its own (`src/keep-own.ts`, `#withOwn` in `src/updates.ts`) | The source folder can have unfinished work, so it isn't even read. Without a difference no Git is needed. The tags have to match the published files, because only those have a digest. If anything is unclear, nothing is installed, and only the page can say that a release replaces the changes. |
| What a copy is for | One setting that only the page can change (`src/role.ts`). A new database starts as "only use it", and an older one is asked | A contributor who copies the main one's routines could otherwise publish or merge by mistake. With their fork saved, their pull requests can only come from there, and from a branch that lacks nothing older than 6 hours (`checkFresh` in `src/github-management.ts`). GitHub's permissions stay the real protection. |
| What others work on | The main Nightshift reads it itself and agents get it with the ideas board (`src/friends.ts`) | The routine that picks the next task needs no access to GitHub for it. Only titles and names are kept, each as one marked line, because strangers write them. Agents judge what overlaps, since matching words would block the wrong things. |
| A browser for runs | The Chrome or Edge on the PC, controlled over a pipe, with a proxy of its own per run (`src/browser.ts`) | No extra package, and no port that another program could use to control it. The proxy sees every connection a page makes, looks the name up itself and connects only to an address it checked. |
| Pictures | Files in the data folder under names of their own, with a row that says which message they belong to (`src/pictures.ts`). Their type comes from their bytes. No SVG. | The page only ever gets them by id, and an agent only those of its own conversation, so sending one gives no access to any folder. An SVG can hold scripts. |
| Pictures on Antigravity | The agent opens them with Nightshift's `view_pictures` | Version 1.6.7 refuses pictures in a message, but passes on what a tool gives back. |
| Pictures on Discord | Loaded only for your own messages, from Discord's file hosts, without the bot's token and without following redirects (`src/discord-files.ts`). What an agent attached follows its report, one message each | A message can claim anything about a file. With a message and a key for each, a failed connection goes on where it broke off, and one picture that Discord refuses doesn't hold up the rest. |
| Queue of ideas | A time and a run on the idea itself in the database, and not a waiting run (`startIdea` and `#startIdeas` in `src/runner.ts`) | A routine has one run waiting at most, and an idea can still be edited, moved or dropped until it starts. The run and the note on the idea are saved together, so a crash can't start it twice. |
| Ideas that need others | A list of numbers on the idea (`waitsFor` in `src/ideas.ts`), looked up each time and checked in the code when a routine takes, starts or queues it | Nothing has to be kept in step when an idea is finished, dropped or opened again. A dropped one keeps the next one waiting, because only you know whether it still makes sense without it. |
| Planning ideas by talking | Tools that only work in a run with a conversation's thread that one of your messages started (`answersYou` in `src/ideas.ts`), through the same functions as the board | Your order decides what gets done, so no routine may change it by itself, whatever a file or an idea says. Starting also needs the right to start that routine, or an idea would be a way around it. |
| Port | 4848 | The default. `NIGHTSHIFT_PORT` changes it. |

## Where to add things

- **A connection** (something a routine can use): one entry in `src/connections.ts`. The form, the prompt, `routine.yaml` and the tool server all go by that list. If it can change something outside this PC, its tool should go through your inbox first. Your own Discord server is the one exception: only what can't be undone or lets others in is asked there (`needsYes` in `src/guild.ts`).
- **A trigger** (something that starts a routine): see `src/scheduler.ts` for the time, files, GitHub, this PC and plan left over, and `#startNext` in `src/runner.ts` for one routine after another. A new one calls `runner.queue(id, trigger, { cause })`, and needs a name in `Trigger` in `src/types.ts` and a sentence in `WHY` in `src/prompt.ts`.
- **A ready-made routine:** a file in `templates\`. With `for: contributor` it's recommended to a contributor, says what they have to set first, and isn't shown on the main Nightshift.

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
