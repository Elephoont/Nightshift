# Nightshift documentation

These files are in the source folder. The installer and the GitHub release bundle include `README.md` and `PLAN.md`, but not `docs` or `openspec`.

| Document | What's in it |
|---|---|
| [README](../README.md) | Setup, daily use, settings, permissions and where data is kept |
| [Design and plans](../PLAN.md) | Why Nightshift works the way it does, and where to add things |
| [Changes](changelog.md) | What changed in recent versions |
| [Antigravity quota](../openspec/specs/antigravity-quota/spec.md) | OpenSpec: how Antigravity's limits are shown in the app and on Discord, what it says when something isn't known, and when they're cleared |
| [Provider display](../openspec/specs/provider-display/spec.md) | OpenSpec: where Nightshift names the provider of a run, where it stays neutral, and when it says that a plan is used up |
| [Automatic routing](../openspec/specs/automatic-routing/spec.md) | OpenSpec: when **Automatic** puts Claude first, how it otherwise chooses by kind of work and what's left of each plan, what a task's difficulty rating changes, when it can use the paid Gemini API, and when it waits |
| [Command rules](../openspec/specs/command-rules/spec.md) | OpenSpec: how quotes and git's own options count for the rules that allow, ask or refuse a command |
| [Native CLI tools](../openspec/specs/native-cli-tools/spec.md) | OpenSpec: how a routine's runs on Claude can use Claude Code's own file and web search, when such a search is refused, and when runs on Codex or Antigravity get the web search of that program |
| [Browser tools](../openspec/specs/browser-tools/spec.md) | OpenSpec: which runs get a browser, how the website rules hold for pages and what they load, which addresses stay closed, what's deleted afterwards, and who sees a screenshot |
| [Pictures](../openspec/specs/pictures/spec.md) | OpenSpec: which pictures can go with a message, how long they're kept, how each model gets them or who's told if it can't, which files an agent may attach, and how pictures go through Discord both ways |
| [Discord messages and presence](../openspec/specs/discord-presence/spec.md) | OpenSpec: when your inbox waits while you're at the PC, when you count as away, and what's sent anyway |
| [Ideas board](../openspec/specs/ideas-board/spec.md) | OpenSpec: how an idea is started once, when queued ideas start or wait, how an idea waits for others that it needs first, who sets the order, and when an agent may order, start or queue ideas or set what they need for you |
| [Pull request collaboration](../openspec/specs/pull-request-collaboration/spec.md) | OpenSpec: whose news on a pull request starts a routine, how what agents write there is marked and limited, when a merge needs your yes, how a pull request gets into Nightshift's own source, how it waits in line for that, when its author is told about a conflict, how the main Nightshift shows what others are working on and which pull requests wait too long, how one is opened from a fork and how recent its branch has to be, who's offered the ready-made routine for contributors, and what a main, a contributor's or an only used Nightshift may do |
| [Update validation](../openspec/specs/update-validation/spec.md) | OpenSpec: what an update notice says about the preinstall tests and the release file's smoke test, how it tells a timeout from a failed test, how your own changes are kept when a GitHub release is installed, when installing from an older source folder needs your yes, and when a run that should fix a failed update is tried again or ends |
| [Release publishing](../openspec/specs/release-publishing/spec.md) | OpenSpec: what has to be right before a tested version is published on GitHub, how an interrupted one goes on, and how updates from releases are turned on |
| [Run waits](../openspec/specs/run-waits/spec.md) | OpenSpec: what happens to open approvals and questions when a run ends, how answers and notes reach a run that carries on, when an **Automatic** run that waits for a usage limit can start on another provider, how a waiting run is started early, and how Nightshift tells why it waits |
| [Subagents](../openspec/specs/subagents/spec.md) | OpenSpec: what subagents of a run on Claude, Codex or Antigravity may do, how they count towards its limits, and how a version of the Claude CLI, Codex or Antigravity is checked before it gets them |

## Find it in the README

- [Set up](../README.md#set-up)
- [GitHub release updates](../README.md#github-release-updates)
- [Keep your own changes through release updates](../README.md#your-own-changes-and-release-updates)
- [What this Nightshift is for: only use it, contributor or main](../README.md#what-this-nightshift-is-for)
- [Updating from inside Nightshift](../README.md#updating-from-inside-nightshift)
- Who does the work: [Claude](../README.md#your-claude-plan), [Codex](../README.md#codex-next-to-claude), [Antigravity](../README.md#antigravity-on-your-google-plan) or [Gemini](../README.md#gemini-with-a-google-api-key)
- [What starts a routine](../README.md#what-starts-a-routine)
- [Runs that wait](../README.md#runs-that-wait)
- [Pictures in chats and replies](../README.md#pictures)
- [Discord, also with pictures or only while you're away](../README.md#discord)
- [Ideas: start, queue, order and rate them, or have one wait for others, also by asking in a chat](../README.md#ideas)
- [Review pull requests from friends](../README.md#review-pull-requests-from-friends)
- [Work on Nightshift from your own fork, also with a ready-made routine](../README.md#work-on-nightshift-from-a-fork)
- [See what others are working on, and which pull requests wait for you](../README.md#what-others-are-working-on)
- [Take a pull request into Nightshift's source, also while something else is changing it](../README.md#take-in-a-pull-request)
- [Let a routine manage a GitHub repository](../README.md#let-a-routine-manage-a-repository)
- [Publish a version of Nightshift](../README.md#publish-a-version-of-nightshift)
- [Routines that start other routines](../README.md#routines-that-start-other-routines)
- [A browser for a routine](../README.md#a-browser-for-a-routine)
- [Subagents](../README.md#subagents)
- [Permissions](../README.md#permissions)
- [Settings by hand](../README.md#settings-by-hand)
- [Develop](../README.md#develop)
