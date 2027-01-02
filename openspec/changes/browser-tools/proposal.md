# A browser for runs, on every provider

## Why

A run can change a website's code or fetch a page's text, but it can't see whether the page works. The browser tools that come with some providers don't ask Nightshift first, so they stay off.

## What changes

- A routine has a setting for a browser, which is off by default. With it, a run can open a page, read it, click, type, pick, scroll, wait, read its errors and take screenshots.
- It is the Chrome or Edge on the PC, without a window, with an empty profile for each run.
- Opening a page follows the website rules, including asking. So does everything the page loads, through a proxy that belongs to the run.
- Pages on this PC need a rule that names it. Private addresses and Nightshift's own ports are refused.
- Providers that take pictures from tools get screenshots as pictures. On others the run gets the path and is told that it can't see it.
- Turning it on for a routine counts as more access. Subagents and created routines don't get it.

## Not included

A visible browser, signing in with the user's accounts, downloads, uploads, free JavaScript, pictures in chats, and making pictures.
