import { html, render, useEffect, useRef, useState } from "/preact.js";
import { Markdown } from "/markdown.js";
import { DaysChart } from "/chart.js";
import { dayName, Folded, grouped, hasUnsaved, Head, Hint, Icon, matches, Modal, Pager, SaveBar, Tabs, useKept, usePages, useUnsaved } from "/kit.js";
import { AddPictures, isOnlyPictures, Pictures, Previews, usePictures } from "/pictures.js";
import { providerChoiceLabel, providerChoices, providerInfo, runProvider } from "/providers.js";
import { DAYS, describeStart, parseSchedule, toCron } from "/schedule.js";

// Talking to the app

async function api(method, path, body) {
  let response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw { problems: ["Nightshift isn't running. Start it from the Start menu or with nightshift.cmd, then try again."] };
  }
  const json = await response.json().catch(() => ({ problems: ["This page is signed out. Open Nightshift from its icon next to the clock."] }));
  if (!response.ok) throw json;
  return json;
}

let toast = () => {};
const failed = (e) => toast((e.problems ?? [e.message ?? String(e)]).join(" "));
const act = (method, path, body) => api(method, path, body).then((r) => r, (e) => (failed(e), null));
const go = (path) => (location.hash = path);

window.addEventListener("nightshift-open", async ({ detail: path }) => {
  const done = await act("POST", "/open", { path });
  if (done) toast(done.opened ? "Opened. It may be behind this window." : "Shown in its folder. The folder may be behind this window.");
});

/** Loads data, and reloads it whenever the app says something changed. */
function useData(path) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    const load = () => api("GET", path).then((d) => live && (setData(d), setError(null)), (e) => live && setError(e));
    setData(null);
    load();
    window.addEventListener("nightshift-change", load);
    return () => ((live = false), window.removeEventListener("nightshift-change", load));
  }, [path]);
  return [data, error];
}

// Words

const STATUS = {
  queued: "Waiting to start", running: "Running", waiting: "Needs your answer", succeeded: "Finished",
  failed: "Failed", stopped: "Stopped", limit: "Hit a limit", interrupted: "Cut off",
};
const TRIGGER = { schedule: "On schedule", missed: "Late, the PC was off", manual: "Started by you", reply: "Your reply", after: "After another routine", files: "Files changed", spare: "Plan left over", pc: "Something on this PC", github: "News on GitHub", web: "Another program", discord: "You, from Discord", chat: "You, in a chat", update: "To fix an update", agent: "Started by another routine", idea: "From your queue of ideas" };
const active = (run) => ["queued", "running", "waiting"].includes(run.status);

function when(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return `Today ${time}`;
  if (days === -1) return `Yesterday ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  return `${d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short", ...(Math.abs(days) > 300 ? { year: "numeric" } : {}) })} ${time}`;
}
function took(run) {
  if (!run.startedAt) return "";
  const s = Math.round(((run.endedAt ?? Date.now()) - run.startedAt) / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}
const count = (n) => (n >= 999_500 ? `${Number((n / 1_000_000).toFixed(n < 99_950_000 ? 1 : 0)).toLocaleString()}M` : n >= 10_000 ? `${Math.round(n / 1000)}k` : n.toLocaleString());
const spent = (x) => count(x.used ?? x.tokensIn + x.tokensOut);

/** A queued run with a deadline before it can retry. */
const retrying = (run) => run.status === "queued" && !!run.notBefore;
const Status = ({ run }) => html`<span class="status ${retrying(run) ? "waiting" : run.status}">${retrying(run) ? `Goes on ${when(run.notBefore).replace(/^Today /, "at ")}` : STATUS[run.status]}</span>`;
const Problems = ({ list }) => list?.length ? html`<div class="note bad" role="alert">${list.length === 1 ? list[0] : html`<ul>${list.map((p) => html`<li>${p}</li>`)}</ul>`}</div>` : null;
const Missing = ({ error }) => (error ? html`<${Problems} list=${error.problems} />` : html`<p class="soft">Loading...</p>`);

/** Why a run waits and until when, to go after "It". */
const waitWords = ({ reason, until }) => (until ? `${reason}, until ${when(until).replace(/^Today /, "")} at the earliest` : reason);

async function startRun(id) {
  const run = await act("POST", `/routines/${id}/run`);
  if (!run) return;
  if (run.wait) toast(`It hasn't started yet. It ${waitWords(run.wait)}.`);
  go(`/runs/${run.id}`);
}

/** With a runId, replying carries on that run. Without one, it's a note for a fresh run. */
function ReplyBox({ routineId, about, runId }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const pictures = usePictures((words) => toast(words));
  const empty = busy || pictures.adding || (!text.trim() && !pictures.list.length);
  const send = async (now) => {
    setBusy(true);
    const what = { text, pictures: pictures.ids };
    const sent = now && runId ? await act("POST", `/runs/${runId}/reply`, what) : await act("POST", `/routines/${routineId}/reply`, { ...what, about, run: now });
    setBusy(false);
    if (!sent) return;
    setText("");
    pictures.clear();
    if (now && runId) go(`/runs/${sent.id}`);
    else toast(now ? "Sent. It's running again now." : "Saved. It'll read this at the start of its next run.");
  };
  return html`<div class="reply" ...${pictures.drop}>
    <textarea aria-label="Reply" rows="2" placeholder="Tell it what to do differently, or answer its question" value=${text} onInput=${(e) => setText(e.target.value)} onPaste=${pictures.onPaste}></textarea>
    <${Previews} pictures=${pictures} disabled=${busy} />
    <div class="row">
      <button disabled=${empty} onClick=${() => send(true)}>${runId ? "Reply" : "Send and run now"}</button>
      <button disabled=${empty} onClick=${() => send(false)}>Save for next run</button>
      <${AddPictures} pictures=${pictures} disabled=${busy} />
    </div>
  </div>`;
}

// Inbox

/** What an agent wants to create, in full, because approving it lets it run by itself. */
function Proposal({ item }) {
  const [r] = useData(`/routines/${item.about}`);
  if (!r) return html`<p>${item.body}</p>`;
  return html`<p>${item.body}</p>
    <p class="small">${describeStart(r)}. Works in <code>${r.folderPath}</code>${r.model ? ` with ${r.model}` : ""}.</p>
    <h4>Instructions</h4><pre>${r.instructions}</pre>
    <h4>What it may do</h4><${RulesSummary} r=${r} />`;
}

const MADE = { added: "New", changed: "Changed", deleted: "Deleted" };
const DECIDED = { applied: "You have these changes in your folder.", discarded: "These changes were thrown away.", replaced: "A reply went on with these changes, so they're part of that run now." };

function Diff({ file }) {
  if (file.diff === null) return html`<p class="small soft">It isn't text or it's too long to show.</p>`;
  if (!file.diff) return html`<p class="small soft">${file.kind === "changed" ? "Only the line break at the end is different." : "An empty file."}</p>`;
  return html`<pre class="diff">${file.diff.split("\n").map((l) => html`<span class=${{ "+": "plus", "-": "minus", "@": "soft" }[l[0]] ?? ""}>${l}\n</span>`)}</pre>`;
}

/** What a run changed in its copy, with the buttons to apply or drop it. */
function Changes({ runId, open }) {
  const [c, error] = useData(`/runs/${runId}/changes`);
  const [busy, setBusy] = useState(false);
  if (!c) return html`<${Missing} error=${error} />`;
  if (!c.state) return null;
  const clash = c.files.filter((f) => f.conflict).length;
  const decide = async (apply) => {
    if (!apply && !confirm(`Throw away the changes to ${c.files.length === 1 ? "this file" : `these ${c.files.length} files`}? You can't get them back.`)) return;
    if (apply && clash && !confirm(`Replace ${clash === 1 ? "the file" : `the ${clash} files`} you've changed yourself? Your versions are kept in Nightshift's trash folder.`)) return;
    setBusy(true);
    if (await act("POST", `/runs/${runId}/changes`, { apply, overwrite: clash > 0 })) toast(apply ? "Applied to your folder." : "Thrown away.");
    setBusy(false);
  };
  return html`<p>${c.state === "pending" ? html`Changes to ${c.files.length} file${c.files.length === 1 ? "" : "s"}, not in <code>${c.project}</code> yet.` : DECIDED[c.state]}</p>
    ${clash > 0 && html`<div class="note">You've changed ${clash === 1 ? "one of these files" : `${clash} of these files`} yourself since this run started. Applying would replace your version. To keep both, press Discard, then reply and ask it to make the change again in your current files.</div>`}
    ${c.files.map((f) => html`<details class="file" key=${f.path} open=${open && c.files.length <= 3}><summary><code>${f.path}</code> <span class="small soft">${MADE[f.kind]}</span>${f.conflict && html` <span class="status waiting">Changed by you too</span>`}${f.flag && html` <span class="status failed">Look closely</span>`}</summary>${f.flag && html`<p class="small">${f.flag}</p>`}<${Diff} file=${f} /></details>`)}
    ${c.state === "pending" && html`<div class="row" style=${{ marginTop: "12px" }}><button class="main" disabled=${busy} onClick=${() => decide(true)}>${clash ? "Apply anyway" : "Apply"}</button><button disabled=${busy} onClick=${() => decide(false)}>Discard</button></div>`}`;
}

const EDITED = { changed: ["Changed since", "waiting"], lost: ["Can't be undone", ""], undone: ["Undone", ""] };

/** What a run changed directly in your folders, with buttons to put it back. */
function Edits({ runId }) {
  const [e] = useData(`/runs/${runId}/edits`);
  const [busy, setBusy] = useState(false);
  if (!e?.files.length) return null;
  const left = e.files.filter((f) => f.state === "ready" || f.state === "changed");
  const undo = async (files, file) => {
    const clash = files.filter((f) => f.state === "changed").length;
    if (!confirm(`Put back ${files.length === 1 ? files[0].path : `these ${files.length} files`} as before this run?${clash ? ` ${clash === 1 ? "One file has" : `${clash} files have`} changed since, and those later changes go too.` : ""} The versions this replaces are kept in Nightshift's trash folder.`)) return;
    setBusy(true);
    const done = await act("POST", `/runs/${runId}/undo`, { file, overwrite: clash > 0 });
    if (done) toast(`Undone. Its next run is told about it.`);
    setBusy(false);
  };
  return html`<h2>Files it changed directly</h2>
    <p class="small soft">You can undo these for 30 days. Files that a command changed aren't listed.</p>
    ${e.files.map((f) => html`<details class="file" key=${f.path}><summary><code>${f.path}</code> <span class="small soft">${MADE[f.kind]}</span>${EDITED[f.state] && html` <span class="status ${EDITED[f.state][1]}">${EDITED[f.state][0]}</span>`}</summary><${Diff} file=${f} />${left.includes(f) && left.length > 1 && html`<button disabled=${busy} onClick=${() => undo([f], f.path)}>Undo this file</button>`}</details>`)}
    ${left.length > 0 && html`<div class="row" style=${{ marginTop: "12px" }}><button disabled=${busy} onClick=${() => undo(left, null)}>${left.length === 1 ? "Undo" : `Undo all ${left.length}`}</button></div>`}`;
}

/** An agent's questions, with answers to pick from and room for one of your own. */
function Questions({ item }) {
  const [questions] = useState(() => JSON.parse(item.questions));
  const [answers, setAnswers] = useState(() => questions.map(() => ({ chosen: [], other: "" })));
  const [busy, setBusy] = useState(false);
  const set = (i, change) => setAnswers((all) => all.map((a, n) => (n === i ? { ...a, ...change } : a)));
  const send = async () => {
    setBusy(true);
    const sent = await act("POST", `/inbox/${item.id}/respond`, { answers });
    setBusy(false);
    if (sent) toast({ now: "Sent. It goes on with your answer.", "carried on": "Sent. That run had ended, so it carries on now.", "next run": "Saved. Its next run gets your answer." }[sent.went]);
  };
  const skip = async () => {
    setBusy(true);
    await act("POST", `/inbox/${item.id}/answer`, { allow: false });
    setBusy(false);
  };
  return html`${questions.map((q, i) => html`<fieldset key=${i}><legend>${q.question}</legend>
      ${q.options.map((o) =>
        q.multiple
          ? html`<${Check} checked=${answers[i].chosen.includes(o.label)} set=${(on) => set(i, { chosen: on ? [...answers[i].chosen, o.label] : answers[i].chosen.filter((c) => c !== o.label) })} label=${o.label} hint=${o.description} />`
          : html`<${Choice} name=${`question ${item.id} ${i}`} value=${o.label} now=${answers[i].chosen[0]} set=${(label) => set(i, { chosen: [label], other: "" })} label=${o.label} hint=${o.description} />`,
      )}
      <input aria-label=${`Another answer to: ${q.question}`} placeholder="Or write your own answer" value=${answers[i].other} onInput=${(e) => set(i, { other: e.target.value, ...(q.multiple || !e.target.value.trim() ? {} : { chosen: [] }) })} />
    </fieldset>`)}
    <div class="row"><button class="main" disabled=${busy || answers.some((a) => !a.chosen.length && !a.other.trim())} onClick=${send}>Send</button><button disabled=${busy} onClick=${skip}>Skip, let it decide</button></div>`;
}

/** What an update would change, compared with the version that's running. */
function UpdateFiles({ id }) {
  const [u, error] = useData(`/update/${id}`);
  if (!u) return html`<${Missing} error=${error} />`;
  return u.files.map((f) => html`<details class="file" key=${f.path}><summary><code>${f.path}</code> <span class="small soft">${MADE[f.kind]}</span></summary><${Diff} file=${f} /></details>`);
}

const KINDS = { message: ["Message", ""], question: ["Question", ""], update: ["Update", ""], report: ["Report", ""], brief: ["Brief", ""], problem: ["Problem", "failed"], approval: ["Permission", ""], proposal: ["New routine", ""], changes: ["Changes to review", ""], server: ["Another PC", ""], idea: ["Idea", ""] };

/** With "full" it's open beside the list, and with "picked" you chose it there, so it counts as read. */
function InboxItem({ item, exists, full, picked, provider = item.provider }) {
  const [open, setOpen] = useState(full || item.answer === "pending");
  const [busy, setBusy] = useState(false);
  const pending = item.answer === "pending";
  const toggle = () => {
    setOpen(!open);
    if (!open && !item.readAt && !pending) act("POST", `/inbox/${item.id}/read`);
  };
  useEffect(() => void (picked && !item.readAt && !pending && act("POST", `/inbox/${item.id}/read`)), [pending, picked]);
  const answer = async (allow, always = false) => {
    setBusy(true);
    await act("POST", `/inbox/${item.id}/answer`, { allow, always });
    setBusy(false);
  };
  const [reason, ...detail] = item.body.split("\n\n");
  const proposal = item.kind === "proposal";
  const changes = item.kind === "changes";
  const question = item.kind === "question";
  const update = item.kind === "update";
  const idea = item.kind === "idea";
  const past = question
    ? { allowed: "You answered", denied: "You skipped this", expired: "Not answered" }[item.answer]
    : update
    ? { allowed: "Approved", denied: "You turned this down", expired: "A newer one took its place" }[item.answer]
    : changes
    ? { allowed: "You applied the changes", denied: "You discarded the changes", expired: "Replaced by your reply's run" }[item.answer]
    : proposal
    ? { allowed: "Running", denied: "You turned this down" }[item.answer]
    : idea
    ? { allowed: "You approved this", denied: "You turned this down" }[item.answer]
    : { allowed: "You allowed this", denied: "You refused this", expired: "Not answered in time, so it was refused" }[item.answer];
  const [label, tone] = KINDS[item.kind];
  return html`<article class="card ${pending ? "approval" : ""} ${item.readAt || pending || full ? "" : "unread"}">
    <div class="item">
      <div>
        ${full ? html`<h2 class="title">${item.title}</h2>` : html`<button class="title" aria-expanded=${open} onClick=${toggle}>${item.title}</button>`}
        <div class="small soft">${["report", "message"].includes(item.kind) || changes ? `${item.routineName}, ` : ""}${when(item.at)}${item.runId && html` · <${ProviderLabel} provider=${provider} />`}${past ? `. ${past}.` : ""}</div>
      </div>
      <span class="status ${pending ? "waiting" : tone}">${label}</span>
    </div>
    ${open && html`<div style=${{ marginTop: "12px" }}>
      ${item.kind === "approval" ? html`<div>${reason}</div><pre>${detail.join("\n\n")}</pre>` : proposal ? html`<${Proposal} item=${item} />` : question && pending ? html`<${Questions} item=${item} />` : html`<${Markdown} text=${item.body} />`}
      <${Pictures} list=${item.pictures} label="Pictures from the agent" />
      ${item.response && html`<h4>What you said</h4><div style=${{ whiteSpace: "pre-wrap" }}>${item.response}</div>`}
      ${pending && update && html`<h4>What changes</h4><${UpdateFiles} id=${item.about} />
        <p class="small">It's tested first, and installed when no routine is running. If it doesn't start, this version comes back.</p>
        <div class="row"><button class="main" disabled=${busy} onClick=${() => answer(true)}>Install</button><button disabled=${busy} onClick=${() => answer(false)}>Turn down</button></div>`}
      ${changes && html`<${Changes} runId=${item.runId} open />`}
      ${pending && proposal && html`<div class="row"><button class="main" disabled=${busy} onClick=${() => answer(true)}>Approve</button><a class="button" href="#/routines/${item.about}/edit">Edit first</a><button disabled=${busy} onClick=${() => answer(false)}>Turn down</button></div>`}
      ${pending && idea && html`<p class="small">If you approve it, a routine that sees your <a href="#/ideas">ideas board</a> can take it.</p>
        <div class="row"><button class="main" disabled=${busy} onClick=${() => answer(true)}>Approve</button><button disabled=${busy} onClick=${() => answer(false)}>Turn down</button></div>`}
      ${pending && item.kind === "approval" && html`<div class="row"><button class="main" disabled=${busy} onClick=${() => answer(true)}>Allow once</button>${item.always && html`<button disabled=${busy} onClick=${() => answer(true, true)}>Always allow</button>`}<button disabled=${busy} onClick=${() => answer(false)}>Refuse</button></div>
        ${item.always && html`<small class="hint">Always allow adds a rule to this routine for: <code>${item.always}</code></small>`}`}
      ${item.runId && !full && html`<p class="small"><a href="#/runs/${item.runId}">See the full run</a></p>`}
      ${exists && ["report", "problem", "changes", "message"].includes(item.kind) && html`<${ReplyBox} routineId=${item.routineId} runId=${item.runId} about=${item.title} />`}
    </div>`}
  </article>`;
}

/** Shown until a first run has happened. */
function FirstSteps({ state }) {
  const steps = [
    [state.claude.account.signedIn === true, "Sign in to Claude", "Your routines run on your own Claude plan, through the Claude CLI.", "#/settings/providers"],
    [state.routines.length > 0, "Create a routine", "Start from a ready-made one that only reads, or write your own.", "#/routines/new"],
    [state.runs.length > 0, "Run it once", "Press Run now on its page and watch what it does.", state.routines.length ? `#/routines/${state.routines[0].id}` : "#/routines"],
  ];
  const now = steps.findIndex(([done]) => !done);
  return html`<h2>First steps</h2><ol class="steps">${steps.map(([done, title, about, link], i) => html`<li class="card ${done ? "done" : ""}" key=${title}><div class="item"><div><div class="title">${title}</div><div class="small soft">${about}</div></div>
    ${done ? html`<span class="status succeeded">Done</span>` : i === now && html`<a class="button main" href=${link}>${title}</a>`}</div></li>`)}</ol>
    <p class="small soft">Routines only run while Nightshift does. Under <a href="#/settings">Settings</a> you can have it start when you sign in to Windows.</p>`;
}

const INBOX_TABS = [
  ["all", "All", () => true],
  ["needs", "Needs you", (i) => i.answer === "pending"],
  ["unread", "Unread", (i) => !i.readAt && i.answer !== "pending"],
  ["reports", "Reports", (i) => ["report", "brief", "message"].includes(i.kind)],
  ["problems", "Problems", (i) => i.kind === "problem"],
];

/** The start of a message as plain words, to go under its title in the list. */
const preview = (body) => body.slice(0, 400).replace(/```|[#*`>|]|^\s*[-+] /gm, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim().slice(0, 200);

/** What goes with a message: a reply, the run it came from and its routine. Beside it if there's room, and under it otherwise. */
function InboxSide({ item, state }) {
  const [run] = useData(item.runId ? `/runs/${item.runId}` : "/runs?offset=0");
  const [edits] = useData(item.runId ? `/runs/${item.runId}/edits` : "/runs?offset=0");
  const r = item.runId ? run : null;
  const files = item.runId ? (edits?.files ?? []) : [];
  const routine = state.routines.find((x) => x.id === item.routineId);
  const earlier = state.inbox.filter((i) => i.routineId && i.routineId === item.routineId && i !== item).slice(0, 6);
  return html`<aside class="beside" aria-label="About this message">
    ${routine && ["report", "problem", "changes", "message"].includes(item.kind) && html`<section class="card"><h3>Reply</h3><${ReplyBox} routineId=${item.routineId} runId=${item.runId} about=${item.title} /></section>`}
    ${r && html`<section class="card"><div class="head"><h3>The run</h3><${Status} run=${r} /></div><dl>
      <dt>Why it ran</dt><dd>${TRIGGER[r.trigger]}</dd>
      <dt>Started</dt><dd>${when(r.createdAt)}</dd>
      <dt>Took</dt><dd>${took(r)}</dd>
      <dt>Tokens</dt><dd>${spent(r)}</dd>
      <dt>Tool calls</dt><dd>${r.toolCalls}${r.blocked ? `, ${r.blocked} refused` : ""}</dd></dl>
      ${files.length > 0 && html`<h3>Files it changed</h3>${files.slice(0, 8).map((f) => html`<div class="small" key=${f.path}><code>${f.path}</code> <span class="soft">${MADE[f.kind]}</span></div>`)}${files.length > 8 && html`<p class="small soft">And ${files.length - 8} more.</p>`}`}
      <p class="small"><a href="#/runs/${r.id}">See the full run</a></p></section>`}
    ${routine && html`<section class="card"><div class="head"><h3><a href="#/routines/${routine.id}">${routine.name}</a></h3>${routine.approved && !routine.problems.length && !(routine.lastRun && active(routine.lastRun)) && html`<button onClick=${() => startRun(routine.id)}>Run now</button>`}</div>
      <p class="small soft">${routine.problems.length ? "Its settings need fixing." : html`${describeStart(routine)}${routine.nextRun && !routine.paused ? `. Next: ${when(routine.nextRun)}` : ""}`}</p>
      ${earlier.length > 0 && html`<h3>More from this routine</h3>${earlier.map((i) => html`<a key=${i.id} class="line ${i.readAt || i.answer === "pending" ? "" : "new"}" href="#/inbox/${i.id}"><span class="title">${i.title}</span><span class="small soft">${when(i.at)}</span></a>`)}`}</section>`}
  </aside>`;
}

/** A list, what you picked from it, and what goes with that. On a narrow page it's the list or the rest, by the address. */
function Inbox({ state, id }) {
  const [tab, setTab] = useState("all");
  const [find, setFind] = useState("");
  const [by, setBy] = useKept("inbox by", "date");
  const shown = state.inbox.filter((i) => INBOX_TABS.find(([t]) => t === tab)[2](i) && matches(find, i.title, i.routineName, i.body));
  const [page, pager] = usePages(shown, 25, `${tab} ${find}`);
  const item = id ? state.inbox.find((i) => String(i.id) === id) : shown.find((i) => i.answer === "pending") ?? shown[0]; // the newest one is there to read, but only counts as read once you pick it
  const row = (i) => {
    const pending = i.answer === "pending";
    return html`<a key=${i.id} class="line ${pending ? "pending" : i.readAt ? "" : "new"}" href="#/inbox/${i.id}" aria-current=${i === item ? "true" : undefined}>
      <span class="title">${i.title}</span><span class="status ${pending ? "waiting" : KINDS[i.kind][1]}">${pending ? "Needs you" : KINDS[i.kind][0]}</span>
      <span class="small soft">${i.routineName ? `${i.routineName}, ` : ""}${when(i.at)}</span>
      <span class="small soft preview">${preview(i.body)}</span></a>`;
  };
  const unread = state.inbox.some(INBOX_TABS[2][2]);
  if (!state.inbox.length) return html`<${Head} title="Inbox" />
    <div class="empty"><p>Nothing here yet. Reports, problems and permission requests from your routines show up here.</p></div>
    ${!state.runs.length && html`<${FirstSteps} state=${state} />`}`;
  return html`<${Head} title="Inbox">${unread && html`<button onClick=${() => act("POST", "/inbox/read-all")}>Mark all as read</button>`}<//>
  <div class="split mail ${id ? "picked" : ""}">
    <div class="list">
      <${Tabs} label="Show" now=${tab} set=${setTab} tabs=${INBOX_TABS.map(([t, name, is]) => [t, name, t === "needs" || t === "unread" ? state.inbox.filter(is).length : 0])} />
      <div class="find"><input type="search" aria-label="Find in your inbox" placeholder="Find in your inbox" value=${find} onInput=${(e) => setFind(e.target.value)} />
        <select aria-label="Group by" value=${by} onChange=${(e) => setBy(e.target.value)}><option value="date">By date</option><option value="routine">By routine</option></select></div>
      ${page.length ? grouped(page, (i) => (by === "routine" ? i.routineName || "Nightshift" : dayName(i.at))).map(([name, items]) => html`<section key=${name}><h3>${name}</h3>${items.map(row)}</section>`) : html`<p class="soft">Nothing here.</p>`}
      ${pager}
    </div>
    <div class="reading" key=${item?.id}><div class="detail">
      <a class="back narrow" href="#/inbox">Inbox</a>
      ${item ? html`<${InboxItem} key=${item.id} item=${item} full picked=${!!id} exists=${false} />` : html`<div class="empty"><p>${id ? "This isn't in your inbox any more." : "Pick something from the list to read it here."}</p></div>`}
      ${!state.runs.length && html`<${FirstSteps} state=${state} />`}
    </div>
    ${item && html`<${InboxSide} key=${`beside ${item.id}`} item=${item} state=${state} />`}</div>
  </div>`;
}

// Chat

/** Whether a run is a message on the Chat page, and not on Discord. */
const inChat = (run) => !!run.thread?.startsWith("app-");

/** What you sent along, and what the agent attached. */
const bothWays = (pictures = []) => [pictures.filter((p) => p.fromUser), pictures.filter((p) => !p.fromUser)];

/** Where you write to the agent. What you've typed is kept in this tab until you send it. */
function ChatBox({ id, busy }) {
  const key = `chat ${id ?? "new"}`;
  const [text, setText] = useState(() => sessionStorage.getItem(key) ?? "");
  const [sending, setSending] = useState(false);
  const box = useRef(null);
  useEffect(() => box.current?.focus({ preventScroll: true }), []);
  const write = (now) => {
    setText(now);
    if (now) sessionStorage.setItem(key, now);
    else sessionStorage.removeItem(key);
  };
  const pictures = usePictures((words) => toast(words), `${key} pictures`);
  const empty = sending || pictures.adding || (!text.trim() && !pictures.list.length);
  const send = async () => {
    if (empty) return;
    setSending(true);
    const sent = await act("POST", "/chats", { id: id ?? null, text, pictures: pictures.ids });
    setSending(false);
    if (!sent) return;
    write("");
    pictures.clear();
    if (id) box.current?.focus({ preventScroll: true });
    else go(`/chat/${sent.id}`);
  };
  const onKey = (e) => {
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    void send();
  };
  return html`<div class="ask" ...${pictures.drop}>
    <textarea ref=${box} aria-label="Message" rows="3" readOnly=${sending} placeholder=${id ? "Go on" : "Ask something, or say what should happen"} value=${text} onInput=${(e) => write(e.target.value)} onKeyDown=${onKey} onPaste=${pictures.onPaste}></textarea>
    <${Previews} pictures=${pictures} disabled=${sending} />
    <div class="row"><button class="main" disabled=${empty} onClick=${send}>Send</button><${AddPictures} pictures=${pictures} disabled=${sending} />${busy && html`<button class="danger" onClick=${() => act("POST", `/chats/${id}/stop`)}>Stop</button>`}<span class="small soft">Shift+Enter starts a new line</span></div>
  </div>`;
}

function Turn({ t, state }) {
  const working = active(t);
  const provider = runProvider(t, configuredProvider(t, state));
  const [sent, attached] = bothWays(t.pictures);
  return html`${!isOnlyPictures(t.said, sent) && html`<div class="said">${t.said}</div>`}
    <div class="sent"><${Pictures} list=${sent} label="Pictures you sent" /></div>
    ${t.steps.length > 0 && html`<ol class="log">${t.steps.map((e) => html`<${LogEntry} key=${e.id} e=${e} />`)}</ol>`}
    ${t.items.map((i) => html`<${InboxItem} key=${i.id} item=${i} exists=${false} provider=${t.provider} />`)}
    ${t.error && html`<${Problems} list=${[t.error]} />`}
    ${t.answer && html`<${Markdown} text=${t.answer} />`}
    <${Pictures} list=${attached} label="Pictures from the agent" />
    ${t.changes && html`<${Changes} runId=${t.id} />`}
    <p class="small soft"><${ProviderLabel} provider=${provider} /> · ${(working || t.status !== "succeeded") && html`<${Status} run=${t} /> · `}${working ? "" : `${when(t.endedAt)} · ${took(t)} · ${spent(t)} tokens · `}<a href="#/runs/${t.id}">${working ? "See everything it does" : "What it did"}</a></p>`;
}

function Conversation({ id, state }) {
  const [c, error] = useData(`/chats/${id}`);
  const [details, setDetails] = useKept("chat details", "yes");
  const atEnd = useRef(true);
  const talk = useRef(null);
  // On a wide page the conversation scrolls by itself, and on a narrow one the whole page does.
  const scroller = () => (talk.current && getComputedStyle(talk.current).overflowY === "auto" ? talk.current : document.documentElement);
  useEffect(() => {
    const onScroll = () => {
      const s = scroller();
      atEnd.current = s.clientHeight + s.scrollTop > s.scrollHeight - 200;
    };
    window.addEventListener("scroll", onScroll, true);
    return () => window.removeEventListener("scroll", onScroll, true);
  }, []);
  // Follows what's new, unless you've scrolled up to read something.
  useEffect(() => {
    if (c && atEnd.current) scroller().scrollTo(0, scroller().scrollHeight);
  }, [c]);
  useEffect(() => {
    if (!c?.unread) return;
    const see = () => document.visibilityState === "visible" && api("POST", `/chats/${id}/read`).catch(() => {});
    see();
    document.addEventListener("visibilitychange", see);
    return () => document.removeEventListener("visibilitychange", see);
  }, [c]);
  const back = html`<a class="back narrow" href="#/chat">All chats</a>`;
  if (!c) return html`<div class="talk">${back}<${Missing} error=${error} /></div>`;
  return html`<div class="talk" ref=${talk}>${back}
      <div class="head"><h2>${c.title}</h2><button class="wide" aria-pressed=${details === "yes"} onClick=${() => setDetails(details === "yes" ? "no" : "yes")}>Details</button></div>
      ${c.turns.map((t) => html`<section class="turn" key=${t.id}><${Turn} t=${t} state=${state} /></section>`)}
      <${ChatBox} id=${id} busy=${c.turns.some(active)} />
    </div>
    ${details === "yes" && html`<${ChatDetails} turns=${c.turns} />`}`;
}

/** What a chat did so far, beside it if there's room. */
function ChatDetails({ turns }) {
  const ended = turns.filter((t) => !active(t)).slice(-10).map((t) => t.id).join(" ");
  const [files, setFiles] = useState([]);
  useEffect(() => {
    let live = true;
    void Promise.all(ended.split(" ").filter(Boolean).map((id) => api("GET", `/runs/${id}/edits`).then((e) => e.files.map((f) => ({ ...f, id })), () => []))).then((all) => live && setFiles(all.flat()));
    return () => void (live = false);
  }, [ended]);
  const busy = turns.find(active);
  const pictures = turns.flatMap((t) => t.pictures ?? []).length;
  return html`<aside class="facts" aria-label="Details">
    <h3>Now</h3>${busy ? html`<p class="small"><${Status} run=${busy} /> <a href="#/runs/${busy.id}">See everything it does</a></p>` : html`<p class="small soft">Waiting for you.</p>`}
    <h3>This chat</h3><dl>
      <dt>Messages</dt><dd>${turns.length}</dd>
      <dt>Tokens</dt><dd>${count(turns.reduce((n, t) => n + t.tokensIn + t.tokensOut, 0))}</dd>
      ${pictures > 0 && html`<dt>Pictures</dt><dd>${pictures}</dd>`}
    </dl>
    <h3>Files it changed</h3>
    ${files.length ? files.map((f) => html`<div class="small" key=${f.id + f.path}><a href="#/runs/${f.id}">${f.path.split(/[\\/]/).at(-1)}</a> <span class="soft">${MADE[f.kind]}</span></div>`) : html`<p class="small soft">None that Nightshift saw. Files that a command changed aren't listed.</p>`}
  </aside>`;
}

function Chats() {
  return html`<div class="talk"><div class="head"><h2>New chat</h2></div>
    <p class="soft">The agent can look things up, work with your files, run commands and manage your routines. It asks you first where the rules of the <b>Ask Claude</b> routine say so.</p>
    <${ChatBox} /></div>`;
}

/** Your chats beside the one you're in, so you can go from one to the other. */
function ChatPage({ id, state }) {
  const [c, error] = useData("/chats");
  const [find, setFind] = useState("");
  const shown = (c?.chats ?? []).filter((x) => matches(find, x.title, x.headline));
  const [page, pager] = usePages(shown, 30, find);
  return html`<${Head} title="Chat"><a class="button main" href="#/chat">New chat</a><//>
  <div class="split chats ${id ? "picked" : ""}">
    <div class="list">
      ${c?.chats.length > 0 && html`<div class="find"><input type="search" aria-label="Find a chat" placeholder="Find a chat" value=${find} onInput=${(e) => setFind(e.target.value)} /></div>`}
      ${!c ? html`<${Missing} error=${error} />` : !shown.length ? html`<p class="soft">${find ? "No chat has that." : "No chats yet."}</p>` : grouped(page, (x) => dayName(x.at)).map(([name, chats]) => html`<section key=${name}><h3>${name}</h3>${chats.map((x) => html`<a key=${x.id} class="line ${x.unread ? "new" : ""}" href="#/chat/${x.id}" aria-current=${x.id === id ? "true" : undefined}>
        <span class="title">${x.title}</span>${x.status !== "succeeded" && html`<${Status} run=${x} />`}<span class="small soft">${when(x.at)}</span></a>`)}</section>`)}
      ${pager}
    </div>
    <div class="detail">${id ? html`<${Conversation} key=${id} id=${id} state=${state} />` : html`<${Chats} />`}</div>
  </div>`;
}

// Ideas

const IDEA = { suggested: ["Needs your approval", "waiting"], open: ["Open", ""], taken: ["Taken", "running"], done: ["Done", "succeeded"], dropped: ["Dropped", ""] };
/** The columns, in this order. The last one only shows if you ask for it. */
const BOARD = [["suggested", "Waiting for your approval"], ["open", "Open"], ["taken", "Taken"], ["done", "Done"], ["dropped", "Dropped"]];
const seesBoard = (r) => !!r.connections?.includes("ideas");

const DIFFICULTIES = { small: "Small", medium: "Medium", large: "Large" };

/** How hard an idea is for an agent, who said so, and why. */
function Difficulty({ rating }) {
  if (!rating) return null;
  const { level, by, why, raised } = JSON.parse(rating);
  const levels = Object.keys(DIFFICULTIES);
  const harder = raised && levels.indexOf(raised.level) > levels.indexOf(level);
  return html`<div class="small"><b>${DIFFICULTIES[level]}</b> for an agent, rated by ${by ?? "you"}${why ? `: ${why}` : ""}</div>
    ${harder && html`<div class="small">Counts as <b>${raised.level}</b> from now on. ${raised.why}${by === null ? " To change that, edit your rating." : ""}</div>`}`;
}

/** The ideas that one needs first, as they are now. */
const neededBy = (idea, ideas) => JSON.parse(idea?.needs ?? "[]").flatMap((id) => ideas.find((i) => i.id === id) ?? []);

/** What an idea needs first, and what needs it. */
function Needs({ idea, ideas }) {
  const needs = neededBy(idea, ideas);
  const later = ideas.filter((i) => ["suggested", "open", "taken"].includes(i.status) && JSON.parse(i.needs ?? "[]").includes(idea.id));
  return html`${needs.length > 0 && html`<div class="small needs">Needs first:<ul>${needs.map((i) => html`<li key=${i.id}>${i.id}, ${i.title} <span class="soft">(${IDEA[i.status][0].toLowerCase()})</span></li>`)}</ul></div>`}
    ${later.length > 0 && html`<div class="small">${later.length > 1 ? "Ideas" : "Idea"} ${later.map((i) => i.id).join(", ")} ${later.length > 1 ? "need" : "needs"} this one first.</div>`}`;
}

/** For a new idea, or to change the words, the rating or the needs of one that's there. */
function IdeaForm({ idea, ideas = [], routines, close }) {
  const was = idea?.rating ? JSON.parse(idea.rating) : null;
  const before = JSON.parse(idea?.needs ?? "[]");
  const blank = { title: idea?.title ?? "", about: idea?.about ?? "", routineId: idea?.routineId ?? "", level: was?.level ?? "", why: was?.why ?? "", needs: before };
  const [f, setF] = useState(blank);
  const [picked, setPicked] = useState(false);
  const [busy, setBusy] = useState(false);
  const typed = (key) => (e) => setF({ ...f, [key]: e.target.value });
  const save = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const { level, why, routineId, needs, ...words } = f;
    // Left alone, an agent's rating stays the agent's.
    const rating = level === blank.level && why === blank.why && !picked ? undefined : level ? { level, why } : null;
    const saved = await act(idea ? "PUT" : "POST", idea ? `/ideas/${idea.id}` : "/ideas", { ...words, routineId: routineId || null, rating, needs: needs.join() === before.join() ? undefined : needs });
    setBusy(false);
    if (!saved) return;
    if (idea) return close();
    setF(blank);
    toast("Added to your board.");
    close();
  };
  const choices = routines.filter((r) => r.approved);
  const others = ideas.filter((i) => ["suggested", "open", "taken"].includes(i.status) && i.id !== idea?.id && !f.needs.includes(i.id));
  return html`<form onSubmit=${save}>
    <${Field} label="Idea"><input value=${f.title} maxlength="200" placeholder="What should be done some day" onInput=${typed("title")} /><//>
    <${Field} label="Description"><textarea rows="3" maxlength="5000" value=${f.about} placeholder="What a routine needs to know to do it" onInput=${typed("about")}></textarea><//>
    <${Field} label="For"><select value=${f.routineId} onChange=${typed("routineId")}><option value="">Any routine it fits</option>${f.routineId && !choices.some((r) => r.id === f.routineId) && html`<option value=${f.routineId}>A routine that's gone</option>`}${choices.map((r) => html`<option key=${r.id} value=${r.id}>${r.name}</option>`)}</select><//>
    ${(others.length > 0 || f.needs.length > 0) && html`<${Field} label="Needs these ideas first" hint="Until they're done, no routine can take this one, and it waits if it's queued."><select value="" disabled=${!others.length} onChange=${(e) => e.target.value && setF({ ...f, needs: [...f.needs, Number(e.target.value)] })}><option value="">Add an idea</option>${others.map((i) => html`<option key=${i.id} value=${i.id}>${i.id}, ${i.title}</option>`)}</select><//>`}
    ${f.needs.length > 0 && html`<ul class="small needs">${neededBy({ needs: JSON.stringify(f.needs) }, ideas).map((i) => html`<li key=${i.id}>${i.id}, ${i.title} <button type="button" class="link" aria-label=${`Remove idea ${i.id}`} onClick=${() => setF({ ...f, needs: f.needs.filter((n) => n !== i.id) })}>Remove</button></li>`)}</ul>`}
    <${Field} label="Difficulty for an agent" hint="Automatic goes by this when a routine is started for the idea. Small tasks can go to Antigravity first, and large ones stay with Claude or Codex while those can work. Your rating goes before an agent's."><select value=${f.level} onChange=${typed("level")}><option value="">Not rated</option>${Object.entries(DIFFICULTIES).map(([id, name]) => html`<option key=${id} value=${id}>${name}</option>`)}</select><//>
    ${f.level && html`<${Field} label="Why (optional)"><input value=${f.why} maxlength="300" onInput=${typed("why")} /><//>`}
    ${was?.raised && html`<${Check} checked=${picked} set=${setPicked} label="Use this rating as it is" hint=${`A run found it harder since, so it counts as ${was.raised.level} until you say otherwise.`} />`}
    <div class="row"><button class="main" type="submit" disabled=${busy || !f.title.trim()}>${idea ? "Save" : "Add idea"}</button>${idea && html`<button type="button" onClick=${close}>Cancel</button>`}</div>
  </form>`;
}

/** The button that had the focus when an idea moved. Moving its card takes that away. */
let moved = null;
const moveId = (idea, where) => `move-${idea.id}-${where}`;

/** Gives an open idea another place. */
function Moves({ idea, first, last }) {
  const move = async (where) => {
    moved = [moveId(idea, where), moveId(idea, where === "down" ? "up" : "down")];
    await act("POST", `/ideas/${idea.id}/move`, { where });
  };
  const button = (where, label, sign, off) => html`<button id=${moveId(idea, where)} aria-label=${`${label}: ${idea.title}`} title=${label} disabled=${off} onClick=${() => move(where)}>${sign}</button>`;
  return html`<span class="moves">${button("up", "Move up", "↑", first)}${button("down", "Move down", "↓", last)}${button("top", "To the top", "To the top", first)}</span>`;
}

/** Who does an idea, and how far that is. */
function IdeaWork({ idea: { status, queuedAt, work }, blind }) {
  const { worker, why, place, run } = work;
  const name = worker.id ? html`<a href="#/routines/${worker.id}">${worker.name}</a>` : worker.name;
  const link = run && html`<a href="#/runs/${run.id}">See the run</a>`;
  const because = !blind && why ? ` ${why}` : "";
  if (run && active(run)) return status === "open" && html`<div class="small">${run.wait ? html`The run for it by ${name} ${waitWords(run.wait)}.` : html`${name} has started on it.`} ${link}</div>`;
  if (status === "taken") return run && html`<div class="small">That run is over, and it didn't hand this in. To start it again, press Take it back first.</div>`;
  return html`<div class="small">${queuedAt ? html`Queued for ${name}${!place ? "" : place === 1 ? ", next in line" : `, number ${place} in line`}.${because || " It starts in a moment."}` : html`Goes to ${name}.${because}`}</div>
    ${run && html`<div class="small">Its last run ended without finishing it (${STATUS[run.status].toLowerCase()}). ${link}</div>`}`;
}

function IdeaCard({ idea, ideas, routines, first, last }) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const { work } = idea;
  const until = async (job) => {
    setBusy(true);
    await job;
    setBusy(false);
  };
  const set = (status) => until(act("POST", `/ideas/${idea.id}/status`, { status }));
  const button = (label, status, main) => html`<button class=${main ? "main" : ""} disabled=${busy} onClick=${() => set(status)}>${label}</button>`;
  const remove = () => confirm(`Delete "${idea.title}"? You can't get it back.`) && until(act("DELETE", `/ideas/${idea.id}`));
  const start = async (queue) => {
    const done = await act("POST", `/ideas/${idea.id}/start`, { queue });
    if (!done) return;
    toast(done.run ? (done.wait ? `Its run ${waitWords(done.wait)}.` : `${work.worker.name} has started on it.`) : `Queued. ${done.why ?? "It starts in a moment."}`);
  };
  const unqueue = async () => {
    const done = await act("DELETE", `/ideas/${idea.id}/queue`);
    if (done && !done.out) toast("It wasn't in the queue any more.");
  };
  const target = routines.find((r) => r.id === idea.routineId);
  const open = idea.status === "open";
  const doer = open && routines.find((r) => r.id === work.worker.id);
  const blind = !!doer && !doer.problems.length && !seesBoard(doer);
  const [label, tone] = open && active(work.run ?? {}) ? [STATUS[work.run.status], work.run.status === "running" ? "running" : "waiting"] : open && idea.queuedAt ? ["Queued", "waiting"] : IDEA[idea.status];
  const past = idea.status === "done" || idea.status === "dropped";
  if (editing) return html`<div class="card"><${IdeaForm} idea=${idea} ideas=${ideas} routines=${routines} close=${() => setEditing(false)} /></div>`;
  return html`<div class="card ${idea.status === "suggested" ? "approval" : ""}">
    <div class="item"><div>
      <div class="title">${idea.title}</div>
      <div class="small soft">Idea ${idea.id}. ${idea.byName ? html`Suggested by <a href="#/runs/${idea.byRun}">${idea.byName}</a>` : "Added by you"}, ${when(idea.at).replace(/^(Today|Yesterday)/, (d) => d.toLowerCase())}${idea.routineId ? `. Only for ${target?.name ?? "a routine that's gone"}` : ""}</div>
      ${idea.runId && (idea.status === "taken" || idea.status === "done") && html`<div class="small">${idea.status === "done" ? "Done by" : "Taken by"} ${idea.takenName}. <a href="#/runs/${idea.runId}">See the run</a></div>`}
      ${!past && html`<${Needs} idea=${idea} ideas=${ideas} />`}
      ${work && html`<${IdeaWork} idea=${idea} blind=${blind} />`}
      <${Difficulty} rating=${idea.rating} />
    </div><span class="status ${tone}">${label}</span></div>
    ${idea.about && html`<${Folded} long=${idea.about.length > 260}><${Markdown} text=${idea.about} /><//>`}
    ${idea.note && html`<h4>${idea.status === "done" ? "What it did" : "What the last routine that had it wrote"}</h4><${Folded} long=${idea.note.length > 260}><${Markdown} text=${idea.note} /><//>`}
    ${blind && html`<div class="note">${doer.name} doesn't see this board, so it can't start on this. Turn on <b>Ideas board</b> under <a href="#/routines/${doer.id}/edit">its settings</a>.</div>`}
    <div class="row" style=${{ marginTop: "12px" }}>
      ${work?.can === "start" && html`<button class="main" disabled=${busy} title="Now, whatever is left of your plan" onClick=${() => until(start(false))}>Start</button>`}
      ${work?.can && html`<button class=${work.can === "queue" ? "main" : ""} disabled=${busy} title="By itself, in the order of this board, once its routine is free and your plan has room" onClick=${() => until(start(true))}>Queue</button>`}
      ${open && idea.queuedAt && html`<button disabled=${busy} onClick=${() => until(unqueue())}>Take out of the queue</button>`}
      ${idea.status === "suggested" && html`${button("Approve", "open", true)}${button("Turn down", "dropped")}`}
      ${idea.status === "taken" && button("Take it back", "open")}
      ${(idea.status === "open" || idea.status === "taken") && html`${button("Mark as done", "done")}${button("Drop", "dropped")}`}
      ${past && button("Open again", "open")}
      ${!past && html`<button onClick=${() => setEditing(true)}>Edit</button>`}
      ${past && html`<button class="danger" disabled=${busy} onClick=${remove}>Delete</button>`}
      ${open && !(first && last) && html`<${Moves} idea=${idea} first=${first} last=${last} />`}
    </div>
  </div>`;
}

const lowerDay = (words) => words.replace(/^(Today|Yesterday)/, (d) => d.toLowerCase());

/** What others are working on in the main repository. Only the main Nightshift has this. */
function OthersWork({ others: { repo, at, failed, more, items } }) {
  return html`<section><h2>What others are working on</h2>
    <p class="small soft">In ${repo}${at ? `, as GitHub showed it ${lowerDay(when(at))}` : ""}. Routines that see this board are told not to start the same thing.</p>
    ${failed && html`<div class="note">It couldn't be read ${at ? "again since" : "yet"}: ${failed}</div>`}
    ${items.map((i) => html`<div class="card item" key=${i.kind + i.number}>
      <div style=${{ minWidth: 0, overflowWrap: "anywhere" }}>
        <div class="title"><a href=${i.url} target="_blank" rel="noreferrer">${i.title}</a></div>
        <div class="small soft">${i.kind === "issue" ? "Issue" : "Pull request"} #${i.number} by ${i.who}, since ${lowerDay(when(i.since))}</div>
        ${i.waits && html`<div class="small">It has waited for an answer from you since ${lowerDay(when(i.waits))}.</div>`}
      </div>
      ${i.waits ? html`<span class="status waiting">Waits for you</span>` : i.draft && html`<span class="status">Draft</span>`}
    </div>`)}
    ${more > 0 && html`<p class="small soft">And ${more} more on GitHub.</p>`}
  </section>`;
}

function Ideas({ state: { routines } }) {
  const [b, error] = useData("/ideas");
  useEffect(() => {
    const button = moved?.map((id) => document.getElementById(id)).find((e) => e && !e.disabled);
    moved = null;
    if (button && document.activeElement !== button) button.focus();
  }, [b]);
  const [adding, setAdding] = useState(false);
  const [dropped, setDropped] = useState(false);
  const [all, setAll] = useState({});
  const [find, setFind] = useState("");
  const [routine, setRoutine] = useState("");
  const [level, setLevel] = useState("");
  const shown = (b?.ideas ?? []).filter((i) => matches(find, i.title, i.about) && (!routine || i.routineId === routine) && (!level || (i.rating ? JSON.parse(i.rating).level : "none") === level));
  const gone = (b?.ideas ?? []).filter((i) => i.status === "dropped").length;
  return html`<${Head} title="Ideas"><button class="main" onClick=${() => setAdding(true)}>New idea</button><//>
    <p class="soft">Things that a routine could do some day. A routine that sees this board can take an idea that fits its task, and no two can take the same one. What routines suggest waits for your approval first.</p>
    <p class="soft"><b>Start</b> has an idea done now. <b>Queue</b> has it start by itself once its routine is free. Open ideas are in your order, and queued ones start in that order too. If one needs another idea first, set that under <b>Edit</b>, and it waits.</p>
    ${!routines.some(seesBoard) && html`<div class="note">No routine sees this board yet. Edit a routine and turn on <b>Ideas board</b> to let it take ideas.</div>`}
    ${adding && html`<${Modal} title="New idea" close=${() => setAdding(false)}><${IdeaForm} ideas=${b?.ideas} routines=${routines} close=${() => setAdding(false)} /><//>`}
    ${b?.others && html`<${OthersWork} others=${b.others} />`}
    ${!b ? html`<${Missing} error=${error} />` : html`<div class="find">
      <input type="search" aria-label="Find an idea" placeholder="Find an idea" value=${find} onInput=${(e) => setFind(e.target.value)} />
      <select aria-label="Routine" value=${routine} onChange=${(e) => setRoutine(e.target.value)}><option value="">For any routine</option>${routines.map((r) => html`<option key=${r.id} value=${r.id}>Only for ${r.name}</option>`)}</select>
      <select aria-label="Difficulty" value=${level} onChange=${(e) => setLevel(e.target.value)}><option value="">Any difficulty</option>${Object.entries(DIFFICULTIES).map(([id, name]) => html`<option key=${id} value=${id}>${name}</option>`)}<option value="none">Not rated</option></select>
      ${gone > 0 && html`<label class="small"><input type="checkbox" checked=${dropped} onChange=${(e) => setDropped(e.target.checked)} /> Show dropped (${gone})</label>`}</div>
    <div class="board">${BOARD.filter(([status]) => status !== "dropped" || dropped).map(([status, title]) => {
      const ideas = shown.filter((i) => i.status === status);
      const some = all[status] ? ideas : ideas.slice(0, 10);
      const part = !!(find || routine || level); // moving past ideas that aren't shown would look as if nothing happened
      return html`<section class="column" key=${status}><h2>${title} <span class="n">${ideas.length}</span></h2>
        ${some.map((i) => html`<${IdeaCard} key=${i.id} idea=${i} ideas=${b.ideas} routines=${routines} first=${part || i === ideas[0]} last=${part || i === ideas.at(-1)} />`)}
        ${!ideas.length && html`<p class="small soft">Nothing here.</p>`}
        ${some.length < ideas.length && html`<button onClick=${() => setAll({ ...all, [status]: true })}>Show all ${ideas.length}</button>`}</section>`;
    })}</div>`}`;
}

// Routines

const startsItself = (r) => !!(r.schedule || r.after || r.watch || r.pc || r.github || r.spare || r.web);

const MADE_BY_AGENT = { created: "Created", changed: "Changed", deleted: "Deleted", resumed: "Resumed" };

/** What agents that control Nightshift did to routines, with a button to put it back. */
function Controls() {
  const [c, error] = useData("/controls");
  const [busy, setBusy] = useState(false);
  const [page, pager] = usePages(c?.changes ?? [], 20, "");
  if (!c) return html`<${Missing} error=${error} />`;
  if (!c.changes.length) return html`<div class="empty"><p>Nothing yet. When an agent creates or changes a routine, it's listed here, and you can undo it.</p></div>`;
  const undo = async (change) => {
    if (!confirm(change.kind === "created" ? `Delete "${change.routineName}" again? It moves to Nightshift's trash folder.` : `Undo this change to "${change.routineName}"?`)) return;
    setBusy(true);
    const done = await act("POST", `/controls/${change.id}/undo`);
    setBusy(false);
    if (done) toast(done.said);
  };
  return html`${page.map((x) => html`<div class="card item" key=${x.id}>
      <div>
        <div class="title">${MADE_BY_AGENT[x.kind]} ${x.routineName}</div>
        <div class="small soft">${when(x.at)}, by ${x.runId ? html`<a href="#/runs/${x.runId}">${x.byName}</a>` : x.byName}</div>
        <div class="small" style=${{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>${x.words}</div>
      </div>
      ${x.undoneAt ? html`<span class="status">Undone</span>` : html`<button disabled=${busy} onClick=${() => undo(x)}>Undo</button>`}
    </div>`)}
    ${pager}`;
}

const ROUTINE_SORTS = {
  name: (r) => r.name.toLowerCase(),
  next: (r) => (r.enabled && !r.paused && r.nextRun) || Infinity,
  last: (r) => -(r.lastRun?.createdAt ?? 0),
};

function Routines({ state }) {
  const [tab, setTab] = useState("routines");
  const [find, setFind] = useState("");
  const [only, setOnly] = useState("");
  const [by, setBy] = useKept("routines by", "name");
  const attention = (r) => r.problems.length > 0 || !r.approved || !!r.paused || ["failed", "limit", "interrupted"].includes(r.lastRun?.status);
  const is = { "": () => true, on: (r) => r.enabled && !r.paused && startsItself(r), hand: (r) => !r.enabled || !startsItself(r), attention }[only];
  const key = ROUTINE_SORTS[by] ?? ROUTINE_SORTS.name;
  const shown = state.routines.filter((r) => matches(find, r.name) && is(r)).sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : a.name.localeCompare(b.name)));
  const [page, pager] = usePages(shown, 25, `${find} ${only} ${by}`);
  const next = (r) => {
    if (r.problems.length) return html`<span class="status failed">Settings need fixing</span>`;
    if (!r.approved) return html`<span class="status waiting">Needs your approval</span>`;
    if (r.paused) return html`<span class="status paused">Paused</span>`;
    if (r.lastRun && active(r.lastRun)) return html`<${Status} run=${r.lastRun} />`;
    return html`<span class="soft">${!r.enabled ? "Off" : r.nextRun ? when(r.nextRun) : startsItself(r) ? "Starts by itself" : "By hand"}</span>`;
  };
  const sort = (id, label) => html`<th aria-sort=${by === id ? (id === "last" ? "descending" : "ascending") : undefined}><button class="sort" onClick=${() => setBy(id)}>${label}${by === id ? (id === "last" ? " ↓" : " ↑") : ""}</button></th>`;
  return html`<${Head} title="Routines"><a class="button main" href="#/routines/new">New routine</a><//>
    <${Tabs} label="Show" now=${tab} set=${setTab} tabs=${[["routines", "Your routines"], ["changes", "What agents changed"]]} />
    ${tab === "changes" ? html`<${Controls} />` : !state.routines.length
      ? html`<div class="empty"><p>A routine is a set of instructions that an agent follows on a schedule. It remembers what it learned between runs.</p><a class="button main" href="#/routines/new">Create your first routine</a></div>`
      : html`<div class="find"><input type="search" aria-label="Find a routine" placeholder="Find a routine" value=${find} onInput=${(e) => setFind(e.target.value)} />
        <select aria-label="Which" value=${only} onChange=${(e) => setOnly(e.target.value)}><option value="">All routines</option><option value="on">Start by themselves</option><option value="hand">Only by hand</option><option value="attention">Need a look</option></select></div>
      ${!shown.length ? html`<p class="soft">No routine fits that.</p>` : html`<div class="scroll"><table class="rows">
        <thead><tr>${sort("name", "Routine")}<th>Starts</th>${sort("next", "Next run")}${sort("last", "Last run")}<th>Provider</th><th><span class="unseen">Actions</span></th></tr></thead>
        <tbody>${page.map((r) => html`<tr key=${r.id}>
          <td><a class="title" href="#/routines/${r.id}">${r.name}</a>${r.createdBy ? html`<div class="small soft">Created by ${r.creatorName ?? "a deleted routine"}</div>` : null}</td>
          <td data-label="Starts" class="small">${r.problems.length ? r.problems[0] : describeStart(r)}</td>
          <td data-label="Next run">${next(r)}</td>
          <td data-label="Last run">${r.lastRun && !active(r.lastRun) ? html`<a class="plain" href="#/runs/${r.lastRun.id}"><${Status} run=${r.lastRun} /> <span class="small soft">${when(r.lastRun.createdAt)}</span>${r.lastRun.headline && html`<div class="small soft clip">${r.lastRun.headline}</div>`}</a>` : html`<span class="soft">${r.lastRun ? "" : "Never"}</span>`}</td>
          <td data-label="Provider">${!r.problems.length && html`<${ProviderLabel} provider=${r.provider ?? state.codex.provider} />`}</td>
          <td class="end">${!r.problems.length && r.approved && html`<div class="row">${startsItself(r) && html`<button aria-label=${`${r.enabled ? "Turn off" : "Turn on"} ${r.name}`} onClick=${() => act("PUT", `/routines/${r.id}/enabled`, { enabled: !r.enabled })}>${r.enabled ? "Turn off" : "Turn on"}</button>`}${r.lastRun && active(r.lastRun) ? html`<a class="button" href="#/runs/${r.lastRun.id}">See it</a>` : html`<button aria-label=${`Run ${r.name} now`} onClick=${() => startRun(r.id)}>Run now</button>`}</div>`}</td>
        </tr>`)}</tbody></table></div>`}${pager}`}`;
}

const ANSWERS = [["allow", "Allow"], ["ask", "Ask me"], ["refuse", "Refuse"]];
const Answer = ({ value }) => html`<span class="answer ${value}">${ANSWERS.find(([v]) => v === value)[1]}</span>`;

/** The rules as a table. With "set" it can be edited, without it it's a summary. */
function FileRules({ p, set }) {
  const cell = (label, value, change) => (set ? html`<select class="answer ${value}" aria-label=${label} value=${value} onChange=${(e) => change(e.target.value)}>${ANSWERS.map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select>` : html`<${Answer} value=${value} />`);
  const pair = (name, a, change) => [cell(`${name}: read`, a.read, (read) => change({ ...a, read })), cell(`${name}: change`, a.change, (v) => change({ ...a, change: v }))];
  const row = (i, change) => set({ files: p.files.map((f, n) => (n === i ? change : f)) });
  return html`<div class="rules files" role="group" aria-label="Files">
    <b>Files</b><b>Read</b><b>Change</b><i></i>
    <span>Its own folder</span>${pair("Its own folder", p.ownFolder, (ownFolder) => set({ ownFolder }))}<i></i>
    ${p.files.map((f, i) => [
      set ? html`<input class="mono" aria-label="Folder or file name" placeholder="C:\\Projects\\shared or .env*" value=${f.path} onInput=${(e) => row(i, { ...f, path: e.target.value })} />` : html`<code>${f.path}</code>`,
      ...pair(f.path || "New rule", f, (change) => row(i, change)),
      set ? html`<button type="button" onClick=${() => set({ files: p.files.filter((_, n) => n !== i) })}>Remove</button>` : html`<i></i>`,
    ])}
    <span>Everywhere else on this PC</span>${pair("Everywhere else", p.elsewhere, (elsewhere) => set({ elsewhere }))}<i></i>
  </div>
  ${set && html`<button type="button" class="link small" onClick=${() => set({ files: [...p.files, { path: "", read: "allow", change: "refuse" }] })}>Add a folder or file name</button>`}`;
}

function MatchRules({ title, other, placeholder, rules, otherwise, set }) {
  const pick = (label, value, change) => (set ? html`<select class="answer ${value}" aria-label=${label} value=${value} onChange=${(e) => change(e.target.value)}>${ANSWERS.map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select>` : html`<${Answer} value=${value} />`);
  const row = (i, change) => set(rules.map((r, n) => (n === i ? { ...r, ...change } : r)), otherwise);
  return html`<div class="rules" role="group" aria-label=${title}>
    <b>${title}</b><b>${set ? "Answer" : ""}</b><i></i>
    ${rules.map((r, i) => [
      set ? html`<input class="mono" aria-label=${title} placeholder=${placeholder} value=${r.match} onInput=${(e) => row(i, { match: e.target.value })} />` : html`<code>${r.match}</code>`,
      pick(r.match || "New rule", r.answer, (answer) => row(i, { answer })),
      set ? html`<button type="button" onClick=${() => set(rules.filter((_, n) => n !== i), otherwise)}>Remove</button>` : html`<i></i>`,
    ])}
    <span>${rules.length ? other : other.replace("other ", "")}</span>${pick(other, otherwise, (v) => set(rules, v))}<i></i>
  </div>
  ${set && html`<button type="button" class="link small" onClick=${() => set([...rules, { match: "", answer: "allow" }], otherwise)}>Add a rule</button>`}`;
}

const CREATING = { ask: "Yes, but I approve each one", allow: "Yes, and they start by themselves", refuse: "No" };

const UPDATING = { refuse: "No", ask: "Yes, but I approve each update", allow: "Yes, without asking me" };

const CHANGES = {
  ask: ["Work in a copy, and ask me before applying changes", "Each run gets a fresh copy of the folder. When it's done, you see what changed and choose Apply or Discard."],
  apply: ["Work in a copy, and apply changes by itself", "Only if the run finishes, its rules allow every change and you haven't touched the same files meanwhile. Otherwise it asks you."],
  never: ["Work in a copy, and throw changes away", "For runs that test or try things, where only the report matters."],
  direct: ["Work directly in the folder", "No copy. Changes are there at once, also from a run that goes wrong. On a run's page you can undo its edits, but not what its commands did."],
};
/** Whether these rules let it change anything. If not, it never gets a copy. */
const canChange = (p) => [p.ownFolder.change, p.elsewhere.change, p.otherCommands, ...p.files.map((f) => f.change), ...p.commands.map((c) => c.answer)].some((a) => a !== "refuse");

/** Labels and hints of everything a routine can be connected to, from the app. */
let connections = [];

const RulesSummary = ({ r, r: { permissions: p } }) => html`<div class="card">
  <${FileRules} p=${p} />
  <${MatchRules} title="Commands" other="Any other command" rules=${p.commands} otherwise=${p.otherCommands} />
  <${MatchRules} title="Websites" other="Any other website" rules=${p.sites} otherwise=${p.otherSites} />
  ${r.connections.length ? html`<p class="small">Can also use: ${connections.filter((c) => r.connections.includes(c.id)).map((c) => c.label.replace(/^[A-Z]/, (l) => l.toLowerCase())).join(", ")}.</p>` : null}
  ${r.connections.includes("github-manage") && r.githubManageRepo ? html`<p class="small">GitHub repository <code>${r.githubManageRepo}</code></p>` : null}
  ${r.cliTools ? html`<p class="small">The CLI's own search tools: on. On Claude that's Grep, Glob, and WebSearch where website rules allow. On Codex and Antigravity it's web search, if every website is allowed.</p>` : null}
  ${r.browser ? html`<p class="small">A browser of its own: on. It can open the websites that the rules allow, and click and type there.</p>` : null}
  ${r.folder !== "sandbox" && canChange(p) ? html`<p class="small">Its changes: ${CHANGES[r.changes][0].replace(/^[A-Z]/, (l) => l.toLowerCase())}.</p>` : null}
  <p class="small">Can create other routines: ${CREATING[r.createRoutines].toLowerCase().replace(" i ", " you ")}.</p>
  ${r.updates !== "refuse" ? html`<p class="small">Can update Nightshift itself: ${{ ask: "yes, but you approve each update", allow: "yes, without asking you" }[r.updates]}.</p>` : null}
  ${r.startNames?.length ? html`<p class="small">Can start: ${r.startNames.join(", ")}.</p>` : null}
</div>`;

const STARTS = [
  ["Read only", { ownFolder: { read: "allow", change: "refuse" }, elsewhere: { read: "refuse", change: "refuse" }, otherCommands: "refuse", otherSites: "refuse" }],
  ["Change its own folder", { ownFolder: { read: "allow", change: "allow" }, elsewhere: { read: "refuse", change: "refuse" }, otherCommands: "refuse", otherSites: "refuse" }],
  ["Ask me about everything else", { ownFolder: { read: "allow", change: "ask" }, elsewhere: { read: "ask", change: "ask" }, otherCommands: "ask", otherSites: "ask" }],
];

function RulesEditor({ p, set }) {
  const risks = [
    p.otherCommands === "allow" && "Any command can run. Commands aren't held to the file rules, so it could read or change anything your Windows account can.",
    p.elsewhere.change === "allow" && "It can change files anywhere your Windows account can.",
    p.elsewhere.read === "allow" && "It can read files anywhere, including saved sign-ins and keys, and what it reads is sent to whoever does the work: Anthropic for Claude, OpenAI for Codex, Google for Antigravity and Gemini.",
  ].filter(Boolean);
  return html`<div class="row small" style=${{ marginBottom: "14px" }}><span class="soft">Start from:</span>${STARTS.map(([label, change]) => html`<button type="button" onClick=${() => set(change)}>${label}</button>`)}</div>
    <${FileRules} p=${p} set=${set} />
    <small class="hint">Use a full path, or one inside its own folder. The closest folder wins. A plain name like .env* or *.pem applies in every folder and can only make things stricter. To make an exception, add the full path of that one file. Folders like .git and .vscode can make programs run code, so changing them needs a rule that names them.</small>
    <${MatchRules} title="Commands" other="Any other command" placeholder="git log *" rules=${p.commands} otherwise=${p.otherCommands} set=${(commands, otherCommands) => set({ commands, otherCommands })} />
    <small class="hint">* stands for anything. If several rules match, the strictest wins. Commands with pipes, chaining or variables never match a rule. Inside quotes, characters like | and ; are fine in everyday git commands, such as git log and git commit. An allowed command isn't held to the file rules, so only allow ones you trust.</small>
    <${MatchRules} title="Websites" other="Any other website" placeholder="learn.microsoft.com" rules=${p.sites} otherwise=${p.otherSites} set=${(sites, otherSites) => set({ sites, otherSites })} />
    <small class="hint">A site includes its subdomains.</small>
    ${risks.length ? html`<div class="note" style=${{ marginTop: "16px" }}>${risks.map((r) => html`<div>${r}</div>`)}</div>` : null}`;
}

function Memory({ id, memory }) {
  const [draft, setDraft] = useState(null);
  const save = async () => (await act("PUT", `/routines/${id}/memory`, { memory: draft })) && setDraft(null);
  if (draft === null) return html`${memory ? html`<div class="card"><${Markdown} text=${memory} /></div>` : html`<p class="soft">Nothing yet. It writes down what future runs need to know, and you can add to it.</p>`}<button onClick=${() => setDraft(memory)}>Edit memory</button>`;
  return html`<textarea class="mono" aria-label="Memory" rows="10" value=${draft} onInput=${(e) => setDraft(e.target.value)}></textarea>
    <div class="row" style=${{ marginTop: "8px" }}><button class="main" onClick=${save}>Save memory</button><button onClick=${() => setDraft(null)}>Cancel</button></div>`;
}

const ROUTINE_TABS = [["overview", "Overview"], ["instructions", "Instructions"], ["permissions", "Permissions"], ["memory", "Memory"], ["runs", "Runs"]];

function RoutineView({ id, tab, state }) {
  const [r, error] = useData(`/routines/${id}`);
  if (!r) return html`<${Missing} error=${error} />`;
  const running = r.runs.find(active);
  const remove = async () => {
    if (!confirm(`Delete "${r.name}"? Its instructions, memory and reports move to Nightshift's trash folder.`)) return;
    if (await act("DELETE", `/routines/${id}`)) go("/routines");
  };
  if (r.problems.length) {
    return html`<${Head} title=${r.name} back=${["#/routines", "Routines"]}><button class="danger" onClick=${remove}>Delete</button><//>
      <${Problems} list=${r.problems} /><p>It won't run until this is fixed. Edit <code>routines\\${id}\\routine.yaml</code> in Nightshift's data folder.</p>`;
  }
  const tabs = ROUTINE_TABS.filter(([t]) => r.approved || !["memory", "runs"].includes(t));
  const now = tabs.some(([t]) => t === tab) ? tab : "overview";
  const overview = () => html`<div class="two">
    <div><div class="card"><dl>
        <dt>Starts</dt><dd>${describeStart(r)}${r.enabled ? "" : " (turned off, so only when you start it)"}</dd>
        ${r.nextRun && !r.paused && html`<dt>Next run</dt><dd>${when(r.nextRun)}</dd>`}
        ${r.followers.length > 0 && html`<dt>Then starts</dt><dd>${r.followers.map((f, i) => html`${i ? ", " : ""}<a href="#/routines/${f.id}">${f.name}</a>`)}</dd>`}
        <dt>Provider</dt><dd><${ProviderLabel} provider=${r.provider ?? state.codex.provider} />${r.model ? `, ${r.model}` : ""}</dd>
        <dt>Works in</dt><dd><code>${r.folderPath}</code></dd>
        ${r.approved && r.createdBy && html`<dt>Created by</dt><dd>${r.creatorName ?? "a routine you've deleted"}</dd>`}
        ${r.usage?.perRun && html`<dt>Usage</dt><dd>One run usually takes about ${count(r.usage.perRun)} tokens. This month it used ${spent(r.usage)}${r.usage.expected ? `, and probably ${count(r.usage.used + r.usage.expected)} by the end of it` : ""}. <a href="#/usage">See all usage</a></dd>`}
      </dl></div>
      ${r.address && html`<div class="card"><b>Its address for other programs</b><p class="small">Opening it starts the routine. Anyone who has it can do that, so treat it like a password. You can add <code>&text=</code> with something to pass on, or send text to it with POST.</p>
        <${Copy} text=${r.address.here} label="On this PC" />${r.address.network ? html`<${Copy} text=${r.address.network} label="From other devices on your network" />` : html`<p class="small soft">Other devices can't reach it. You can change that under <a href="#/settings/devices">Settings</a>.</p>`}</div>`}
      ${r.approved && html`<div class="card"><b>Leave it a note</b><${ReplyBox} routineId=${id} about="A note from you" /></div>`}</div>
    ${r.approved && html`<div><div class="head"><h2>Latest runs</h2>${r.runs.length > 5 && html`<a href="#/routines/${id}/runs">See all</a>`}</div><${RunTable} runs=${r.runs.slice(0, 5)} state=${state} /></div>`}
    ${!r.approved && html`<div><h2>Instructions</h2><div class="card"><${Markdown} text=${r.instructions} /></div><h2>What it may do</h2><${RulesSummary} r=${r} /></div>`}</div>`;
  return html`<${Head} title=${r.name} back=${["#/routines", "Routines"]}>
      ${running ? html`<a class="button main" href="#/runs/${running.id}">See it running</a>` : r.approved && html`<button class="main" onClick=${() => startRun(id)}>Run now</button>`}
      <a class="button" href="#/routines/${id}/edit">Edit</a>
      <a class="button" href="#/routines/new/copy/${id}">Duplicate</a>
      ${r.approved && startsItself(r) && html`<button onClick=${() => act("PUT", `/routines/${id}/enabled`, { enabled: !r.enabled })}>${r.enabled ? "Turn off" : "Turn on"}</button>`}
      <button class="danger" onClick=${remove}>Delete</button>
    <//>
    ${!r.approved && html`<div class="note item"><span>${r.creatorName ?? "Another routine"} suggested this. It can't run until you approve it. Look at its instructions and what it may do first.</span><button class="main" onClick=${() => act("POST", `/routines/${id}/approve`)}>Approve</button></div>`}
    ${r.notes.length ? html`<div class="note">${r.notes.map((n) => html`<div>${n}</div>`)}</div>` : null}
    ${r.paused && html`<div class="note item"><span>${r.paused}</span><button onClick=${() => act("POST", `/routines/${id}/resume`)}>Resume</button></div>`}
    <${Tabs} label="About this routine" now=${now} tabs=${tabs} href=${(t) => `#/routines/${id}${t === "overview" ? "" : `/${t}`}`} />
    ${now === "overview" && overview()}
    ${now === "instructions" && html`<div class="card read"><${Markdown} text=${r.instructions} /></div>`}
    ${now === "permissions" && html`<div class="read"><${RulesSummary} r=${r} /></div>`}
    ${now === "memory" && html`<div class="read"><${Memory} id=${id} memory=${r.memory} /></div>`}
    ${now === "runs" && html`<${RunTable} runs=${r.runs} state=${state} byDay />${r.runs.length === 50 && html`<p class="small soft">These are its last 50 runs. <a href="#/runs/routine/${id}">See all of them</a></p>`}`}`;
}

const Copy = ({ text, label }) => html`<div class="copy"><span class="small soft">${label}</span><code>${text}</code><button type="button" onClick=${() => navigator.clipboard.writeText(text).then(() => toast("Copied."), () => toast("Couldn't copy it. Select the text instead."))}>Copy</button></div>`;

const BLANK = {
  name: "", instructions: "", schedule: null, after: null, afterWhen: "finished", watch: null, spare: null, pc: null, github: null, web: false, enabled: true, ifMissed: "run-once", provider: null, model: null, folder: "sandbox", changes: "ask",
  permissions: { ...STARTS[0][1], files: [], commands: [], sites: [] }, connections: [], githubManageRepo: null, createRoutines: "ask", updates: "refuse", starts: [], cliTools: false, browser: false,
  limits: { minutes: 20, toolCalls: 150, tokens: 2000000, approvalMinutes: 60 }, notify: "only-if-needed",
};
const lines = (text) => text.split("\n").map((l) => l.trim()).filter(Boolean);

const Field = ({ label, hint, children }) => html`<label class="field"><span>${label}</span>${children}<${Hint} text=${hint} /></label>`;
const Choice = ({ name, value, now, set, label, hint }) => html`<label class="choice"><input type="radio" name=${name} checked=${now === value} onChange=${() => set(value)} /><span>${label}</span><${Hint} text=${hint} /></label>`;
const Check = ({ checked, set, label, hint }) => html`<label class="choice"><input type="checkbox" checked=${checked} onChange=${(e) => set(e.target.checked)} /><span>${label}</span><${Hint} text=${hint} /></label>`;

/** Keeps what you've typed in this tab if you leave a form halfway, say to look something up first. */
function useDraft(name, start) {
  const key = `draft ${name}`;
  const [base] = useState(() => JSON.stringify(start()));
  const [kept] = useState(() => {
    const draft = JSON.parse(sessionStorage.getItem(key) ?? "null");
    return draft?.base === base ? draft.now : null; // it has changed since, so the draft would undo that
  });
  const [f, setF] = useState(() => JSON.parse(kept ?? base));
  const [restored, setRestored] = useState(!!kept);
  const drop = () => sessionStorage.removeItem(key);
  useEffect(() => {
    const now = JSON.stringify(f);
    if (now === base) drop();
    else sessionStorage.setItem(key, JSON.stringify({ base, now }));
  }, [f]);
  const note = restored && html`<div class="note good item"><span>This is what you'd filled in before. It isn't saved yet.</span><button type="button" onClick=${() => (setF(JSON.parse(base)), setRestored(false))}>Start over</button></div>`;
  return [f, setF, note, drop];
}

function RoutineForm({ id, initial, state, draft, before }) {
  const [f, setF, restored, drop] = useDraft(id ?? `new ${draft}`, () => ({
    ...initial,
    own: initial.folder !== "sandbox", path: initial.folder === "sandbox" ? "" : initial.folder,
    when: parseSchedule(initial.schedule),
    watching: !!initial.watch, watch: { folder: initial.watch?.folder ?? "", files: initial.watch?.files ?? "", gapMinutes: initial.watch?.gapMinutes ?? 60 },
    onPc: !!initial.pc, pc: { event: initial.pc?.event ?? "idle", idleMinutes: initial.pc?.idleMinutes ?? 15, program: initial.pc?.program ?? "", gapMinutes: initial.pc?.gapMinutes ?? 60 },
    onGitHub: !!initial.github, github: initial.github ?? { repo: "", events: ["issues"], from: "members" }, people: (initial.github?.people ?? []).join(", "),
    onSpare: !!initial.spare, spare: initial.spare ?? { gapHours: 24 },
  }));
  const [problems, setProblems] = useState([]);
  const top = useRef();
  const set = (change) => setF((old) => ({ ...old, ...change }));
  const text = (key) => ({ value: f[key] ?? "", onInput: (e) => set({ [key]: e.target.value }) });
  const perm = (change) => set({ permissions: { ...f.permissions, ...change } });
  const sched = (change) => set({ when: { ...f.when, ...change } });
  const limit = (key) => ({ type: "number", min: 0, value: f.limits[key], onInput: (e) => set({ limits: { ...f.limits, [key]: e.target.valueAsNumber } }) });
  const watch = (change) => set({ watch: { ...f.watch, ...change } });
  const pc = (change) => set({ pc: { ...f.pc, ...change } });
  const github = (change) => set({ github: { ...f.github, ...change } });
  const others = state.routines.filter((r) => r.id !== id && r.approved);
  const byItself = f.when.kind !== "manual" || f.after || f.watching || f.onPc || f.onGitHub || f.onSpare || f.web;

  const save = async (e) => {
    e.preventDefault();
    const body = {
      name: f.name, instructions: f.instructions, schedule: toCron(f.when), after: f.after || null, afterWhen: f.afterWhen, enabled: f.enabled,
      pc: f.onPc ? { ...f.pc, program: ["close", "crash"].includes(f.pc.event) ? f.pc.program.trim() || null : null } : null, github: f.onGitHub ? { ...f.github, people: f.github.from === "named" ? f.people.split(/[\s,;]+/).filter(Boolean) : [] } : null, spare: f.onSpare ? f.spare : null, web: f.web,
      watch: f.watching ? { folder: f.watch.folder.trim() || null, files: f.watch.files.trim() || null, gapMinutes: f.watch.gapMinutes } : null, ifMissed: f.ifMissed,
      provider: f.provider || null, model: f.model || null, folder: f.own ? f.path : "sandbox", changes: f.changes, notify: f.notify, limits: f.limits,
      connections: f.connections, githubManageRepo: f.connections.includes("github-manage") ? f.githubManageRepo?.trim() || null : null, createRoutines: f.createRoutines, updates: f.updates, starts: f.starts.filter((s) => others.some((r) => r.id === s)), cliTools: f.cliTools, browser: f.browser,
      permissions: { ...f.permissions, files: f.permissions.files.filter((r) => r.path.trim()), commands: f.permissions.commands.filter((r) => r.match.trim()), sites: f.permissions.sites.filter((r) => r.match.trim()) },
    };
    const missing = [f.when.kind === "custom" && !body.schedule && "Enter a cron expression, or pick another schedule.", f.own && !f.path.trim() && "Enter the folder it should work in.", body.connections.includes("github-manage") && !body.githubManageRepo && "Enter the GitHub repository it may manage, or untick GitHub repository management."].filter(Boolean);
    if (missing.length) return setProblems(missing), top.current.scrollIntoView();
    try {
      const saved = id ? (await api("PUT", `/routines/${id}`, body), { id }) : await api("POST", "/routines", body);
      drop();
      go(`/routines/${saved.id}`);
    } catch (e) {
      setProblems(e.problems ?? [String(e)]);
      top.current.scrollIntoView();
    }
  };

  return html`<${Head} title=${id ? "Edit routine" : "New routine"} back=${id ? [`#/routines/${id}`, initial.name] : ["#/routines", "Routines"]} />
    <div class="start" ref=${top}></div>
    ${before?.length > 0 && html`<div class="note"><b>Before this routine can work</b><ul>${before.map((step) => html`<li>${step}</li>`)}</ul>Then open this form again. It fills in what you chose. <a href="#/settings">Open Settings</a></div>`}
    ${restored}
    <${Problems} list=${problems} />
    <div class="with-nav"><nav class="jump" aria-label="Parts of this form">${[["what", "Name and instructions"], ["when", "When it runs"], ["where", "Where it works"], ["may", "What it may do"], ["who", "Who does the work"], ["limits", "Limits and notifications"]].map(([to, label]) => html`<button type="button" onClick=${() => document.getElementById(`form-${to}`).scrollIntoView()}>${label}</button>`)}</nav>
    <form onSubmit=${save}>
      <div id="form-what"></div>
      <${Field} label="Name"><input ...${text("name")} placeholder="Weekly progress report" /><//>
      <${Field} label="Instructions" hint="Write it like a message to a colleague: what to look at, what to produce, and what to leave alone."><textarea rows="14" ...${text("instructions")}></textarea><//>

      <fieldset id="form-when"><legend>When it runs</legend>
        <div class="cols">
          <${Field} label="Schedule"><select value=${f.when.kind} onChange=${(e) => sched({ kind: e.target.value })}>
            ${[["manual", "No schedule"], ["weekdays", "Weekdays"], ["daily", "Every day"], ["weekly", "Once a week"], ["often", "Through the day"], ["custom", "Custom (cron)"]].map(([v, l]) => html`<option value=${v}>${l}</option>`)}
          </select><//>
          ${f.when.kind === "weekly" && html`<${Field} label="Day"><select value=${f.when.day} onChange=${(e) => sched({ day: e.target.value })}>${DAYS.map((d, i) => html`<option value=${String(i)}>${d}</option>`)}</select><//>`}
          ${["weekdays", "daily", "weekly"].includes(f.when.kind) && html`<${Field} label="Time"><input type="time" required value=${f.when.time} onInput=${(e) => e.target.value && sched({ time: e.target.value })} /><//>`}
          ${f.when.kind === "often" && html`<${Field} label="How often"><select value=${f.when.every} onChange=${(e) => sched({ every: e.target.value })}>${[["60", "Every hour"], ["30", "Every 30 minutes"], ["15", "Every 15 minutes"], ["10", "Every 10 minutes"], ["5", "Every 5 minutes"]].map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select><//>`}
          ${f.when.kind === "custom" && html`<${Field} label="Cron expression" hint="Minute, hour, day, month, weekday"><input class="mono" value=${f.when.cron} placeholder="0 9 * * 1,4" onInput=${(e) => sched({ cron: e.target.value })} /><//>`}
        </div>
        ${f.when.kind !== "manual" && html`<${Check} checked=${f.ifMissed === "run-once"} set=${(v) => set({ ifMissed: v ? "run-once" : "skip" })} label="Catch up if the PC was off" hint="Runs once when Nightshift is back, however many times it missed." />`}
        ${(others.length > 0 || f.after) && html`<div class="cols"><${Field} label="After another routine" hint="It gets that one's report, and sees what it changed."><select value=${f.after ?? ""} onChange=${(e) => set({ after: e.target.value || null })}><option value="">No</option>${others.map((r) => html`<option value=${r.id}>After ${r.name}</option>`)}${f.after && !others.some((r) => r.id === f.after) && html`<option value=${f.after}>A routine that's gone</option>`}</select><//>${f.after && html`<${Field} label="When"><select value=${f.afterWhen} onChange=${(e) => set({ afterWhen: e.target.value })}><option value="finished">Each time it finishes</option><option value="needed">Only if it says it needs me</option><option value="failed">Only if it fails</option></select><//>`}</div>`}
        <${Check} checked=${f.watching} set=${(watching) => set({ watching })} label="When files change" hint="It starts once a folder has been quiet for a minute, and is told which files changed. Its own changes don't count, and neither do ones made while Nightshift is closed." />
        ${f.watching && html`<div class="cols">
          <${Field} label="Folder" hint="Includes the folders inside it. Leave empty for the folder it works in."><input class="mono" value=${f.watch.folder} placeholder="C:\\Exports" onInput=${(e) => watch({ folder: e.target.value })} /><//>
          <${Field} label="Only these files" hint="Leave empty for any file."><input class="mono" value=${f.watch.files} placeholder="*.csv" onInput=${(e) => watch({ files: e.target.value })} /><//>
          <${Field} label="At most once every" hint="Minutes"><input type="number" min="5" value=${f.watch.gapMinutes} onInput=${(e) => watch({ gapMinutes: e.target.valueAsNumber })} /><//>
        </div>`}
        <${Check} checked=${f.onPc} set=${(onPc) => set({ onPc })} label="When something happens on this PC" />
        ${f.onPc && html`<div class="cols">
          <${Field} label="What"><select value=${f.pc.event} onChange=${(e) => pc({ event: e.target.value })}><option value="idle">Nobody uses it for a while</option><option value="unlock">I unlock it</option><option value="close">A program closes</option><option value="crash">A program crashes</option></select><//>
          ${f.pc.event === "idle" && html`<${Field} label="For how long" hint="Minutes without keyboard or mouse"><input type="number" min="1" value=${f.pc.idleMinutes} onInput=${(e) => pc({ idleMinutes: e.target.valueAsNumber })} /><//>`}
          ${["close", "crash"].includes(f.pc.event) && html`<${Field} label="Program" hint=${f.pc.event === "crash" ? "Its file name. Leave empty for any." : "Its file name"}><input class="mono" value=${f.pc.program} placeholder="blender.exe" onInput=${(e) => pc({ program: e.target.value })} /><//>`}
          <${Field} label="At most once every" hint="Minutes"><input type="number" min="5" value=${f.pc.gapMinutes} onInput=${(e) => pc({ gapMinutes: e.target.valueAsNumber })} /><//>
        </div>`}
        <${Check} checked=${f.onGitHub} set=${(onGitHub) => set({ onGitHub })} label="When something new happens on GitHub" hint=${state.github.hasToken ? "Nightshift looks every 5 minutes. The routine gets the issue, the changes in the pull request or the end of the build's log." : "Without a token it only sees public repositories, every 20 minutes, and no build logs. You can enter one under Settings."} />
        ${f.onGitHub && html`<div class="cols">
          <${Field} label="Repository"><input class="mono" value=${f.github.repo} placeholder="owner/name" onInput=${(e) => github({ repo: e.target.value })} /><//>
          <${Field} label="From whom" hint=${state.github.trust ? "Of these, only people you trust under Settings, GitHub, and yourself." : "What strangers write can try to mislead a routine."}><select value=${f.github.from} onChange=${(e) => github({ from: e.target.value })}><option value="members">Only people who work on it</option><option value="named">Also people I name</option><option value="anyone">Anyone</option></select><//>
          ${f.github.from === "named" && html`<${Field} label="GitHub accounts" hint="Their usernames, with commas between them. If someone gives up their name, another person can take it."><input class="mono" value=${f.people} placeholder="octocat, hubot" onInput=${(e) => set({ people: e.target.value })} /><//>`}
        </div>
        <div class="row small" style=${{ margin: "0 0 14px 24px" }}>${[["issues", "New issues"], ["pulls", "New pull requests"], ["updates", "New commits, comments and reviews on open pull requests"], ["failures", "Failed builds"]].map(([key, label]) => html`<label><input type="checkbox" checked=${f.github.events.includes(key)} onChange=${(e) => github({ events: e.target.checked ? [...f.github.events, key] : f.github.events.filter((x) => x !== key) })} /> ${label}</label>`)}</div>
        ${f.github.events.some((e) => e === "pulls" || e === "updates") && html`<div style=${{ marginLeft: "24px" }}><${Check} checked=${!!f.github.skipOwn} set=${(skipOwn) => github({ skipOwn })} label="Leave out pull requests from my own account" hint="The account of the token under Settings. What you write on someone else's pull request still counts." /></div>`}
        ${f.github.events.includes("updates") && html`<small class="hint" style=${{ margin: "0 0 14px 24px" }}>What Nightshift's own agents write there never starts it. One pull request starts it 12 times in 24 hours at most, and later news waits.</small>`}`}
        <${Check} checked=${f.onSpare} set=${(onSpare) => set({ onSpare })} label="When there's plan left over" hint="For work that can wait. It runs in the last hour of your 5-hour limit or the last day of your weekly one, if enough is left and nothing else is running. It stops at 80% of the 5-hour limit and 90% of the weekly one." />
        ${f.onSpare && html`<div class="cols"><${Field} label="At most once every" hint="Hours"><input type="number" min="1" value=${f.spare.gapHours} onInput=${(e) => set({ spare: { gapHours: e.target.valueAsNumber } })} /><//></div>${["antigravity", "gemini"].includes(f.provider ?? state.codex.provider) && html`<div class="note">This never starts it on ${providerChoiceLabel(f.provider ?? state.codex.provider)}, which doesn't tell Nightshift how much is left. Pick Claude, Codex or Automatic under Who does the work, or another way to start it.</div>`}`}
        <${Check} checked=${f.web} set=${(web) => set({ web })} label="When another program asks" hint="For scripts, a Stream Deck or home automation. You find its address on the routine's page once it's saved." />
        ${byItself ? html`<${Check} checked=${f.enabled} set=${(v) => set({ enabled: v })} label="Turned on" hint="If not, it only runs when you start it." />` : html`<small class="hint">As it is now, it only runs when you start it.</small>`}
      </fieldset>

      <fieldset id="form-where"><legend>Where it works</legend>
        <${Choice} name="folder" value=${false} now=${f.own} set=${(v) => set({ own: v })} label="Its own private folder" hint="An empty folder that belongs to this routine." />
        <${Choice} name="folder" value=${true} now=${f.own} set=${(v) => set({ own: v })} label="A folder of mine" />
        ${f.own && html`<${Field} label="Folder"><input class="mono" ...${text("path")} placeholder="C:\\Projects\\my-app" /><//>
          <${Field} label="Files it changes" hint=${canChange(f.permissions) ? CHANGES[f.changes][1] : "With the rules below it can't change anything, so it reads the folder itself."}><select value=${f.changes} onChange=${(e) => set({ changes: e.target.value })}>${Object.entries(CHANGES).map(([v, [label]]) => html`<option value=${v}>${label}</option>`)}</select><//>
          ${f.changes !== "direct" && canChange(f.permissions) && html`<small class="hint">Files that git ignores and files like .env aren't in the copy. To include one, add a file rule with its full path. A command you allow can still reach the rest of this PC, copy or not.</small>`}`}
      </fieldset>

      <fieldset id="form-may"><legend>What it may do</legend>
        <${RulesEditor} p=${f.permissions} set=${perm} />
        <p style=${{ margin: "18px 0 4px" }}>What else can it use?</p>
        <div class="checks">${state.connections.map(({ id: key, label, hint }) => html`<${Check} checked=${f.connections.includes(key)} set=${(on) => set({ connections: on ? [...f.connections, key] : f.connections.filter((s) => s !== key) })} label=${label} hint=${hint} />`)}</div>
        ${f.connections.includes("github-manage") && html`<${Field} label="GitHub repository" hint="Enter owner/repository. This connection also needs GitHub repository management enabled in Settings."><input ...${text("githubManageRepo")} placeholder="owner/repository" /><//>`}
        <p style=${{ margin: "18px 0 4px" }}>A browser</p>
        <${Check} checked=${f.browser} set=${(browser) => set({ browser })} label="Let runs open web pages in a browser and use them" hint=${html`A run can open a page, click, type, read its errors and take screenshots. <strong>Clicking and typing can change things on a website,</strong> such as sending a form. Your website rules decide which ones it can open, and everything a page loads is held to them too. A page on this PC needs a rule for <code>localhost</code> or <code>127.0.0.1</code>.<br />It uses the Chrome or Edge on this PC without showing a window. It starts empty, so it isn't signed in anywhere, and everything in it is deleted after the run. Subagents and routines it creates don't get it.`} />
        <p style=${{ margin: "18px 0 4px" }}>The CLI's own tools</p>
        <${Check} checked=${f.cliTools} set=${(cliTools) => set({ cliTools })} label="Let runs use the search tools of Claude, Codex and Antigravity" hint=${html`<strong>On Claude:</strong> adds Grep, Glob and WebSearch alongside Nightshift's own search, still checked by your rules and logged. Searches are refused for folders that contain Nightshift's data, saved sign-ins, anything your rules don't let it read, or a link to one, and for large folders, such as many projects with node_modules. Nightshift's own search works there.<br />WebSearch sends search words to Anthropic, counts toward your Claude plan, and follows your website rules (Any other website must be allowed or ask me, or pass matching allowed_domains).<br /><strong>On Codex:</strong> adds its web search, but only if your rules allow every website without exceptions, because Codex doesn't ask before it searches. Search words go to OpenAI. Each search is logged and counts as a tool call. Codex's own shell and file editing stay off.<br /><strong>On Antigravity:</strong> the same as on Codex, but search words go to Google. Its own tools for files, commands and web pages stay off.<br /><strong>On Gemini:</strong> changes nothing. It uses Nightshift's own tools, and the log says so.`} />
        <div style=${{ marginTop: "18px" }}><${Field} label="Can it create other routines?" hint="They work in the same folder and never get more access than this one has."><select value=${f.createRoutines} onChange=${(e) => set({ createRoutines: e.target.value })}>${Object.entries(CREATING).map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select><//></div>
        <${Field} label="Can it update Nightshift itself?" hint="It installs what's in Nightshift's source folder, so give it a rule that lets it change files there. Routines it creates can't do this."><select value=${f.updates} onChange=${(e) => set({ updates: e.target.value })}>${Object.entries(UPDATING).map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select><//>
        ${f.updates === "allow" && html`<div class="note">This gives it full control. New code runs with everything your Windows account can do, and it can change Nightshift's own rules, also the ones on this page. Nightshift runs the tests first and goes back if the new version doesn't start, but it can't notice every mistake.</div>`}
        ${others.length > 0 && html`<p style=${{ margin: "18px 0 4px" }}>Which routines can it start?</p>
          <small class="hint">It decides when, and leaves them a note. They run with their own rules. Each can be started this way 6 times a day at most, and not once 80% of your 5-hour limit or 90% of your weekly one is used.</small>
          ${others.map((r) => html`<${Check} key=${r.id} checked=${f.starts.includes(r.id)} set=${(on) => set({ starts: on ? [...f.starts, r.id] : f.starts.filter((s) => s !== r.id) })} label=${r.name} />`)}`}
      </fieldset>

      <fieldset id="form-who"><legend>Who does the work</legend>
        <${Field} label="Provider" hint="The same permissions apply. Codex sends routine data to OpenAI. Antigravity and Gemini send it to Google. Antigravity uses your Google plan, and Gemini an API key that can cost extra."><select value=${f.provider ?? ""} onChange=${(e) => set({ provider: e.target.value || null })}><option value="">The one in Settings (${providerChoiceLabel(state.codex.provider)})</option>${providerChoices.map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select><//>
        ${f.provider === "codex" && state.codex.account.signedIn !== true && html`<div class="note">Codex isn't signed in for Nightshift yet. You can do that under <a href="#/settings/providers">Settings</a>. What you've filled in here is kept.</div>`}
        ${f.provider === "antigravity" && state.antigravity.account.signedIn !== true && html`<div class="note">Antigravity isn't signed in yet. You can do that under <a href="#/settings/providers">Settings</a>. What you've filled in here is kept.</div>`}
        <${ModelField} value=${f.model} set=${(model) => set({ model })} models=${modelsFor(f.provider ?? state.codex.provider, state)} blank="The one in Settings" hint="You can also enter the exact ID of a model. A model of Claude's only counts when Claude does the work, and one of OpenAI's only with Codex." />
      </fieldset>

      <fieldset id="form-limits"><legend>Limits and notifications</legend>
        <div class="cols">
          <${Field} label="Minutes"><input ...${limit("minutes")} /><//>
          <${Field} label="Tool calls"><input ...${limit("toolCalls")} /><//>
          <${Field} label="Tokens" hint="0 for no limit"><input step="1000" ...${limit("tokens")} /><//>
          <${Field} label="Wait for my answer" hint="Minutes. Then a permission is refused, and for a question it decides itself."><input ...${limit("approvalMinutes")} /><//>
        </div>
        <${Field} label="Put its report in my inbox" hint="Problems always go to your inbox."><select value=${f.notify} onChange=${(e) => set({ notify: e.target.value })}><option value="always">After every run</option><option value="only-if-needed">Only when it needs me</option><option value="never">Never</option></select><//>
      </fieldset>
      <div class="actions"><button class="main" type="submit">${id ? "Save changes" : "Create routine"}</button><a class="button" href=${id ? `#/routines/${id}` : "#/routines"} onClick=${drop}>Cancel</a></div>
    </form></div>`;
}

/** Pick a starting point first, then fill in the form. */
function NewRoutine({ from, copyOf, state }) {
  const [templates, error] = useData("/templates");
  if (from === "copy") return html`<${EditRoutine} id=${copyOf} state=${state} copy />`;
  if (from === "blank") return html`<${RoutineForm} initial=${BLANK} state=${state} draft="blank" />`;
  const chosen = templates?.find((t) => t.id === from);
  if (chosen) return html`<${RoutineForm} initial=${chosen.routine} state=${state} draft=${from} before=${chosen.before} />`;
  if (!templates || from) return html`<${Missing} error=${error ?? (templates && { problems: ["There's no template with that name."] })} />`;
  const card = (id, title, about, when, { recommended, before = [] } = {}) => html`<a class="card pick" href="#/routines/new/${id}" key=${id}><b>${title}</b>${recommended && html`<span class="small"><b>Recommended,</b> because you're a contributor</span>`}<span>${about}</span>${before.length > 0 && html`<span class="small"><b>First:</b> ${before[0]}</span>`}${when && html`<span class="small soft">${when}</span>`}</a>`;
  return html`<${Head} title="New routine" back=${["#/routines", "Routines"]} />
    <p>Start from an empty form or a ready-made routine. You can change everything before you save it.</p>
    <div class="picks">${card("blank", "Empty form", "Write your own instructions.")}${templates.map((t) => card(t.id, t.title, t.about, describeStart(t.routine), t))}</div>`;
}

function EditRoutine({ id, state, copy }) {
  const [initial, setInitial] = useState(null);
  const [error, setError] = useState(null);
  // Loaded once, so a change elsewhere can't wipe what you're typing.
  useEffect(() => void api("GET", `/routines/${id}`).then(setInitial, setError), [id]);
  if (!initial || initial.problems.length) return html`<${Missing} error=${error ?? (initial && { problems: initial.problems })} />`;
  // Only its settings. The rest of what the page gets, such as its runs, changes all the time.
  const settings = Object.fromEntries(Object.keys(BLANK).map((k) => [k, initial[k]]));
  if (copy) return html`<${RoutineForm} initial=${{ ...settings, name: `Copy of ${initial.name}`, connections: settings.connections.filter((key) => key !== "github-manage"), githubManageRepo: null }} state=${state} draft=${`copy of ${id}`} />`;
  return html`<${RoutineForm} id=${id} initial=${settings} state=${state} />`;
}

// Runs

function RunTable({ runs, names, state, byDay }) {
  if (!runs.length) return html`<p class="soft">No runs yet.</p>`;
  const row = (r) => html`<tr key=${r.id}>
      ${names && html`<td><a class="title" href="#/runs/${r.id}">${r.routineName}</a></td>`}
      <td class="nowrap" data-label="Started">${names ? when(r.createdAt) : html`<a href="#/runs/${r.id}">${when(r.createdAt)}</a>`}</td>
      <td data-label="Result"><${Status} run=${r} />${r.headline || r.error ? html`<div class="small soft clip">${r.status === "succeeded" ? r.headline : (r.error ?? r.headline)}</div>` : null}</td>
      <td data-label="Provider"><${ProviderLabel} provider=${runProvider(r, configuredProvider(r, state))} /></td>
      <td class="nowrap" data-label="Took">${took(r)}</td><td class="nowrap" data-label="Tokens">${spent(r)}</td>
    </tr>`;
  return html`<div class="scroll"><table class="rows">
    <thead><tr>${names && html`<th>Routine</th>`}<th>Started</th><th>Result</th><th>Provider</th><th>Took</th><th>Tokens</th></tr></thead>
    ${byDay ? grouped(runs, (r) => dayName(r.createdAt)).map(([name, some]) => html`<tbody key=${name}><tr class="group"><th colspan=${names ? 6 : 5} scope="rowgroup">${name}</th></tr>${some.map(row)}</tbody>`) : html`<tbody>${runs.map(row)}</tbody>`}
  </table></div>`;
}

/** What hasn't started yet or stands still, and why. */
function Waits({ waits }) {
  if (!waits.length) return null;
  return html`<h2>Waiting</h2>
    <div class="scroll"><table>
      <tr><th>Routine</th><th>Why</th><th>Can start</th><th></th></tr>
      ${waits.map((w) => html`<tr key=${w.id}>
        <td><a href="#/runs/${w.id}">${w.routineName}</a></td>
        <td>It ${w.reason}</td>
        <td class="nowrap">${when(w.until)}</td>
        <td>${w.canTry ? html`<button onClick=${() => startRun(w.routineId)}>Try now</button>` : w.needsAnswer ? html`<a class="button" href="#/inbox">Answer</a>` : null}</td>
      </tr>`)}
    </table></div>
    <h2>All runs</h2>`;
}

const RUN_KINDS = [["working", "At work or waiting"], ["finished", "Finished"], ["trouble", "Didn't finish"], ["stopped", "Stopped"]];
const PAGE = 50;

/** All runs there are, a page at a time. "day" and "routineId" come from the address, for links from Usage and a routine. */
function Runs({ state, day, routineId }) {
  const midnight = new Date().setHours(0, 0, 0, 0);
  const [f, setF] = useState({ routine: routineId ?? "", kind: "", provider: "", since: day ? "day" : "", at: 0 });
  const set = (change) => setF({ ...f, at: 0, ...change });
  const date = new Date(day ? Number(day) : midnight);
  const from = { "": null, day: date.getTime(), today: midnight, week: new Date(midnight).setDate(new Date(midnight).getDate() - 6), month: new Date(midnight).setDate(new Date(midnight).getDate() - 29) }[f.since];
  const query = new URLSearchParams(Object.entries({ routine: f.routine, kind: f.kind, provider: f.provider, from, to: f.since === "day" ? new Date(date).setDate(date.getDate() + 1) : null, offset: f.at * PAGE }).filter(([, v]) => v));
  const [fresh, error] = useData(`/runs?${query}`);
  const last = useRef(null);
  if (fresh) last.current = fresh;
  const found = last.current; // keeps the old rows until the new ones are there
  const names = [...new Map([...state.runs.map((r) => [r.routineId, r.routineName]), ...state.routines.map((r) => [r.id, r.name])])].sort((a, b) => a[1].localeCompare(b[1]));
  const tile = (n, label, tone, change) => html`<button class="card tile" onClick=${() => set({ kind: "", since: "", ...change })}><b class=${n ? `status ${tone}` : "soft"}>${n}</b><span class="small soft">${label}</span></button>`;
  return html`<${Head} title="Runs" />
    <div class="tiles">
      ${tile(state.runs.filter((r) => r.status === "running").length, "Running now", "running", { kind: "working" })}
      ${tile(state.waits.length, "Waiting", "waiting", { kind: "working" })}
      ${tile(state.runsToday.finished, "Finished today", "succeeded", { kind: "finished", since: "today" })}
      ${tile(state.runsToday.trouble, "Didn't finish today", "failed", { kind: "trouble", since: "today" })}
    </div>
    <${Waits} waits=${state.waits} />
    <div class="find">
      <select aria-label="Routine" value=${f.routine} onChange=${(e) => set({ routine: e.target.value })}><option value="">Every routine</option>${names.map(([id, name]) => html`<option key=${id} value=${id}>${name}</option>`)}</select>
      <select aria-label="Result" value=${f.kind} onChange=${(e) => set({ kind: e.target.value })}><option value="">Any result</option>${RUN_KINDS.map(([id, name]) => html`<option key=${id} value=${id}>${name}</option>`)}</select>
      <select aria-label="Provider" value=${f.provider} onChange=${(e) => set({ provider: e.target.value })}><option value="">Any provider</option>${providerChoices.filter(([id]) => id !== "auto").map(([id]) => html`<option key=${id} value=${id}>${providerInfo(id).name}</option>`)}</select>
      <select aria-label="When" value=${f.since} onChange=${(e) => set({ since: e.target.value })}><option value="">Any time</option><option value="today">Today</option><option value="week">Last 7 days</option><option value="month">Last 30 days</option>${day && html`<option value="day">${date.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}</option>`}</select>
      ${(f.routine || f.kind || f.provider || f.since) && html`<button class="link small" onClick=${() => set({ routine: "", kind: "", provider: "", since: "" })}>Clear filters</button>`}
    </div>
    ${error ? html`<${Problems} list=${error.problems} />` : !found ? html`<${Missing} />` : html`<div class=${fresh ? "" : "old"}>${found.runs.length || !query.size ? html`<${RunTable} runs=${found.runs} names byDay state=${state} />` : html`<p class="soft">No run fits that.</p>`}
      <${Pager} at=${f.at} size=${PAGE} total=${found.total} set=${(at) => (set({ at }), scrollTo(0, 0))} /></div>`}`;
}

function LogEntry({ e }) {
  const time = new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  let body;
  if (e.kind === "text") body = html`<${Markdown} text=${e.text} />`;
  else if (e.detail) {
    let hint = "";
    if (e.kind === "tool") {
      const input = JSON.parse(e.detail) ?? {};
      hint = [input.commands, input.command, input.file_path, input.url, input.query, input.name, input.files?.map?.((f) => f.path), input.path, input.requests?.map?.((q) => q.url), input.ref, input.text, input.folder, input.pattern, input.note, input.headline, e.text === "Agent" && input.description].flat().filter(Boolean).join(", ");
    }
    body = html`<details><summary class="is-${e.kind}">${e.text}${hint && html` <span class="soft">${hint.slice(0, 160)}</span>`}</summary><pre>${e.detail}</pre></details>`;
  } else body = html`<span class="is-${e.kind}">${e.text}</span>`;
  return html`<li><time>${time}</time>${e.agent ? html`<div class="by-subagent"><div class="small soft">Subagent: ${e.agent}</div>${body}</div>` : html`<div>${body}</div>`}</li>`;
}

/** Every step of a run, with a box to find one. */
function RunLog({ events, working }) {
  const [find, setFind] = useState("");
  const [trouble, setTrouble] = useState(false);
  const shown = events.filter((e) => (!trouble || ["blocked", "error", "asked"].includes(e.kind)) && matches(find, e.text, e.detail, e.agent));
  if (!events.length) return html`<p class="soft">${working ? "Nothing yet." : "This log is gone. Logs are kept for 90 days."}</p>`;
  return html`<div class="find"><input type="search" aria-label="Find a step" placeholder="Find a step" value=${find} onInput=${(e) => setFind(e.target.value)} />
      <label class="small"><input type="checkbox" checked=${trouble} onChange=${(e) => setTrouble(e.target.checked)} /> Only refusals, requests and errors</label></div>
    ${shown.length ? html`<ol class="log">${shown.map((e) => html`<${LogEntry} key=${e.id} e=${e} />`)}</ol>` : html`<p class="soft">No step fits that.</p>`}`;
}

function RunView({ id, state }) {
  const [r, error] = useData(`/runs/${id}`);
  if (!r) return html`<${Missing} error=${error} />`;
  const resend = async () => {
    const run = await act("POST", `/runs/${r.continues}/reply`, { text: r.reply, again: id });
    if (run) go(`/runs/${run.id}`);
  };
  const [startedBy, ...note] = (r.trigger === "agent" && r.cause ? r.cause : "").split("\n");
  const provider = runProvider(r, configuredProvider(r, state));
  const [sent, attached] = bothWays(r.pictures);
  const subagents = r.events.filter((e) => e.kind === "tool" && e.text === "Agent").length;
  const facts = [
    ["Why it ran", startedBy ? html`<a href="#/runs/${startedBy}">${TRIGGER.agent}</a>` : r.trigger === "after" && r.cause ? html`<a href="#/runs/${r.cause}">${TRIGGER.after}</a>` : TRIGGER[r.trigger]],
    ["Started", when(r.createdAt)], ["Took", took(r)],
    ["Provider", html`<${ProviderLabel} provider=${provider} />`], ["Model", r.provider && provider === r.provider && r.model],
    ["Tokens", spent(r)], ["Tool calls", String(r.toolCalls)], ["Subagents", subagents], ["Refused", r.blocked],
  ].filter(([, fact]) => fact);
  return html`<${Head} title=${r.headline ?? r.routineName} back=${[`#/routines/${r.routineId}`, r.routineName]}><${Status} run=${r} />
      ${active(r) ? html`<button class="danger" onClick=${() => act("POST", `/runs/${id}/stop`)}>Stop</button>` : !inChat(r) && r.routineExists && (r.reply ? html`<button onClick=${resend}>Send reply again</button>` : html`<button onClick=${() => startRun(r.routineId)}>Run again</button>`)}
      ${inChat(r) && html`<a class="button main" href="#/chat/${r.thread}">Open the chat</a>`}
    <//>
    <div class="two"><div>
    ${r.reply && html`<div class="card"><div class="small soft">You replied to <a href="#/runs/${r.continues}">an earlier run</a></div>${!isOnlyPictures(r.reply, sent) && html`<div style=${{ whiteSpace: "pre-wrap" }}>${r.reply}</div>`}<${Pictures} list=${sent} label="Pictures you sent" /></div>`}
    ${!r.reply && sent.length > 0 && html`<div class="card"><div class="small soft">Pictures you sent</div><${Pictures} list=${sent} label="Pictures you sent" /></div>`}
    ${r.cause && ["spare", "pc", "github", "web", "update", "discord", "chat"].includes(r.trigger) && html`<details class="small"><summary>What started it</summary><pre>${r.cause}</pre></details>`}
    ${r.cause && ["manual", "idea"].includes(r.trigger) && html`<details class="small"><summary>The idea it was started for</summary><${Markdown} text=${r.cause} /></details>`}
    ${note.length > 0 && html`<details class="small" open><summary>The note it got</summary><${Markdown} text=${note.join("\n")} /></details>`}
    ${r.continuedBy && html`<p class="small">You replied to this. <a href="#/runs/${r.continuedBy.id}">${r.continuedBy.headline ?? "See what it did next"}</a></p>`}
    ${r.status === "waiting" && html`<div class="note">It's waiting for your answer in the <a href="#/inbox">inbox</a>.</div>`}
    ${r.added?.map((n) => html`<details class="small" open><summary>A note that ${n.by} added while it waited</summary><${Markdown} text=${n.text} /></details>`)}
    ${r.status === "queued" && r.wait && html`<div class="note">It ${waitWords(r.wait)}.</div>`}
    ${retrying(r) && html`<div class="note">${r.carryOn ? "It was cut off halfway and carries on where it was." : "It hasn't done anything yet, so it starts from the beginning."} ${!r.thread && html`<button onClick=${() => startRun(r.routineId)}>Try now</button>`}</div>`}
    ${r.error && html`<${Problems} list=${[r.error]} />`}
    ${(r.summary || attached.length > 0) && html`<div class="card">${r.summary && html`<${Markdown} text=${r.summary} />`}<${Pictures} list=${attached} label="Pictures from the agent" /></div>`}
    ${active(r) && !r.summary && html`<p class="soft">Its report comes here once it's done.</p>`}
    ${r.changes && html`<h2>Changes</h2><${Changes} runId=${id} open=${r.changes === "pending"} />`}
    ${!active(r) && html`<${Edits} runId=${id} />`}
    ${!active(r) && !inChat(r) && r.routineExists && html`<${ReplyBox} routineId=${r.routineId} runId=${id} about=${r.headline ?? "your last report"} />`}
    </div><div>
      <dl class="card strip">${facts.map(([name, fact]) => html`<div key=${name}><dt>${name}</dt><dd>${fact}</dd></div>`)}</dl>
      <h2>What happened</h2>
      <${RunLog} events=${r.events} working=${active(r)} />
    </div></div>`;
}

// Settings

function configuredProvider(run, state) {
  const routine = state.routines.find((r) => r.id === run.routineId);
  return routine && !routine.problems.length ? routine.provider ?? state.codex.provider : null;
}

function ProviderLabel({ provider }) {
  const { name, icon } = providerInfo(provider);
  return html`<span class="provider-label"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d=${icon} /></svg> ${name}</span>`;
}
const modelsFor = (provider, { claude, codex, gemini, antigravity }) => provider === "gemini" ? gemini.models : provider === "antigravity" ? antigravity.account.models.filter((m) => m.startsWith("gemini-")) : [...(provider === "codex" ? [] : claude.models), ...(provider === "claude" ? [] : codex.account.models), ...(provider === "auto" && gemini.auto ? gemini.models : [])];

const ModelField = ({ value, set, models, blank, id = "models", hint = "A short name means the newest one of its kind. You can also enter the exact ID of a model." }) => html`<${Field} label="Model" hint=${hint}><input list=${id} value=${value ?? ""} placeholder=${blank} onInput=${(e) => set(e.target.value.trim() || null)} /><datalist id=${id}>${models.map((m) => html`<option value=${m}></option>`)}</datalist><//>`;

const WINDOWS = { five_hour: "5-hour limit", seven_day: "Weekly limit", seven_day_opus: "Weekly limit for Opus", seven_day_sonnet: "Weekly limit for Sonnet" };

/**
 * What was last heard about your plan. It covers everything you do with it. Claude and Codex say it with each answer,
 * and Antigravity in a report, of which "note" says what isn't known and "raw" is the wording.
 */
function PlanCard({ plan, provider, raw }) {
  if (!plan || !(plan.windows.length || plan.blockedUntil || plan.note)) return null;
  const low = (ms) => when(ms).replace(/^(Today|Tomorrow|Yesterday)/, (d) => d.toLowerCase());
  const report = provider === "antigravity";
  return html`<div class="card"><b>Your <${ProviderLabel} provider=${provider} /> plan</b>
    ${plan.windows.map((w, i) => html`<div class="plan" key=${i}><span>${WINDOWS[w.name] ?? w.name.replaceAll("_", " ").replace(/^[a-z]/, (l) => l.toUpperCase())}</span><meter min="0" max="1" low="0.75" high="0.95" optimum="0" value=${w.used} aria-label="How much is used"></meter><span class="small">${Math.round(w.used * 100)}% used, ${w.resetsAt === null ? "no reset time known" : `starts again ${low(w.resetsAt)}`}</span></div>`)}
    ${plan.blockedUntil && html`<div class="small">Used up. Nightshift tries again ${low(plan.blockedUntil)}.</div>`}
    ${plan.note && html`<div class="small">${plan.note}</div>`}
    ${plan.at && html`<div class="small soft">Includes what you use yourself. ${report ? "Checked" : "From the last answer to a routine,"} ${low(plan.at)}${plan.old ? ", so more may be used by now" : ""}.</div>`}
    ${raw && html`<details class="small"><summary>What it said</summary><pre>${raw}</pre></details>`}</div>`;
}

const INSTALL = "irm https://claude.ai/install.ps1 | iex";

function ClaudeAccount({ claude }) {
  const { account: a } = claude;
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ model: claude.model, runsAtOnce: claude.runsAtOnce, dailyTokens: claude.dailyTokens });
  const number = (key, min) => ({ type: "number", min, value: f[key], onInput: (e) => setF({ ...f, [key]: e.target.valueAsNumber }) });
  const look = async () => {
    setBusy(true);
    await act("POST", "/claude/look");
    setBusy(false);
  };
  const signIn = async () => (await act("POST", "/claude/sign-in")) && toast("Sign in in the window that opened. This page notices when it's done.");
  const was = { model: claude.model, runsAtOnce: claude.runsAtOnce, dailyTokens: claude.dailyTokens };
  useUnsaved("Claude", JSON.stringify(f) !== JSON.stringify(was), () => act("PUT", "/claude", f), () => setF(was));
  return html`<h2>Claude</h2>
    <div class="card item"><div>
        <div class="title">${!a.path ? "The Claude CLI isn't on this PC" : a.signedIn ? `Signed in${a.email ? ` as ${a.email}` : ""}` : a.signedIn === false ? "Not signed in" : "Can't tell if it's signed in"}</div>
        <div class="small soft">${a.path
          ? html`${a.plan ? `Plan: ${a.plan}. ` : ""}${a.version ? `Claude CLI ${a.version}` : "Claude CLI"}${a.desktop ? ", from the Claude desktop app" : ""}<br /><code>${a.path}</code>`
          : html`Run this in PowerShell, then press Look again: <code>${INSTALL}</code>`}</div>
        ${a.path && !a.signedIn && html`<div class="small">Opens the CLI's own sign-in in a window. The Claude desktop app has a separate one, so being signed in there isn't enough. Nightshift doesn't see your password or the sign-in itself.</div>`}
      </div>
      <div class="row">${a.path && !a.signedIn && html`<button class="main" onClick=${signIn}>Sign in</button>`}<button disabled=${busy} onClick=${look}>${busy ? "Looking..." : "Look again"}</button></div></div>
    <${PlanCard} plan=${claude.plan} provider="claude" />
    <${ModelField} value=${f.model} set=${(model) => setF({ ...f, model })} models=${claude.models} blank="Whatever your plan starts with" />
    <div class="cols">
      <${Field} label="Runs at the same time" hint="Up to 5"><input ...${number("runsAtOnce", 1)} /><//>
      <${Field} label="Tokens per day" hint=${`For all routines together. 0 for no limit. Today so far: ${count(claude.tokensToday)}.`}><input step="100000" ...${number("dailyTokens", 0)} /><//>
    </div>`;
}

/** For routines that don't pick a provider themselves. */
function WhoWorks({ codex }) {
  const save = (change) => act("PUT", "/providers", { provider: codex.provider, codexModel: codex.codexModel, ...change });
  return html`<h2>Who does the work</h2>
    <${Field} label="Provider" hint="For routines that don't pick one themselves. With Codex, what a routine reads goes to OpenAI instead of Anthropic. Automatic chooses between Claude, Codex and signed-in Antigravity each time a run starts, out of those that can work. Claude goes first while less than 80% of its tightest limit is used, except that a task rated small goes to Antigravity if that's known to have more than 30% left. From then on, or if that isn't known, it goes by the kind of work and how much each has left. A routine with a model of another maker goes by that from the start. The paid Gemini API is only used if you allow that below and none of them can work. The log of each run says who was chosen and why."><select value=${codex.provider} onChange=${(e) => save({ provider: e.target.value })}>${providerChoices.map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select><//>`;
}

/** OpenAI's Codex. */
function CodexAccount({ codex }) {
  const { account: a } = codex;
  const [busy, setBusy] = useState(false);
  const [model, setModel] = useState(codex.codexModel);
  const look = async () => {
    setBusy(true);
    await act("POST", "/codex/look");
    setBusy(false);
  };
  const signIn = async () => (await act("POST", "/codex/sign-in")) && toast("Sign in in the browser that opened. This page notices when it's done.");
  useUnsaved("Codex", model !== codex.codexModel, () => act("PUT", "/providers", { provider: codex.provider, codexModel: model }), () => setModel(codex.codexModel));
  return html`<h2>Codex</h2>
    <div class="card item"><div>
        <div class="title">${!a.path ? "Codex isn't on this PC" : a.signedIn ? `Signed in${a.email ? ` as ${a.email}` : ""}` : a.signedIn === false ? "Not signed in" : "Can't tell if it's signed in"}</div>
        <div class="small soft">${a.path
          ? html`${a.plan ? `Plan: ${a.plan}. ` : ""}${a.version ? `Codex ${a.version}` : "Codex"}<br /><code>${a.path}</code>`
          : "Install OpenAI's Codex CLI or its extension for VS Code, then press Look again."}</div>
        ${a.path && !a.signedIn && html`<div class="small">Opens Codex's own sign-in in a window and your browser. Nightshift has a separate one, so being signed in to Codex elsewhere isn't enough, and your own Codex settings don't change. Nightshift doesn't see your password.</div>`}
      </div>
      <div class="row">${a.path && !a.signedIn && html`<button class="main" onClick=${signIn}>Sign in</button>`}<button disabled=${busy} onClick=${look}>${busy ? "Looking..." : "Look again"}</button></div></div>
    <${PlanCard} plan=${codex.plan} provider="codex" />
    ${codex.provider === "codex" && a.signedIn === false && html`<div class="note bad">Routines can't run on Codex until you've signed in.</div>`}
    <${ModelField} id="codex-models" value=${model} set=${setModel} models=${a.models} blank="Codex's own default" hint="For runs on Codex." />`;
}

const PLACES = [["startup", "Start when I sign in to Windows", "It starts quietly, without opening this page. Routines only run while Nightshift does."], ["menu", "Show it in the Start menu", ""]];

function WindowsSettings({ state }) {
  const [busy, setBusy] = useState(null);
  const place = async (key, on) => {
    setBusy(key);
    await act("PUT", `/shortcuts/${key}`, { on });
    setBusy(null);
  };
  const [found, setFound] = useState(null);
  const check = async () => {
    setFound("busy");
    setFound(await act("POST", "/check-pc"));
  };
  const running = state.runs.filter((r) => ["running", "waiting"].includes(r.status)).length;
  const quit = async () => {
    if (!confirm(`Quit Nightshift? ${running ? `${running === 1 ? "A run" : `${running} runs`} in progress will be cut off. ` : ""}No routine runs until you start it again.`)) return;
    if (await act("POST", "/quit")) window.dispatchEvent(new Event("nightshift-quit"));
  };
  return html`<h2>On this PC</h2>
    ${PLACES.map(([key, label, hint]) => html`<${Check} checked=${busy === key ? !state.shortcuts[key] : state.shortcuts[key]} set=${(on) => place(key, on)} label=${label} hint=${hint} />`)}
    ${state.hasTray && html`<div style=${{ maxWidth: "320px", marginTop: "14px" }}><${Field} label="Show a notification"><select value=${state.notifyMe} onChange=${(e) => act("PUT", "/notify-me", { when: e.target.value })}><option value="needed">When something needs me</option><option value="all">For everything in my inbox</option><option value="off">Never</option></select><//></div>`}
    <div class="row"><button disabled=${found === "busy"} onClick=${check}>${found === "busy" ? "Checking..." : "Check this PC"}</button><button onClick=${quit}>Quit Nightshift</button><span class="small soft">Version ${state.version}</span></div>
    ${Array.isArray(found) && html`<div class="card found" role="status">${found.map((f) => html`<div><b>${f.name}</b> <span class="status ${f.ok ? "succeeded" : f.ok === null ? "" : "failed"}">${f.ok ? "Works" : f.ok === null ? "Not here" : "Doesn't work"}</span><div class="small soft">${f.text}</div></div>`)}</div>`}`;
}

const STAGES = { checking: "Running its tests. That can take a few minutes, and routines go on meanwhile.", waiting: "Tested. It's installed as soon as no routine is running.", installing: "Installing. Nightshift stops for a moment, and this page comes back by itself." };

function UpdateSettings({ version, handoff, routines }) {
  const from = routines.find((r) => r.id === handoff.from);
  const to = routines.find((r) => r.id === handoff.to);
  const [u, error] = useData("/update");
  const [folder, setFolder] = useState(null);
  const [busy, setBusy] = useState(false);
  if (!u) return html`<h2>Updates</h2><${Missing} error=${error} />`;
  const install = async () => {
    if (u.older && !confirm(`Go back to version ${u.version}? You have ${version}, so this undoes an update. To keep both, merge the newest version into the source folder first.`)) return;
    setBusy(true);
    await act("POST", u.older ? "/update?older=yes" : "/update");
    setBusy(false);
  };
  const save = async () => (await act("PUT", "/update/source", { folder })) && (setFolder(null), toast("Saved."));
  const takeOut = async (p) => confirm(`Take pull request #${p.number} out of the line? To take it in after all, a routine has to ask you again.`) && (await act("POST", "/update/pulls/take-out", { number: p.number, sha: p.sha })) && toast("Taken out.");
  const n = u.files.length;
  return html`<h2>Updates</h2>
    <div class="card item"><div>
        <div class="title">${u.stage ? "Updating" : u.problem ? "Can't update from here" : u.older ? "The source folder is older" : n ? `Version ${u.version} is ready to install` : "Up to date"}</div>
        <div class="small soft">${u.taking ? `Taking in pull request #${u.taking.number} by ${u.taking.author}. ` : ""}${u.stage ? STAGES[u.stage] : (u.problem ?? (u.older ? `You have ${version}, and the source folder has ${u.version}. Installing that would undo an update. Merge the newest version into the source folder before you install from it again.` : n ? `You have ${version}. ${n} file${n === 1 ? " is" : "s are"} different in the source folder.` : `Version ${version}, the same as in the source folder.`))}</div>
        ${n > 0 && !u.stage && html`<details class="small"><summary>Which files</summary>${u.files.map((f) => html`<div><code>${f}</code></div>`)}</details>`}
      </div>
      ${n > 0 && !u.stage && html`<button class=${u.older ? "" : "main"} disabled=${busy} onClick=${install}>${busy ? "Starting..." : u.older ? "Install older version" : "Install"}</button>`}</div>
    <${ReleaseCheck} releases=${u.releases} version=${version} busy=${!!u.stage} />
    ${u.own && (u.own.length
      ? html`<details class="small"><summary>This version has changes of your own in ${u.own.length} file${u.own.length === 1 ? "" : "s"}, merged with the release</summary>${u.own.map((f) => html`<div><code>${f}</code></div>`)}</details>`
      : html`<p class="small soft">This version is the same as the release, with no changes of your own left.</p>`)}
    ${u.pulls.length > 0 && html`<h3>Pull requests in line</h3>
      <p class="small soft">You said yes to these. Each gets in by itself when its turn comes, and is checked again then.</p>
      ${u.pulls.map((p) => html`<div class="card item" key=${p.sha}><div>
          <div class="title">#${p.number} ${p.title}</div>
          <div class="small soft">By ${p.author}, commit <code>${p.sha.slice(0, 7)}</code>. ${p.state}</div>
        </div><button aria-label=${`Take out pull request #${p.number}`} onClick=${() => takeOut(p)}>Take out</button></div>`)}`}
    <${Check} checked=${u.fixes} set=${(on) => act("PUT", "/update/fixes", { on })} label="Start a routine when an update fails, to fix it" hint="The routine that sent the update, or one that may update Nightshift if you started it. It tries at most 3 times in a row, and uses tokens like any other run." />
    ${(handoff.unlimited || (from && to)) && html`<${Check} checked=${handoff.unlimited} set=${(on) => act("PUT", "/update/development-handoff", { on })} label="Remove the 24-hour start cap for the development handoff" hint=${`${from?.name ?? handoff.from} can start ${to?.name ?? handoff.to} beyond six starts in 24 hours. This still requires permission to start the routine.`} />`}
    <${Field} label="Source folder" hint="New versions come from here. Leave empty for the folder Nightshift was installed from."><input class="mono" value=${folder ?? u.source ?? ""} onInput=${(e) => setFolder(e.target.value)} /><//>
    ${folder !== null && html`<div class="row"><button onClick=${save}>Save folder</button><button onClick=${() => setFolder(null)}>Cancel</button></div>`}
    <${RoleSettings} standing=${u.standing} />
    <${ReleaseSettings} releases=${u.releases} held=${u.held} busy=${!!u.stage} />`;
}

const ROLES = [
  ["use", "Only use it", "It gets new versions from someone else, or from the source folder. Its routines can't publish releases."],
  ["contributor", "Contributor", "You work on Nightshift and send your changes to the main repository as pull requests from your fork. Its routines can't publish releases or merge there."],
  ["main", "Main", "New versions are made here. Routines can publish them, and with your yes they take in pull requests from others. One repository has one main Nightshift."],
];

/** What this Nightshift is for. Nobody but you can set it. */
function RoleSettings({ standing: s }) {
  const [role, setRole] = useState(null);
  const [repo, setRepo] = useState(null);
  const [fork, setFork] = useState(null);
  const [busy, setBusy] = useState(false);
  const chosen = role ?? s.role;
  const contributor = chosen === "contributor";
  const mainRepo = repo ?? s.repo ?? (!chosen || chosen === "use" ? "" : contributor ? s.upstream : s.suggested);
  const name = mainRepo.trim();
  // A contributor's source folder is usually a clone of the fork.
  const ownCopy = fork ?? s.fork ?? (s.origin && s.origin.toLowerCase() !== name.toLowerCase() ? s.origin : "");
  const own = ownCopy.trim();
  const changed = chosen && (chosen !== s.role || name !== (s.repo ?? "") || (contributor && own !== (s.fork ?? "")));
  const clear = () => (setRole(null), setRepo(null), setFork(null));
  const save = async () => {
    setBusy(true);
    if (await act("PUT", "/update/role", { role: chosen, repo: name, ...(contributor && { fork: own }) })) clear(), toast("Saved.");
    setBusy(false);
  };
  return html`<h3>What this Nightshift is for</h3>
    ${!s.role && html`<div class="note">Not chosen yet, so everything works as before. Pull requests from others can only be taken in once this is the main one.</div>`}
    <${Field} label="This Nightshift is" hint=${ROLES.find(([v]) => v === chosen)?.[2] ?? "Agents can see this, but not change it."}><select value=${chosen ?? ""} onChange=${(e) => setRole(e.target.value)}>${!s.role && html`<option value="" disabled>Choose</option>`}${ROLES.map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select><//>
    ${chosen && chosen !== "use" && html`<${Field} label="Main repository" hint="On GitHub, where the versions come from."><input class="mono" autocomplete="off" value=${mainRepo} placeholder="owner/repository" onInput=${(e) => setRepo(e.target.value)} /><//>`}
    ${contributor && html`<${Field} label="Your fork" hint="Your own copy of the main repository on GitHub. Your branches go there, and pull requests come from it."><input class="mono" autocomplete="off" value=${ownCopy} placeholder="you/repository" onInput=${(e) => setFork(e.target.value)} /><//>`}
    ${contributor && s.role === "contributor" && !s.fork && html`<div class="note">Your fork isn't saved yet. Enter or check its name and press Save, so routines open pull requests from it. Until then everything works as before.</div>`}
    ${changed && html`<div class="row"><button class="main" disabled=${busy || (chosen !== "use" && !name) || (contributor && !own)} onClick=${save}>${busy ? "Saving..." : "Save"}</button><button onClick=${clear}>Cancel</button></div>`}`;
}

/** Looks for a release when you say so, also if that's not done by itself. What's found is only installed once you press that too. */
function ReleaseCheck({ releases: r, version, busy }) {
  const [at, setAt] = useState("");
  const look = async (install) => {
    setAt(install ? "install" : "look");
    await act("POST", "/update/releases/check", install ? { install } : {});
    setAt("");
  };
  const install = () => confirm(`Install version ${r.found} from ${r.repo}? It takes the place of version ${version}. Changes you've made to Nightshift yourself are merged with it. Your routines, settings and history stay.`) && look(r.found);
  return html`<div class="card item"><div>
      <div class="title">${r.found ? `Version ${r.found} is out` : "New versions on GitHub"}</div>
      <div class="small ${r.last && !r.last.ok ? "" : "soft"}" role="status">${!r.repo ? "Enter a repository under From GitHub to get its releases." : r.last ? `${r.last.ok ? "" : "The last check didn't work. "}${r.last.text} Checked ${when(r.last.at).replace(/^(Today|Yesterday)/, (d) => d.toLowerCase())}.` : `It hasn't looked at ${r.repo} yet.`}</div>
    </div>
    <div class="row">${r.found && !busy && html`<button class="main" disabled=${!!at} onClick=${install}>${at === "install" ? "Starting..." : `Install ${r.found}`}</button>`}<button disabled=${!!at || busy || !r.repo} onClick=${() => look()}>${at === "look" ? "Checking..." : "Check for updates"}</button></div></div>`;
}

/** Updates from what someone published on GitHub, instead of from a folder on this PC. */
function ReleaseSettings({ releases: r, held, busy }) {
  const replace = async () => confirm(`Replace your own changes with version ${held.version}? What you changed in the installed Nightshift is gone once it's installed. Your source folder, routines, settings and history stay.`) && (await act("POST", "/update/releases/replace", { version: held.version })) && toast("It gets the release now.");
  const [repo, setRepo] = useState(null);
  const name = (repo ?? r.repo).trim();
  const [, setTries] = useState(0);
  const save = async (on) => {
    if (await act("PUT", "/update/releases", { on, repo: name })) setRepo(null), toast(on ? "Saved. It looks for a release now." : "Saved.");
    else setTries((n) => n + 1); // drawn again, so the box shows what's saved and not what was clicked
  };
  return html`<h3>From GitHub</h3>
    <${Field} label="Repository" hint="Its releases are what you'd get, so only enter one whose owner you trust to run code on this PC. It has to be public."><input class="mono" autocomplete="off" value=${repo ?? r.repo} placeholder="owner/repository" onInput=${(e) => setRepo(e.target.value)} /><//>
    ${repo !== null && repo.trim() !== r.repo && html`<div class="row"><button onClick=${() => save(r.on && !!name)}>Save repository</button><button onClick=${() => setRepo(null)}>Cancel</button></div>`}
    <${Check} checked=${r.on} set=${save} label="Update from GitHub releases" hint="Looks for a new release every 6 hours, tests it and installs it once no routine is running. Your routines, settings and history stay. Changes you've made to Nightshift yourself and installed are merged with the release. If they conflict, nothing is installed and your inbox says which files." />
    ${r.on && r.failed && !busy && html`<div class="row"><button onClick=${async () => (await act("POST", "/update/releases/retry")) && toast("It looks for the release now.")}>Try version ${r.failed} again</button>${held && html`<button onClick=${replace}>Replace my changes with the release</button>`}</div>`}`;
}

/** A token goes in, and never comes back out. */
function Token({ label, hint, path, has }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (value) => {
    setBusy(true);
    if (await act("PUT", path, { token: value })) setToken(""), toast(value ? "Saved." : "Removed.");
    setBusy(false);
  };
  return html`<${Field} label=${label} hint=${hint}><input type="password" autocomplete="off" value=${token} placeholder=${has ? "Saved. Enter another one to replace it." : ""} onInput=${(e) => setToken(e.target.value)} /><//>
    <div class="row"><button disabled=${busy || !token.trim()} onClick=${() => save(token)}>${busy ? "Saving..." : "Save token"}</button>${has && html`<button disabled=${busy} onClick=${() => confirm("Remove the token from Nightshift?") && save("")}>Remove</button>`}</div>`;
}

const DISCORD = { off: ["Off", ""], connecting: ["Connecting", "waiting"], online: ["Connected", "succeeded"], failed: ["Doesn't work", "failed"] };

/** The one Discord account the bot listens to. */
function DiscordUser({ user }) {
  const [id, setId] = useState(null);
  const [busy, setBusy] = useState(false);
  const save = async (value) => {
    setBusy(true);
    if (await act("PUT", "/discord/user", { id: value })) setId(null), toast(value ? "Saved. Check that the name above is yours." : "Saved. It listens to the account that made the bot.");
    setBusy(false);
  };
  return html`<${Field} label="Your Discord user ID" hint="The only account the bot listens and writes to. Leave it empty for the account that made the bot. To find it, turn on Developer Mode in Discord under Settings, Advanced, then right-click your name and press Copy User ID. Never enter your account's token here."><input class="mono" inputmode="numeric" autocomplete="off" value=${id ?? user} placeholder="The account that made the bot" onInput=${(e) => setId(e.target.value)} /><//>
    ${id !== null && html`<div class="row"><button disabled=${busy} onClick=${() => save(id.trim())}>${busy ? "Saving..." : "Save ID"}</button><button onClick=${() => setId(null)}>Cancel</button></div>`}`;
}

/** The server that gets the log, and that routines may change if you let them. */
function DiscordServer({ discord: s }) {
  const [servers, setServers] = useState(null);
  const [problem, setProblem] = useState(null);
  const [id, setId] = useState(null);
  const [busy, setBusy] = useState(false);
  const look = () => api("GET", "/discord/servers").then((r) => (setServers(r.servers), setProblem(null)), (e) => setProblem((e.problems ?? [e.message]).join(" ")));
  useEffect(() => void look(), []);
  const use = async (value) => {
    setBusy(true);
    if (await act("PUT", "/discord/server", { id: value })) setId(null), toast(value ? "The log goes there from now on." : "The log is off.");
    setBusy(false);
  };
  const chosen = id ?? s.server?.id ?? "";
  const picked = servers?.find((x) => x.id === chosen);
  return html`<h3>Your server</h3>
    <p class="small">One server gets a log of every run in a channel of its own. Your direct messages then only get what's important or needs you. Routines with <b>Your Discord server</b> turned on, such as Ask Claude, can also change that server. They ask you before they delete anything.</p>
    ${problem && html`<p class="small">${problem}</p>`}
    ${s.logProblem && html`<div class="note">${s.logProblem}</div>`}
    <${Field} label="Server"><select value=${chosen} disabled=${!servers} onChange=${(e) => setId(e.target.value)}><option value="">None</option>${(servers ?? (s.server ? [s.server] : [])).map((x) => html`<option key=${x.id} value=${x.id}>${x.name}</option>`)}</select><//>
    ${picked && !picked.full && html`<p class="small">${picked.may ? "The bot can keep the log there, but can't change everything." : "The bot may not do anything there yet."} This makes it an administrator of that server: <a href=${picked.link} target="_blank" rel="noreferrer">Let it manage ${picked.name}</a>. Then <button onClick=${look}>Look again</button></p>`}
    ${(id !== null || s.logProblem) && html`<div class="row"><button disabled=${busy || (!!chosen && !picked?.may)} onClick=${() => use(chosen)}>${busy ? "Saving..." : "Save server"}</button>${id !== null && html`<button onClick=${() => setId(null)}>Cancel</button>`}</div>`}
    ${s.server && !s.logProblem && html`<${Check} checked=${s.board} set=${async (on) => (await act("PUT", "/discord/board", { on })) && toast(on ? "It's pinned in the log's channel." : "The overview is gone.")} label="Keep a live overview pinned in the log's channel" hint="One message that Nightshift keeps up to date: what's running, what waits for you, what comes next, the latest results and how much of your plans is used. It uses no tokens and doesn't notify you when it changes." />`}`;
}

/** The channel where you can chat with the agent without a command. */
function DiscordChat({ discord: s }) {
  const [channels, setChannels] = useState(null);
  const [problem, setProblem] = useState(null);
  const [id, setId] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => void api("GET", "/discord/channels").then((r) => setChannels(r.channels), (e) => setProblem((e.problems ?? [e.message]).join(" "))), []);
  const use = async (value) => {
    setBusy(true);
    if (await act("PUT", "/discord/chat", { id: value })) setId(null), toast(value ? "Saved. It starts listening there in a few seconds." : "It doesn't listen in a channel any more.");
    setBusy(false);
  };
  const allow = async () => {
    setBusy(true);
    if (await act("POST", "/discord/chat/reading")) toast("Turned on. It starts listening in a few seconds.");
    setBusy(false);
  };
  const saved = s.chatChannel;
  const all = channels ?? (saved ? [saved] : []);
  const gone = channels && saved && !channels.some((x) => x.id === saved.id);
  return html`<h3>Chat in a channel</h3>
    <p class="small">In this channel you can write without a command. Each message there starts a thread, which is a conversation that the agent remembers. It has the rules of the Ask Claude routine, and asks in the thread before it does something that needs your yes. Whoever can see the channel can read along, but it only answers you.</p>
    ${problem && html`<p class="small">${problem}</p>`}
    ${gone && html`<div class="note">#${saved.name} isn't there any more. Pick another channel.</div>`}
    ${s.chat === "unread" && html`<div class="note">Discord doesn't let the bot read messages in your server yet, so it can't answer there. Everything else works. <button disabled=${busy} onClick=${allow}>Turn it on</button> Or do it yourself: on <a href="https://discord.com/developers/applications" target="_blank" rel="noreferrer">Discord's developer page</a>, pick the bot, open Bot, turn on <b>Message Content Intent</b> and save.</div>`}
    <${Field} label="Channel"><select value=${id ?? saved?.id ?? ""} disabled=${!channels} onChange=${(e) => setId(e.target.value)}><option value="">None</option>${all.map((x) => html`<option key=${x.id} value=${x.id}>#${x.name} (${x.serverName})</option>`)}</select><//>
    ${id !== null && html`<div class="row"><button disabled=${busy} onClick=${() => use(id)}>${busy ? "Saving..." : "Save channel"}</button><button onClick=${() => setId(null)}>Cancel</button></div>`}`;
}

/** When it sends: always, or only while you're away from this PC. */
function DiscordAway({ discord: s, save }) {
  const [minutes, setMinutes] = useState(null);
  const now = {
    here: "Right now you count as at this PC, so messages wait.",
    away: "Right now you count as away, so messages go out.",
    soon: "It's finding out whether you're at this PC. That takes a few seconds.",
    unknown: `It can't tell whether you're at this PC right now, so everything is sent.${s.presenceProblem ? ` ${s.presenceProblem}` : ""}`,
  }[s.presence];
  return html`<${Check} checked=${s.onlyAway} set=${(onlyAway) => save({ onlyAway })} label="Only send while I'm away from this PC" hint="At the PC you get the Windows notification, as set under On this PC. If you leave before you've read or answered something, it's sent then. What you ask for on Discord is always answered there." />
    ${s.onlyAway && html`<div style=${{ maxWidth: "320px", marginTop: "14px" }}><${Field} label="Away after" hint="Minutes without keyboard or mouse, from 1 to 240. A locked PC counts as away at once."><input type="number" min="1" max="240" value=${minutes ?? s.awayMinutes} onInput=${(e) => setMinutes(e.target.value)} /><//></div>
      ${minutes !== null && html`<div class="row"><button onClick=${async () => (await save({ awayMinutes: Number(minutes) })) && (setMinutes(null), toast("Saved."))}>Save minutes</button><button onClick=${() => setMinutes(null)}>Cancel</button></div>`}
      ${now && html`<p class="small ${s.presence === "unknown" ? "" : "soft"}" role="status">${now}</p>`}`}`;
}

function DiscordSettings({ discord: s }) {
  const save = (change) => act("PUT", "/discord", { when: s.when, control: s.control, onlyAway: s.onlyAway, awayMinutes: s.awayMinutes, ...change });
  const test = async () => (await act("POST", "/discord/test")) && toast("Sent. Look at your direct messages.");
  const [word, tone] = DISCORD[s.status];
  return html`<h2>Discord</h2>
    <p class="small">Get your inbox as direct messages from a bot of your own, and start, answer and reply from your phone. What it sends you passes through Discord, including reports, commands and changes to your files.</p>
    ${s.hasToken && html`<div class="card item"><div><div class="title">${s.bot ?? "Your bot"}</div><div class="small soft">${s.owner ? `Only listens to ${s.owner}` : "Doesn't listen to anyone yet"}</div>${s.slash === "on" && html`<div class="small soft">Type / in its direct messages to see what it can do.</div>`}${s.slash === "taken" && html`<div class="small">This bot already has slash commands from another program, so Nightshift left them alone. Typed commands work. For slash commands, use a new bot.</div>`}${s.problem && html`<div class="small">${s.problem}</div>`}</div><div class="row"><span class="status ${tone}">${word}</span>${s.invite && html`<a class="button" href=${s.invite} target="_blank" rel="noreferrer">Add it to a server</a>`}${s.status === "online" && html`<button onClick=${test}>Send a test</button>`}</div></div>`}
    ${!s.hasToken && html`<ol class="small"><li>On <a href="https://discord.com/developers/applications" target="_blank" rel="noreferrer">Discord's developer page</a>, press New Application and give it a name.</li><li>Under Bot, press Reset Token, copy the token and save it here. The bot needs no special intents, unless you want to chat with it in a channel.</li><li>Press Add it to a server, which appears here then, and pick any server of yours. Discord only lets a bot write to people it shares a server with.</li></ol>`}
    <${Token} label="Bot token" hint="Windows encrypts it for your account on this PC. Use a new bot, not one that does something else." path="/discord/token" has=${s.hasToken} />
    <div style=${{ marginTop: "14px" }}><${DiscordUser} user=${s.user} /></div>
    ${s.hasToken && html`<div class="cols" style=${{ marginTop: "14px" }}><${Field} label="What it sends"><select value=${s.when} onChange=${(e) => save({ when: e.target.value })}><option value="needed">What needs me, problems and briefs</option><option value="all">Everything in my inbox</option></select><//></div>
      <${DiscordAway} discord=${s} save=${save} />
      <${Check} checked=${s.control} set=${(control) => save({ control })} label="I can start, answer and reply there" hint="Whoever gets into your Discord account can then do that too. Turn on two-factor sign-in there. If this is off, it only tells you things." />`}
    ${s.status === "online" && html`<${DiscordServer} discord=${s} /><${DiscordChat} discord=${s} />`}`;
}

/** For a server on the internet, which can't reach this PC: Nightshift asks it over SSH. */
function LinuxServer({ publicKey, folder }) {
  const [address, setAddress] = useState("");
  const [port, setPort] = useState(22);
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    if (await act("POST", "/remotes", { address: address.trim(), port })) setAddress(""), toast("Connected.");
    setBusy(false);
  };
  return html`<div class="card"><b>Watch bots on a Linux server</b><p class="small">For bots that run with pm2. Nightshift asks the server every 5 minutes over SSH, with a key of its own that can only run the script that looks. Nothing on this PC is opened for it.</p>
    ${!publicKey ? html`<button onClick=${() => act("POST", "/remotes/key")}>Make the key</button>` : html`<ol class="small"><li>Copy <code>${folder}\\linux.mjs</code> to a folder on the server where it can stay.</li><li>In that folder, as the user the bots run under, run this command. It watches everything pm2 runs then. To watch only some, add their names at the end.<${Copy} text=${`node linux.mjs --allow "${publicKey}"`} label="Command for the server" /></li><li>Enter the server here.</li></ol>
      <div class="cols"><${Field} label="Address"><input class="mono" value=${address} placeholder="user@server" onInput=${(e) => setAddress(e.target.value)} /><//><${Field} label="SSH port"><input type="number" min="1" value=${port} onInput=${(e) => setPort(e.target.valueAsNumber)} /><//></div>
      <button disabled=${busy || !address.trim()} onClick=${add}>${busy ? "Asking it..." : "Connect"}</button>`}</div>`;
}

function GitHubSettings({ github }) {
  return html`<h2>GitHub</h2>
    <p class="small">Nightshift uses your token for GitHub triggers and, if enabled, repository management. Make a <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">fine-grained token</a> for the repositories you need. Give it read access for triggers and the permissions needed for any management operations you want. Routines never get to see it.${github.login ? ` Now used: the token of ${github.login}.` : ""}</p>
    <${Token} label="GitHub token" path="/github/token" has=${github.hasToken} />
    <${Check} checked=${github.management} set=${(on) => act("PUT", "/github/management", { on })} label="Allow routines to manage GitHub repositories" hint="Each routine needs its own repository grant." />
    <${GitHubPeople} on=${github.trust} hasToken=${github.hasToken} />`;
}

/** Whose words on GitHub an AI may read, for each repository. */
function GitHubPeople({ on, hasToken }) {
  const [repos, setRepos] = useState(null);
  const [names, setNames] = useState({});
  const [extra, setExtra] = useState("");
  const [busy, setBusy] = useState(false);
  const load = async () => {
    const r = await act("GET", "/github/people");
    if (r) setRepos(r.repos);
  };
  useEffect(() => void load(), []);
  const change = async (repo, person, to) => {
    const r = await act("PUT", "/github/people", { repo, ...person, to });
    await load();
    return r;
  };
  const trust = async (repo, name) => {
    setBusy(true);
    const a = await act("GET", `/github/account/${encodeURIComponent(name.trim().replace(/^@/, ""))}`);
    if (a && confirm(`Trust ${a.login}${a.bot ? ", which isn't a person's account" : ""}${a.since ? `, on GitHub since ${new Date(a.since).toLocaleDateString()}` : ""}? Your routines can then read what they write in ${repo}. It allows nothing else.`) && (await change(repo, { login: a.login, id: a.id }, "trust"))) {
      setNames((n) => ({ ...n, [repo]: "" }));
      toast(`${a.login} is trusted in ${repo}.`);
    }
    setBusy(false);
  };
  const turn = async (to) => (to || confirm("Let routines read what anyone writes on GitHub? Strangers can use that to try to mislead them.")) && act("PUT", "/github/trust", { on: to });
  const link = (login) => html`<a href="https://github.com/${login.replace(/\[bot\]$/, "")}" target="_blank" rel="noreferrer">${login}</a>`;
  const all = repos && [...repos, ...(/^[\w-]+\/[\w.-]+$/.test(extra.trim()) && !repos.some((r) => r.repo.toLowerCase() === extra.trim().toLowerCase()) ? [{ repo: extra.trim(), people: [], suggested: [] }] : [])];
  return html`<h3>People your routines may read</h3>
    <p class="small">What people write on GitHub can try to mislead an AI. With this on, Nightshift leaves out everything from people you haven't trusted before a routine sees it: issues, pull requests, comments, reviews, file names, commits and build logs. Your own account always counts.</p>
    ${on === null && html`<div class="note">This isn't on yet, because your routines read GitHub already. Trust the people you work with first, then turn it on.</div>`}
    <${Check} checked=${on === true} set=${turn} label="Only let routines read people I trust" hint="A trusted person can still pass on something harmful, so give these routines few permissions." />
    <p class="small"><b>What this doesn't cover:</b> a routine that may open github.com, use the browser or run <code>git</code> or <code>gh</code> can still read everyone there.</p>
    ${on && !hasToken && html`<div class="note bad">Without a token Nightshift can't check who edited a text, so routines don't start on GitHub news. Save one above.</div>`}
    ${all?.map(({ repo, people, suggested }) => html`<div class="card" key=${repo}><b>${repo}</b>
      ${!people.length && html`<p class="small soft">Nobody is trusted here yet.</p>`}
      ${people.map((p) => html`<div class="item" key=${p.id}><div>${link(p.login)}</div><button aria-label="Remove ${p.login}" onClick=${() => change(repo, { login: p.login, id: p.id }, "remove")}>Remove</button></div>`)}
      ${suggested.length > 0 && html`<p class="small" style=${{ margin: "12px 0 4px" }}><b>Suggested people</b><br /><span class="soft">They aren't trusted until you say so.</span></p>
        ${suggested.map((p) => html`<div class="item" key=${p.login}><div>${link(p.login)}<div class="small soft">${p.did}</div></div><div class="row"><button disabled=${busy} aria-label="Trust ${p.login}" onClick=${() => trust(repo, p.login)}>Trust</button><button aria-label="Ignore ${p.login}" onClick=${() => change(repo, { login: p.login }, "ignore")}>Ignore</button></div></div>`)}`}
      <div class="row" style=${{ marginTop: "12px" }}><input class="mono" style=${{ flex: "1 1 160px", width: "auto", minWidth: 0 }} aria-label="GitHub name to trust in ${repo}" placeholder="GitHub name" autocomplete="off" value=${names[repo] ?? ""} onInput=${(e) => setNames({ ...names, [repo]: e.target.value })} /><button disabled=${busy || !names[repo]?.trim()} onClick=${() => trust(repo, names[repo])}>Add</button></div></div>`)}
    ${repos && html`<${Field} label="Another repository" hint="Repositories that your routines use are listed by themselves."><input class="mono" value=${extra} placeholder="owner/repository" autocomplete="off" onInput=${(e) => setExtra(e.target.value)} /><//>`}`;
}

function DeviceSettings({ network }) {
  return html`<h2>Other devices</h2>
    <${Check} checked=${network.on} set=${(on) => act("PUT", "/network", { on })} label="Let other devices on my network reach Nightshift" hint=${`They can only start routines that have an address for that, and report how a PC is doing. This page stays closed to them. It uses port ${network.port}, and Windows may ask whether to allow it: allow it for private networks only.`} />
    ${network.problem && html`<${Problems} list=${[network.problem]} />`}
    ${network.code && html`<div class="card"><b>Watch another Windows PC</b><p class="small">Copy the folder <code>${network.folder}</code> to that PC and run <code>connect.cmd</code> there with this code. It only looks at the programs named in its <code>watch.json</code>, and you hear about it when one stops working.</p><${Copy} text=${network.code} label="Connection code" /></div>`}
    <${LinuxServer} publicKey=${network.key} folder=${network.folder} />
    ${network.servers.map((s) => html`<div class="card" key=${s.name}><div class="item"><div><div class="title">${s.name}</div><div class="small soft">Last heard ${when(s.heardAt).replace(/^(Today|Yesterday)/, (d) => d.toLowerCase())}${s.address ? `, over SSH from ${s.address}` : ""}</div>${s.trouble && html`<div class="small">${s.trouble}</div>`}</div><div class="row">${s.lost && html`<span class="status failed">Quiet</span>`}<button onClick=${() => confirm(`Forget ${s.name}? ${s.address ? "Nightshift stops asking it." : "It comes back if it reports again."}`) && act("DELETE", `/servers/${encodeURIComponent(s.name)}`)}>Forget</button></div></div>
      ${s.checks.map((c) => html`<div class="check" key=${c.name}><b>${c.name}</b> <span class="status ${s.lost ? "" : c.ok ? "succeeded" : "failed"}">${s.lost ? "Unknown" : c.ok ? "Works" : "Problem"}</span><div class="small soft">${c.text}</div></div>`)}</div>`)}`;
}

const INSTALL_AGY = "irm https://antigravity.google/cli/install.ps1 | iex";

/** Google's own program, on your Google plan. */
function AntigravityAccount({ antigravity: s, chosen }) {
  const { account: a } = s;
  const [busy, setBusy] = useState(false);
  const [model, setModel] = useState(s.model);
  const look = async () => {
    setBusy(true);
    await act("POST", "/antigravity/look");
    setBusy(false);
  };
  useUnsaved("Antigravity", model !== s.model, () => act("PUT", "/antigravity", { model }), () => setModel(s.model));
  const signIn = async () => (await act("POST", "/antigravity/sign-in")) && toast("Sign in with Google in the browser that opened. This page notices when it's done.");
  return html`<h2>Antigravity</h2>
    <p class="small">Runs routines with Google's Antigravity CLI on your own Google plan, without an API key. What a routine reads then goes to Google.</p>
    <div class="card item"><div>
        <div class="title">${!a.path ? "The Antigravity CLI isn't on this PC" : a.signedIn ? "Signed in with Google" : a.signedIn === false ? "Not signed in" : "Can't tell if it's signed in"}</div>
        <div class="small soft">${a.path
          ? html`${a.version ? `Antigravity CLI ${a.version}` : "Antigravity CLI"}<br /><code>${a.path}</code>`
          : html`Run this in PowerShell, then press Look again: <code>${INSTALL_AGY}</code>`}</div>
        ${a.path && !a.signedIn && html`<div class="small">Opens Antigravity's own sign-in in a window and your browser. It's for Nightshift only, so you also need it if you've already signed in to <code>agy</code> yourself. Nightshift doesn't see your password or the sign-in itself.</div>`}
      </div>
      <div class="row">${a.path && !a.signedIn && html`<button class="main" onClick=${signIn}>Sign in with Google</button>`}<button disabled=${busy} onClick=${look}>${busy ? "Looking..." : "Look again"}</button></div></div>
    ${chosen && a.signedIn === false && html`<div class="note bad">Routines can't run on Antigravity until you've signed in.</div>`}
    ${a.problem && html`<div class="note bad">${a.problem}</div>`}
    ${s.model && a.models.length > 0 && !a.models.includes(s.model) && html`<div class="note">Your account doesn't offer the model <code>${s.model}</code>, so runs use Antigravity's own default. Pick another one below, or leave it empty.</div>`}
    <${PlanCard} plan=${s.limits} provider="antigravity" raw=${a.usage} />
    ${a.signedIn && html`
      <${ModelField} id="antigravity-models" value=${model} set=${setModel} models=${a.models} blank="Antigravity's own default" hint="For runs on Antigravity. A routine's own model only counts there if it starts with gemini-." />
      <p class="small soft">Pick Antigravity directly, or let Automatic use it: first for a task that's rated small, if more than 30% is left of each limit, and otherwise when Claude has used 80% or more of a limit and Antigravity has more room, or when Claude and Codex can't work. Automatic goes by the limits above and asks for a new report when the last one is older than 10 minutes. Look again does that too. If the report can't be read, Antigravity's room counts as unknown. Plan left over still needs a provider that reports comparable quota windows. AI credits are switched off for these runs, so they only use what your plan includes.</p>`}`;
}

function GeminiAccount({ g }) {
  const [model, setModel] = useState(g.model);
  const [auto, setAuto] = useState(g.auto);
  useUnsaved("Gemini", model !== g.model || auto !== g.auto, () => act("PUT", "/gemini", { model, auto }), () => (setModel(g.model), setAuto(g.auto)));
  return html`<h2>Gemini</h2>
    <${Token} label="Google AI Studio API key" path="/gemini/token" has=${g.has}
      hint="Use a key restricted to the Gemini API. Windows encrypts it for this account. Saving checks available models and turns off automatic fallback. Google receives prompts, conversation history and tool results on Gemini runs. Charges may apply." />
    ${g.has && html`<button onClick=${() => act("POST", "/gemini/look")}>Refresh models</button>
      <${ModelField} id="gemini-models" value=${model} set=${setModel} models=${g.models} blank="Choose a model" hint="Choose a text model with function calling." />
      <label><input type="checkbox" checked=${auto} onChange=${e => setAuto(e.target.checked)} /> Allow Automatic to use the paid Gemini API when Claude, Codex, and Antigravity are unavailable or at their limits</label>
      <div class="small">Google reports tokens per run. No remaining plan percentage is available. Plan left over cannot start Gemini runs.</div>
      ${g.plan?.blockedUntil && html`<div class="note">Gemini quota reached. Retry ${when(g.plan.blockedUntil)}.</div>`}`}`;
}

/** Every part of Settings: the section it's in, its heading, and other words you might look for. */
const SETTINGS = [
  ["general", "General", [["about", "About you", "what every routine should know role projects"], ["brief", "Morning brief", "inbox time days weekdays"], ["pc", "On this PC", "startup start windows start menu notification check quit version"]]],
  ["providers", "AI providers", [["work", "Who does the work", "provider automatic default"], ["claude", "Claude", "anthropic sign in model runs at the same time tokens per day limit plan"], ["codex", "Codex", "openai chatgpt sign in model plan"], ["antigravity", "Antigravity", "google sign in model plan agy"], ["gemini", "Gemini", "google api key paid model"]]],
  ["connections", "Connections", [["discord", "Discord", "bot token server channel chat log overview board away phone"], ["github", "GitHub", "token repositories management pull requests issues trusted people comments trust"], ["apps", "Claude apps on this PC", "desktop claude code extension skill control"]]],
  ["devices", "Devices", [["devices", "Other devices", "network address port linux server ssh pm2 watch windows pc firewall"]]],
  ["updates", "Updates", [["updates", "Updates", "source folder install version github releases repository fix check for updates now"]]],
];

/** All sections stay on the page, and only the one you're on shows, so what you've typed is still there when you come back. */
function Settings({ state, section, part }) {
  const [find, setFind] = useState("");
  const now = SETTINGS.some(([id]) => id === section) ? section : "general";
  useEffect(() => void (part && document.getElementById(`set-${part}`)?.scrollIntoView({ block: "start" })), [now, part]);
  const found = find.trim() ? SETTINGS.flatMap(([id, title, parts]) => parts.filter(([, name, words]) => matches(find, title, name, words)).map(([to, name]) => [id, title, to, name])) : null;
  const panel = (id, body) => html`<section class="panel" id=${`set-${id}`} key=${id}>${body}</section>`;
  const on = (id, panels) => html`<div class="panels" key=${id} hidden=${id !== now}>${panels}</div>`;
  return html`<${Head} title="Settings" />
  <div class="with-nav">
    <div class="jump">
      <input type="search" aria-label="Find a setting" placeholder="Find a setting" value=${find} onInput=${(e) => setFind(e.target.value)} />
      ${found && html`<div class="found-list" role="status">${found.length ? found.map(([id, title, to, name]) => html`<a key=${to} href="#/settings/${id}/${to}" onClick=${() => setFind("")}>${name}<span class="small soft">${title}</span></a>`) : html`<p class="small soft">No setting has that.</p>`}</div>`}
      ${!found && html`<nav aria-label="Settings">${SETTINGS.map(([id, title]) => html`<a key=${id} href="#/settings/${id}" aria-current=${id === now ? "page" : undefined}>${title}</a>`)}</nav>`}
    </div>
    <div><h2 class="section">${SETTINGS.find(([id]) => id === now)[1]}</h2>
      ${on("general", [panel("about", html`<${AboutYou} />`), panel("brief", html`<${BriefSettings} brief=${state.brief} />`), panel("pc", html`<${WindowsSettings} state=${state} />`)])}
      ${on("providers", [panel("work", html`<${WhoWorks} codex=${state.codex} />`), panel("claude", html`<${ClaudeAccount} claude=${state.claude} />`), panel("codex", html`<${CodexAccount} codex=${state.codex} />`), panel("antigravity", html`<${AntigravityAccount} antigravity=${state.antigravity} chosen=${state.codex.provider === "antigravity"} />`),
        panel("gemini", html`<${GeminiAccount} key=${JSON.stringify([state.gemini.has, state.gemini.model, state.gemini.auto])} g=${state.gemini} />`)])}
      ${on("connections", [panel("discord", html`<${DiscordSettings} discord=${state.discord} />`), panel("github", html`<${GitHubSettings} github=${state.github} />`), panel("apps", html`<${ClaudeApps} link=${state.claudeLink} />`)])}
      ${on("devices", [panel("devices", html`<${DeviceSettings} network=${state.network} />`)])}
      ${on("updates", [panel("updates", html`<${UpdateSettings} version=${state.version} handoff=${state.developmentHandoff} routines=${state.routines} />`)])}
      <${SaveBar} saved=${() => toast("Saved.")} />
    </div></div>`;
}

function AboutYou() {
  const [saved, setSaved] = useState(null);
  const [text, setText] = useState(null);
  useEffect(() => void api("GET", "/about-me").then((r) => (setSaved(r.text), setText(r.text)), failed), []);
  useUnsaved("About you", text !== saved, async () => (await act("PUT", "/about-me", { text })) && (setSaved(text), true), () => setText(saved));
  return html`<h2>About you</h2>
    <${Field} label="What every routine should know" hint="Every routine reads this from its next run on. Good for your role, how you like reports written, and what your projects are."><textarea rows="8" value=${text ?? ""} disabled=${text === null} onInput=${(e) => setText(e.target.value)}></textarea><//>`;
}

function BriefSettings({ brief }) {
  const setBrief = (change) => act("PUT", "/brief", { ...brief, ...change });
  return html`<h2>Morning brief</h2>
    <${Check} checked=${brief.enabled} set=${(enabled) => setBrief({ enabled })} label="Put a brief in my inbox" hint="What's waiting for you, what ran and what didn't finish since the last one. Nightshift writes it itself, so it uses no tokens. If there's nothing to say, you don't get one." />
    ${brief.enabled && html`<div class="cols">
      <${Field} label="Time"><input type="time" value=${brief.time} onChange=${(e) => e.target.value && setBrief({ time: e.target.value })} /><//>
      <${Field} label="Days"><select value=${brief.days} onChange=${(e) => setBrief({ days: e.target.value })}><option value="weekdays">Weekdays</option><option value="daily">Every day</option></select><//>
    </div>`}`;
}

/** The Claude desktop app and Claude Code, as ways to control Nightshift. */
function ClaudeApps({ link }) {
  return html`<h2>Claude apps on this PC</h2>
    <${Check} checked=${link.on} set=${(on) => act("PUT", "/claude-link", { on })} label="Let Claude on this PC control Nightshift" hint="The Claude desktop app and Claude Code can then see your routines and runs, and make, change, start and pause routines when you ask them to. Deleting one or giving it more access still needs your yes, here or on Discord. What they changed is on the Routines page, where you can undo it." />
    ${link.on && html`<div class="card">
      <p class="small"><b>Claude desktop app:</b> under Settings, Extensions, Advanced settings, choose Install extension and pick <code>nightshift.mcpb</code>. Then add <code>nightshift-skill.zip</code> as a skill, under Customize, Skills.</p>
      <p class="small"><b>Claude Code:</b> double-click <code>Set up Claude Code.cmd</code>. It adds the connection and the skill for all your projects.</p>
      <button onClick=${() => act("POST", "/open", { path: link.folder })}>Open the folder with these files</button>
    </div>`}`;
}

// Usage

const PERIODS = { week: ["This week", "Last week"], month: ["This month", "Last month"], "next-week": ["Next week", "This week so far"], "next-month": ["Next month", "This month so far"] };

function Usage({ state }) {
  const [period, setPeriod] = useState("week");
  const [fresh, error] = useData(`/usage?period=${period}`);
  const last = useRef(null);
  if (fresh) last.current = fresh;
  const u = last.current; // keeps the old numbers on screen until the new ones are there
  if (!u) return html`<${Head} title="Usage" /><${Missing} error=${error} />`;
  const [name, before] = PERIODS[u.period];
  const next = u.period.startsWith("next");
  const lastDay = new Date(u.end - 1).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
  const young = u.since && Date.now() - u.since < 7 * 86_400_000;
  const whole = (x) => count(x.used + x.expected);
  const planned = u.unknown.length;
  return html`<${Head} title="Usage"><select aria-label="Period" value=${period} onChange=${(e) => setPeriod(e.target.value)}>${Object.entries(PERIODS).map(([value, [label]]) => html`<option value=${value}>${label}</option>`)}</select><//>
    <div class=${fresh ? "" : "old"}>
    <div class="tiles">
      ${!next && html`<div class="card"><div class="small soft">Used so far</div><b>${spent(u)}</b><div class="small soft">tokens ${name.toLowerCase()}</div></div>`}
      <div class="card"><div class="small soft">Expected ${next ? name.toLowerCase() : "in total"}</div><b>${whole(u)}</b><div class="small soft">by ${lastDay}</div></div>
      <div class="card"><div class="small soft">${before}</div><b>${count(u.previous)}</b><div class="small soft">${u.since > u.before ? `tokens since ${new Date(u.since).toLocaleDateString([], { day: "numeric", month: "long" })}` : next ? "tokens" : "tokens in total"}</div></div>
    </div>
    ${u.overLimit && html`<div class="note">Your routines will probably go over your limit of ${count(u.overLimit)} tokens a day. Once they're there, none starts until the next day. You can change the limit under <a href="#/settings/providers">Settings</a>.</div>`}
    <div class="dash"><div class="card"><${DaysChart} days=${u.days} pick=${(d) => go(`/runs/day/${d.at}`)} count=${count} label=${`Tokens per day. ${count(u.used)} used so far, ${whole(u)} expected by ${lastDay}. The same numbers are in the table below.`} />
      <details class="small"><summary>As a table</summary><div class="scroll"><table class="numbers"><tr><th>Day</th>${!next && html`<th>Used</th>`}<th>${next ? "Expected" : "Still expected"}</th></tr>
        ${u.days.map((d) => html`<tr key=${d.at}><td>${d.used > 0 ? html`<a href="#/runs/day/${d.at}">${new Date(d.at).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}</a>` : new Date(d.at).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}</td>${!next && html`<td>${d.used.toLocaleString()}</td>`}<td>${d.expected.toLocaleString()}</td></tr>`)}</table></div></details>
      ${planned ? html`<p class="small soft">Not in the estimate yet, because ${planned === 1 ? "it hasn't" : "they haven't"} run so far: ${u.unknown.join(", ")}.</p>` : null}</div>
    <div><${PlanCard} plan=${state.claude.plan} provider="claude" />
    <${PlanCard} plan=${state.codex.plan} provider="codex" />
    <${PlanCard} plan=${state.antigravity.limits} provider="antigravity" raw=${state.antigravity.account.usage} />
    ${u.tips?.length > 0 && html`<div class="card"><b>Worth a look</b>${u.tips.map((t) => html`<p class="small" key=${t.id + t.text}><a href="#/routines/${t.id}">${t.name}</a>: ${t.text}</p>`)}
      <div class="small soft">From each routine's last 5 runs. Nightshift works this out itself, so it uses no tokens.</div></div>`}
    </div></div>
    <h2>By routine</h2>
    ${u.routines.length ? html`<div class="scroll"><table class="numbers"><tr><th>Routine</th>${!next && html`<th>Runs</th>`}<th>Per run</th>${!next && html`<th>Used</th>`}<th>Expected${next ? "" : " in total"}</th></tr>
      ${u.routines.map((r) => html`<tr key=${r.id}><td>${r.exists ? html`<a href="#/routines/${r.id}">${r.name}</a>` : html`${r.name} <span class="small soft">(deleted)</span>`}</td>${!next && html`<td>${r.runs ? html`<a href="#/runs/routine/${r.id}">${r.runs}</a>` : 0}</td>`}<td>${r.perRun === null ? "-" : count(r.perRun)}</td>${!next && html`<td>${spent(r)}</td>`}<td>${u.unknown.includes(r.name) ? "?" : whole(r)}</td></tr>`)}</table></div>` : html`<p class="soft">No routines yet.</p>`}
    ${!next && html`<p class="small soft">Read ${count(u.tokensIn)}, of which ${count(u.tokensCached)} from the cache. Written ${count(u.tokensOut)}.</p>`}
    <h2>Where the numbers come from</h2>
    <p class="small soft">${young ? html`<b>Nightshift hasn't been running for a week yet, so what it expects is still a rough guess.</b> ` : ""}What's expected is what a routine's last 10 runs took on average, times the runs its schedule has left, as if this PC stays on. Runs you start yourself, your replies and runs set off by files are assumed to go on as in the last four weeks.</p>
    <p class="small soft">These totals include routine runs from all providers, including runs that failed. Providers account for cached tokens differently.</p>
    </div>`;
}

// Shell

const TABS = [["inbox", "Inbox"], ["chat", "Chat"], ["ideas", "Ideas"], ["routines", "Routines"], ["runs", "Runs"], ["usage", "Usage"], ["settings", "Settings"]];

function Page({ route, state }) {
  const [view, id, action, extra] = route;
  if (view === "routines") {
    if (id === "new") return html`<${NewRoutine} key=${`new ${action ?? ""} ${extra ?? ""}`} from=${action} copyOf=${extra} state=${state} />`;
    if (action === "edit") return html`<${EditRoutine} key=${id} id=${id} state=${state} />`;
    return id ? html`<${RoutineView} key=${id} id=${id} tab=${action} state=${state} />` : html`<${Routines} state=${state} />`;
  }
  if (view === "runs" && (id === "day" || id === "routine")) return html`<${Runs} key=${`${id} ${action}`} state=${state} day=${id === "day" ? action : undefined} routineId=${id === "routine" ? action : undefined} />`;
  if (view === "runs") return id ? html`<${RunView} key=${id} id=${id} state=${state} />` : html`<${Runs} state=${state} />`;
  if (view === "chat") return html`<${ChatPage} id=${id} state=${state} />`;
  if (view === "ideas") return html`<${Ideas} state=${state} />`;
  if (view === "usage") return html`<${Usage} state=${state} />`;
  return view === "settings" ? html`<${Settings} state=${state} section=${id} part=${action} />` : html`<${Inbox} state=${state} id=${id} />`;
}

const readRoute = () => location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);

/** Ctrl+K: goes to a page, a setting, a routine, a chat or a run by its name. */
function Finder({ state, close }) {
  const [find, setFind] = useState("");
  const [at, setAt] = useState(0);
  const [chats, setChats] = useState([]);
  useEffect(() => void api("GET", "/chats").then((c) => setChats(c.chats), () => {}), []);
  const all = [
    ...TABS.map(([id, name]) => ["Page", name, `/${id}`]),
    ["Page", "New routine", "/routines/new"], ["Page", "New chat", "/chat"],
    ...state.routines.map((r) => ["Routine", r.name, `/routines/${r.id}`]),
    ...SETTINGS.flatMap(([id, title, parts]) => parts.map(([to, name, words]) => ["Setting", name, `/settings/${id}/${to}`, `${title} ${words}`])),
    ...chats.map((c) => ["Chat", c.title, `/chat/${c.id}`]),
    ...state.runs.map((r) => ["Run", r.headline ?? r.routineName, `/runs/${r.id}`, `${r.routineName} ${when(r.createdAt)}`, `${r.routineName}, ${when(r.createdAt)}`]),
  ];
  const shown = all.filter(([kind, name, , more]) => matches(find, kind, name, more)).slice(0, 12);
  const pick = Math.min(at, shown.length - 1);
  const open = (path) => (close(), go(path));
  const keys = (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step && shown.length) setAt((pick + step + shown.length) % shown.length);
    else if (e.key === "Enter" && shown[pick]) open(shown[pick][2]);
    else return;
    e.preventDefault();
  };
  return html`<${Modal} title="Go to" close=${close}>
    <input type="search" autofocus role="combobox" aria-expanded="true" aria-controls="finder" aria-activedescendant=${shown.length ? `find-${pick}` : undefined} aria-label="Find anything" placeholder="A routine, run, chat, page or setting" value=${find} onInput=${(e) => (setFind(e.target.value), setAt(0))} onKeyDown=${keys} />
    <div id="finder" role="listbox" aria-label="Results">${shown.map(([kind, name, path, , about], i) => html`<div key=${kind + path} id=${`find-${i}`} role="option" aria-selected=${i === pick} onPointerMove=${() => i !== pick && setAt(i)} onClick=${() => open(path)}><span>${name}</span><span class="small soft">${about ?? kind}</span></div>`)}</div>
    ${!shown.length && html`<p class="soft">Nothing is called that. Only the last 100 runs are looked through.</p>`}<//>`;
}

function App() {
  const [state, error] = useData("/state");
  const [route, setRoute] = useState(readRoute);
  const [message, setMessage] = useState(null);
  const [gone, setGone] = useState(null);
  const [finding, setFinding] = useState(false);
  const [side, setSide] = useKept("side", "open");
  useEffect(() => {
    let was = readRoute();
    const onHash = () => {
      const now = readRoute();
      if (was[0] === "settings" && now[0] !== "settings" && hasUnsaved() && !confirm("Leave Settings without saving your changes?")) return history.replaceState(null, "", `#/${was.join("/")}`);
      was = now;
      setRoute(now);
      scrollTo(0, 0);
    };
    const onKey = (e) => {
      if (e.key.toLowerCase() !== "k" || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      e.preventDefault();
      if (!document.querySelector("dialog[open]")) setFinding(true);
    };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("keydown", onKey);
    const source = new EventSource("/api/events");
    source.addEventListener("change", () => window.dispatchEvent(new Event("nightshift-change")));
    source.onopen = () => (setGone(null), window.dispatchEvent(new Event("nightshift-change")));
    source.onerror = () => setGone((g) => g ?? "Nightshift isn't answering. If you closed it, start it again from the Start menu or with nightshift.cmd. This page carries on by itself when it's back.");
    window.addEventListener("nightshift-quit", () => setGone("Nightshift has stopped. You can close this page. To start it again, use the Start menu or nightshift.cmd."));
    let timer;
    toast = (text) => (setMessage(text), clearTimeout(timer), (timer = setTimeout(() => setMessage(null), 6000)));
    return () => (window.removeEventListener("hashchange", onHash), window.removeEventListener("keydown", onKey), source.close());
  }, []);

  // After an update, this page is still the old one. What you've typed in a form is kept.
  const build = useRef(null);
  useEffect(() => {
    if (!state) return;
    if (build.current && build.current !== state.build) location.reload();
    build.current = state.build;
  }, [state]);

  const view = TABS.some(([v]) => v === route[0]) ? route[0] : "inbox";
  const waiting = state?.inbox.filter((i) => !i.readAt).length ?? 0;
  useEffect(() => void (document.title = `${waiting ? `(${waiting}) ` : ""}${TABS.find(([v]) => v === view)[1]} - Nightshift`), [view, waiting]);
  if (state) connections = state.connections;
  const account = state?.claude.account;
  /** Plans that are used up, as far as a routine that's on would use them. */
  const usedUp = !state ? [] : [["claude", state.claude.plan], ["codex", state.codex.plan], ["antigravity", state.antigravity.limits]].filter(([id, plan]) =>
    plan?.blockedUntil && [state.codex.provider, ...state.routines.filter((r) => r.enabled).map((r) => r.provider)].some((p) => p === id || p === "auto"));
  const codexWorks = state && ((state.antigravity.account.signedIn === true && state.codex.provider === "antigravity") || (state.codex.account.signedIn === true && ["codex", "auto"].includes(state.codex.provider)) || (state.gemini.has && (state.codex.provider === "gemini" || (state.codex.provider === "auto" && state.gemini.auto))));
  const busy = state?.runs?.filter(active).length ?? 0;
  const badge = { inbox: [waiting, "unread"], runs: [busy, "running or waiting"] };
  return html`<div id="layout" class=${side === "small" ? "small-side" : ""}>
    <nav id="side" aria-label="Main">
      <div id="brand"><img src="/icon.svg" alt="" /><span>Nightshift</span></div>
      <button class="go" title="Search (Ctrl+K)" aria-label="Search" disabled=${!state} onClick=${() => setFinding(true)}><${Icon} name="search" /><span>Search</span><kbd>Ctrl K</kbd></button>
      <div class="tabs-main">${TABS.map(([v, label]) => html`<a href="#/${v}" title=${side === "small" ? label : undefined} aria-current=${v === view ? "page" : undefined}><${Icon} name=${v} /><span>${label}</span>${badge[v]?.[0] ? html`<b class="count ${v === "runs" ? "quiet" : ""}" aria-label="${badge[v][0]} ${badge[v][1]}">${badge[v][0]}</b>` : null}</a>`)}</div>
      <div class="foot">${state && html`<button class="pause" title=${state.paused ? "Resume everything" : "Pause everything"} onClick=${() => act("PUT", "/paused", { paused: !state.paused })}>${state.paused ? "Resume" : "Pause"}<span> everything</span></button>`}
        <button class="fold" aria-expanded=${side !== "small"} aria-label="Menu with names" title=${side === "small" ? "Show names" : "Only show icons"} onClick=${() => setSide(side === "small" ? "open" : "small")}><${Icon} name="side" /></button></div>
    </nav>
    <main>
      ${gone ? html`<${Problems} list=${[gone]} />` : error && state && html`<${Problems} list=${error.problems} />`}
      ${state?.paused && html`<div class="note">Everything is paused. Runs in progress will finish, but nothing new starts.</div>`}
      ${account && !codexWorks && view !== "settings" && (account.signedIn === false || account.missing) && html`<div class="note bad item"><span>${account.path ? "The Claude CLI isn't signed in" : "The Claude CLI isn't on this PC"}. Routines that need Claude can’t use it until it’s available.</span><a class="button" href="#/settings/providers">${account.path ? "Sign in" : "See Settings"}</a></div>`}
      ${usedUp.map(([id, plan]) => html`<div class="note" key=${id}>The usage limit of your <${ProviderLabel} provider=${id} /> plan is used up. Routines waiting for it can try again ${when(plan.blockedUntil).replace(/^Today /, "at ").replace(/^Tomorrow/, "tomorrow")}.</div>`)}
      ${state ? html`<${Page} route=${route} state=${state} />` : html`<${Missing} error=${error} />`}
    </main>
    ${finding && state && html`<${Finder} state=${state} close=${() => setFinding(false)} />`}
    ${message && html`<div id="toast" role="status">${message}</div>`}
  </div>`;
}

render(html`<${App} />`, document.body);
