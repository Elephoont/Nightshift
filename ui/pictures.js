// Pictures in conversations: adding them to a message, and looking at them.
import { html, useEffect, useRef, useState } from "/preact.js";

const TYPES = ["image/png", "image/jpeg", "image/webp"];
const MOST = 5;
/** Models make larger ones smaller themselves, so this loses nothing and sends faster. */
const LONGEST = 2_576;
const LIGHT = 1_500_000;

const address = (p) => `/api/pictures/${p.id}`;
const problem = (e) => (e.problems ?? [e.message ?? String(e)]).join(" ");

/** Whether what you wrote is only what Nightshift put there for a message without words. */
export const isOnlyPictures = (text, pictures) => pictures?.length > 0 && /^\[(Picture|\d+ pictures)\]$/.test(text);

/** Makes a large picture smaller. Nightshift itself checks what kind of file it is. */
async function fit(file) {
  if (file.type && !TYPES.includes(file.type)) throw new Error(`${file.name || "That"} isn't a PNG, JPEG or WebP picture.`);
  const map = await createImageBitmap(file).catch(() => null);
  if (!map) throw new Error(`${file.name || "That"} can't be read as a picture.`);
  const scale = Math.min(1, LONGEST / Math.max(map.width, map.height));
  if (scale === 1 && file.size <= LIGHT) return file;
  const canvas = Object.assign(document.createElement("canvas"), { width: Math.max(1, Math.round(map.width * scale)), height: Math.max(1, Math.round(map.height * scale)) });
  canvas.getContext("2d").drawImage(map, 0, 0, canvas.width, canvas.height);
  map.close();
  return new Promise((done, failed) => canvas.toBlob((blob) => (blob ? done(blob) : failed(new Error("That picture couldn't be made smaller."))), "image/webp", 0.9));
}

async function upload(file) {
  const body = await fit(file);
  let response;
  try {
    response = await fetch(`/api/pictures?name=${encodeURIComponent((file.name ?? "").slice(0, 200))}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body });
  } catch {
    throw new Error("Nightshift isn't running, so the picture wasn't added.");
  }
  const answer = await response.json().catch(() => ({ problems: ["The picture couldn't be added."] }));
  if (!response.ok) throw answer;
  return answer;
}

const stored = (key) => {
  try {
    return JSON.parse(sessionStorage.getItem(key)) ?? [];
  } catch {
    return [];
  }
};

/** The pictures of a message you're writing. With a key they're still there when this page is loaded again. */
export function usePictures(say, key = null) {
  const [list, setList] = useState(() => (key ? stored(key) : []));
  const [adding, setAdding] = useState(0);
  const now = useRef(list);
  const keep = (next) => {
    now.current = next;
    setList(next);
    if (!key) return;
    if (next.length) sessionStorage.setItem(key, JSON.stringify(next));
    else sessionStorage.removeItem(key);
  };
  const add = async (files) => {
    const all = [...files];
    if (!all.length) return;
    const room = MOST - now.current.length - adding;
    if (all.length > room) say(`You can send ${MOST} pictures at once.`);
    const taken = all.slice(0, Math.max(0, room));
    setAdding((n) => n + taken.length);
    for (const file of taken) {
      try {
        keep([...now.current, await upload(file)]);
      } catch (e) {
        say(problem(e));
      }
      setAdding((n) => n - 1);
    }
  };
  const remove = (id) => {
    keep(now.current.filter((p) => p.id !== id));
    void fetch(`/api/pictures/${id}`, { method: "DELETE" }).catch(() => {});
  };
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes("Files");
  return {
    list, adding: adding > 0, add, remove, ids: list.map((p) => p.id),
    clear: () => keep([]),
    /** For the box around the text field, so you can drop one anywhere on it. */
    drop: {
      onDragOver: (e) => hasFiles(e) && e.preventDefault(),
      onDrop: (e) => hasFiles(e) && (e.preventDefault(), void add(e.dataTransfer.files)),
    },
    /** For the text field. Pasted words stay words, also if a program adds a picture of them. */
    onPaste: (e) => {
      const files = [...(e.clipboardData?.files ?? [])];
      if (!files.length || e.clipboardData.types.includes("text/plain")) return;
      e.preventDefault();
      void add(files);
    },
  };
}

/** What you've added so far. */
export function Previews({ pictures, disabled }) {
  if (!pictures.list.length && !pictures.adding) return null;
  return html`<ul class="previews" aria-label="Pictures to send">
    ${pictures.list.map((p) => html`<li key=${p.id}><img src=${address(p)} alt=${p.name} /><button type="button" disabled=${disabled} aria-label=${`Remove ${p.name}`} title="Remove" onClick=${() => pictures.remove(p.id)}>×</button></li>`)}
    ${pictures.adding && html`<li class="small soft" role="status">Adding...</li>`}
  </ul>`;
}

export function AddPictures({ pictures, disabled }) {
  const input = useRef(null);
  return html`<input ref=${input} type="file" accept=${TYPES.join(",")} multiple hidden onChange=${(e) => (void pictures.add(e.target.files), (e.target.value = ""))} />
    <button type="button" disabled=${disabled} title="You can also paste or drop them" onClick=${() => input.current.click()}>Add pictures</button>`;
}

/** Small ones in a conversation. Each opens larger, with a way to save it. */
export function Pictures({ list, label }) {
  const [open, setOpen] = useState(null);
  if (!list?.length) return null;
  return html`<ul class="pictures" aria-label=${label}>
      ${list.map((p) => html`<li key=${p.id}>
        <${Small} p=${p} open=${() => setOpen(p)} />
        ${p.note && html`<div class="small is-note">${p.note}</div>`}
      </li>`)}
    </ul>
    ${open && html`<${Large} p=${open} close=${() => setOpen(null)} />`}`;
}

function Small({ p, open }) {
  const [gone, setGone] = useState(false);
  if (gone) return html`<div class="small soft">The picture "${p.name}" isn't there any more.</div>`;
  const scale = Math.min(1, 320 / p.width, 240 / p.height);
  // Its room is there before it has loaded, so nothing jumps.
  return html`<button type="button" class="picture" aria-label=${`Show larger: ${p.name}`} onClick=${open}>
    <img src=${address(p)} alt=${p.name} style=${{ width: `${Math.max(24, Math.round(p.width * scale))}px`, aspectRatio: `${p.width} / ${p.height}` }} onError=${() => setGone(true)} />
  </button>`;
}

function Large({ p, close }) {
  const box = useRef(null);
  // As a dialog, Esc closes it and the focus goes back to the small one.
  useEffect(() => box.current.showModal(), []);
  const ending = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }[p.type];
  const file = `${p.name.replace(/\.(png|jpe?g|webp)$/i, "").replace(/[^\p{L}\p{N} ._-]+/gu, "").trim().slice(0, 60) || "picture"}.${ending}`;
  return html`<dialog ref=${box} class="viewer" aria-label=${p.name} onClose=${close} onClick=${(e) => e.target === box.current && box.current.close()}>
    <img src=${address(p)} alt=${p.name} />
    <p class="small">${p.name}</p>
    <div class="row"><button type="button" class="main" onClick=${() => box.current.close()}>Close</button><a class="button" href=${address(p)} download=${file}>Save</a><span class="small soft">${p.width} x ${p.height}</span></div>
  </dialog>`;
}
