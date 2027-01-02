# Nightshift for your own PC

Runs AI agents on a schedule, on your own PC and your own plan: Claude, and Codex, Antigravity or Gemini if you like. Each routine has its own instructions, folder, permissions and memory. The design and what's next are in [PLAN.md](PLAN.md). In the source folder, [docs/index.md](docs/index.md) lists the other documents and recent changes.

It uses the Claude CLI, and Codex if you like, with their own sign-ins, so there are no keys to set up.

The automated tests use pretend providers, so they don't show whether your own sign-in works. Start a small routine by hand to check that.

## Set up

1. Double-click `install.cmd`. It installs Nightshift for your Windows account, opens the page in your browser and puts a moon icon next to the clock. It needs no admin rights.
2. Under **Settings**, **AI providers**, press **Sign in**. The CLI's own sign-in opens in a window. The Claude desktop app has a separate sign-in, so being signed in there isn't enough.
3. Under **Routines**, create one and press **Run now**.

Nightshift uses the `claude.exe` you installed. If there isn't one, it uses the copy inside the Claude desktop app. To install your own:

```powershell
irm https://claude.ai/install.ps1 | iex
```

Routines only run while Nightshift is running. Once installed, it starts when you sign in to Windows, which you can turn off under **Settings**. If it crashes, it starts itself again, up to five times an hour. The icon shows how many things wait in your inbox. Right-click it to pause everything or quit. You can close the page at any time. On the page, **Ctrl+K** finds any page, setting, routine, chat or recent run.

From a command prompt, `nightshift.cmd --quit` stops it and `nightshift.cmd --console` runs it in that window, so you can see what it's doing.

### GitHub release updates

An installed copy can update itself from the releases of a public GitHub repository. This is off until you turn it on:

1. Under **Settings**, **Updates**, **From GitHub**, enter the repository as `owner/repository`. Only enter one whose owner you trust to run code on your PC.
2. Turn on **Update from GitHub releases**. At the top of **Updates** you see what the last check found, or why it didn't work.

**Check for updates** looks right away, also while automatic updates are off. If there's a newer release, **Install** puts that version on this PC, with the same checks, tests and way back as an automatic update.

If you've changed Nightshift yourself, [your changes are kept](#your-own-changes-and-release-updates). Turning it off stops the checks, but not an update that is already being tested or installed. The environment variable `NIGHTSHIFT_RELEASE_REPO` still turns it on too, until you choose something under **Settings**. Versions before 1.18.44 can't install these releases, so update such a PC by hand once.

Nightshift checks the latest stable release a minute after startup and every six hours. For a newer `vX.Y.Z` release, it downloads the `nightshift-source.json` asset and checks the SHA-256 digest in GitHub's release metadata. The asset maps relative source paths to base64 file contents. Its package version must match the release tag.

From a clean release checkout, run `node scripts/build-release.ts` with Node 22.21 or newer and Git on your PATH. This creates `nightshift-source.json` in your current directory and prints its SHA-256. Supply a different output path as the first argument to build a second copy for comparison. The builder reads the installer inputs that Git tracks in the checkout, and new ones it doesn't ignore, and includes a smoke test that checks routine loading, package versions and UI syntax. Run the full test suite on the release checkout before publishing.

Nightshift stages the release separately and uses the regular installer once routines are idle. The installer keeps your settings and restores the previous version if the new one fails to start. A failed install from a release is reported in the inbox. What happens next depends on the cause:

- **It couldn't be made ready,** for example because its packages couldn't be downloaded: Nightshift tries it again after 30 minutes and then after 3 hours, so 3 times in all.
- **Its tests failed, or it didn't start:** that release isn't tried again by itself, and no routine is started to fix it.

You can always try it again with **Try version X again** under **Settings**, **Updates**, **From GitHub**. A newer release is installed as usual. If Nightshift closes before the installation itself begins, the next check can offer that asset again. The local source folder is preserved.

#### Your own changes and release updates

From 1.18.67 on, a release doesn't undo what you've changed in Nightshift yourself. Before it installs one, Nightshift compares the version you have with the release of the same number. If they're the same, it updates as usual and needs no Git. If they differ, it merges your changes with the new release, runs all tests on the result and installs that. Your inbox and **Settings**, **Updates** then name the files that have changes of your own.

- **Your own changes are what you've installed.** Work in your source folder that you haven't installed yet isn't included, and nothing in that folder changes: not its files, nor its branch or what's staged. Line ends and files that Git ignores don't count as changes. Neither do tests, if nothing else of yours is different.
- **If it conflicts,** nothing is installed, and your inbox names the files once. Commit your work in the source folder, run the two commands under [To get a new version](#get-a-new-version-while-you-have-changes), solve the conflict and press **Install**. Nightshift looks at it again when there's a newer release or you've installed another version.
- **If the merged version fails its tests,** the version you have stays, and no routine is started to fix it. The cause may be in your changes, so solve it the same way.
- **If Nightshift can't tell what's yours,** it installs nothing and says why. That happens if there's no release of the version you have, if Git is missing, or if the code on GitHub isn't what was released. It looks again every six hours.
- **If you don't need your changes any more,** press **Replace my changes with the release** under **Settings**, **Updates**, **From GitHub**. It's only there when one of these has happened, and no routine can do it.
- **Once everything of yours is in a release,** Settings says that nothing of your own is left, and updates go on as usual.

This needs Git 2.38 or newer, but no token.

Your source folder doesn't follow these updates, so it can be older than what's installed. Installing from it would then undo the update. Settings says so and asks you first, and a routine can't do it at all.

### What this Nightshift is for

Under **Settings**, **Updates**, you choose what this copy is for:

| | For whom | What routines can't do |
|---|---|---|
| **Only use it** | Anyone who gets versions from someone else. A new installation starts like this. | Publish releases, take in pull requests |
| **Contributor** | Someone who sends changes to the main repository as pull requests | Publish releases, take in pull requests, merge into the main repository |
| **Main** | The one where versions are made | Nothing extra. It may publish releases and [take in pull requests](#take-in-a-pull-request) |

Contributor and Main need the name of the main repository. A Contributor also enters their fork, their own copy of it on GitHub, and then pull requests into the main repository can only come from there, as [the guide for contributors](#work-on-nightshift-from-a-fork) explains. Nightshift suggests both from the source folder's Git if it can. A Contributor from before 1.18.63 is asked for the fork on that page, and can go on as before until it's saved. If you go back to **Only use it**, the main repository you saved is kept, and routines still can't merge into it. Only you can change this. Agents that can update Nightshift or manage a repository are told what it is. Changing it doesn't change any file or routine.

An installation from before 1.18.62 isn't any of these until you choose, and its inbox asks you once. Until then it goes on as before, but it can't take in pull requests, and it doesn't merge someone else's pull request on GitHub if its own source comes from that repository.

This prevents mistakes in Nightshift's own GitHub tool. It doesn't stop a routine that may run `git push` or `gh`, so what really protects a repository is who may write to it on GitHub.

### What the installer does

| | Where |
|---|---|
| Program, with its own Node | `%LOCALAPPDATA%\Programs\Nightshift` |
| Your routines, memory and history | `%LOCALAPPDATA%\Nightshift` |

- It offers to get the Claude CLI with Anthropic's own installer, if you don't have it.
- It adds Nightshift to the Start menu, to what starts when you sign in, and to **Installed apps** in Windows Settings.
- **To update,** run the new version's `install.cmd`. It saves the database first and starts the new version next to the old one. If that doesn't start, it puts everything back and starts the old one again. The last five database copies are in `backups` in the data folder.
- **To remove it,** use **Installed apps**. It asks whether to delete your routines too, and keeps them unless you say yes.

**For another PC,** run `scripts\pack.ps1`. It makes `dist\Nightshift-<version>.zip`, without any of your data. Unzip it there and run `install.cmd`, which downloads Node from nodejs.org and five packages from npm. To bring your routines along, copy the data folder while Nightshift is closed on both PCs.

You can also run it without installing, straight from this folder with `nightshift.cmd`. Its data is then in `data` here. Only one of the two can run at a time.

## Your Claude plan

Runs count towards the same limits as everything else you do with Claude. **Settings** and **Usage** show how much of them is used, going by the last answer a routine got.

- **The limit is used up:** runs wait until it starts again. One that was cut off halfway carries on in the same conversation, so nothing is done twice.
- **You're offline, or Claude is overloaded:** a run that started by itself tries again after 2, 5, 15 and 30 minutes. If you started it yourself, it fails at once and says why.
- **You're signed out:** the run fails and tells you once. Sign in under **Settings**.

None of these pause a routine. Three other failures in a row do. You can see what waits and try it sooner, see [Runs that wait](#runs-that-wait).

To keep more of your plan for yourself, set **Tokens per day** or a cheaper **Model** under **Settings**. Each routine can have its own model and its own limit per run. These limits count everything Claude reads, also what comes from its cache, so the numbers get large quickly. A run that's nearly at one of its limits is told so once, so it can save its work and report before it's cut off.

Nightshift runs the Claude CLI unchanged and never sees your sign-in. An API key in your environment is ignored, so runs can't be billed to it by accident.

## Codex next to Claude

Routines can also run on OpenAI's Codex, on your own ChatGPT plan. Under **Settings** you choose who does the work, and each routine can choose for itself under **Who does the work**.

1. Install the Codex CLI or OpenAI's extension for VS Code. Nightshift finds either.
2. Under **Settings**, **Codex**, press **Sign in**. Nightshift has its own Codex sign-in, so being signed in to Codex elsewhere isn't enough, and your own Codex settings aren't used or changed.
3. Pick **Codex**, or **Automatic**.

- **Automatic** chooses between Claude, Codex and [Antigravity](#antigravity-on-your-google-plan) when a run starts, out of those that are signed in and can work:
  - **Claude first:** while less than 80% of Claude's tightest limit is used, Claude does the work, however much the others have left. The exception is a routine with its own model from OpenAI or Google.
  - **How hard the task is,** if a routine was started for work with a [rating](#ideas): a small task goes to Antigravity first, even while Claude has less than 80% used, if Antigravity is known to have more than 30% left. A large one doesn't go to Antigravity while Claude or Codex can work. Medium changes nothing. A routine with its own model ignores the rating, and a rating never turns on the paid API or changes what a run may do.
  - **From 80% on**, for that exception, or if it isn't known how much Claude has left, it goes by how much is left of each one's tightest limit and by the kind of work, as below.
  - **Little between them:** within 10 percentage points, one that suits the work goes first, in the order Claude, Codex, Antigravity.
  - **Kind of work:** this comes from the routine's settings, not its instructions. A routine with its own model suits the provider of that model. Otherwise, managing Nightshift or other routines suits Claude, and changing files or running commands suits Claude and Codex. Any other work suits all three. One that suits the work less counts as having 20 points less left.
  - **Nearly out:** one with 10% or less left is spared while another can do the work.
  - **Not known how much is left:** it comes after those known to have more than 10% left, and before those that are nearly out.
  - **The paid [Gemini API](#gemini-with-a-google-api-key)** is only used if you've allowed that and none of the three can work.
  - **Why it chose:** the run's log says so in one line, with what was known about each of them in the details.
- **If Automatic's choice can't work after all:** if a limit turns out to be used up, or a sign-in is refused, before a run has done anything, it starts on the next one that can work right away. If none of them has room, a run that a schedule, an event or another routine started waits for whichever has room first. A refused sign-in isn't used by **Automatic** again until you've signed in anew, a run on it works, or 6 hours have passed.
- **Codex can't be reached:** if it reports a known connection problem before it began its turn, a run that started by itself tries again after 2, 5, 15 and 30 minutes, like with Claude. A run that should fix a failed update has [its own tries](#updating-from-inside-nightshift).
- **A run that was cut off halfway** waits for the one it began with, because only that one has the conversation. A reply stays with the one that did the run too, as long as that one can work. If you've picked the other one since, it starts fresh with your reply.
- **Plan left over** goes by the plan of the one that does the work. With **Automatic** that can be Claude's or Codex's plan, whichever has something left over.
- **A model** only counts with its own provider. A routine set to `opus` uses Codex's model from **Settings** when it runs on Codex.
- **The same rules go for both.** Codex doesn't ask before each of its own tools, so Nightshift switches those off and gives it its own tools for files, commands and web pages. They ask first, like Claude's. The one exception is Codex's web search, which a routine only gets [if you turn it on and allow every website](#permissions).
- **Both can use [subagents](#subagents).**
- Each run shows who did it, and so do its notifications, its messages on Discord and its entry in the log there. Runs from before that was recorded don't name anyone.
- **Settings** and **Usage** show the limits of Claude, Codex and Antigravity in the same way. When one of these plans is used up, and a routine that's on would use it, a notice at the top says which one and until when.

## Antigravity, on your Google plan

Routines can also run with Google's Antigravity CLI, on your own Google plan and without an API key.

1. Install it in PowerShell: `irm https://antigravity.google/cli/install.ps1 | iex`
2. Under **Settings**, **Antigravity**, press **Look again** and then **Sign in with Google**. That sign-in is for Nightshift only, and all your routines use it. Signing in to `agy` yourself doesn't count here. Nightshift never sees it.
3. Pick **Antigravity** under **Who does the work**, or for a single routine.

- **The same rules go for it.** Its own tools are refused by its permission rules and by a hook that runs before each call, and it gets Nightshift's tools, which ask first. The one exception is its web search, which a routine only gets [if you turn it on and allow every website](#permissions). It can use [subagents](#subagents), one at a time. Before a new version of it does any work, Nightshift runs it against a pretend Google on this PC to see whether that holds. If it doesn't, nothing is started with it. The same goes once a run was stopped because it got around the rules, until Antigravity is updated.
- **Your plan only.** AI credits are switched off for these runs, and keys and cloud projects in your environment are left out. When your quota is used up, a run waits until the time that Antigravity gives, or else tries again every hour.
- **Models.** Leave the model empty for Antigravity's own default. If your account doesn't offer the one you picked, a run uses that default too and says so in its log.
- **Automatic** can choose it once you're signed in, mostly when Claude has used 80% or more of a limit. Routines with a Gemini model can go to it before that, and so can work that's rated as [small](#ideas), if Antigravity is known to have more than 30% left. See [how it chooses](#codex-next-to-claude). It goes by the CLI's own quota report, counts only the limits of the model that would run, and asks for a new report if the last one is more than 10 minutes old. If the report can't be read or is more than 30 minutes old, it counts as not known how much is left. For a report that can't be read, the details of the log line about the choice show how it starts. They do that too if the report gives only one of the 5-hour and weekly limits, and say which one is missing. If Antigravity was used here before but a check couldn't tell whether it's signed in, for example because it took too long, **Automatic** leaves it out for now. Nightshift asks it again after at least 2 minutes, when a run on **Automatic** starts or while one waits for a usage limit. Antigravity doesn't need the permission for the paid Gemini API. It's passed over if the CLI isn't on this PC, if that copy once got around the rules, or if it failed the check since Nightshift last started. An updated copy gets its own check. If you picked **Antigravity** yourself, the run fails with the reason instead.
- **Plan left over** doesn't use it, because Google doesn't document how its CLI says what's left.
- **What's left of your plan** is under **Settings** and **Usage**, with a bar for each limit, when it starts again and when Nightshift last checked. It's the same reading that **Automatic** goes by, for the model from **Settings**. Press **Look again** under **Settings** for a new one. If a limit or its reset time is missing, or the report can't be read, it says so. A report that's more than 30 minutes old is still shown with its age, but without limits that may have started again since. **What it said** has the report in the CLI's own words.
- Your own Antigravity settings, hooks and tool servers don't count here and aren't changed.

## Gemini, with a Google API key

This is separate from Antigravity. It uses a Google AI Studio API key instead of your Google plan, and **Google may charge you for it**.

1. Under **Settings**, **Gemini**, save a key that is restricted to the Gemini API. Nightshift checks which models it offers.
2. Choose a text model that supports function calling and press **Save changes**.
3. Pick **Gemini** under **Who does the work**, or for a single routine.

- **Automatic** only uses Gemini if you allow that under **Settings**, **Gemini**, and then only when Claude, Codex and Antigravity are all unavailable or at their limits. Saving a key turns this off again.
- **Plan left over** can't start Gemini runs, because Google doesn't say how much is left.
- **When the quota is reached,** a run waits as long as Google says, or else an hour.
- **The same rules go for it.** It only gets Nightshift's tools, which ask first.

## What starts a routine

You can combine these, or use none and start it by hand.

- **A schedule.**
- **Another routine.** It starts each time that one finishes, only if it says it needs you, or only if it fails. It gets the other one's report, and sees what it changed if its own rules let it read those files. So one can look for a bug, the next fix it and a third review the fix.
- **Files that change** in a folder, or only those that match a pattern such as `*.csv`. It starts once the folder has been quiet for a minute, and is told which files changed. Its own changes don't count, and neither do changes made while Nightshift is closed or paused.

- **Something on this PC:** nobody uses it for a while, you unlock it, or a program closes or crashes. Nightshift looks every 5 seconds.
- **News on GitHub:** a new issue, a new pull request, new commits, comments and reviews on an open pull request, or a failed build. The routine gets the text of the issue, the changes in the pull request or the end of the build's log. See [GitHub](#github).
- **Plan left over.** For work that can wait. It runs in the last hour of your 5-hour limit or the last day of your weekly one, if enough is left and nothing else is running, one routine at a time. It stops at 80% of the 5-hour limit and 90% of the weekly one. Nightshift only hears how much is left when a routine runs, so at least one has to run some other way. **At most once every** sets the hours between two of these runs. With **Automatic**, a run that stops right away because nothing is left over any more doesn't count towards that.
- **Another program.** The routine gets its own address. Opening it starts the routine, so a script, a Stream Deck or home automation can do that. Add `&text=` or POST some text to pass something on. Anyone with the address can start the routine, so treat it like a password. Other devices can only use it if you allow that, see [Other devices](#other-devices).
- **You, from Discord or a chat.** See [Discord](#discord) and [Chat](#chat).

**Turn off** on a routine's page stops all of them. You can still start it by hand.

### Runs that wait

If a run can't start yet or needs your answer, **Waiting** at the top of the **Runs** page shows why, and when it can start if that's known. The run's own page says so too. It can wait for a usage limit, a provider that couldn't be reached, an update of Nightshift, other runs, an earlier message in its chat, your answer, or until you resume everything.

- **Start it sooner:** press **Try now**, say `run` and its name to the bot on [Discord](#discord), or ask the agent in a chat or a Claude app. **Try now** is only there for a run that waits until a set time.
- **It stays the same run** and keeps the note it was started with. What you add on Discord counts as your words. A note from an agent is added under that agent's name.
- **If something is still in the way,** such as a used-up limit, it goes on waiting and you're told why.
- **Only you can hurry it.** A routine that started by itself can't start another one's waiting run early.

## Ready-made routines

**New routine** offers these to start from. Fill in what's missing, change what you like and save.

| | What it does | When |
|---|---|---|
| Contribute to Nightshift | Builds one small feature at a time in your clone of Nightshift and sends it as a pull request. For [a contributor](#work-on-nightshift-from-a-fork), and not shown on the main Nightshift. | When you start it |
| Daily git summary | What changed since the last summary, and what isn't committed or pushed yet | Weekdays at 07:45 |
| Dependency check | Which npm packages are vulnerable or outdated, and which updates are worth doing | Mondays at 07:30 |
| [Review pull requests](#review-pull-requests-from-friends) | Reviews and discusses pull requests from people you name, and asks you before it merges one | On news from GitHub |
| Workflow review | At most five suggestions to save you time, with evidence for each | Fridays at 15:00 |

Only the first one can change files or run commands. Each one is a file in `templates\`. To add your own, copy one under a new name.

## Connections

What a routine can use besides files, commands and websites. Each is off until you tick it.

- **Git history:** commits and their changes, and what isn't committed yet. Files the routine may not read are left out.
- **Outdated and vulnerable npm packages:** runs `npm outdated` and `npm audit`, which contact the registry you've set up for npm. Other kinds of packages are named but not checked.
- **Your past Claude Code sessions:** a summary of your sessions in the routine's folder: which commands failed, which files you changed most, what you asked for and what you corrected. It quotes what you typed. Things that look like keys or passwords are hidden, but that can miss some.
- **Nightshift's own run history:** for a routine that looks after the others. It sees what's running or waiting now and why, and how the runs of every routine went: headlines, errors, and which files and commands were refused or needed your approval. Full reports, prompts and what tools gave back are left out, but a headline, error or command can still say something about another routine's work.
- **Nightshift's complete logs:** all of that too, and what Nightshift itself reported. This can include parts of files the routine may not read. It can't change or delete logs.
- **Control of Nightshift itself:** see below.
- **Ideas board:** see [Ideas](#ideas).
- **GitHub repository management:** issues, comments and pull requests of one repository. See [Let a routine manage a repository](#let-a-routine-manage-a-repository).

### Letting Claude control Nightshift

A routine with **Control of Nightshift itself** sees every routine with all its settings, memory and logs, and can create, change, pause and start them. **Ask Claude** has this from the start, so you can say things like *move the git summary to 7 in the morning* on Discord. You can turn it off like any connection.

- **What you ask for just happens.** Three things wait for your yes: deleting a routine, giving one more access than it has, which includes the one that asks, and rewriting the instructions of a routine that may do more than the one that asks. You see the new instructions in full. A new routine may have as much access as the one that makes it, and more needs your yes. Managing a GitHub repository always does.
- **Everything can be undone.** **What agents changed** on the **Routines** page lists it, with **Undo**. You can also ask Claude to undo it. If a routine was changed again since, undo the later change first.
- **It can hand any routine a task without asking,** also one that may do more than it can itself. So give this only to a routine you'd trust with that.
- **A routine you haven't approved yet can't be changed this way,** so what you approve is what you were shown.
- It can look at the app's own settings but not change them, and it can't add a folder on another computer.
- Runs that you didn't start yourself keep to the same limits as routines that start each other.

## Working in a copy

A routine that works in one of your folders and may change something gets a fresh copy of that folder for every run. Your own files stay as they are until you apply the changes. Under **Files it changes** you choose what happens at the end:

| | |
|---|---|
| Ask me before applying changes | You see what changed in your inbox, with **Apply** and **Discard**. New routines start with this. |
| Apply changes by itself | Only if the run finishes, its rules allow every change and you haven't touched the same files meanwhile. Otherwise it asks you. |
| Throw changes away | For runs that test or try things, where only the report matters. |
| Work directly in the folder | No copy. You can undo a run's edits afterwards. |

- **What's in the copy:** in a git project, everything git would commit, as it is on disk right now, plus the last 50 commits. Without git, everything except folders like `node_modules`. Files that usually hold secrets, such as `.env` and `*.pem`, stay out. To include a file, add a rule with its full path. A folder can have up to 100,000 files and 5 GB.
- **Commits in the copy** are thrown away. Only the files count, and committing them is up to you.
- **If you've changed the same file,** Nightshift says so and only replaces yours if you confirm it. The old version of everything it replaces or deletes is kept in `trash\changes-...`.
- **A reply** goes on with changes you haven't decided about.
- **A run that fails or is cut off** still shows you what it changed. So does one you stop while it waits to carry on. If its copy can't be read just then, Nightshift keeps the copy for 30 days and looks again by itself.
- Files marked **Look closely** are ones its rules don't let it change, or ones that can make other programs run code.

Only its working folder is copied. Other folders that a rule opens are changed directly. The copy doesn't hold back commands either: one you allow can still reach the rest of your PC. That's what containers are for, see [PLAN.md](PLAN.md).

### Undoing direct changes

When a run writes or edits a file outside a copy, Nightshift keeps the file as it was for 30 days. The run's page lists those files, with **Undo** for one or all of them.

- **If a file has changed since,** by you or a later run, or while the run waited to carry on, it says so and asks before it replaces it. What an undo replaces is kept in `trash\undone-...`.
- **The routine's next run is told,** so it doesn't make the same change again.
- **What a command changed isn't covered,** such as files that a script moved or deleted. Files over 50 MB aren't kept either, and neither is anything past 500 MB per run. If the old version couldn't be kept, such as on a full disk, the file is listed as one that can't be undone.

## Files in reports

Click the full path of a file or folder in a report to open it. Folders, text, PDFs and pictures open right away. Anything else, such as a script or program, is only shown in its folder, so a click never runs something an agent wrote. Files on other computers aren't opened.

## Chat

On the **Chat** page you can ask the agent to find a file, run a command, look something up, or change a routine. The routine **Ask Claude** answers, as on [Discord](#discord), so it has the same tools and memory and goes by its rules. To let it do more without asking, change those on its page, or press **Always allow** when it asks.

- **Each chat keeps its own history**, even after Nightshift restarts. Chats don't wait for each other or for other runs. What you write in one chat is answered in order.
- **Requests and questions** appear in the chat. If the agent is waiting for your answer to a question, what you write is the answer.
- **While it works** you see its latest steps. **Stop** ends that, and what you wrote after it.
- **If you go on with something else,** you get a notification once the answer is there, if it took a minute or more.
- **On Discord** you don't hear about these chats, except for messages the agent sends you directly. Say `inbox` to the bot to answer a request from there. If you've set up a log in your server, it lists these runs too.
- **[Pictures](#pictures)** can go along with what you write. To have it look at another file, give its path.

## Pictures

You can send pictures to the agent, and it can show you some. This works in a chat, in the reply box of a report, on a run's page and [through Discord](#discord).

- **To send some,** press **Add pictures**, paste them or drop them on the box. Up to 5 PNG, JPEG or WebP pictures go with a message, also without words. Large ones are made smaller first.
- **Claude, Codex and Gemini** get them in the message. **Antigravity** only takes words in a message, so there the agent opens them with a tool.
- **If the model can't see one,** the agent is told not to guess what's on it, and a line under the picture tells you. This happens with a Codex model that takes no pictures. Gemini models before version 3 only see pictures that come with a message, not ones in an answer to a question. If Antigravity didn't open a picture, it says that too.
- **The agent can attach up to 10 pictures in a run,** such as a chart or a screenshot it took. It needs your permission to read that file, so a rule that asks or refuses goes for this too. Screenshots from its own [browser](#a-browser-for-a-routine) are always fine, and those of other runs never.
- **Select a picture** to see it larger and to save it.
- **They're kept** in `pictures\` in Nightshift's data folder, for as long as the run or note they belong to. Pictures you add but don't send are deleted after about a day, and those of a deleted routine after 30 days. Each program also keeps what it was sent with its own conversations.

## Ideas

The **Ideas** page is a board of things that a routine could do some day. Add one there, or say `idea` and what should be done to the bot on [Discord](#discord). A second line becomes the description.

- **To have an idea done,** press one of these on its card. The card says which routine gets it: the one it's meant for, or else **Ask Claude**. That routine gets the idea as it's written at that moment, and no more access than it has.
  - **Start** does it now, like **Run now**. It's there when that routine is free.
  - **Queue** starts it by itself once the routine is free and your plan has room. Queued ideas start one at a time for each routine, from the top of the board down. They wait while everything is paused or an update is being installed, and they survive a restart. **Take out of the queue** undoes it.
  - **The card shows how far it is:** its place in the queue, what it waits for, the run that's at work, or how that run ended. If a run ends without finishing the idea, it isn't started again by itself. If the routine had taken the idea, press **Take it back** first to start it again.
  - **An idea never gets two runs at once,** also if you press twice or have two pages open. What you queued goes before what another agent wants to start that routine for. A routine that doesn't see the board can't be started for an idea.
- **The order is yours.** Move open ideas with **↑**, **↓** and **To the top**. New ones go to the end. Routines and `ideas` on Discord show them in that order too.
- **An idea can need others first.** Press **Edit** and pick them under **Needs these ideas first**. Its card then lists them, with how far each one is, and theirs say which ideas wait for them.
  - **Until they're all done,** no routine can take it. If you press **Start** or **Queue**, it waits in the queue, others go past it, and it starts by itself once the last one is done.
  - **If you drop one it needs,** it keeps waiting and says so. Open that one again, or change what this one needs. An idea that you delete doesn't count any more, so a queued idea that only waited for that one can start.
  - **Ideas can't wait for each other.** Nightshift refuses that, also through a third one. An idea can need up to 10 others.
- **You can also just say it,** in a [chat](#chat) or a conversation on Discord: *do 13 first, then 10, and queue 22*, or *6 needs 5*. The number is on each card. The agent can order, start and queue ideas, take them out of the queue and set what they need, and the board shows it at once. The run's log has what it was before and after.
  - **Only in a conversation with you.** Scheduled runs, runs that another agent started, subagents and replies to a routine's report can't do it.
  - **Starting and queueing** needs a routine that may start the one that gets the idea, or that controls Nightshift, as **Ask Claude** does from the start. Suggested ideas still need your approval first.
- **Routines with the connection Ideas board** see it, and can take an open idea that fits their task when a run has room for it. They still only do what their rules allow. **Ask Claude** has the connection from the start. For other routines you turn it on.
- **Only one routine can have an idea.** Once it's taken, others can't take it until it's given back, or you press **Take it back**. A routine that you delete lets go of its ideas. You can also mean an idea for one routine only.
- **What routines suggest waits for your approval,** in your inbox and on the board. No routine can take it before that. A routine can have 5 suggestions waiting. You don't get a notification or a direct message for these unless you've chosen to get everything. Say `ideas` to the bot to see and approve them there.
- **Difficulty:** an idea can be rated small, medium or large, by how hard it is for a coding agent and not for a person, with a reason. You can set, change and clear that under **Edit**. Routines can rate ideas too, but never change a rating of yours. [Automatic](#codex-next-to-claude) goes by it:
  - **A routine that starts another one** can name the idea it's about, or say how hard the work is. The rating stays with the run, also if it waits or Nightshift restarts. The run's log says who rated it and what that changed.
  - **If nobody rated it,** Nightshift may guess medium or large from its words, never small.
  - **If a run with a small task fails or hits one of its own limits,** the next try counts as medium. The board shows that next to your rating, which stays as you wrote it. Rate the idea again to undo it. An agent can also say that a task turned out harder, unless you rated it yourself. A run that's at work never changes provider for this.
- **A finished idea** says what was done and links to the run that did it. If you don't agree, press **Open again**.

### What others are working on

On [the main Nightshift](#what-this-nightshift-is-for), with **Allow routines to manage GitHub repositories** turned on, the board also shows what others are doing in the main repository: their open pull requests, drafts too, and their open issues whose title begins with `Working on:`. What comes from the token's own account or a bot is left out. What someone only says in a comment isn't seen.

- **Nightshift reads it itself** every 15 minutes, so no routine needs access to GitHub for it. If GitHub can't be reached, the last list stays, with the time it's from.
- **Routines get the list with the board,** and again when they take an idea. They're told not to start the same thing. They judge that themselves, so nothing is blocked.
- **Titles are written by strangers.** Each one is cut to a single short line and marked as information for the routine. Nothing else they wrote is passed on. If you [only let routines read people you trust](#choose-whose-words-routines-may-read), routines just get the numbers of what others have open. You still see all of it. The list has at most 20 pull requests and 20 issues, and 5 of each from one account.
- **Waits for you** is on a pull request that has waited for an answer for over 24 hours. Your inbox says so too, once for each commit.
  - **It waits** from the first commit or comment of its author that came after the last comment or review from your GitHub account. If you've never answered, it waits from when it was opened.
  - **These don't count as waiting:** a draft, one that waits for its author, and one that's in line or in the source already.

## Claude apps

The Claude desktop app and Claude Code on this PC can control Nightshift too. Turn on **Let Claude on this PC control Nightshift** under **Settings**, open the folder it shows, and set up the app you use:

- **Claude desktop app:** install `nightshift.mcpb` as an extension, and add `nightshift-skill.zip` as a skill.
- **Claude Code:** double-click `Set up Claude Code.cmd`. It adds the connection and the skill for all your projects.

The skill tells Claude when a routine is the right thing for what you ask, and the connection gives it the tools. They only work on this PC, while Nightshift is running.

- **It goes by the rules of Ask Claude.** Deleting a routine, giving one more access and rewriting one that may do more than Ask Claude wait for your yes, in Nightshift's inbox or on Discord. The app that asks can't answer that itself. If you take the connection **Control of Nightshift itself** away from Ask Claude, the apps lose it too.
- **If you take longer than 45 seconds to answer,** Claude goes on without it. What you allow still happens, for up to an hour.
- **What it changed** is on the **Routines** page, with a button to undo it.
- **The key** stays in Nightshift's data folder and isn't in the settings of either app. Any program that runs as you could read it there, as with the rest of your files.
- **To stop it,** turn the setting off. That works at once.

## Replies

Every report has a reply box, which also takes [pictures](#pictures).

- **Reply** carries on that run straight away. The agent still has the whole conversation. If the routine has since moved to another folder, or Claude has cleared the conversation out, it starts fresh with your reply instead.
- **Save for next run** leaves a note that the next run reads first.

Claude Code keeps the conversations, next to your own, and by default clears them out after 30 days.

## Discord

A private bot of your own sends you what lands in your inbox, and takes orders. Set it up under **Settings**:

1. On [Discord's developer page](https://discord.com/developers/applications), press **New Application** and give it a name. Use a new one, not a bot that does something else.
2. Under **Bot**, press **Reset Token**, copy the token and save it in Nightshift. It needs no special intents. Turn off **Public Bot**, so nobody else can add it.
3. In Nightshift, press **Add it to a server** and pick a server of yours. Discord only lets a bot write to people it shares a server with. Then press **Send a test**.

Write to it in direct messages. Type `/` to pick a command: `/ask`, `/chat`, `/server`, `/board`, `/run`, `/report`, `/routines`, `/status`, `/inbox`, `/idea`, `/ideas`, `/limits`, `/stop`, `/pause`, `/resume` or `/help`. `/run`, `/report` and `/stop` suggest names while you type. The same words work without the slash, and then `run git summary: only today` adds a note. If that routine already has a [run that waits](#runs-that-wait), `run` starts that one. `status` shows what's running or waiting, and why. `limits` shows the limits of Claude, Codex and Antigravity as last heard, and how old that is. Discord's **Reply** on a report answers that report. Questions and changes come with buttons.

**Ask anything.** `/ask`, or just a whole sentence, gives the agent something to do that no routine is for. A routine called **Ask Claude** does it, which is made the first time. It can use the web and its own folder, and asks before it touches your files or runs a command. You can change its rules like any other's. Use **Reply** on an answer to go on about it.

**Only while you're away.** Under **Settings**, turn on **Only send while I'm away from this PC**. It's off until you do. Then your inbox only comes as direct messages once nobody has used the keyboard or mouse for 10 minutes, or as many as you enter. A locked PC counts as away at once. Settings shows what you count as right now.

- At the PC you get the Windows notification, as always. If you leave before you've read or answered something, the bot sends it then, once. If more than 8 things waited, you get one message about them, and only what needs your answer comes by itself.
- What you ask the bot for and your conversations in the channel are always answered there. The log, the overview and files that a routine sends you don't wait either.
- If Nightshift can't tell whether you're there, it sends everything. After a start it first waits up to 30 seconds to find out.
- Only the keyboard and mouse count, so watching a film counts as away.

**Chat in a channel.** Say `chat` and the name of a channel to the bot, or pick one under **Settings**. There you can write without a command:

- Each message in the channel starts a thread, and the agent answers in it. A thread is one conversation that it remembers, also after Nightshift restarts. Use **Reply** on a message to show which one you mean.
- It goes by the rules of **Ask Claude**. Permission requests, questions and problems appear in the thread. Say `stop` there to stop what it's doing.
- Messages in one thread are answered in order. Threads don't wait for each other, or for other runs.
- It only answers you, but whoever can see the channel can read along.
- Discord only lets the bot read there once **Message Content Intent** is on. The bot offers to turn that on, or do it yourself on Discord's developer page, under **Bot**. Without it, everything else keeps working.
- The bot has to be allowed to create public threads and to send messages in threads. An administrator is.

**A log in your server.** Say `server` to the bot, or pick a server under **Settings**. It makes a channel called `nightshift-log` that only you and the bot can see, as long as nobody else is an administrator there. Every run and everything else from your inbox goes there. Your direct messages then only get what needs you, problems, messages from routines and answers to what you asked. If the bot may not make channels yet, it gives you a link that makes it an administrator of that server.

**A live overview.** Say `board` to the bot, or turn it on under **Settings**. One message stays pinned in the log's channel and shows what's running or waiting to start and why, what waits for you, what comes next, the latest results and how much of each plan is used. It never asks Antigravity for a new report just for this, so an older one is shown with its age. Nightshift keeps it up to date by itself, within about 10 seconds, and it uses no tokens. If you delete it, it comes back. `board off` removes it.

**Pictures, both ways.** Attach up to 5 PNG, JPEG or WebP pictures to what you write, also without words. This works in the channel for chatting, in its threads and in direct messages: with a question, a reply to a report, an answer, or a note after `run`.

- Each can have 3.7 MB, because Discord's pictures aren't made smaller first. If one can't go along, your words still do. The bot says which one and why, and the agent only gets a link to it. Other files are always links.
- Pictures that an agent attaches come right after its answer, report or failure message, each with its description and without a sound. They only go where the report goes. The log and the overview just say how many there are.
- If Discord doesn't take one, the bot says so, and you find it in Nightshift.
- In a server, the bot has to be allowed to attach files. An administrator is.

**Files on your phone.** Ask the agent for a file from your PC, and it sends it to the thread you're in or to your direct messages, up to 10 MB. Any routine with **Your Discord server** turned on can do that, 10 times a run at most. It can only send what it may read, and asks you first where its rules say so.

**Let the agent manage your server.** Routines with **Your Discord server** turned on can set up and change the server you picked, and Ask Claude has that from the start. Deleting things, removing people, invites and webhooks wait for your yes. No routine can reach another server or your direct messages, or see the bot's token. `server off` stops both this and the log.

**Messages from routines.** Any routine can send you a message before it's done, 3 times a run at most. It goes to your inbox, and to your direct messages too.

- It only listens to one Discord account, in direct messages and in the channel for chatting if you pick one. That's the account that made the bot, unless you enter another one under **Your Discord user ID**. To find that number, turn on **Developer Mode** in Discord under **Settings**, **Advanced**, then right-click your name and press **Copy User ID**. Nightshift never needs your own account's token, and refuses it.
- If the bot already has slash commands from another program, Nightshift leaves them alone and only understands what you type.
- Whoever gets into that account can start and approve things on your PC. Turn on two-factor sign-in there, or switch off **I can start, answer and reply there** so it only tells you things.
- What it sends passes through Discord, including reports, commands and changes to your files.
- Nightshift connects out to Discord, so nothing is opened to the internet. It only answers while Nightshift is running.

## GitHub

Without a token, Nightshift looks at public repositories every 20 minutes. With one, it looks every 5 minutes, and private repositories and build logs work too. Make a fine-grained token for just the repositories you need, and enter it under **Settings**. To look for news, it only has to read Issues, Pull requests and Actions. Routines never see it.

Nightshift uses this token to look for news and, if you turn that on, to [let routines manage a repository](#let-a-routine-manage-a-repository). It isn't passed on to Git or GitHub CLI, so a routine that pushes commits needs Git to be signed in on this PC.

A routine that starts on news only gets what people who work on the repository write. Under **From whom** you can also choose **Also people I name**, for friends who send pull requests from a fork, or **Anyone**. What others write can try to mislead a routine, so give such a routine few permissions. [Your list of trusted people](#choose-whose-words-routines-may-read) narrows this further.

### Choose whose words routines may read

What people write on GitHub can try to mislead an AI. With **Only let routines read people I trust** turned on, under **Settings**, **Connections**, **GitHub**, Nightshift leaves out everything from others before a routine sees it.

A new installation starts with this on. If your routines read GitHub already, nothing changes until you turn it on, and your inbox asks you once. Trust the people you work with first. It needs a token, because without one Nightshift can't check who edited a text. Until you save one, routines don't start on GitHub news.

- **There's one list for each repository.** Your own account always counts. Add someone by name, or press **Trust** under **Suggested people**. Those are people you named in a routine, have something open there, or whose text was left out. They aren't trusted until you say so, and **Ignore** hides them. Bots aren't suggested, but you can add one by name, such as `dependabot[bot]`.
- **The account counts, not its name.** If someone gives up their name and another person takes it, that person isn't trusted.
- **Only you can change the list,** on this page. No routine has a tool for it. Taking someone off counts from the next request on, also for runs at work. What a run has read already stays in its conversation and its log.
- **What's left out:** titles, descriptions, comments, reviews, branch and file names, changes, and the names and logs of builds. The routine only learns how many there are, the numbers of issues and pull requests, and facts such as whether one is open.
- **Each text is checked by itself.** A stranger's comment on a friend's pull request is left out. So is a friend's text that someone who isn't trusted edited last, or if GitHub doesn't say who did.
- **The changes of a pull request** are only shown if its author, the owner of its branch and the author of every commit are trusted. If GitHub doesn't know the email address in a commit, nobody is its author, so the changes are left out. The friend can add that address to their GitHub account.
- **Checks** show their result, but only names that the default branch has too, and never their output.
- **From whom** in a routine still counts as well. **Anyone** then means everyone on your list.

It doesn't cover everything:

- **Other ways to GitHub.** A routine that may open github.com, use the browser or run `git` or `gh` can read everyone there.
- **Names of branches, labels and releases in the repository itself.** Branches and labels aren't checked, because only people who may write to the repository can make them. A release is only checked for who made it.
- **Trusted people.** They can quote someone else, or their own AI can be misled. So their words are still marked as information, and trusting someone allows no merge.

### Review pull requests from friends

A routine can review a friend's pull request on GitHub, discuss it there with them or their AI, and ask you before it's merged.

1. Under **Settings**, **GitHub**, save a token that may write to Issues and Pull requests, and to Contents for merging. Turn on **Allow routines to manage GitHub repositories**.
2. Under **Routines**, **New routine**, pick **Review pull requests**.
3. Enter the repository twice, under **When it runs** and under **What it may do**, and your friends' GitHub usernames. Save it.

It starts on pull requests that are opened after that, and on news on the ones that are open. It has no commands, no websites and no files of yours, and it's told never to run a friend's code. Whether the code works has to come from GitHub's own checks.

- **Who counts** goes for both the pull request's author and the author of each comment or review. A stranger's comment on a friend's pull request doesn't start it. The routine can still read that comment once it runs, unless you [only let routines read people you trust](#choose-whose-words-routines-may-read). Then your friends have to be on that list too.
- **Everything a routine writes on a pull request is marked.** Nightshift adds a line that says an AI wrote it, because you and your routines share one GitHub account. Marked comments from your account never start a routine. A mark that someone else copied doesn't count. Descriptions of pull requests aren't marked.
- **Two AIs can't go on forever.** After 3 comments or reviews in a row on one pull request, Nightshift asks you before the next. It also goes on once you write there yourself. If you say no or don't answer, it doesn't ask about that pull request again for a day. There are never more than 10 in 24 hours. These numbers are for all routines together. News on one pull request starts a routine 12 times in 24 hours at most, and later news waits.
- **Merging waits for your yes** if the pull request comes from a fork or from another account, or if it isn't clear where it comes from. You see its title, author, files and commit. Your yes only counts for that commit. Without an answer, nothing is merged. Reply to the report to have it ask again.
- **Your own pull requests,** from your account and a branch of the repository itself, are merged without asking. If a commit in one is by another GitHub account, or if Nightshift can't read all of its commits, it asks you first. GitHub lists 250 at most, so it also asks if there are more.
- **Whose commit it is comes from the email address in it.** If that address doesn't belong to a GitHub account, the commit counts as yours, because commits made on this PC can be like that. Anyone who may push to your repository could also enter your address. So only let people push whose code you trust.
- **This check only covers Nightshift's GitHub tool.** A routine that may run commands such as `git push` or `gh pr merge` can change or merge things without it, and what it writes that way isn't marked or counted.

### Work on Nightshift from a fork

This is for a friend who adds something to Nightshift and sends it to the main repository. In the commands, replace `YOU` with your GitHub name.

**Set up, once:**

1. On GitHub, open `Elephoont/Nightshift` and press **Fork**.
2. Install Git and Node 22.21 or newer. Then get your fork, and name the main repository `upstream`:

   ```powershell
   git clone https://github.com/YOU/Nightshift.git
   cd Nightshift
   git remote add upstream https://github.com/Elephoont/Nightshift.git
   npm ci
   ```

3. Double-click `install.cmd` in that folder. An update keeps the routines and settings you already have.
4. Under **Settings**, **Updates**:
   - Check that **Source folder** is your clone.
   - Choose **Contributor**, with `Elephoont/Nightshift` as the main repository and `YOU/Nightshift` as your fork.
   - Turn on **Update from GitHub releases** with `Elephoont/Nightshift` if you like. [Changes that you've installed are kept](#your-own-changes-and-release-updates).
5. Under **Settings**, **GitHub**, save a token and turn on **Allow routines to manage GitHub repositories**. It has to be a classic token with only the scope `public_repo`. On GitHub it's under **Settings**, **Developer settings**, **Personal access tokens**, **Tokens (classic)**. A fine-grained one can't write to a public repository that isn't yours.

   **A classic token reaches more than this one repository.** Whoever has it can change code, issues and pull requests in every public repository that you may write to, and comment on any other. It doesn't reach private ones. So give it an end date, and delete it on GitHub when you stop. Nightshift only lets a routine use it for the repository you enter for that routine.
6. Sign Git in on this PC, because it doesn't use that token. Git for Windows opens a sign-in in your browser at the first `git push`.
7. Under **New routine**, pick **Contribute to Nightshift**. It's recommended there once you've done steps 4 and 5, and otherwise says what's missing. Your clone and the main repository are filled in. Look at its rules and press **Create routine**. It works directly in the clone, because in a copy its commits would be thrown away.

**The routine does this each time you start it:**

1. It answers reviews on your open pull requests. Only if there are none does it start something new, one feature at a time.
2. It takes an idea about Nightshift from your ideas board, an open issue, or something small of its own. It skips what someone else says they're working on.
3. It says on GitHub what it takes on, in a comment on the issue or in a new issue called `Working on: ...`. Do the same if you build something by hand, so that nobody else builds it too. The main Nightshift only sees issues with that title and pull requests, not comments.
4. It builds it with a test on a branch from the newest main, and runs the type check and all tests.
5. It pushes the branch to your fork and opens the pull request, or updates the one there is.

**It asks you** before each `git push`, and for every command that isn't on its list, such as `npm test` and `npm run typecheck`. If you press **Always allow** for those two, it can work while you're away until it wants to push. Tests run the code in the folder with everything your Windows account can do, so only do that if you trust what's in it. Force pushes and `git reset --hard` are refused.

Start it by hand until you like what it does. Then you can give it a schedule.

**For a change that you make yourself:**

1. Start a new branch from the newest main. One branch per feature:

   ```powershell
   git fetch upstream
   git switch -c feature/my-change --no-track upstream/main
   ```

2. Make the change, with a test for it. Leave the version number as it is, because the main Nightshift sets it. `npm test` runs the tests and `npm run typecheck` checks the types. To try it in your own Nightshift, press **Install** under **Settings**, **Updates**. That installs what's in the folder at that moment.
3. Commit it and push the branch to your fork: `git push -u origin feature/my-change`
4. Open the pull request on GitHub, or have a routine do it with `create_pull`: `YOU:feature/my-change` as `head` and `main` as `base`.

**The branch has to be recent.** Main moves several times a day. Before Nightshift sends a contributor's pull request, it asks GitHub which commits of main the branch lacks. Ones from the last 6 hours may be missing. If an older one is missing, nothing is sent, and the routine is told to fetch main, merge it, test and push. If GitHub can't answer, nothing is sent either. This is only checked when a pull request is opened, and not when you open it on GitHub yourself.

**What happens then:** the pull request is reviewed, and comments on it can come from an AI. If the owner of the main Nightshift says yes, it's [taken into its source](#take-in-a-pull-request), tested and published with the next version. It isn't merged on GitHub. It's closed with a comment that says which version has it, and the commit on main names you. So **Closed** doesn't mean it was turned down.

**Make the first one tiny,** such as a typo, to see that everything works. Small pull requests are also quicker to review and rarely conflict.

#### Get a new version while you have changes

With **Update from GitHub releases** on, your installed Nightshift gets new versions by itself and keeps what you've installed of your own. Your clone doesn't, so do this before you install from it again, or when your inbox says that a release conflicts. Commit your changes first. Then run this on your branch and press **Install**:

```powershell
git fetch upstream
git merge upstream/main
```

If Git reports a conflict, solve it in the files it names, or go back with `git merge --abort`. Once everything of yours is in a release, you can switch to main with `git switch main` and run the same two commands.

#### If the pull request can't be opened

- **It has to come from its fork:** the head needs your name in front, as `YOU:feature/my-change`.
- **It's some commits behind main:** run the two commands above on your branch, test it, push it and try again.
- **GitHub doesn't know the branch:** it isn't pushed to your fork yet, or its name is different there.
- **Nightshift couldn't check whether it's recent enough:** the message says why, such as GitHub being out of reach. Try again later.
- **GitHub refused this pull request:** the branch has nothing that main doesn't, or has a pull request already.
- **GitHub denied access, or couldn't find it:** usually the token is a fine-grained one, or lacks `public_repo`.

### Take in a pull request

This is for the one Nightshift whose source folder new versions come from. That folder usually has work in it that isn't committed yet, so a merge on GitHub wouldn't reach it, and the next version would undo it. Instead, a routine that manages the repository uses `take_in_pull`:

1. It asks you, with the title, author, files and commit. Nothing of the pull request is fetched or run before your yes. After it, its code runs with everything your Windows account can do, and goes into your releases.
2. If something else is changing the source, the pull request [waits in line](#when-its-turn-comes). Otherwise it goes on at once.
3. Nightshift fetches exactly that commit and merges it with the source as it is now, in a Git folder of its own.
4. It gives the result the next version number and runs all tests on a copy.
5. Once they've passed and no routine is running, it writes the changes to the source folder and installs the version. If you or a routine changed the source meanwhile, it merges and tests again first, 3 times at most.

The inbox then names the pull request, and the line that credits its author in the commit on main. `list_taken_in` gives routines the same, and what's still waiting. Main and the pull request on GitHub aren't changed by this.

- **If something goes wrong, the source stays as it was:** after a conflict, which names the files, a failed test, a failed installation or a crash halfway. No routine is started to fix it, because that's up to the author.
- **More commits need a new yes.** So does another try after a failure.
- **It refuses** changes to `.gitignore`, `.gitattributes` and `.gitmodules`, links, submodules, and files that Git ignores on your PC, such as `server-watch/watch.json`.
- **It needs** [this Nightshift to be the main one](#what-this-nightshift-is-for), Git 2.38 or newer, and a source folder that's [level with main](#bring-the-source-folder-level-with-main).
- **`merge_pull` refuses** someone else's pull request to that repository and points here.

#### When its turn comes

You can say yes at any time, also while a routine is building something. The pull request then waits, and gets in by itself:

- **These go first:** a run that's at work and may change the source, with the update it asks for, and the fix of an update that failed.
- **These wait for it:** runs that haven't begun and may change the source without asking you, or may update Nightshift. The Runs page says so. All other routines run as usual, and so do your conversations.
- **If what goes first waits for hours itself,** such as for a usage limit, other routines go on meanwhile.
- **Everything is checked again at its turn.** If the pull request was closed or has new commits, or the routine may no longer manage the repository, it isn't taken in, and the inbox says why.
- **If main has moved on** and the source folder isn't [level with it](#bring-the-source-folder-level-with-main) yet, the pull request stays in line and is tried again every 10 minutes. Other routines go on meanwhile. If both move on while it's being tested, it starts over, and its tests begin 3 times at most.
- **It waits 3 days at most.** If GitHub can't be reached, it's tried again every 10 minutes too.
- **A restart or an update doesn't lose it.** Your yes is kept, but never the token.

**Settings**, **Updates** lists what waits and for what. **Take out** there takes back your yes, until its tests begin.

#### When it conflicts

The source stays as it was, and you're told which files conflict.

- **With main too:** the author gets one comment for that commit, with the files and what to do. If GitHub already reports the conflict, you aren't asked about the pull request at all.
- **Only with work that isn't published yet:** the author isn't told, because they can't see that work. Try again after the next release.

#### Bring the source folder level with main

**Level with main** means that the folder's Git is at the newest commit of main. Work on top of it that isn't committed is fine. If it's behind, do this while nothing is running or being installed. Replace `SOURCE` with the folder:

1. Copy the whole folder to another place, with its hidden `.git` folder.
2. `git -C "SOURCE" rev-parse HEAD` gives the commit for the way back. Write it down.
3. `git -C "SOURCE" diff --cached --name-only` has to show nothing.
4. `git -C "SOURCE" fetch origin main`
5. `git -C "SOURCE" reset --mixed FETCH_HEAD` moves Git to main and changes no file. Never use `--hard` here, because that overwrites your work.
6. `git -C "SOURCE" ls-files --deleted` has to show nothing. What it does show is on main and missing in your folder, such as `.github`. Unless someone deleted it on purpose, bring it back with `git -C "SOURCE" restore` and its paths, such as `git -C "SOURCE" restore .github`. Only give it paths from this list, because it overwrites files that are there.
7. `git -C "SOURCE" diff --stat` should only show work that's newer than main. Anything else is something that main has and your folder would undo.

To go back, use `git -C "SOURCE" reset --mixed` with the commit from step 2. Each time main moves, the folder needs steps 3 to 7 again.

### Let a routine manage a repository

This is off until you turn it on, and each routine can have one repository.

1. Under **Settings**, **GitHub**, save a token that may do what you want the routine to do there, such as writing to Issues and Pull requests.
2. Turn on **Allow routines to manage GitHub repositories** below it.
3. On the routine's form, tick **GitHub repository management** and enter the repository as `owner/repository`. It counts from the routine's next run. The routine's page shows the repository under **What it may do**.

| | What the routine can do |
|---|---|
| Repository | Read its details, branches, and the checks and statuses of a commit |
| Issues | List, read, create, edit, close and reopen |
| Comments on issues and pull requests | List, write and edit |
| Pull requests | List, read, see changed files and reviews, review (comment or request changes, never approve), create, edit, close, reopen, mark a draft as ready, merge, and [take one into Nightshift's source](#take-in-a-pull-request) |
| Labels | List, create, and set those of an issue or pull request |
| Releases | List, read, and publish a version of Nightshift that was tested and installed on this PC |

- **A pull request can come from a fork** if the routine gives its head as `owner:branch`. The branch it goes into is always one of the repository you entered.
- **It doesn't ask you before each change,** except before it merges [someone else's code](#review-pull-requests-from-friends) and when it has written several times in a row. To limit what it can do, limit the token.
- **A merge and a review name the exact commit** that the routine looked at, so they're refused if the pull request has changed since.
- **It can read what anyone wrote there.** The choice under **From whom** only goes for news.
- **Long answers are shortened** to save tokens. Nightshift marks shortened results. From 1.18.20, shortened comment and file pages prioritize identifiers and body or patch excerpts. Lists come in pages of up to 20. A routine can ask for the next page, for fewer results with more detail, or for only open or closed issues and pull requests.
- **Read comments and patches in chunks (1.18.20 and later).** In `github_request`, use `read_comment_body` with the comment ID in `comment` from `list_comments`. For `read_pull_file_patch`, pass the pull request `number`, the exact `filename`, and the same `page` and `per_page` used in `list_pull_files`. A file marked `patchAvailable: false` has no patch supplied by GitHub.
- **Recover a filename from a shortened file list (1.18.21 tool guidance).** Run `list_pull_files` for the same pull request with `per_page: 1`. Start at `(original page - 1) × original per_page + 1` and check up to the original page size. For example, page 2 with `per_page: 20` covers single-file pages 21–40. Once the filename appears, use it exactly as returned and pass that single-file `page` and `per_page: 1` to `read_pull_file_patch`.
- **Continue a chunked read** from `offset: 0` with no `revision`. Each reply returns up to 1,800 UTF-16 code units of `text`. Pass the returned `revision` and use `nextOffset` as the next `offset` until `nextOffset` is `null`. If the text changes, restart at zero without a revision.
- **Be careful with edits to long texts.** An edit replaces the whole description or comment. Read all chunks before editing a shortened comment. If an issue or pull request description is shortened, add a comment instead. The chunked body read covers comments.
- **Everything else is refused,** such as deleting comments or releases, pushing files and the repository's own settings.
- **If Claude gives a routine this connection,** or another repository, you have to approve it first. Copies of a routine and routines that it creates start without it.
- **To stop it,** turn the setting off or untick the connection. Nightshift checks both before every request, so that also counts for a run that's busy.

#### Publish a version of Nightshift

With `publish_release`, a routine publishes a version for [other PCs to update from](#github-release-updates). It gives the version, the full commit SHA and the release notes. Nightshift uploads the file it tested itself, so the routine never handles it.

- **What has to be right:** the version passed its tests and the smoke test of its release file, and was installed here. The commit is on the default branch and has exactly the files that were tested. If not, nothing is published and the answer names the files that differ.
- **The last five versions** that can be published are kept, so a version can still be published after the next one is installed. It doesn't become the latest release then.
- **If it stops halfway,** there's only a draft. The same call again goes on with it, and never makes a second release or replaces a published file.
- **The token** needs write access to Contents, and also to Workflows if the commit changes files in `.github/workflows`.

If it doesn't work:

- **The routine doesn't have the tool:** the setting, the connection, the repository or the token was missing when the run started.
- **GitHub rejected the token:** save a new one under **Settings**.
- **GitHub denied access:** the token lacks a permission, a rule of the repository forbids it, or GitHub wants fewer requests.
- **GitHub could not find the resource:** it doesn't exist, or the token isn't for that repository.
- **GitHub could not be reached, or its answer was unreadable:** a change may have gone through anyway. Look on GitHub before you have it try again.

## Other devices

Under **Settings** you can let other devices on your network reach Nightshift, on port 4849. They can only start routines that have an address, and report how a PC is doing. The page and everything else stay closed to them. Windows may ask about the firewall: allow it for private networks only.

### Watching your bots and servers

You get a message when a program stops working, when it works again and when its PC goes quiet. It has to be wrong twice in a row, about 5 minutes apart, so a restart doesn't bother you. Nightshift can only tell you while it's running itself. The scripts only look. They never restart or change anything, and they send a line per program, with nothing from its logs.

**Windows services on another PC of yours.** Allow other devices first. Copy the folder `server-watch` to that PC, to a place where it can stay, run `connect.cmd` and paste the code from **Settings**. It has Windows run the script every 5 minutes while you're signed in there. What it watches is in `watch.json`: the service, its log and the words in it that mean something worked or failed. `server-watch.ps1 -Show` shows what it would send, and `-Disconnect` stops it.

`watch.json` isn't in the Git repository, because it describes your own PCs. If the folder doesn't have one, make it before you run `connect.cmd`:

```json
{
  "everyMinutes": 5,
  "programs": [{ "name": "My bot", "service": "MyBotService" }]
}
```

It's made for Discord bots, so a program without a connection on port 443 counts as not working. `leastFreeGB`, next to `everyMinutes`, also watches the free space on the system drive.

**Bots under pm2 on a Linux server.** The server can't reach your PC, so Nightshift asks it over SSH and nothing is opened on your side. Under **Settings**, press **Make the key** and follow the three steps. The key can only run `linux.mjs` there. It checks that pm2 has the bot running, that it doesn't keep restarting and that it has a connection to Discord. `node linux.mjs --remove` takes the key away again.

## Routines that create routines

An agent can suggest a new routine when its work calls for one. You see the instructions, schedule and permissions in your inbox, and choose **Approve**, **Edit first** or **Turn down**. Nothing runs before that.

- It starts as a copy of its creator's settings, so it never has more access. The agent can only ask for less, such as read-only.
- It can run once an hour at most and can't create routines itself.
- One routine can have 10 of these, with 3 waiting for you.
- Under **Can it create other routines?** you can also turn this off for a routine, or let the ones it creates start by themselves.
- It can come after its creator, for example to review each run's work.

## Routines that start other routines

Under **Which routines can it start?** you choose which ones a routine may start whenever it sees a reason to. It leaves them a note, which they treat as a suggestion and not as your words. They run with their own rules. It can also see how much of your plan is used.

With this, a review can send a routine back to work. So that two routines don't keep each other going forever:

- Other routines can start the same one 6 times in 24 hours at most. What you have Claude start for you, in a chat or through a Claude app, doesn't count. There's one exception you can turn on: **Remove the 24-hour start cap for the development handoff** under **Settings**, **Updates**. It only covers "Nightshift review and next steps" starting "Daily Nightshift Improvement Run.", and only shows if you have both. The permission to start it and the limits below still apply.
- Nothing is started from 80% of your 5-hour limit or 90% of your weekly one. A routine can ask for a start when the 5-hour limit starts again.
- While an update of Nightshift is being tested or installed, the next round waits for it.
- Routines that are turned off, paused or not approved can't be started. A routine that an agent creates can't start any until you allow it.

## A browser for a routine

With **Let runs open web pages in a browser and use them** in a routine's settings, its runs can open a page, click, type, pick from lists, scroll, read the page's errors and take screenshots. That works the same on Claude, Codex, Antigravity and Gemini. It's off until you turn it on. It uses the Chrome or Edge that's on this PC, without showing a window. If there's neither, the run is told so.

- **Clicking and typing can change things on a website,** such as sending a form. Nightshift asks about opening a website, not about each click. So only allow websites where that's fine.
- **Your website rules decide.** If a website needs your approval, the request is in your inbox, and your yes counts for that website until the run is over. Everything a page loads is held to the same rules: other addresses it sends the browser to, frames, pop-ups, scripts, images and connections it keeps open. What isn't allowed is blocked, and the run is told what was. So a page can look incomplete until you also allow the websites it gets its parts from.
- **Pages on this PC** need a rule that says exactly `localhost` or `127.0.0.1`. **Any other website** doesn't cover them. Other addresses in your own network are refused, also if a name on the internet leads to one. So are Nightshift's own pages.
- **It starts empty.** Each run has a browser of its own that isn't signed in anywhere. When the run ends, it's closed and everything in it is deleted.
- **It can't** open files on this PC, download, upload, or run code of its own on a page.
- **In the run's log** is each step. For typing, it has how much was typed and not what. Screenshots are kept for 30 days in `screenshots\`, at most 40 per run.
- **Who sees a screenshot:** Claude, Codex and Gemini models from version 3 on get the picture. On Antigravity and older Gemini models the run only gets the text of the page and the picture's path, and is told that it can't see it.
- [Subagents](#subagents) and routines that a routine creates don't get the browser.

## Subagents

A run on Claude, Codex or Antigravity can hand separate pieces of its work to subagents, such as looking through several parts of a project at the same time. It waits for them and gets their results back in the same run. The agent decides when that's worth it, and there's nothing to set up. Runs on the Gemini API don't have this.

- **The same rules go for them.** Each file, command and web page a subagent asks for is decided by the routine's rules. A request in your inbox says which subagent it's for. If several wait for you at once, you can answer them in any order.
- **They only do their piece.** A subagent can't report, save to memory, ask you something, send you a message, use the routine's connections or its browser, or start routines or other subagents.
- **Limits:** up to 3 work at once, and a run can start 10. Their tool calls and tokens count towards the run's limits and your **Tokens per day**. A run hears that its tokens are running low earlier while subagents are at work, because they all take from the same ones. If the run reaches a limit or you press **Stop**, they end too. The run's time stands still only while all subagents at work wait for your answer, or the run itself does.
- **On the run's page** each step of a subagent is under its name, and the line at the top says how many were started.
- **On Codex and Antigravity** each subagent is another copy of that program, started by Nightshift, so it's always clear who asks for something. Their built-in subagents stay off.
- **On Antigravity they work one after another,** because it makes one tool call at a time. They still keep what they read out of the run's own conversation.
- **Each version of the Claude CLI, Codex and Antigravity is checked first,** with a pretend model, so it uses nothing of your plan. An update of Nightshift that changes how it starts or checks them means a new check. If it doesn't pass, runs go on without subagents and the log of each one says why. Nightshift checks that version again after it restarts.

## Questions

An agent that needs a decision only you can make asks in your inbox, with answers to pick from. You can also write your own, or press **Skip, let it decide**. In Discord, one simple question comes with buttons, and Discord's **Reply** answers in your own words.

- The run waits as long as **Wait for my answer** says, 60 minutes unless you change it. That doesn't count towards its time, and other routines can run meanwhile.
- After that it decides for itself and says what it assumed. The question stays open. If you answer later, that run carries on with your answer.

## Updating from inside Nightshift

**Settings** shows whether the source folder has something newer than what's running, with an **Install** button. Until you enter another one, that's the folder you installed it from.

1. Nightshift takes a private copy of the source, which no routine can change any more.
2. It runs the tests in that copy. Routines go on meanwhile.
3. It waits until no routine is running, and holds back new ones.
4. It runs the normal installer, and the inbox says how it went. If the new version doesn't start, the old one comes back.

If the source folder is a Git checkout, Nightshift can also build a release file from the tested copy, unpack it separately and run a short smoke test on it, for 15 seconds at most. After a successful update, the inbox message gives the file's SHA-256 and says whether that test passed, failed or timed out. If it didn't pass, the message also says why, in 500 characters at most. This is only a record for publishing a release, so a failed smoke test doesn't stop the update on your PC. Nightshift keeps the file in `updates` in the data folder. It's only published if a routine that may manage the repository [asks for that](#publish-a-version-of-nightshift).

If an update fails, Nightshift starts a routine to find the cause, fix it and send it again: the one that sent the update, or if you pressed Install, one that may update Nightshift. It tries at most 3 times in a row. You can turn this off under **Settings**.

If tests failed, the inbox message and the routine's instructions give the name, file and error of up to 5 of them, and the line if it's known. If the tests aren't done after 20 minutes, they're stopped and nothing is installed. The message then says that it was a timeout, which test files weren't done, how long each had been running, and what had failed before that. If a run that should fix the update fails before its agent did anything, for example because its provider didn't answer, Nightshift starts it again: after 2 minutes for the second try and after 5 for the third. These starts count towards the 3 tries, but such a failure doesn't count towards pausing the routine. If the third try fails that way too, the inbox says so once. If another update from the source folder begins while such a run still waits to start, that run ends, because what it would fix is out of date. If the new update fails, it gets its own. A release from GitHub only ends such a run once it's installed, and only if it's the version that failed or a newer one.

Under **Can it update Nightshift itself?** you choose whether a routine may do this too: no, only once you've looked at the changes and approved them, or without asking you. It also needs a rule that lets it change the source folder. To let it find problems by itself, turn on **Nightshift's own run history** and **Nightshift's complete logs**.

**Without asking you** means full control. New code runs with everything your Windows account can do, also the tests, and it can change Nightshift's own rules. The tests and the way back catch a version that's broken, not one that works but does something you don't want. The version before stays in `%LOCALAPPDATA%\Programs\Nightshift`, and the last five databases in `backups`.

## Morning brief

On weekdays at 08:00 you get a brief in your inbox: what's waiting for you, what didn't finish, what ran, how your other PCs and bots are doing and what's still to come today. If you've set up Discord, you get it there too. Nightshift puts it together from reports it already has, so it uses no tokens. If there's nothing to say, you don't get one. Change the time or turn it off under **Settings**.

## Token use

**Usage** shows what each routine used this week or month, and how much it will probably be by the end of it. You can also look ahead to the next one. The estimate is the average of a routine's last 10 runs, times the runs its schedule has left. Runs you start by hand, replies and runs set off by files go on at the pace of the last four weeks. What you use in Claude yourself isn't in these numbers.

**Worth a look** on the same page points out routines that hit their limits, keep stopping to ask you, or report the same thing every time. It goes by their last 5 runs, uses no tokens and changes nothing.

## Where things are

Everything of Nightshift's is in its data folder: `%LOCALAPPDATA%\Nightshift`, or `data\` if you run it without installing.

| Path | What |
|---|---|
| `routines\<name>\` | `routine.yaml`, `instructions.md`, `memory.md` and a summary of every run. Edit them by hand if you like. |
| `about-me.md` | Notes every routine reads |
| `sandboxes\` | Private folders of routines that don't use one of yours |
| `homes\` | Settings Nightshift gives the CLI for each routine |
| `codex\` | Codex's sign-in, settings and conversations for Nightshift, once you've used it |
| `antigravity\` | Antigravity's sign-in for Nightshift, and the conversations of every routine that ran on it. |
| `copies\` | Copies of your folders that runs work in, until you've decided about the changes |
| `undo\` | Files as they were before a run changed them directly, for 30 days |
| `browsers\` | What a run's [browser](#a-browser-for-a-routine) keeps while it's open. It's deleted when the run ends. |
| `screenshots\` | Screenshots that runs took with it, for 30 days |
| `pictures\` | [Pictures](#pictures) that you sent or an agent attached |
| `trash\` | Deleted routines, and the versions of files that applying or undoing a run's changes replaced |
| `secrets\` | Your Discord and GitHub tokens and your Gemini key, which Windows encrypts for your account on this PC, and the SSH key for your servers. After moving to another PC you enter the tokens and the Gemini key again. |
| `backups\` | The database from before each update |
| `nightshift.db` | Settings, run history, logs and inbox. The detailed log of a run is deleted after 90 days, and so are inbox items you've read. |
| `nightshift.log` | What Nightshift itself reported, if something went wrong |

The conversations are in `%USERPROFILE%\.claude\projects`, with those of Claude Code. Your own Claude Code settings, hooks, `CLAUDE.md` files and tool servers aren't used in a run.

## Permissions

You set every rule yourself, per routine. Each one answers **allow**, **ask me** or **refuse**, and an ask waits in your inbox.

| Rules for | How they combine |
|---|---|
| Folders and single files, with separate answers for reading and changing | The closest one wins, so you can open a folder and close one inside it. |
| File names, such as `.env*` or `*.pem` | They apply in every folder and only make the answer stricter. A rule with the full path of one file is the way to make an exception. |
| Commands, such as `git log *` | If several match, the strictest wins. Allowing is exact about upper and lower case, so `git branch -d *` doesn't allow `git branch -D`. |
| Websites | The same. A site includes its subdomains. |

Each kind also has an answer for everything you didn't list. A new routine starts read-only in its own folder. **Always allow** in the inbox adds a rule for exactly that file, command or site.

Nightshift reads a command the way Windows PowerShell does:

- **Pipes, chains, redirects, variables and line breaks** keep a command from matching an **allow** rule. It gets your answer for **Any other command**. If that's **allow** and you have a command rule that asks or refuses, Nightshift asks.
- **Inside quotes,** characters such as `|`, `;`, `<` and `(` are plain text in everyday git commands, so a rule for `git log *` also allows `git log --format="%an <%ae> | %s"`. In double quotes, `$` and a backtick still count as variables. This goes for `add`, `blame`, `branch`, `commit`, `describe`, `diff`, `for-each-ref`, `log`, `ls-files`, `merge-base`, `rev-list`, `rev-parse`, `shortlog`, `show`, `stash`, `status` and `tag`. In other git commands and other programs these characters keep a command from matching, because some of them run such text as code.
- **Quotes don't get around a rule that asks or refuses.** If you refuse `git push *`, that also goes for `git "push" origin`. If you have such a rule and Nightshift can't be sure what a command runs, it asks, even if another rule allows it.
- **Git's own options don't either.** That rule also goes for `git -C "C:\repo" push`, `git --no-pager push`, `git.exe push` and a full path to git. If an option before the git command is unknown or could give a command another name, such as `-c alias.p=push`, Nightshift asks. Rules that **allow** don't look past these options, so `git log *` doesn't allow `git -C "C:\repo" log`.
- **A rule that asks or refuses can have git options itself,** such as `git -C "C:\repo" push *`. A command that matches it as written gets the rule's answer. For the same git command with other options, the path written differently or no options at all, Nightshift asks where it would otherwise be allowed, because it could be about that folder. So a rule for everything in one folder, such as `git -C C:\repo *`, makes every git command ask. To restrict a git command in every folder, write the rule without options, as `git push *`.

A few things are fixed:

- Nightshift's own data and the code that's running can't be changed by a routine, and the data can't be read either. The only ways around that are the ones you turn on: the connections for history and logs, and [updating](#updating-from-inside-nightshift). Neither can your Claude, Codex or Antigravity sign-ins.
- Changing files in `.git`, `.vscode`, `.claude` and similar folders needs a rule that names that folder, because those files can make other programs run code.
- The same goes for `.npmrc`, because it decides where npm connects.
- Network shares need a rule that names them.
- In a routine's [browser](#a-browser-for-a-routine), a page on this PC needs a rule that names `localhost` or `127.0.0.1`. Nightshift's own pages and other addresses in your network can't be opened.
- Claude's own search (`Grep`, `Glob`) and web search (`WebSearch`) are off by default. Routines get Nightshift's own file list and search that follow your rules instead. If you turn on **Let runs use the search tools of Claude, Codex and Antigravity** under a routine's settings, Claude runs and their subagents get those too, still checked by your rules and logged. Searches are refused for folders that contain Nightshift's data, saved sign-ins, anything your rules don't let the routine read (including file name rules), or a link to one. They're also refused for folders with more than 25,000 files and folders in them, or that take longer than half a second to check, such as many projects with `node_modules`. Nightshift's own search works there. `WebSearch` sends search words to Anthropic, counts toward your Claude plan, and follows your website rules (`allowed_domains`, `blocked_domains` when stricter site rules apply, or **Any other website**).
- With that same setting, runs on Codex and Antigravity and their subagents get the web search of that program, but only if your rules allow every website without exceptions. Neither asks before it searches, so Nightshift can only log each search and count it as a tool call. Your search words go to OpenAI or Google. If the rules don't allow every website, the search stays off and the log says so. On Antigravity, each version first has to pass a check that only the search gets through. Their own tools for commands, files and pages always stay off. On Gemini the setting changes nothing, and the log says so.

### What they don't cover

- Claude asks Nightshift before every tool call, and anything a routine's rules don't allow is refused or sent to your inbox. If it ever runs a tool without asking, the run is stopped. Before the first run with a new version of the CLI, Nightshift checks that it still asks, with a pretend Claude, so it uses nothing of your plan. If it doesn't, no routine runs with it. What [subagents](#subagents) do has a check of its own.
- File rules apply to file tools only. **A command you allow can read and change anything your Windows account can,** including your Claude sign-in. Allow only commands you trust.
- Codex has no tools of its own in a run, apart from web search if you allow that. It gets Nightshift's, and those ask first. Each new version of Codex is checked in the same way, and a run is stopped if Codex does something by itself.
- What a routine reads is sent to Anthropic, like anything you do in Claude Code, to OpenAI if it runs on Codex, or to Google if it runs on Antigravity or Gemini. What it learns stays in its memory and past reports on this PC.

## Settings by hand

Environment variables: `NIGHTSHIFT_PORT` (4848), `NIGHTSHIFT_LAN_PORT` (4849), `NIGHTSHIFT_DATA` (`data`), `NIGHTSHIFT_CLAUDE` and `NIGHTSHIFT_GIT` (path to another `claude.exe` or `git.exe`), `NIGHTSHIFT_CODEX` (path to another `codex.exe`), `NIGHTSHIFT_AGY` (path to another `agy.exe`), `NIGHTSHIFT_NPM` (path to another `npm-cli.js`), `NIGHTSHIFT_BROWSER` (path to another `chrome.exe` or `msedge.exe`) and `NIGHTSHIFT_TRAY` (`off` leaves out the icon).

## Develop

To send changes from your own copy, follow [Work on Nightshift from a fork](#work-on-nightshift-from-a-fork). See [Contributing](.github/CONTRIBUTING.md) for development and pull request guidance, and [Security](.github/SECURITY.md) for vulnerability reporting.

The Node in `runtime\node` runs everything, so it doesn't matter which version is installed on your PC. TypeScript runs directly, with no build step.

```powershell
.\runtime\node\node.exe --test "test/*.test.ts"
```

```powershell
.\runtime\node\node.exe node_modules\typescript\bin\tsc --noEmit
```

The tests run the real Claude CLI against a pretend Claude with an empty configuration folder, so they never touch your sign-in or your plan. They were last run with Claude Code 2.1.358. Run them again after a big update of the CLI. If Codex is on this PC, they also run that against a pretend OpenAI.

## License

Copyright (C) 2027 Elephoont. Nightshift is licensed under the [GNU General Public License, version 3](LICENSE). You can use, change and share it, but if you distribute a version, its source has to be available under the same license. There's no warranty.
