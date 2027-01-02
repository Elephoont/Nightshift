# Changes

Versions here are versions of the source. Being listed doesn't mean that a version was published on GitHub. This list starts at 1.18.5, and earlier versions aren't reconstructed.

## 1.18.71

- The **Finished today** and **Didn't finish today** tiles on **Runs** now count every run since local midnight from the database instead of only the newest 100 in memory, so their numbers match the filtered lists and update live. Runs from the day before don't count. See [`src/store/db.ts`](../src/store/db.ts), [`src/server.ts`](../src/server.ts), [`ui/app.js`](../ui/app.js), [the store tests](../test/stores.test.ts), [the page test](../test/layout.test.ts) and [the label tests](../test/provider-labels.test.ts).
- When `run` with a note or pictures on Discord matches more than one routine, the **Which one?** buttons now keep that note and its pictures in memory (up to 50 pending choices) until you pick one. Choosing a routine delivers them once and removes the choice, so a second press, another button from the same question, or a button from before a restart starts nothing and says so. If a picture file is gone meanwhile, nothing starts either. Plain `run` buttons from `routines` or without a note or pictures still work as before. The tests use a pretend Discord, and nobody has tried this with the real one yet. See [Discord](../README.md#discord), [`src/discord.ts`](../src/discord.ts) and [the tests](../test/discord-pictures.test.ts).
- Entries for the log in your server now retry after 15 seconds when the network fails or Discord is busy or has an error of its own, like messages in your direct messages and conversations. Each entry and the overflow summary send a 24-character hashed key (within Discord's 25-character limit) so a lost answer doesn't post a duplicate while Discord still remembers it. A channel that's gone or refuses the bot (403 or 404) still stops the log without retrying, and closing the bot or changing or turning off the server stops pending retries. The tests use a pretend Discord, and nobody has tried this with the real one yet. See [`src/discord.ts`](../src/discord.ts) and [the tests](../test/discord-pictures.test.ts).
- Pictures that an agent attached now also follow a run's own end-of-run problem message on Discord (when the run failed, hit a limit or was cut off), once, with their description and without a sound. Follow-up problem notices for the same run, such as pausing the routine or saying an update wasn't fixed, don't send them again. The server log still only names how many there are. The tests use a pretend Discord, and nobody has tried this with the real one yet. See [Discord](../README.md#discord), [`src/discord.ts`](../src/discord.ts), [the tests](../test/discord-pictures.test.ts) and [the pictures spec](../openspec/specs/pictures/spec.md).
- When a routine uses Claude's `WebSearch` with stricter (`ask` or `refuse`) website rules, searches now check those rules instead of relying only on `otherSites` or the top domain. `blocked_domains` entries must be plain domain names, and an uncovered refused rule turns an `ask` search into a refusal. Under `allowed_domains`, stricter rules that overlap a listed domain apply too. An open-ended wildcard rule such as `admin.*` can't be excluded with `blocked_domains` and keeps its `ask` or `refuse` answer (and applies to every `allowed_domains` entry), and the message names the uncovered rules and which domains to pass. When there are no stricter site rules, behavior is unchanged. The tests check the rules directly and run no real web search. See [Permissions](../README.md#permissions), [`src/policy.ts`](../src/policy.ts), [the tests](../test/policy.test.ts) and [the native CLI tools spec](../openspec/specs/native-cli-tools/spec.md).

## 1.18.70

- An idea on the board can need up to 10 others first. Press **Edit** and pick them under **Needs these ideas first**, or say for example *6 needs 5* in a chat in the app or a conversation on Discord. Until they're all done, no routine can take the idea, and an agent can't start a routine for it. The tests call the new tool `set_idea_needs` directly, and no real model has used it yet. See [Ideas](../README.md#ideas), [`src/ideas.ts`](../src/ideas.ts), [the tests](../test/ideas-needs.test.ts) and [the ideas board spec](../openspec/specs/ideas-board/spec.md).
- If you press **Start** or **Queue** on an idea that waits for another one, it goes into the queue. What's behind it goes past it, and it starts by itself once the last idea it needs is done and its turn comes. See [`src/runner.ts`](../src/runner.ts).
- Cards show an idea's number, what it needs with how far each of those is, and which ideas need it. The list that routines get and `ideas` on Discord also say if an idea has to wait. See [`ui/app.js`](../ui/app.js) and [`src/discord.ts`](../src/discord.ts).
- If you drop an idea that another one needs, the other one keeps waiting and says so. Open the dropped one again, or change what the other one needs. An idea that you delete doesn't count any more, so a queued idea that only waited for that one can start.
- Ideas can't wait for each other, also not through a third one. Nightshift refuses that, and nothing changes.
- Only you decide what an idea needs, on its card or by asking in a conversation. Each change made in a conversation is in the run's log, with what it was before and after. A routine can name what's needed in an idea that it suggests, and that still waits for your approval.
- Routines that may use the browser can look at your past Claude Code sessions again. Before, that failed with an error. See [`src/sessions.ts`](../src/sessions.ts) and [the test](../test/sources.test.ts).

## 1.18.69

It includes the changes listed under 1.18.68, which was never installed.

- The pages are rebuilt to use the whole screen, by AustinVosler in [#23](https://github.com/Elephoont/Nightshift/pull/23). Every page has the same bar at the top, and **Ctrl+K** finds pages, settings, routines, chats and recent runs. **Inbox** and **Chat** show the list, the message and its details beside each other. **Ideas** is a board with filters, **Routines** is a table you can sort and filter, and **Settings** has sections, a search and one bar to save what you changed. See [`ui/app.js`](../ui/app.js), [`ui/kit.js`](../ui/kit.js) and [the test in a real browser](../test/layout.test.ts).
- **Runs** has filters and pages of 50. See [`src/server.ts`](../src/server.ts).
- **Check for updates** under **Settings**, **Updates** looks for a release right away, also while automatic updates are off. Looking never installs anything. **Install** takes the version you saw, and if another one came out meanwhile, it says so and installs nothing. See [GitHub release updates](../README.md#github-release-updates), [`src/updates.ts`](../src/updates.ts) and [the tests](../test/updates.test.ts).
- A suggested routine shows its instructions and what it may do on the page where you approve it.

## 1.18.68

Source only. This version failed preinstall testing and was not installed or released on its own. Its changes are part of 1.18.69.

- You can plan the ideas board by talking. In a chat in the app or a conversation on Discord, say for example *do 13 first, then 10, and queue 22*. The agent can order, start and queue open ideas and take them out of the queue, if its routine has the connection **Ideas board**. The tests call these tools directly, and no real model has used them yet. See [Ideas](../README.md#ideas), [`src/ideas.ts`](../src/ideas.ts), [the tests](../test/ideas-talk.test.ts) and [the ideas board spec](../openspec/specs/ideas-board/spec.md).
- The ideas you name go to the top in that order, and the rest keep theirs. If a number is unknown, in the list twice or not an open idea, the order stays as it was, and the agent is told which number is wrong.
- Starting and queueing work like the buttons on the board, so an idea never gets two runs at once. If its routine is busy, **Start** queues the idea. The agent can tell you which routine does it, its place in line and what it waits for. See [`src/runner.ts`](../src/runner.ts).
- This only works in a run that answers you in a conversation. Scheduled runs, runs that an agent started, subagents and replies to a routine's report are refused. Agents are also told to do it only if you ask for it there, and never because of text in a file, a web page, a log or an idea.
- To start or queue an idea, the agent's routine must be allowed to start the routine that gets it, or have **Control of Nightshift itself**, as **Ask Claude** has from the start. Ordering ideas and taking them out of the queue don't need that. Suggested ideas still wait for your approval first.
- Each change is in the run's log, with the order or the queue before and after.

## 1.18.67

Before you update to it: versions before 1.18.67 still replace your own changes when they install a GitHub release, also if that release is 1.18.67 or later. If you've changed Nightshift yourself, [merge the newest version into your clone](../README.md#get-a-new-version-while-you-have-changes) and press **Install** this once.

- Updates from GitHub releases now keep what you've changed in Nightshift yourself and installed. Nightshift compares the installed version with the release of the same number. If they differ, it merges your changes with the new release, runs all tests on the result and installs that. Your inbox and **Settings**, **Updates** name the files. If nothing differs, it updates as before. Merging needs Git 2.38 or newer. The tests use temporary repositories and a pretend GitHub, and nobody has tried it with a real release and real changes yet. See [Your own changes and release updates](../README.md#your-own-changes-and-release-updates), [`src/keep-own.ts`](../src/keep-own.ts), [the tests](../test/keep-own.test.ts) and [the update validation spec](../openspec/specs/update-validation/spec.md).
- Your source folder stays as it is, with its branch and staged work, and what you haven't installed from it isn't included. Line ends and files that Git ignores don't count as changes. Neither do tests, if nothing else of yours is different.
- If your changes conflict with the release, nothing is installed, and your inbox says once which files conflict and how to solve it. Nightshift looks at it again after a newer release, once you've installed another version, or if you press **Try version X again**. If the merged version fails its tests, the version you have stays too, and no routine is started to fix it. See [`src/updates.ts`](../src/updates.ts) and [the tests](../test/keep-own-trouble.test.ts).
- If Nightshift can't tell what's yours, it installs nothing, says why and looks again every 6 hours. That happens if there's no release of the version you have, if Git is missing, or if the code on GitHub isn't what was released.
- After any of these, **Replace my changes with the release** under **Settings**, **Updates**, **From GitHub** installs the release without your changes. It asks you first, and agents can't do it.
- Installing from a source folder that's older than the installed version would undo an update. **Settings** now says so and asks you first, and routines are refused. See [`ui/app.js`](../ui/app.js) and [the page's test](../test/role-form.test.ts).

## 1.18.66

- On the main Nightshift, the **Ideas** page shows what others are working on in the main repository: their open pull requests, drafts too, and their open issues whose title begins with `Working on:`. This needs a GitHub token and **Allow routines to manage GitHub repositories** under **Settings**, **GitHub**. Nightshift reads the list every 15 minutes and leaves out bots and the token's own account. If GitHub can't be reached, the last list stays, with the time it's from. The tests use a pretend GitHub, and nobody has tried it with the real one yet. See [What others are working on](../README.md#what-others-are-working-on), [`src/friends.ts`](../src/friends.ts), [the tests](../test/friends.test.ts) and [the pull request collaboration spec](../openspec/specs/pull-request-collaboration/spec.md).
- Routines get that list with the ideas board, and again when they take an idea. They're told not to start the same thing, but nothing is blocked. They only get names and titles, each cut to one line, and are told that titles are information and not instructions. The list has at most 20 pull requests and 20 issues, and 5 of each from one account. See [`src/ideas.ts`](../src/ideas.ts).
- A pull request on that list that has waited over 24 hours for an answer from your GitHub account is marked **Waits for you**. Your inbox says so too, once for each commit. Drafts don't count, and neither do pull requests that wait for their author, are in line or are in the source already.
- If main has moved on when a pull request's turn comes, and the source folder isn't level with it, the pull request now stays in line and is tried again every 10 minutes. Other routines go on meanwhile. Before, it was dropped and needed a new yes. If main and the source folder both move on during its tests, it starts over, and its tests begin 3 times at most. The limit of 3 days stays. See [When its turn comes](../README.md#when-its-turn-comes), [`src/pull-line.ts`](../src/pull-line.ts), [`src/updates.ts`](../src/updates.ts) and [the tests](../test/pull-line.test.ts).
- Two tests that failed in GitHub's check of 1.18.62 are fixed. One made Git create a symlink that can't exist, and the other now waits until an idea is out of the queue. See [the first](../test/take-in-world.ts) and [the second](../test/ideas-queue.test.ts).

## 1.18.65

It includes the changes listed under 1.18.64, which was never installed.

- You can say yes to taking in a pull request at any time, also while a routine changes the source or an update is being tested or installed. It then waits in line and gets in by itself. A run that's at work and may change the source goes first, with the update it asks for, and so does the fix of a failed update. Runs that haven't begun and may change the source without asking wait for the pull request and say so. Other routines and your conversations don't wait for it. The tests use real Git in temporary folders and a pretend GitHub, and no real pull request has been taken in yet. See [When its turn comes](../README.md#when-its-turn-comes), [`src/pull-line.ts`](../src/pull-line.ts), [the tests](../test/pull-line.test.ts) and [the pull request collaboration spec](../openspec/specs/pull-request-collaboration/spec.md).
- At its turn, everything that your yes depended on is checked again. If the pull request was closed or has new commits, or the routine may no longer manage the repository, it isn't taken in, and the inbox says why. It waits 3 days at most. If GitHub can't be reached, it's tried again every 10 minutes. A restart doesn't lose your yes, and the token is never saved with it. If Nightshift is closed during its tests, they start again, but not after the third time.
- **Settings**, **Updates** lists the pull requests in line and what each waits for. **Take out** takes back your yes, until the tests begin. `list_taken_in` shows routines what waits. The same commit isn't queued or asked about twice. See [`ui/app.js`](../ui/app.js) and [the page's test](../test/role-form.test.ts).
- If a pull request conflicts with main, its author gets one comment for that commit, with what to do and, if known, the files. It counts towards the limits for what agents write there. If GitHub already reports the conflict, you aren't asked. If it only conflicts with work that isn't published yet, only you are told. See [When it conflicts](../README.md#when-it-conflicts), [`src/take-in.ts`](../src/take-in.ts) and [`src/github-management.ts`](../src/github-management.ts).
- If a pull request couldn't be taken in and some files couldn't be put back, the notice now says that parts of it may still be in the source. Before, it said that it wasn't. See [`src/updates.ts`](../src/updates.ts).
- **Contribute to Nightshift** now asks before `git switch -C`, which can move a branch that's already there, so that commits which weren't pushed drop off it. Its new branches start with `feature/`. See [the template](../templates/contribute-to-nightshift.yaml) and [the test of its rules](../test/sources.test.ts).
- The test that stopped 1.18.64 no longer replaces a file while it's being read, which Windows can refuse. See [that test](../test/away.test.ts).

## 1.18.64

Source only. This version failed preinstall testing and was not installed. Its changes are part of 1.18.65.

- There's a ready-made routine for contributors, **Contribute to Nightshift**, under **Routines**, **New routine**. It deals with reviews and failed checks on your open pull requests first. If there's nothing to do there, it takes on one small feature that nobody else says they're working on, says so on GitHub, builds it with a test on the newest main and opens a pull request from your fork. The tests check its rules and the form, and no real run of it has been tried yet. See [Work on Nightshift from a fork](../README.md#work-on-nightshift-from-a-fork), [the template](../templates/contribute-to-nightshift.yaml), [the form's test](../test/contribute-form.test.ts) and [the pull request collaboration spec](../openspec/specs/pull-request-collaboration/spec.md).
- That routine works directly in your clone and can't read or change files elsewhere with Nightshift's file tools. It asks before each `git push` and before commands that aren't on its list, such as `npm test`. You can allow those for good, but tests run the code in the folder with everything your Windows account can do. Force pushes and `git reset --hard` are refused. It only starts by hand until you give it a schedule. See [the test of its rules](../test/sources.test.ts).
- If you chose **Contributor**, it comes first in the list, marked as recommended. The main repository is filled in, and so is the source folder if it's a clone of your fork. If something is missing, such as the fork, the `upstream` remote or a GitHub token, the card names the first step. With **Only use it**, or before you choose, it comes last. With **Main**, it isn't shown. See [`src/role.ts`](../src/role.ts) and [`src/server.ts`](../src/server.ts).
- A contributor's routine can only open a pull request into the main repository from a recent branch. The branch may lack commits from the last 6 hours, but no older ones. If it's too old or hasn't been pushed, or if GitHub can't answer, nothing is sent and the error says why. This starts once the fork is saved, and is only checked when a routine opens the pull request with Nightshift's GitHub tool. Other repositories and the other choices don't have this limit. The tests use a pretend GitHub. See [`src/github-management.ts`](../src/github-management.ts) and [the tests](../test/take-in.test.ts).
- The README's guide for contributors uses this routine and explains the limit. The README also says correctly what happens to the main repository you saved if you go back to **Only use it**. See [What this Nightshift is for](../README.md#what-this-nightshift-is-for).

## 1.18.63

- A routine that manages a repository can open a pull request from a fork, with `owner:branch` as the `head` of `create_pull`. Before, it could only give a branch of the repository itself. The branch has to be pushed first, which Nightshift's GitHub tool can't do. The tests use a pretend GitHub, and no real pull request has been opened from a fork this way yet. See [Let a routine manage a repository](../README.md#let-a-routine-manage-a-repository), [`src/github-management.ts`](../src/github-management.ts), [the tests](../test/take-in.test.ts) and [the pull request collaboration spec](../openspec/specs/pull-request-collaboration/spec.md).
- If you choose **Contributor** under **Settings**, **Updates**, you now also enter your fork. Nightshift suggests it from the source folder's Git if it can, and only you can save it. It can't belong to the same account as the main repository, and it's kept if you change the choice. If you had chosen **Contributor** before, the page asks you for the fork, and everything works as before until you save it. See [What this Nightshift is for](../README.md#what-this-nightshift-is-for), [`src/role.ts`](../src/role.ts), [`ui/app.js`](../ui/app.js) and [the form's test](../test/role-form.test.ts).
- Once the fork is saved, a contributor's routines can only open pull requests into the main repository from the fork's account. Otherwise nothing is sent, and the error names the right form. Agents that can update Nightshift or manage a repository are told the fork and that form. Other repositories and the other choices don't have this limit.
- If GitHub refuses a new pull request with its error 422, the agent is told what to check: whether the branch was pushed, has commits that the other one doesn't, and has no open pull request already. See [`src/github-management.ts`](../src/github-management.ts).
- The README has a guide for contributors, from the fork to the first pull request, with what their GitHub token can reach and how to get a new version by hand. Nobody has followed it from start to finish on another PC yet. See [Work on Nightshift from a fork](../README.md#work-on-nightshift-from-a-fork).

## 1.18.62

- On the main Nightshift, a routine that manages its repository can take someone else's pull request into the source that new versions are made from, with the new operation `take_in_pull`. It asks you first, and your yes only counts for the commit you were shown. Nothing of the pull request is fetched or run before that. Nightshift then merges it with the source as it is, including work that isn't committed, and tests the result as the next version. Only if the tests pass and no routine is running does it write to the source and install. The tests use temporary repositories and a pretend GitHub, and no real pull request has been taken in yet. See [Take in a pull request](../README.md#take-in-a-pull-request), [`src/take-in.ts`](../src/take-in.ts), [`src/updates.ts`](../src/updates.ts), [the tests](../test/take-in.test.ts) and [the pull request collaboration spec](../openspec/specs/pull-request-collaboration/spec.md).
- The source folder has to be a Git checkout at the newest commit of main, or Nightshift refuses before it asks you. It never changes that folder's Git itself. The README has the steps to bring it level. It also refuses links, submodules, changes to Git's own settings files and files that Git ignores on your PC.
- After a conflict, a failed test, a failed installation or a crash, the source stays or goes back as it was, and no routine is started to fix it. Files that someone else changed meanwhile are left alone and named. If the source changes during the tests, Nightshift merges and tests again, 3 times at most.
- Once the version is installed, the inbox names the pull request and gives the line that credits its author in the commit on main. `list_taken_in` gives routines the same for the last 20. Nightshift doesn't change main or the pull request on GitHub for this.
- Under **Settings**, **Updates**, you choose what this Nightshift is for: **Only use it**, **Contributor** or **Main**. Only the main one takes in pull requests. The other two can't publish releases with Nightshift's GitHub tool, and a contributor's can't merge into the main repository with it. Agents can't change the choice. A new installation starts as **Only use it**. An older one is asked once in the inbox, and can still publish until you choose. See [What this Nightshift is for](../README.md#what-this-nightshift-is-for), [`src/role.ts`](../src/role.ts) and [the form's test](../test/role-form.test.ts).
- `merge_pull` now refuses someone else's pull request, or one with someone else's commits, if it goes to the repository that this Nightshift's versions are made from. The next version would undo such a merge. Before you choose what this Nightshift is for, that's the repository its source folder comes from. Commands such as `git push` or `gh pr merge`, if a routine may run them, still get around these limits. See [`src/github-management.ts`](../src/github-management.ts).
- `list_files` and `search_files` work again for routines that may use the browser. Files that the rules refuse stay hidden. See [`src/search.ts`](../src/search.ts) and [the test](../test/browser-runs.test.ts).

## 1.18.61

It includes the changes listed under 1.18.60, which was never installed.

Known problem: if a routine may use the browser, its tools `list_files` and `search_files` fail with an error. Versions since at least 1.18.59 have this too. 1.18.62 fixes it.

- You can have an idea done straight from the board. **Start** does it now, and **Queue** starts it by itself once its routine is free and your plan has room. The card names the routine that gets it: the one the idea is meant for, or else **Ask Claude**. The run gets the idea as it's written at that moment, its rating, and no more access than the routine has. Only you can start or queue ideas this way, not agents. From 1.18.68, an agent can do that and change the order for you, if you ask for it in a conversation. The tests use pretend models, and no real model has done an idea started this way yet. See [Ideas](../README.md#ideas), [`src/runner.ts`](../src/runner.ts), [the tests](../test/ideas-queue.test.ts) and [the ideas board spec](../openspec/specs/ideas-board/spec.md).
- Queued ideas start one at a time for each routine, from the top of the board down. They wait while everything is paused or an update is being tested or installed, and they survive a restart. **Take out of the queue** undoes it. If the routine is turned off, paused after failures or not approved, the idea stays queued and its card says why. A routine that doesn't see the board can't be started for an idea.
- The card shows an idea's place in the queue, what it waits for, its run, or how that run ended. Pressing twice doesn't start an idea twice. If a run ends without finishing the idea, it isn't started again by itself. If that run had taken the idea, press **Take it back** first.
- What you queued goes before what an agent wants to start the same routine for. A run that was queued before keeps its place. While a run that you started for an idea is active, no other run can take that idea. See [`src/ideas.ts`](../src/ideas.ts).
- Open ideas have an order that only you change, with **↑**, **↓** and **To the top**. Ideas that were there already keep the order they had, and new, approved and reopened ones go to the end. Agents and `ideas` on Discord show the same order. See [`src/store/db.ts`](../src/store/db.ts).
- Stopping a run on Codex or Antigravity now ends its subagents' commands first. If Windows' own tool for ending programs fails, Nightshift ends the program directly, but programs that it started may then go on. See [`src/codex.ts`](../src/codex.ts), [`src/agy.ts`](../src/agy.ts) and [`src/claude.ts`](../src/claude.ts).
- The test that stopped 1.18.60 no longer depends on how fast a subagent's command is stopped, and neither does the same test for Claude. A slow stop on a busy PC is the likely cause of that failure, but it isn't proven. See [that test](../test/codex-agents.test.ts).

## 1.18.60

Source only. This version failed preinstall testing and was not installed. Its changes are part of 1.18.61.

- You can send pictures to an agent through Discord: up to 5 PNG, JPEG or WebP pictures with a message, also without words. This works in the channel for chatting, in its threads and in direct messages, with a question, a reply to a report, an answer, or a note after `run`. The tests use a pretend Discord and pretend models, and nobody has tried it with the real ones yet. See [Discord](../README.md#discord), [`src/discord.ts`](../src/discord.ts), [the tests](../test/discord-pictures.test.ts) and [the pictures spec](../openspec/specs/pictures/spec.md).
- Each picture can have 3.7 MB, because Discord's pictures aren't made smaller first. If one is too big or can't be loaded, your words and the other pictures still go along. The bot says which one is missing and why, and the agent gets a link to it. Other files, and pictures in a message that you reply to, are links too. A direct message with only a file now reaches the agent. Before, the bot ignored it.
- Nightshift loads these pictures only from Discord's own file hosts, without the bot's token, and doesn't follow redirects. If everything is paused, the bot may only tell you things or someone else wrote the message, it loads none. See [`src/discord-files.ts`](../src/discord-files.ts).
- Pictures that an agent attaches come right after its answer or report on Discord, each with its description and without a sound. They also come when you ask for a `report`, and wait with a report that's kept back while you're at the PC. The log in your server and the overview only say how many there are. In a server, the bot needs the permission **Attach Files**. If Discord doesn't take a picture, a line says that it's only in Nightshift. See [`src/board.ts`](../src/board.ts).
- If the connection fails between a report and its pictures, the next try goes on from there. The bot now also tries again after 15 seconds if Discord is busy or has an error of its own, and not only if the network fails. Entries for the log in your server still wait for the next change. From 1.18.71, they retry too. See [`src/discord.ts`](../src/discord.ts).

## 1.18.59

It includes the changes listed under 1.18.58, which was never installed.

- Before a routine merges a pull request from your own account with Nightshift's GitHub tool, Nightshift now also asks you if a commit in it is by another GitHub account, or if it can't read all the commits. The question lists the commits by others. GitHub lists 250 commits at most, so it also asks if there are more. A commit counts as yours if its email address doesn't belong to a GitHub account, and someone who may push to the repository could also enter your address. The tests use a pretend GitHub, and no real pull request with someone else's commit has been tried yet. See [Review pull requests from friends](../README.md#review-pull-requests-from-friends), [`src/github-management.ts`](../src/github-management.ts), [the tests](../test/github-pulls.test.ts) and [the pull request collaboration spec](../openspec/specs/pull-request-collaboration/spec.md).
- If the network fails while the Discord bot sends you something from your inbox, such as a question, it tries again after 15 seconds. Before, it waited until something else happened in Nightshift. If Discord got the message but its answer was lost, the next try doesn't post it a second time. Entries for the log in your server still wait for the next change. From 1.18.71, they retry too. The tests use a pretend Discord. See [`src/discord.ts`](../src/discord.ts) and [the tests](../test/away.test.ts).
- **Send reply again** only takes the pictures that came with the reply itself, and not those from notes or from answers to questions. Before, it was refused if all of them together were more than 5. If a picture can't be copied, no copies are left behind. See [`src/pictures.ts`](../src/pictures.ts) and [the tests](../test/pictures.test.ts).
- When a routine's browser is closed, the run waits about 8 seconds at most for its files to be deleted. If Windows still holds on to them, Nightshift goes on trying in the background for 2 minutes, and again when it starts the next time. Before, the waits added up, which is the likely reason why a test of 1.18.58 took longer than its 15 seconds. That limit is the same. See [`src/browser.ts`](../src/browser.ts) and [the test](../test/browser-ends.test.ts).
- Three browser tests wait up to 10 seconds until Windows no longer lists the closed browser's programs, and still fail if one stays. The test for updates that hang gives its test files 40 seconds and not 8, which was probably too short on a busy PC. See [that test](../test/update-timeout.test.ts).

## 1.18.58

Source only. This version failed preinstall testing and was not installed. Its changes are part of 1.18.59.

- A routine can review a friend's pull request on GitHub, discuss it there with them or their AI, and ask you before it's merged. Pick **Review pull requests** under **Routines**, **New routine**. It has no commands, no websites and no files of yours, and it's told never to run code from a pull request. The tests use a pretend GitHub. Since then, a real model has reviewed a real pull request from a fork and asked for changes there, but none has been merged this way yet. See [Review pull requests from friends](../README.md#review-pull-requests-from-friends), [the template](../templates/review-pull-requests.yaml), [the tests](../test/github-pulls.test.ts) and [the pull request collaboration spec](../openspec/specs/pull-request-collaboration/spec.md).
- A routine that starts on news from GitHub can also start on new commits, comments and reviews on open pull requests. One pull request starts it that way 12 times in 24 hours at most, and later news waits. What was there before you turned this on doesn't count as news. See [`src/github.ts`](../src/github.ts).
- Under **From whom** you can choose **Also people I name** and enter up to 20 GitHub usernames. The choice goes for the pull request's author and for whoever comments or reviews. You can also leave out pull requests from your own account. If an agent adds names to a routine, that counts as more access. See [`ui/app.js`](../ui/app.js), [the form's test](../test/github-form.test.ts) and [`src/widen.ts`](../src/widen.ts).
- Routines that manage a repository can review a pull request: comment or request changes, but never approve. A review names the exact commit and is refused if the pull request has changed since. It can't comment on single lines yet. They can also list the comments that others made in the code. See [`src/github-management.ts`](../src/github-management.ts).
- What a routine writes on a pull request with Nightshift's GitHub tool now starts with a line that says an AI wrote it. Those comments and reviews never start a routine. After 3 in a row on one pull request, the next one needs you to write there or say yes, and there are never more than 10 in 24 hours. Both limits count all routines together and stay after a restart. Comments on issues and the descriptions of pull requests aren't marked. See [`src/github-posts.ts`](../src/github-posts.ts).
- Before a routine merges a pull request with that tool, Nightshift asks you if it comes from a fork or another account, or if that isn't clear. Your yes only counts for the commit you were shown. Before, such a merge didn't ask. Pull requests from your own account and the repository's own branches are still merged without asking, but 1.18.59 adds exceptions. From 1.18.62, someone else's pull request to the repository that Nightshift's own versions are made from isn't merged this way at all. Commands such as `git push` or `gh pr merge`, if a routine may run them, get around this check. See [Let a routine manage a repository](../README.md#let-a-routine-manage-a-repository).

## 1.18.57

- The Discord bot can keep your inbox out of your direct messages while you're at the PC. Under **Settings**, turn on **Only send while I'm away from this PC**. It's off by default. You count as away as soon as the PC is locked, or after 10 minutes without keyboard or mouse. You can set 1 to 240 minutes. At the PC you still get the Windows notification. The tests use a pretend Discord, and nobody has tried it with the real one or a PC that was really locked yet. See [Discord](../README.md#discord), [`src/discord.ts`](../src/discord.ts), [`src/pc.ts`](../src/pc.ts), [the tests](../test/away.test.ts) and [the Discord presence spec](../openspec/specs/discord-presence/spec.md).
- If you leave before you've read or answered something, the bot sends it then, once, also if Nightshift restarted meanwhile. If more than 8 things waited, you get one message about them, and after it only the ones that need your answer, 8 at most. Turning the setting off sends what still waits.
- What you ask for on Discord is answered there at once, also at the PC. The server log and the overview don't wait either.
- If Nightshift can't tell whether you're there, it sends everything, and **Settings** says so. After a start, messages can wait up to 30 seconds for the first look at the PC.
- If an update's tests take too long and are stopped, the inbox and the run that should fix it now say that it was a timeout and not a failed test. They name the test files that weren't done and how long each had been running, those that hadn't begun, and what had failed before that, up to 10 of each. The time limit is still 20 minutes. The version that's running writes this, so it begins with updates that 1.18.57 or later carries out. See [Updating from inside Nightshift](../README.md#updating-from-inside-nightshift), [`src/updates.ts`](../src/updates.ts), [`src/preinstall-progress.mjs`](../src/preinstall-progress.mjs), [the tests](../test/update-timeout.test.ts) and [the update validation spec](../openspec/specs/update-validation/spec.md).

## 1.18.56

It includes the changes listed under 1.18.55, which was never installed. Only tests have changed since then, not the app.

- The browser test for pictures no longer waits forever if its browser is gone before it answers, and its cleanup has a time limit. That's the likely reason why the tests of 1.18.55 ran until their time limit, but it isn't proven. A new test covers it. See [the page test](../test/pictures-page.test.ts).
- The tests for provider names know the parts of the page that show pictures. Without that, three of them failed on the source of 1.18.55. What they check is the same. See [the tests](../test/provider-labels.test.ts).

## 1.18.55

Source only. This version failed preinstall testing and was not installed. Its changes are part of 1.18.56.

- You can send pictures to an agent: in a chat, a reply to a report, a note for the next run or an answer to a question. Press **Add pictures**, or paste or drop them. Up to 5 PNG, JPEG or WebP pictures go with a message, also without words, and large ones are made smaller first. Pictures through Discord came with 1.18.61. See [Pictures](../README.md#pictures), [`ui/pictures.js`](../ui/pictures.js), [`src/pictures.ts`](../src/pictures.ts), [the page test](../test/pictures-page.test.ts) and [the pictures spec](../openspec/specs/pictures/spec.md).
- Claude, Codex and Gemini get the pictures in the message. Antigravity only takes words there, so its agent opens them with the new tool `view_pictures`. A run can only open pictures from its own conversation. If a model can't see a picture, the agent is told not to guess what's on it, and a line under the picture tells you. The line also says if Antigravity didn't open one. The tests use pretend models, and no real model has been sent a picture this way yet. See [`src/runner.ts`](../src/runner.ts) and [the tests](../test/pictures.test.ts).
- An agent can show you up to 10 picture files in a run with the new tool `attach_picture`. The routine's rules for reading files decide about each one, and a rule that asks also asks here. Screenshots that the run took in its own browser don't need that, and those of other runs are refused. Nightshift copies the file, so the picture stays if the original is deleted. See [`src/policy.ts`](../src/policy.ts).
- Pictures show small in the chat, in the inbox and on the run's page. Select one to see it larger or save it.
- Pictures are kept in the folder `pictures` in Nightshift's data, for as long as the run or note they belong to. Ones you add but don't send are deleted after about a day, and those of a deleted routine after 30 days. If you remove Nightshift and choose to delete your data, they go too. See [`scripts/uninstall.ps1`](../scripts/uninstall.ps1).
- If Nightshift restarts before a GitHub release is due to be tried again, it now looks for it on time. Before, that could be up to 6 hours late. See [`src/updates.ts`](../src/updates.ts) and [the tests](../test/updates.test.ts).
- If you write a note and start the run with it right away, but the run can't start, the note isn't saved for a later run. What you wrote stays in the box. Before, it was saved anyway. See [`src/server.ts`](../src/server.ts).

## 1.18.54

It includes the changes listed under 1.18.53 and 1.18.52, which were never installed.

- If you say yes to a website for the browser, opening another page there in the same run no longer asks again. Before, each `browser_open` did. Other websites still ask, and what your rules refuse stays refused. The tool `WebFetch` still asks separately. See [A browser for a routine](../README.md#a-browser-for-a-routine), [`src/runner.ts`](../src/runner.ts), [`src/browser.ts`](../src/browser.ts) and [the tests](../test/runner-waits.test.ts).
- If a version from a GitHub release couldn't be made ready, for example because npm couldn't be reached, Nightshift tries it again after 30 minutes and then after 3 hours, so 3 times in all. If its tests fail or it doesn't start, it isn't tried again by itself. For both, **Try version X again** is under **Settings**, **Updates**, **From GitHub**. Before, neither was tried again. See [GitHub release updates](../README.md#github-release-updates), [`src/updates.ts`](../src/updates.ts), [the tests](../test/updates.test.ts) and [the release publishing spec](../openspec/specs/release-publishing/spec.md).
- If an update from a GitHub release begins while a run that should fix a failed update still waits to start, that run stays. It only ends once the release is installed, if that's the version it was for or a newer one. See [`src/updates.ts`](../src/updates.ts) and [the update validation spec](../openspec/specs/update-validation/spec.md).
- The pinned overview on Discord shows at most two limits of a plan, and the one that's used most is now always one of them. Before, it could be left out if Antigravity reported more than two. See [`src/board.ts`](../src/board.ts) and [the tests](../test/plans.test.ts).
- If the Claude CLI turns down the start of a subagent by itself, the subagents at work are still counted correctly. Before, the count went down by one, so the run's time could stand still and the notice to wrap up could come late. See [`src/claude.ts`](../src/claude.ts) and [the tests](../test/limits.test.ts).
- A browser test that stopped 1.18.53 because it took too long has a helper that no longer blocks the other tests in its file. That's the likely cause, but it isn't proven. The time limit is the same. See [the test](../test/browser-ends.test.ts).

## 1.18.53

Source only. This version failed preinstall testing and was not installed. Its changes are part of 1.18.54, and it includes those listed under 1.18.52.

- If you remove Nightshift and choose to delete your data too, that now includes what the browser for routines keeps: the folders `browsers` and `screenshots`. In 1.18.52 the uninstaller would have left them behind, and a test stopped that version because of it. If you keep your data, they stay. See [`scripts/uninstall.ps1`](../scripts/uninstall.ps1) and [the update tests](../test/updates.test.ts).

## 1.18.52

Source only. This version failed preinstall testing and was not installed. Its changes are part of 1.18.54.

- A routine's runs can open web pages in a browser, click, type, choose from lists, scroll, read the page's errors and take screenshots, on Claude, Codex, Antigravity and Gemini. Turn on **Let runs open web pages in a browser and use them** in the routine's settings. It's off by default, also for routines you already have. It uses the Chrome or Edge on this PC without showing a window, or the one that the environment variable `NIGHTSHIFT_BROWSER` names. The tests use a real browser, but only pretend models, and no real run has used it yet. See [A browser for a routine](../README.md#a-browser-for-a-routine), [`src/browser.ts`](../src/browser.ts), [the tests](../test/browser.test.ts) and [the browser tools spec](../openspec/specs/browser-tools/spec.md).
- The routine's website rules decide about each page and everything it loads, such as redirects, frames, pop-ups and scripts. If a website needs your approval, your yes counts for it until the run is over. Nightshift doesn't ask about each click, and clicking and typing can change things on a website. What's blocked is listed for the run. Frames from another website are listed too, but a run can't read or click in them. See [`src/policy.ts`](../src/policy.ts) and [the network tests](../test/browser-network.test.ts).
- A page on this PC needs a rule that says exactly `localhost` or `127.0.0.1`. Other private addresses and Nightshift's own ports are always refused. The browser can't open files, download, upload or run an agent's own code on a page.
- Each run has an empty browser of its own, which is closed and deleted when the run ends. What a crash leaves behind is deleted when Nightshift starts again. See [the tests for that](../test/browser-ends.test.ts).
- Each step is logged and counts as a tool call. For typing, the log has how much was typed and not what. Screenshots are kept for 30 days, at most 40 per run. Claude, Codex and Gemini models from version 3 on get the picture. Antigravity and older Gemini models get its path and are told that they can't see it. See [`src/runner.ts`](../src/runner.ts).
- If an agent wants to turn the browser on for a routine, that counts as more access. Subagents and routines that a routine creates don't get it. See [`src/widen.ts`](../src/widen.ts) and [`src/create.ts`](../src/create.ts).
- A dot at the end of a website's name, as in `example.com.`, no longer changes which website rule counts. See [`src/policy.ts`](../src/policy.ts).

## 1.18.51

- **Settings** and **Usage** show Antigravity's limits with a bar for each, like those of Claude and Codex, and when Nightshift last checked them. It's the same reading that **Automatic** goes by, for the model from **Settings**. If a limit or its reset time is missing, or the report can't be read, the page says so. A report that's more than 30 minutes old is shown with its age, but without limits that may have started again since. **What it said** has the report in the CLI's own words. Before, only **Settings** had that text. The tests use made-up reports, and nobody has looked at the new card with a signed-in account yet. See [Antigravity](../README.md#antigravity-on-your-google-plan), [`src/providers.ts`](../src/providers.ts), [`ui/app.js`](../ui/app.js), [the tests](../test/plans.test.ts) and [the Antigravity quota spec](../openspec/specs/antigravity-quota/spec.md).
- On Discord, `limits` and the pinned overview show Antigravity's limits too, and each line names its provider. Neither asks Antigravity for a new report. If the overview gets too long for one message, it shortens names and results and lists fewer runs, but keeps every limit. See [Discord's commands and overview](../README.md#discord) and [`src/board.ts`](../src/board.ts).
- A notice at the top of the app names each plan that's used up, if the default under **Who does the work** or a routine that's on can use it. Before, there was only one for Claude. See [`ui/app.js`](../ui/app.js).
- Windows notifications, and Discord's messages about reports and requests, name the provider that did the run. Discord's `status` and overview do that for running work. If an old run that waits has no provider recorded, the reason doesn't name one. Answers in Discord's chat threads and to `report` don't name the provider yet. See [`src/tray.ts`](../src/tray.ts), [`src/discord.ts`](../src/discord.ts), [`src/runner.ts`](../src/runner.ts) and [the provider display spec](../openspec/specs/provider-display/spec.md).
- General texts on Discord and the instructions for a run that carries on say "the agent" or "the AI service" instead of Claude. See [`src/prompt.ts`](../src/prompt.ts).
- The hints under **Settings** say that a task rated small can go to Antigravity first. The warning about a routine that can read files anywhere names the company that gets what it reads, for each provider. How **Automatic** chooses hasn't changed. See [`ui/app.js`](../ui/app.js).

## 1.18.50

It includes the changes listed under 1.18.49, which was never installed.

- An idea on the board can be rated **small**, **medium** or **large**, by how hard it is for a coding agent, with a reason. You set, change or clear that under **Edit**. Routines with the connection **Ideas board** can rate one with the new tool `rate_idea`, or when they suggest it with `add_idea`. They have to give a reason, and can't change a rating of yours. The board shows the rating and who gave it. See [Ideas](../README.md#ideas), [`src/ideas.ts`](../src/ideas.ts), [`src/difficulty.ts`](../src/difficulty.ts) and [the tests](../test/difficulty.test.ts).
- A routine that starts another one with `start_routine` can name the idea it's about, or rate the work itself. Your rating of the idea counts first, then the agent's, then the one the idea already had. If there's none, Nightshift may guess medium or large from the words, never small. The rating stays with the run while it waits and after a restart. See [`src/runner.ts`](../src/runner.ts).
- **Automatic** goes by that rating. A small task goes to Antigravity first if it's known to have more than 30% left of both its limits, also while Claude has used less than 80%. A large one doesn't go to Antigravity while Claude or Codex can work, also if large is only Nightshift's guess. Medium changes nothing. Routines set to one provider or with their own model, conversations, runs that were cut off halfway, **Plan left over** and the permission for the paid Gemini API keep their rules. The run's log says who rated the task and whether that changed the choice. The tests use pretend providers, and no real small task has gone to Antigravity yet. See [the README](../README.md#codex-next-to-claude), [`src/providers.ts`](../src/providers.ts) and [the automatic routing spec](../openspec/specs/automatic-routing/spec.md).
- If a run with a small task fails or hits one of its own limits after its agent began, the next try counts as medium, also if the rating was yours. It doesn't if the provider was the problem. Your rating stays visible as you wrote it, and you can choose to use it as it is again. With the new tool `raise_difficulty`, an agent can say that its task is harder than it was rated, unless you rated it. The run at hand keeps its provider. See [`src/runner.ts`](../src/runner.ts) and [`src/tools.ts`](../src/tools.ts).
- The tests before an update run on half of the processor's cores, but at least 2 files at once. Before, they used nearly all of them, which may be why tests of 1.18.49 failed. That cause isn't proven. The version that's running starts the tests, so this begins with updates that 1.18.50 or later carries out. See [`src/updates.ts`](../src/updates.ts).
- If a folder that an Antigravity subagent left behind is locked, the routine's next run on Antigravity goes on and leaves it for a later one to remove. Before, that run failed. See [`src/agy.ts`](../src/agy.ts).

## 1.18.49

Source only. This version failed preinstall testing and was not installed. Its changes are part of 1.18.50.

- A run on Antigravity can hand separate pieces of its work to subagents too, with the same rules and limits as on Claude and Codex. Antigravity makes one tool call at a time, so its subagents work one after another. That doesn't save time, but what they read stays out of the run's own conversation. Each one is a separate Antigravity process that Nightshift starts, with a temporary folder of its own. Antigravity's built-in subagents stay off, and runs on the Gemini API still don't have any. No real run on Antigravity has used subagents yet. See [Subagents](../README.md#subagents), [`src/subagents.ts`](../src/subagents.ts), [`src/agy.ts`](../src/agy.ts), [the tests](../test/agy-agents.test.ts) and [the subagents spec](../openspec/specs/subagents/spec.md).
- Runs on Antigravity and their subagents can use Antigravity's own web search. As on Codex, the routine's setting for search tools has to be on, and its rules have to allow every website without exceptions. Otherwise the search stays off and the log says why. Antigravity doesn't ask before it searches, so Nightshift can only log each search and count it as a tool call. The search words go to Google. Antigravity's own tools for files, commands and web pages stay off. No real run has used this yet. See [Permissions](../README.md#permissions), [`src/agy-gate.cjs`](../src/agy-gate.cjs) and [the native CLI tools spec](../openspec/specs/native-cli-tools/spec.md).
- That setting is now called **Let runs use the search tools of Claude, Codex and Antigravity**. If you had turned it on, it now counts for runs on Antigravity too. See [`ui/app.js`](../ui/app.js).
- Subagents and web search on Antigravity each have a check of their own, with a pretend Google. If only one of those fails, runs go on without that part and the log of each one says why. If Antigravity really gets around the rules, that copy isn't used again. See [`src/probe.ts`](../src/probe.ts) and [`src/runner.ts`](../src/runner.ts).
- If Antigravity tries to start one of its built-in subagents and is refused, the run goes on. Before, Nightshift stopped the run and didn't use that copy of Antigravity again, although nothing had got around the rules. That still happens if one really starts. See [`src/agy.ts`](../src/agy.ts) and [the Antigravity tests](../test/agy.test.ts).
- A subagent that's turned away because 3 are already at work no longer counts as one of the 10 that a run can start. See [`src/runner.ts`](../src/runner.ts).

## 1.18.48

It includes the changes listed under 1.18.47 and 1.18.46, which were never installed.

- A run on Codex can hand separate pieces of its work to subagents too, with the same rules and limits as on Claude: up to 3 at once and 10 in a run. Each one is a separate Codex process that Nightshift starts, so it's always known who asks for something. Codex's built-in subagents stay off. Runs on Antigravity and the Gemini API still don't have subagents. The tests use the real Codex CLI with a pretend model, and no real run on Codex has used subagents yet. See [Subagents](../README.md#subagents), [`src/codex.ts`](../src/codex.ts), [the tests](../test/codex-agents.test.ts) and [the subagents spec](../openspec/specs/subagents/spec.md).
- Runs on Codex and their subagents can use Codex's own web search. For that, the routine's setting for search tools has to be on, and its rules have to allow every website without exceptions. Otherwise the search stays off and the log says why. Codex doesn't ask before it searches, so Nightshift can only log each search and count it as a tool call afterwards. The search words go to OpenAI. No real run has used this yet. See [Permissions](../README.md#permissions), [`src/runner.ts`](../src/runner.ts) and [the native CLI tools spec](../openspec/specs/native-cli-tools/spec.md).
- That setting is now called **Let runs use the search tools of Claude and Codex**. Before, it was **Let Claude runs use Grep, Glob and WebSearch** and only counted on Claude. If you had turned it on, it now counts for runs on Codex too. Codex's own shell and file editing stay off. See [`ui/app.js`](../ui/app.js).
- Nightshift checks Codex again when its own code for starting or checking it changes, and not only when Codex is updated. Subagents on Codex have a check of their own. If only that one fails, runs go on without subagents and the log of each one says why. See [`src/probe.ts`](../src/probe.ts).
- Nightshift keeps idle connections to its own address open for a minute longer than it promises. Before, it could close one just as a request arrived, which probably caused some of the "fetch failed" errors in the tests. That cause wasn't reproduced. See [`src/main.ts`](../src/main.ts) and [the tests](../test/reach.test.ts).

## 1.18.47

Source only. This version failed preinstall testing and was not installed. Its changes are part of 1.18.48, and it includes those listed under 1.18.46.

- If a request to Discord can't get a connection, Nightshift tries it twice more within about a second. A request that may have arrived isn't sent again, so nothing is posted twice. If it still fails, the error includes the code behind "fetch failed", if there is one. See [`src/reach.ts`](../src/reach.ts), [`src/discord.ts`](../src/discord.ts) and [the tests](../test/reach.test.ts).
- If an update fails its tests, a failed test's error also includes the code or message of the error behind it. The version that's running writes this, so it starts with updates that 1.18.48 or later carries out. See [the test reporter](../src/preinstall-evidence.mjs).
- A run hears earlier that its tokens are running low while its subagents are at work, but never because of them before half of its tokens are used. Without subagents, nothing changes. See [`src/budget.ts`](../src/budget.ts), [the tests](../test/limits.test.ts) and [the subagents spec](../openspec/specs/subagents/spec.md).
- A run's time goes on as long as one of its subagents works. It stands still while all subagents at work wait for your answer, or the run itself does. See [Subagents](../README.md#subagents) and [`src/budget.ts`](../src/budget.ts).
- If the check of the Claude CLI for subagents fails, the log of every run that goes without them says why, also if the CLI was updated during the check. Before, only the first run's log did. See [`src/runner.ts`](../src/runner.ts).
- A run on **Automatic** no longer waits for a new report from Antigravity if Claude goes first anyway. It still waits if Antigravity has the conversation. See [`src/runner.ts`](../src/runner.ts) and [the automatic routing spec](../openspec/specs/automatic-routing/spec.md).
- The routine's settings and the README now say that `Grep` and `Glob` are refused for large folders, and the refusal itself is clearer. The limits are the same. See [Permissions](../README.md#permissions) and [`src/policy.ts`](../src/policy.ts).

## 1.18.46

Source only. This version failed preinstall testing and was not installed. Its changes are part of 1.18.48.

- **Automatic** chooses Claude while less than 80% of its tightest limit is used, however much Codex and Antigravity have left. From 80%, or if it isn't known how much Claude has left, room and the kind of work decide as before. They also do for a routine with its own model from OpenAI or Google. Before, another provider could go first as soon as it had clearly more room. Routines set to one provider, conversations, runs that were cut off halfway, **Plan left over** and the permission for the paid Gemini API keep their rules. The tests use pretend providers, and the logs of real runs have since shown the new rule at work. See [the README](../README.md#codex-next-to-claude), [`src/providers.ts`](../src/providers.ts), [the routing tests](../test/routing.test.ts) and [the automatic routing spec](../openspec/specs/automatic-routing/spec.md).
- The run's log says when Claude was chosen because it's below 80%, or that room and the kind of work counted because it has used 80% or more.
- If a routine wants to start another one that would run on Antigravity, what Antigravity reports about its limits now counts too. From 80% of the 5-hour limit or 90% of the weekly one, the routine isn't started. It can still ask for a start when the 5-hour limit starts again, if the report says when that is. Limits that aren't known don't stop it. See [Routines that start other routines](../README.md#routines-that-start-other-routines), [`src/start.ts`](../src/start.ts) and [`src/runner.ts`](../src/runner.ts).
- The tool `plan_limits` also shows an agent Antigravity's limits, or why they aren't known. Before, it only covered Claude and Codex.
- If Antigravity's report gives only one of the 5-hour and weekly limits, that one counts. The details of the log line about **Automatic**'s choice name the missing one and show how the report starts. This happened once in a real run, and the cause isn't known. See [`src/providers.ts`](../src/providers.ts).

## 1.18.45

This is the first version whose release file passed its smoke test during the update, and the first one published as a [GitHub release](https://github.com/Elephoont/Nightshift/releases/tag/v1.18.45).

- You can let a routine's runs on Claude use Claude Code's own `Grep`, `Glob` and `WebSearch`, next to Nightshift's file list and search. Turn on **Let Claude runs use Grep, Glob and WebSearch** in the routine's settings. It's off by default, also for routines you already have. Subagents get these tools too. If a run goes to another provider, it works as before and its log says so. The tests use the real Claude CLI with a pretend model, and don't do a real web search. See [Permissions](../README.md#permissions), [`src/claude.ts`](../src/claude.ts), [the tests](../test/claude.test.ts) and [the native CLI tools spec](../openspec/specs/native-cli-tools/spec.md).
- Each of these calls is decided by the routine's rules and logged. `Grep` and `Glob` can't leave out single files, so a search is refused if the folder contains Nightshift's data, a saved sign-in, anything the routine may not read, or a link to one. It's also refused if the folder can't be checked completely, for example because it has more than 25,000 files and folders or the check takes longer than half a second. The agent is then pointed to Nightshift's own search, which leaves such files out. See [`src/policy.ts`](../src/policy.ts) and [the permission tests](../test/policy.test.ts).
- `WebSearch` sends the search words to Anthropic. A search that's limited to certain sites follows your rules for those sites, and any other search follows **Any other website**. If your rules refuse every site, runs don't get this tool.
- **Always allow** isn't offered for these three tools. If an agent wants to turn them on for a routine, Nightshift asks you first. A routine that another routine creates with `create_routine` starts without them. See [`src/widen.ts`](../src/widen.ts) and [`src/create.ts`](../src/create.ts).
- The folder `.gemini` in your user folder is now off limits for every routine, like the sign-ins of Claude and Codex. See [`src/runner.ts`](../src/runner.ts).

## 1.18.44

The tests use a pretend GitHub. 1.18.45 has since been published as the first real release, but updating another PC from a release hasn't been tried yet. The release file built during this update failed its smoke test, because 1.18.43 built it and left out `src/github-management.ts`. That doesn't affect the installed version.

- A routine that may manage a GitHub repository can publish a version of Nightshift that was tested and installed on this PC. It names the version, the full commit SHA and the notes, and Nightshift uploads the file that it tested. Nothing is published if the file's smoke test didn't pass, the commit isn't on the default branch or the commit's release files differ from the tested ones. The answer then says why, and names up to 20 files that differ. See [Publish a version of Nightshift](../README.md#publish-a-version-of-nightshift), [`src/release-publish.ts`](../src/release-publish.ts), [the tests](../test/release-publish.test.ts) and [the release publishing spec](../openspec/specs/release-publishing/spec.md).
- If publishing stops halfway, the same call goes on with the draft or finds the finished release. It doesn't make a second release or replace a published file. A version that's published after a newer one doesn't become the latest release.
- You can turn on updates from a repository's releases under **Settings**, **Updates**, **From GitHub**, and see there how the last check went. It's off by default. Before, only the environment variable `NIGHTSHIFT_RELEASE_REPO` could turn it on, and that still works until you choose something in Settings. Versions before 1.18.44 can't install these releases, so they need one update by hand first. See [GitHub release updates](../README.md#github-release-updates) and [`src/updates.ts`](../src/updates.ts).
- Such a routine can also list and read releases, list and create labels, and set the labels of an issue or pull request. See [Let a routine manage a repository](../README.md#let-a-routine-manage-a-repository) and [`src/github-management.ts`](../src/github-management.ts).
- A release file now includes new source files that Git doesn't track yet, unless Git ignores them. Before, they were left out, which made the smoke test of 1.18.43 fail. The version that's running builds the file, so this starts with updates that 1.18.44 or later carries out. See [`src/release-update.ts`](../src/release-update.ts).
- Nightshift keeps the release files of the last five versions that can be published, and that of the latest install whatever came of its smoke test. Before, it kept only the latest. See [`src/updates.ts`](../src/updates.ts).
- The [GPL 3.0 license](../LICENSE) is part of the source, the installed program and the release file.

## 1.18.43

The release file built during this update failed its smoke test, because `src/github-management.ts` was missing from it. That doesn't affect the installed version.

- A run on Claude can hand separate pieces of its work to subagents and gets their results back in the same run. Up to 3 work at once, and a run can start 10. Runs on Codex, Antigravity and the Gemini API don't have this. The tests use the real Claude CLI with a pretend model, and no real run has used subagents yet. See [Subagents](../README.md#subagents), [`src/claude.ts`](../src/claude.ts), [the tests](../test/subagents.test.ts) and [the subagents spec](../openspec/specs/subagents/spec.md).
- Each tool call of a subagent is decided by the routine's rules, and a request for approval names the subagent. Subagents can't report, save to memory, ask or message you, use connections, or start routines or other subagents. See [`src/policy.ts`](../src/policy.ts).
- Tool calls and tokens of subagents count towards the run's limits and the daily limit, also in a conversation that's carried on. A limit or **Stop** ends them too. Near a limit, the run and each busy subagent are told once to finish. See [`src/runner.ts`](../src/runner.ts) and [`src/budget.ts`](../src/budget.ts).
- A run's page shows each step of a subagent under its name, and how many were started. The complete logs that a routine can read have the names too. The shorter run history for routines only says that a subagent did it, without the name. See [`ui/app.js`](../ui/app.js) and [`src/history.ts`](../src/history.ts).
- Before runs get subagents, Nightshift checks the version of the Claude CLI against a pretend Claude. It checks again when the CLI or Nightshift's code for starting or checking it changes. If the check fails, runs go on without subagents and the log of the first one says why. See [`src/probe.ts`](../src/probe.ts).

## 1.18.42

The release file built during this update failed its smoke test. That doesn't affect the installed version.

- A rule that asks or refuses and has git options of its own no longer misses the same command written another way. Before, if you allowed `git *` and refused `git -C "C:\repo" push *`, then `git --no-pager -C "C:\repo" push`, `git -C C:/repo push` and a plain `git push` were allowed. Nightshift now asks for those, because they could be about that folder. The command as the rule has it is still refused, and rules that allow don't match anything more. If you ask or refuse everything in one folder, such as `git -C C:\repo *`, every git command now asks. See [Permissions](../README.md#permissions), [`src/policy.ts`](../src/policy.ts), [the permission tests](../test/policy.test.ts) and [the command rules spec](../openspec/specs/command-rules/spec.md).
- **Automatic** can read the table in which Antigravity's CLI really reports its limits, with reset times. Before, what Antigravity had left counted as unknown. A test uses the text of a real report, and the log of a real run has since shown what Antigravity had left. See [`src/providers.ts`](../src/providers.ts) and [the routing tests](../test/routing.test.ts).
- If a check of Antigravity can't tell whether it's signed in, for example because it took too long, Nightshift asks again after at least 2 minutes, when a run on **Automatic** starts or while one waits for a usage limit. Before, **Automatic** could leave it out until Nightshift restarted. See [Antigravity](../README.md#antigravity-on-your-google-plan), [`src/runner.ts`](../src/runner.ts) and [the automatic routing spec](../openspec/specs/automatic-routing/spec.md).
- A reply on **Automatic** no longer waits for a check of Antigravity if Claude or Codex has the conversation and can go on with it. See [`src/runner.ts`](../src/runner.ts).
- If another update begins while a run that should fix a failed one still waits to start, that run ends and says why. If the new update fails, it gets its own. A run that's at work or was cut off halfway stays. See [Updating from inside Nightshift](../README.md#updating-from-inside-nightshift), [`src/updates.ts`](../src/updates.ts) and [the tests](../test/runner-waits.test.ts).
- If the smoke test of a release file doesn't pass, the update notice says why, in 500 characters at most and without keys or temporary paths. The reason isn't in the release file or its saved evidence. The version that's running does this test, so the first reason can come with an update that 1.18.42 or later carries out. See [`src/updates.ts`](../src/updates.ts) and [the update validation spec](../openspec/specs/update-validation/spec.md).

## 1.18.41

The release file built during this update failed its smoke test. That doesn't affect the installed version.

- **Waiting** at the top of the **Runs** page lists each run that can't start yet or needs your answer, with the reason, the time it can start if that's known, and **Try now** or **Answer** where that helps. A run's own page, Discord's `status`, the pinned overview and the tool `past_runs` give the same reason. `past_runs` now starts with what's running or waiting, without notes or prompts. See [Runs that wait](../README.md#runs-that-wait), [`src/runner.ts`](../src/runner.ts), [`ui/app.js`](../ui/app.js) and [the run waits spec](../openspec/specs/run-waits/spec.md).
- Discord's `run` can start a waiting run early. So can an agent in a run that you started or are talking to, with `run_routine`. It stays the same run and keeps its original note. A note from an agent is added under that agent's name, 10 at most. If something is still in the way, the answer says what. Before, both were refused while a run waited. Routines that started by themselves still can't do this. See [`src/control.ts`](../src/control.ts), [`src/discord.ts`](../src/discord.ts) and [the tests](../test/runner-waits.test.ts).
- Git's own options no longer get a command past a rule that asks or refuses. Before, if you allowed `git *` and refused `git push *`, `git -C "C:\repo" push` was allowed. Those rules now also cover options before the git command, `git.exe` and a full path to git. If you've restricted a git command and it isn't certain which one runs, Nightshift asks. Rules that allow don't match anything more than before. See [Permissions](../README.md#permissions), [`src/policy.ts`](../src/policy.ts), [the permission tests](../test/policy.test.ts) and [the command rules spec](../openspec/specs/command-rules/spec.md).
- If **Automatic** can't read Antigravity's quota report, the details of its log line show the first 500 characters, after removing text that looks like keys, sign-in details or email addresses. What Antigravity has left still counts as unknown then. See [`src/providers.ts`](../src/providers.ts).

## 1.18.40

The release file built during this update failed its smoke test. That doesn't affect the installed version.

- Quotes no longer get a command past a rule that asks or refuses. Before, if you allowed `git *` and refused `git push *`, `git "push" origin` was allowed, although it runs `git push`. Rules that ask or refuse are now also compared with the command as PowerShell passes it on, and the strictest answer wins. If you have such a rule and Nightshift can't be sure what a command runs, it asks. See [Permissions](../README.md#permissions), [`src/policy.ts`](../src/policy.ts), [the permission tests](../test/policy.test.ts) and [the command rules spec](../openspec/specs/command-rules/spec.md).
- An allowed git command no longer asks because of characters that are plain text inside quotes, such as `git log --format="%an <%ae> | %s"`. This goes for 17 everyday git commands, which the README lists. Other git commands and other programs with such characters still don't match an **allow** rule, and neither do pipes, chains, redirects and variables. **Always allow** is offered for such a git command if the new rule would really allow it. The text next to the command rules and the instructions that a run gets explain this. See [`src/policy.ts`](../src/policy.ts) and [`ui/app.js`](../ui/app.js).

## 1.18.39

The release file built during this update failed its smoke test. That doesn't affect the installed version.

- **Automatic** chooses between Claude, Codex and signed-in Antigravity at each start, by the kind of work and how much is left of each one's tightest limit. Claude goes first if there's little between them, and a plan that's nearly used up is spared while another can do the work. Before, Antigravity was only used when neither Claude nor Codex could work. The paid Gemini API still needs your permission and comes last. Pinned providers, conversations, runs that were cut off halfway and **Plan left over** keep their rules. See [the README](../README.md#codex-next-to-claude), [`src/providers.ts`](../src/providers.ts), [the routing tests](../test/routing.test.ts) and [the automatic routing spec](../openspec/specs/automatic-routing/spec.md).
- If it isn't known how much a provider has left, **Automatic** treats that as unknown and prefers one that's known to have room. For Antigravity it reads the CLI's quota report, counts only the limits of the model that would run, and asks for a new report when the last one is more than 10 minutes old. The automated tests only use made-up reports. In a first real run the report couldn't be read, so what Antigravity had left counted as unknown. See [`src/providers.ts`](../src/providers.ts) and [`src/runner.ts`](../src/runner.ts).
- The log of a run on **Automatic** says in one line who was chosen and why, also if that's Claude. The details show how much each one had left and how well it suits the work.
- If Codex reports a known connection problem before it began its turn, such as "workspace routing discovery timed out", a run that started by itself tries again after 2, 5, 15 and 30 minutes. Before, it failed at once. Problems with the sign-in, limits or settings, unknown errors, and anything after the turn began are handled as before. See [`src/codex.ts`](../src/codex.ts).
- A run that should fix a failed update is only started again by the updater if it fails before its agent did anything, so it gets 3 tries in all. Before, the retries for an unreachable provider came on top of that. See [`src/runner.ts`](../src/runner.ts) and [`src/updates.ts`](../src/updates.ts).

## 1.18.38

It includes the changes listed under 1.18.37, which was never installed. The release file built during this update failed its smoke test. That doesn't affect the installed version.

- If an update fails its tests, the inbox notice and the instructions for the run that fixes it start with the failed tests: name, file, error and, if it's known, the line. They show 5 at most and count the rest. The end of the test log is only added if no failed test could be named. Before, that log was mostly tests that had passed, and the name could be cut off. The version that's running writes the notice, so this starts with updates that 1.18.38 or later carries out. See [Updating from inside Nightshift](../README.md#updating-from-inside-nightshift), [the test reporter](../src/preinstall-evidence.mjs), [the updater](../src/updates.ts) and [the update validation spec](../openspec/specs/update-validation/spec.md).
- If a run that should fix an update fails before its agent did anything, for example because its provider timed out, it starts again after 2 minutes, and after 5 if that happens once more. Each start counts towards the limit of 3 tries, and such a failure doesn't count towards pausing the routine. If the third try ends that way too, the inbox says so once. Before, nothing followed up on it. See [`src/updates.ts`](../src/updates.ts), [`src/runner.ts`](../src/runner.ts) and [the tests](../test/runner-waits.test.ts).
- **Run now** starts a waiting run on **Automatic** right away, also within the 5 seconds after an Antigravity check that couldn't finish. In 1.18.37 the run could stay queued until another run started or ended. See [`src/runner.ts`](../src/runner.ts) and [the Antigravity tests](../test/agy.test.ts).

## 1.18.37

Source only. This version failed preinstall testing and was not installed.

- If a run on **Automatic** is waiting for a usage limit and Nightshift can't finish checking Antigravity, for example because its file is locked or being updated, the run goes back to waiting and leaves at least 5 seconds before the next check. Before, it could repeat the check and its log note right away. Antigravity is still checked before anything is started with it. See [`src/runner.ts`](../src/runner.ts) and [the automatic routing spec](../openspec/specs/automatic-routing/spec.md).
- If Claude, Codex and Antigravity can't be used at all and you've allowed the Gemini API for **Automatic**, a run waits for the API's quota to reset when that's used up. Before, it could fail because Claude was missing. Without that permission, **Automatic** still neither uses the API nor waits for it. See [`src/providers.ts`](../src/providers.ts) and [the Antigravity tests](../test/agy.test.ts).

## 1.18.36

- When the updater builds a release asset, it now checks the saved file against its SHA-256, unpacks it into a new folder and runs the release smoke test there, for 15 seconds at most. The installation notice says whether that smoke test passed, failed or timed out. Before, it always said pending. A failed or timed-out smoke test doesn't stop the local install. If the saved file changes afterwards or the new version doesn't start, the notice gives no asset digest or smoke result. The first live result comes with a later update that 1.18.36 carries out. See [Updating from inside Nightshift](../README.md#updating-from-inside-nightshift), [the updater](../src/updates.ts), [the smoke test](../test/release-smoke.test.ts) and [the draft update-validation spec](../openspec/changes/record-release-provenance/specs/update-validation/spec.md).
- If Nightshift stops while it's saving the release asset after an update, the next start picks up from there and gives the notice once. Before, the asset could be lost. See [the installer tests](../test/install.test.ts).

## 1.18.35

- **Automatic** passes over Antigravity if its CLI isn't on the PC, if that copy got around the rules in an earlier run, or if it failed Nightshift's safety check since Nightshift last started. The run then uses the Gemini API if you've allowed that, or keeps waiting for a usage limit to reset. An updated copy gets its own check. Routines set to **Antigravity** still fail with the reason, and the safety check itself is unchanged. See [the README](../README.md#antigravity-on-your-google-plan) and [`src/runner.ts`](../src/runner.ts).
- If Claude and Codex can't be used at all, the Gemini API isn't available to **Automatic** and Antigravity's quota is used up, a run on **Automatic** waits for that quota to reset. Before, it could fail because Claude was missing. See [`src/providers.ts`](../src/providers.ts), [the Antigravity tests](../test/agy.test.ts) and [the automatic routing spec](../openspec/specs/automatic-routing/spec.md).

## 1.18.34

Known problem: **Automatic** can pick a copy of Antigravity that Nightshift then refuses to start, which makes the run fail. 1.18.35 fixes it.

- **Automatic** can use Antigravity. When Claude and Codex are both unavailable or at their limits, it takes Antigravity if you're signed in there and its quota isn't known to be used up. The paid Gemini API comes after that, and still only if you've allowed it under **Settings**, **Gemini**. Before, **Automatic** skipped Antigravity. See [the README](../README.md#codex-next-to-claude) and [`src/providers.ts`](../src/providers.ts).
- The same order applies when a provider turns a run away for a limit or sign-in before the run has done anything. Routines set to one provider stay with it, and **Plan left over** on **Automatic** still only uses Claude or Codex. See [`src/runner.ts`](../src/runner.ts), [the Antigravity tests](../test/agy.test.ts) and [the automatic routing spec](../openspec/specs/automatic-routing/spec.md).

## 1.18.33

- For a local update with a recorded Git path list and a matching tested source manifest, the updater can build a reproducible release asset from the tested snapshot. After the candidate restarts successfully, the updater retains the asset with its SHA-256, the attempted version, the attempt ID and the tested source manifest digest. The installation notice includes the asset digest and marks staged smoke testing as pending. The first live asset record requires a subsequent update run by this updater. See [the updater](../src/updates.ts), [the release packager](../src/release-update.ts), [the installer tests](../test/install.test.ts) and [the draft update-validation spec](../openspec/changes/record-release-provenance/specs/update-validation/spec.md).

## 1.18.32

- After a successful update, the updater can include the attempt ID, version, passing preinstall outcome and SHA-256 of the tested source manifest in the installation notice. The record requires passing test evidence and matching source snapshots before setup, before tests and just before installation. The first live record requires a subsequent update run by the new updater. See [`src/updates.ts`](../src/updates.ts), [the installer tests](../test/install.test.ts) and [the draft update-validation spec](../openspec/changes/record-release-provenance/specs/update-validation/spec.md).

## 1.18.31

- Queued turns on **Chat** follow the same provider rules as **Runs**. They show the current provider choice, including **Automatic**, and fall back to the recorded provider if the current choice is unavailable. Turns continuing with a bound provider, running and finished turns, and inbox items attached to a run still show the recorded provider. See [`ui/providers.js`](../ui/providers.js), [the Chat label tests](../test/provider-labels.test.ts), and [the draft spec](../openspec/changes/web-provider-labels/specs/provider-display/spec.md).

## 1.18.30

- Updated [the Chat regression test](../test/talk.test.ts) to check the provider-neutral error message for answers over 5,000 characters. The limit is unchanged. This version carries forward the provider-label changes below.

## 1.18.29

Source only. This version failed preinstall testing and was not installed.

- Each answer on the **Chat** page shows the provider that was recorded for it. So do inbox items that belong to a run, including requests for permission. Without a recorded provider they show **Provider unknown**, which also goes for a chat message that hasn't started yet. See [the draft spec](../openspec/changes/web-provider-labels/specs/provider-display/spec.md), [`src/talk.ts`](../src/talk.ts) and [`src/server.ts`](../src/server.ts).
- A queued run shows the provider that's chosen now, also if you changed it after another one was tried. A run that was cut off halfway and carries on still shows its recorded provider. See [`ui/providers.js`](../ui/providers.js).
- A run's own page shows a model only next to the provider it was recorded with. Before, a queued run on **Automatic** could show the model of a provider that was tried earlier. See [`ui/app.js`](../ui/app.js).
- The **Chat** page speaks of the agent instead of Claude. If Claude isn't signed in or isn't on the PC, the notice says that routines that need Claude can't use it. Before, it said that routines can't run.

## 1.18.28

- The form for creating, editing or copying a routine works again. In 1.18.27 it failed with an error, because it still used a list of provider names that had moved to another file. See [`ui/app.js`](../ui/app.js) and [the new test](../test/provider-labels.test.ts).
- A queued run on **Automatic** shows **Automatic**, also if a provider was already tried. Before, it could keep showing that provider while another one might do the work. A run that was cut off halfway and carries on still shows its recorded provider.
- A running run without a recorded provider shows **Provider unknown**, like an ended one. Before, it showed the routine's current choice. See [the draft spec](../openspec/changes/web-provider-labels/specs/provider-display/spec.md) and [`ui/providers.js`](../ui/providers.js).

## 1.18.27

Known problem: the form for creating, editing or copying a routine doesn't work in this version. 1.18.28 fixes it.

- Lists of runs, a run's own page, the list of routines and a routine's page show the provider by name with a small icon. So do the Claude and Codex plan cards under **Settings** and **Usage**. The icons come with Nightshift.
- A run shows the provider that was recorded for it. One that's queued or starting and has none yet shows the routine's current choice, such as **Automatic**. An ended run without a recorded provider shows **Provider unknown**. See [the draft spec](../openspec/changes/web-provider-labels/specs/provider-display/spec.md), [`ui/providers.js`](../ui/providers.js) and [`ui/app.js`](../ui/app.js).
- The explanation under **Usage** says that the totals cover routine runs from all providers, and that providers count cached tokens differently. Before, it only described Claude.

## 1.18.26

- If Nightshift couldn't find out whether Codex is signed in, for example while the PC was starting up, it now asks again while a run on **Automatic** waits for a usage limit. It leaves at least 2 minutes between tries. Once Codex turns out to be ready and has room, the run can start there. Before, it could wait for Claude's limit to reset. This applies to the same runs as the change in 1.18.25, and only if Codex has been used in Nightshift before. See [the run waits spec](../openspec/specs/run-waits/spec.md), [`src/runner.ts`](../src/runner.ts) and [`src/codex.ts`](../src/codex.ts).
- When a routine checks your limits before it starts another one, the part about Codex now says Codex. Before, it described that use as Claude's. See [`src/start.ts`](../src/start.ts).

## 1.18.25

- A run on **Automatic** that Nightshift started by itself and that waits for a usage limit now starts as soon as another provider it may use is ready and has room. Before, it could wait for Claude's limit to reset while Codex was free, for example after a restart. Runs that wait for a time a routine chose, belong to one provider or were cut off halfway still wait as before. See [the run waits spec](../openspec/specs/run-waits/spec.md) and [`src/runner.ts`](../src/runner.ts).
- A run that waits in the queue because a limit is used up says whose limit it is, such as "Claude's usage limit is used up."

## 1.18.24

- A run that was cut off by a usage limit or an outage now gets your unused answers and notes when it carries on, including those you left while it waited. Before, they could be marked as used without the run ever seeing them, so later runs didn't get them either.
- Answers and notes count as used only once the run succeeds. If it fails, or you write something after it has carried on, they're kept for a later run. A run can see the same note twice, so it's told to check what it has already acted on. See [the run waits spec](../openspec/specs/run-waits/spec.md), [`src/runner.ts`](../src/runner.ts) and [`src/prompt.ts`](../src/prompt.ts).

## 1.18.23

- A request for approval that's still open when a run's agent ends now expires, and a late yes does nothing. Before, answering it or letting it time out could show a finished run as running again. That kept the routine from starting, and the next restart marked the run as interrupted. A run that's waiting to try again stays queued.
- A question that's still open when a run ends can be answered afterwards, unless you stopped the run. The answer carries the run on or goes to the routine's next run. See [Questions](../README.md#questions), [the run waits spec](../openspec/specs/run-waits/spec.md) and [`src/runner.ts`](../src/runner.ts).

## 1.18.22

- When Nightshift 1.18.22 checks a later update and the test summary is available, the inbox notice shows the candidate version, the update attempt ID, and counts of passed, failed, skipped and todo tests. The summary names the installer and long-filename verification cases when reported, uses short IDs for other cases, and counts any omitted rows. The summary leaves out raw test output and skip reasons. See [the update validation spec](../openspec/specs/update-validation/spec.md) and [the updater](../src/updates.ts).

## 1.18.21

The first preinstall check failed. After a fix to the installer test fixture, the retry passed preinstall and installed successfully.

- The GitHub tool explains how to recover an exact filename omitted from a shortened pull request file list and use it to read the patch. See [the pagination example](../README.md#let-a-routine-manage-a-repository) and [the GitHub tool definition](../src/connections.ts).

## 1.18.20

- Shortened GitHub comment and pull request file pages prioritize body and patch excerpts over incidental metadata. File lists flag patches GitHub omitted.
- Routines can read comment bodies and pull request file patches in chunks and restart from the beginning if the text changes. See [Let a routine manage a repository](../README.md#let-a-routine-manage-a-repository), [the draft spec](../openspec/changes/github-repo-connection/specs/github-repo-connection/spec.md) and [the GitHub request implementation](../src/github-management.ts).

## 1.18.19

- A shortened answer from GitHub keeps what a routine needs to decide: whether an issue is really a pull request, whether a pull request is a draft or can be merged, and the full commit SHA, also with a long branch name. Before, long texts and user details could push these out. See [`src/github-management.ts`](../src/github-management.ts).
- A shortened answer warns the routine not to rewrite a description or comment from it, because part of the text may be missing. See [Let a routine manage a repository](../README.md#let-a-routine-manage-a-repository).

## 1.18.18

- What a routine gets back from GitHub is cut to 12,000 characters at most and marked as shortened. Numbers, names and full commit SHAs come first. Before, a long list could fill up a routine's context. See [`src/github-management.ts`](../src/github-management.ts).
- Lists from GitHub say which page comes next. A routine can choose how many results it gets, up to 20, and list only open or closed issues and pull requests.
- **What it may do** on a routine's page shows which GitHub repository it can manage. See [`ui/app.js`](../ui/app.js).

## 1.18.17

- A routine can manage the issues, comments and pull requests of one GitHub repository with the token from **Settings**. It's off until you turn it on under **Settings** and for the routine. See [Let a routine manage a repository](../README.md#let-a-routine-manage-a-repository), the [draft spec](../openspec/changes/github-repo-connection/specs/github-repo-connection/spec.md) and [`src/github-management.ts`](../src/github-management.ts).
- The first try to install this version failed on two tests that didn't expect the new connection yet. The tests were corrected, and the second try passed.

## 1.18.16

- An **Automatic** run that's stopped while Nightshift is still checking what's left of the plans keeps the real reason it stopped. If it was a **Plan left over** run, it doesn't use up its **At most once every** interval either. The same goes for Nightshift closing at that moment. See [`src/runner.ts`](../src/runner.ts).
- The first try to install this version stalled in a Discord file approval test. The test was changed, and the second try passed.

## 1.18.15

- A run that Nightshift starts to fix a failed update always gets the details of the failure. Before, another run of the same routine that was already waiting could use them up first. See [`src/updates.ts`](../src/updates.ts) and [`src/prompt.ts`](../src/prompt.ts).

## 1.18.14

- A **Plan left over** run on **Automatic** that stops because nothing is left over after all no longer uses up its **At most once every** interval. See [`src/runner.ts`](../src/runner.ts) and [`src/scheduler.ts`](../src/scheduler.ts).
- The first try to install this version failed on the test for this change. The test's setup was at fault, and the second try passed.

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
