// Tokens per day as columns: used, and what's probably still to come on top.
import { html, useState } from "/preact.js";

/** The smallest round number of steps that fits. */
function scale(most) {
  const rough = Math.max(most, 1) / 4;
  const size = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1, [1, 2, 2.5, 5, 10].map((n) => n * size).find((n) => n >= rough));
  const steps = Math.max(1, Math.ceil(most / step));
  return { top: step * steps, ticks: Array.from({ length: steps + 1 }, (_, i) => i * step) };
}

/** "pick" gets a day that something was used on, when you press it. */
export function DaysChart({ days, count, label, pick }) {
  const [at, setAt] = useState(null);
  const { top, ticks } = scale(Math.max(...days.map((d) => d.used + d.expected)));
  const long = days.length > 7;
  const name = (d, options) => new Date(d.at).toLocaleDateString([], options);
  const now = Date.now();
  const today = days.findLastIndex((d) => d.at <= now);
  const day = days[at];
  const high = (n) => `${(100 * n) / top}%`;
  const keys = (e) => {
    if (e.key === "Enter" && day?.used > 0) return pick?.(day);
    const next = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: days.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setAt(Math.min(days.length - 1, Math.max(0, next)));
  };
  return html`<figure class="chart">
    <figcaption class="small">${today >= 0 && html`<span><i class="key used"></i>Used</span>`}<span><i class="key expected"></i>Expected</span></figcaption>
    <div class="plot" tabindex="0" role="img" aria-label=${label} onKeyDown=${keys} onFocus=${() => setAt((n) => n ?? Math.max(0, today))} onBlur=${() => setAt(null)} onPointerLeave=${() => setAt(null)}>
      ${ticks.map((t) => html`<div class="tick" style=${{ bottom: high(t) }}><span>${count(t)}</span></div>`)}
      <div class="days">${days.map((d, i) => html`<div class=${`day${i === at ? " on" : ""}${pick && d.used > 0 ? " open" : ""}`} onPointerEnter=${() => setAt(i)} onClick=${() => d.used > 0 && pick?.(d)}>
        ${d.expected > 0 && html`<i class="expected" style=${{ height: high(d.expected) }}></i>`}${d.used > 0 && html`<i class="used" style=${{ height: high(d.used) }}></i>`}
        <span class=${i === today ? "today" : ""}>${long ? (i % 7 === 0 || i === today ? new Date(d.at).getDate() : "") : name(d, { weekday: "short" })}</span>
      </div>`)}</div>
      ${day && html`<div class="tip small" role="status" style=${{ left: `${(100 * (at + 0.5)) / days.length}%`, transform: `translateX(-${(100 * (at + 0.5)) / days.length}%)` }}>
        <div class="soft">${name(day, { weekday: "long", day: "numeric", month: "long" })}</div>
        ${(at <= today || day.used > 0) && html`<div><i class="key used"></i><b>${count(day.used)}</b> used</div>`}
        ${at >= today && html`<div><i class="key expected"></i><b>${count(day.expected)}</b> ${at === today ? "more expected" : "expected"}</div>`}
      </div>`}
    </div>
  </figure>`;
}
