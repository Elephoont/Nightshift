// Pieces that several pages share: icons, tabs, pages of a list, long hints, dialogs and the bar for unsaved settings.
import { html, useEffect, useRef, useState } from "/preact.js";

const ICONS = {
  inbox: "M3 13h5l1.500 3h5L16 13h5M5 5h14l2 8v6H3v-6z",
  chat: "M4 5h16v11H9l-5 4z",
  ideas: "M9 18h6M10 21h4M8 14a6 6 0 1 1 8 0c-.7.7-1 1.300-1 2H9c0-.7-.3-1.300-1-2z",
  routines: "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z",
  runs: "M3 12h4l3-8 4 16 3-8h4",
  usage: "M5 20v-8M12 20V4M19 20v-5",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
  search: "M21 21l-5-5M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0z",
  side: "M4 5h16v14H4zM9 5v14",
};
export const Icon = ({ name }) => html`<svg class="icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d=${ICONS[name]} /></svg>`;

/** The bar at the top of every page: where you are, and what you can do there. "back" is the page above it, as [address, name]. */
export const Head = ({ title, back, children }) => html`<header class="top"><div class="where">${back && html`<a href=${back[0]}>${back[1]}</a><span class="soft" aria-hidden="true">/</span>`}<h1 title=${title}>${title}</h1></div><div class="row">${children}</div></header>`;

/** A choice that this browser remembers. */
export function useKept(key, start) {
  const [value, setValue] = useState(() => localStorage.getItem(key) ?? start);
  return [value, (now) => (localStorage.setItem(key, now), setValue(now))];
}

/** Whether every word is somewhere in these texts. */
export const matches = (words, ...texts) => {
  const all = texts.filter(Boolean).join(" ").toLowerCase();
  return words.toLowerCase().split(/\s+/).every((w) => all.includes(w));
};

/** Views of the same things. With "href" they're links, so the one you're on has an address. */
export const Tabs = ({ tabs, now, set, href, label }) => html`<div class="tabs" role=${href ? "navigation" : "group"} aria-label=${label}>${tabs.map(([id, name, n]) => {
  const words = html`${name}${n ? html` <span class="n">${n}</span>` : null}`;
  return href ? html`<a key=${id} href=${href(id)} aria-current=${id === now ? "page" : undefined}>${words}</a>` : html`<button key=${id} type="button" aria-pressed=${id === now} onClick=${() => set(id)}>${words}</button>`;
})}</div>`;

export const Pager = ({ at, size, total, set }) => total > size ? html`<div class="pager"><button type="button" disabled=${at === 0} onClick=${() => set(at - 1)}>Previous</button><span class="small soft">${at * size + 1} to ${Math.min(total, (at + 1) * size)} of ${total}</span><button type="button" disabled=${(at + 1) * size >= total} onClick=${() => set(at + 1)}>Next</button></div>` : null;

/** One page of a list, and the buttons to turn it. It starts at the front again when "about" changes, such as a filter. */
export function usePages(items, size, about) {
  const [at, setAt] = useState(0);
  useEffect(() => setAt(0), [about]);
  const now = Math.min(at, Math.max(0, Math.ceil(items.length / size) - 1));
  return [items.slice(now * size, (now + 1) * size), html`<${Pager} at=${now} size=${size} total=${items.length} set=${setAt} />`];
}

/** The heading a moment goes under in a list. */
export function dayName(ms) {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86_400_000);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : days < 7 ? "Last 7 days" : days < 30 ? "Last 30 days" : "Older";
}

/** Things under headings, in the order in which the headings first come up. */
export function grouped(items, nameOf) {
  const groups = new Map();
  for (const item of items) groups.set(nameOf(item), [...(groups.get(nameOf(item)) ?? []), item]);
  return [...groups];
}

/** The explanation under a setting. A long one shows its first lines until you ask for the rest. */
export function Hint({ text }) {
  const [open, setOpen] = useState(false);
  if (!text) return null;
  if (typeof text === "string" && text.length <= 170) return html`<small>${text}</small>`;
  // It's inside a label, where a click would otherwise also change the setting.
  const turn = (e) => (e.preventDefault(), setOpen(!open));
  return html`<small class=${open ? "" : "clip"}>${text}</small><button type="button" class="link more" aria-expanded=${open} onClick=${turn}>${open ? "Show less" : "Learn more"}</button>`;
}

/** Something long in a list, cut off until you ask for the rest. */
export function Folded({ long, children }) {
  const [open, setOpen] = useState(false);
  if (!long) return children;
  return html`<div class=${open ? "" : "folded"}>${children}</div><button type="button" class="link small" aria-expanded=${open} onClick=${() => setOpen(!open)}>${open ? "Show less" : "Show more"}</button>`;
}

export function Modal({ title, close, children }) {
  const box = useRef(null);
  useEffect(() => void box.current?.showModal(), []);
  return html`<dialog class="modal" ref=${box} aria-label=${title} onClose=${close}>
    <div class="head"><h2>${title}</h2><button type="button" onClick=${() => box.current.close()}>Close</button></div>${children}</dialog>`;
}

// Settings that wait for a button share one bar, however many parts of the page they're in.

const unsaved = new Map();
const tell = () => window.dispatchEvent(new Event("nightshift-unsaved"));
export const hasUnsaved = () => unsaved.size > 0;

/** "save" says whether it worked. */
export function useUnsaved(name, dirty, save, reset) {
  useEffect(() => {
    if (dirty) unsaved.set(name, { save, reset });
    else if (!unsaved.delete(name)) return;
    tell();
  });
  useEffect(() => () => (unsaved.delete(name), tell()), []);
}

export function SaveBar({ saved }) {
  const [, draw] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const again = () => draw((n) => n + 1);
    window.addEventListener("nightshift-unsaved", again);
    again();
    return () => window.removeEventListener("nightshift-unsaved", again);
  }, []);
  if (!unsaved.size) return null;
  const save = async () => {
    setBusy(true);
    let all = true;
    for (const part of [...unsaved.values()]) all = !!(await part.save()) && all;
    setBusy(false);
    if (all) saved();
  };
  return html`<div class="savebar" role="region" aria-label="Unsaved changes"><span><b>Unsaved changes</b> <span class="soft">${[...unsaved.keys()].join(", ")}</span></span>
    <div class="row"><button type="button" disabled=${busy} onClick=${() => [...unsaved.values()].forEach((part) => part.reset())}>Discard</button><button type="button" class="main" disabled=${busy} onClick=${save}>${busy ? "Saving..." : "Save changes"}</button></div></div>`;
}
