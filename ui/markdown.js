// A small Markdown renderer for reports. It builds elements, never HTML strings,
// so nothing a model writes can turn into markup or a script.
import { html } from "/preact.js";
import { pathIn } from "/paths.js";

/** Code that names a file or folder on this PC opens it. The page does the asking, see app.js. */
function Code({ text }) {
  const file = pathIn(text);
  if (!file) return html`<code>${text}</code>`;
  const open = () => window.dispatchEvent(new CustomEvent("nightshift-open", { detail: file }));
  return html`<button type="button" class="link" title="Open it, or show it in its folder" onClick=${open}><code>${text}</code></button>`;
}

function inline(text) {
  const out = [];
  const pattern = /`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+|#\/[\w/-]+)\)|(https?:\/\/[^\s<>)\]]+[^\s<>)\].,;:!?'"])|(?<![\w*])\*([^*\s][^*]*)\*(?!\w)/g;
  let at = 0;
  for (const m of text.matchAll(pattern)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    if (m[1]) out.push(html`<${Code} text=${m[1]} />`);
    else if (m[2]) out.push(html`<strong>${inline(m[2])}</strong>`);
    else if (m[3] && m[4][0] === "#") out.push(html`<a href=${m[4]}>${m[3]}</a>`); // a page of this app
    else if (m[3]) out.push(html`<a href=${m[4]} target="_blank" rel="noreferrer noopener" title=${m[4]}>${m[3]}</a>`);
    else if (m[5]) out.push(html`<a href=${m[5]} target="_blank" rel="noreferrer noopener">${m[5]}</a>`);
    else out.push(html`<em>${m[6]}</em>`);
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

const cells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
const BULLET = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)$/;

function list(lines) {
  const [, indent, ordered] = BULLET.exec(lines[0]);
  const items = [];
  for (const line of lines) {
    const m = BULLET.exec(line);
    if (m && m[1].length <= indent.length) items.push({ text: m[3], nested: [] });
    else if (m || items.at(-1).nested.length) items.at(-1).nested.push(line);
    else items.at(-1).text += ` ${line.trim()}`;
  }
  const body = items.map((i) => html`<li>${inline(i.text)}${i.nested.length ? list(i.nested) : null}</li>`);
  return ordered ? html`<ol start=${ordered}>${body}</ol>` : html`<ul>${body}</ul>`;
}

export function Markdown({ text }) {
  const lines = String(text ?? "").replace(/\r/g, "").split("\n");
  const blocks = [];
  let i = 0;
  const take = (test) => {
    const taken = [];
    while (i < lines.length && test(lines[i])) taken.push(lines[i++]);
    return taken;
  };
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (!line.trim()) i++;
    else if ((m = /^\s*(```+|~~~+)/.exec(line))) {
      i++;
      const code = take((l) => !l.trim().startsWith(m[1]));
      i++;
      blocks.push(html`<pre><code>${code.join("\n")}</code></pre>`);
    } else if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
      i++;
      blocks.push(m[1].length <= 2 ? html`<h3>${inline(m[2])}</h3>` : html`<h4>${inline(m[2])}</h4>`);
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      i++;
      blocks.push(html`<hr />`);
    } else if (BULLET.test(line)) blocks.push(list(take((l) => BULLET.test(l) || /^\s+\S/.test(l))));
    else if (line.includes("|") && /^\s*\|?[\s:|-]*-[\s:|-]*$/.test(lines[i + 1] ?? "")) {
      const [head, , ...rows] = take((l) => l.includes("|"));
      blocks.push(html`<div class="scroll"><table>
        <tr>${cells(head).map((c) => html`<th>${inline(c)}</th>`)}</tr>
        ${rows.map((r) => html`<tr>${cells(r).map((c) => html`<td>${inline(c)}</td>`)}</tr>`)}
      </table></div>`);
    } else if (line.startsWith(">")) blocks.push(html`<blockquote>${inline(take((l) => l.startsWith(">")).map((l) => l.replace(/^>\s?/, "")).join(" "))}</blockquote>`);
    else blocks.push(html`<p>${inline(take((l) => l.trim() && !/^(#{1,6}\s|\s*```|>)/.test(l) && !BULLET.test(l)).join(" "))}</p>`);
  }
  return html`<div class="md">${blocks}</div>`;
}
