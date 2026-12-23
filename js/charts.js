// Small SVG charts with hover tooltips. Text stays in ink colours; colour marks carry meaning.
import { seqColor, tip, pct, esc, C } from "./ui.js";

const W = (host, min = 280, max = 1400) => Math.round(Math.max(min, Math.min(max, host.clientWidth || 600)));

/** 24-hour radial clock: wedge length and colour = share of departures 15+ min late by scheduled hour. */
export function delayClock(host, values, { size = 300, label = "late departures" } = {}) {
  const s = Math.min(size, W(host, 220, size)), cx = s / 2, cy = s / 2, r0 = s * 0.2, r1 = s * 0.46;
  const vmax = Math.max(0.25, ...values.filter((v) => v != null));
  let worst = null;
  values.forEach((v, h) => { if (v != null && (worst == null || v > values[worst])) worst = h; });
  const wedges = values.map((v, h) => {
    if (v == null) return "";
    const a0 = ((h / 24) * 360 - 90 + 1.2) * Math.PI / 180, a1 = (((h + 1) / 24) * 360 - 90 - 1.2) * Math.PI / 180;
    const rr = r0 + (r1 - r0) * (v / vmax);
    const p = (a, r) => `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`;
    return `<path data-h="${h}" d="M${p(a0, r0)} L${p(a0, rr)} A${rr},${rr} 0 0 1 ${p(a1, rr)} L${p(a1, r0)} A${r0},${r0} 0 0 0 ${p(a0, r0)}Z" fill="${h === worst ? C.miss : seqColor(v / vmax)}"/>`;
  }).join("");
  const ticks = [0, 6, 12, 18].map((h) => {
    const a = (h / 24) * 2 * Math.PI - Math.PI / 2, r = r1 + 12;
    return `<text x="${cx + r * Math.cos(a)}" y="${cy + r * Math.sin(a) + 4}" text-anchor="middle" class="axislbl">${["midnight", "6am", "noon", "6pm"][h / 6]}</text>`;
  }).join("");
  const hh = (h) => (h % 12 === 0 ? 12 : h % 12) + (h < 12 ? "am" : "pm");
  host.innerHTML = `<svg viewBox="-30 -8 ${s + 60} ${s + 16}" class="clock" role="img" aria-label="Late departures by hour. ${worst != null ? `Worst at ${hh(worst)}, ${pct(values[worst])}. ` : ""}${values.map((v, h) => (v == null ? "" : `${hh(h)} ${pct(v)}`)).filter(Boolean).join(", ")}.">
    <circle cx="${cx}" cy="${cy}" r="${r1}" fill="none" stroke="${C.rule}" stroke-dasharray="2 4"/>
    ${wedges}${ticks}
    <text x="${cx}" y="${cy - 4}" text-anchor="middle" class="clock-big">${worst != null ? hh(worst) : ""}</text>
    <text x="${cx}" y="${cy + 14}" text-anchor="middle" class="axislbl">worst hour</text></svg>`;
  for (const p of host.querySelectorAll("path[data-h]")) {
    const h = +p.dataset.h;
    p.addEventListener("pointermove", (e) => tip(`<b>${hh(h)}–${hh((h + 1) % 24)}</b><br>${pct(values[h])} ${label}`, e.clientX, e.clientY));
    p.addEventListener("pointerleave", () => tip(null));
  }
}

/** Line chart; series: [{name, values, color, dash}], labels: x labels. Direct labels at line ends. */
export function lineChart(host, series, labels, { height = 180, fmt = (v) => pct(v), yMin = null, yMax = null, name = "" } = {}) {
  const mon = (i) => new Date(labels[i] + "-01T00:00:00Z").toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  const words = series.map((s) => {
    const V = s.values.map((v, i) => [v, i]).filter(([v]) => v != null), low = V.reduce((a, b) => (b[0] < a[0] ? b : a)), high = V.reduce((a, b) => (b[0] > a[0] ? b : a)), end = V.at(-1);
    return `${s.name}: ${fmt(end[0])} in ${mon(end[1])}, lowest ${fmt(low[0])} in ${mon(low[1])}, highest ${fmt(high[0])} in ${mon(high[1])}`;
  }).join(". ");
  const w = W(host), h = height, m = { l: 38, r: 64, t: 10, b: 22 };
  const all = series.flatMap((s) => s.values.filter((v) => v != null));
  let lo = yMin ?? Math.min(...all), hi = yMax ?? Math.max(...all);
  const pad = (hi - lo) * 0.12 || 0.02; lo -= pad; hi += pad;
  const x = (i) => m.l + (i / (labels.length - 1)) * (w - m.l - m.r);
  const y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * (h - m.t - m.b);
  const ticks = [lo + pad, (lo + hi) / 2, hi - pad].map((v) => `<line x1="${m.l}" x2="${w - m.r}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${m.l - 6}" y="${y(v) + 4}" text-anchor="end" class="axislbl">${fmt(v)}</text>`).join("");
  const xt = labels.map((l, i) => (l.endsWith("-01") ? `<text x="${x(i)}" y="${h - 4}" text-anchor="middle" class="axislbl">${l.slice(0, 4)}</text>` : "")).join("");
  const paths = series.map((s) => {
    let d = "", pen = false;
    s.values.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`; pen = true; });
    const li = s.values.length - 1 - [...s.values].reverse().findIndex((v) => v != null);
    return `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" ${s.dash ? 'stroke-dasharray="4 4"' : ""} stroke-linejoin="round"/>
      <text x="${x(li) + 6}" y="${y(s.values[li]) + 4}" class="axislbl strong">${esc(s.name)}</text>`;
  }).join("");
  host.innerHTML = `<svg viewBox="0 0 ${w} ${h}" class="line" role="img" aria-label="${esc(`${name}. ${words}.`)}">${ticks}${xt}${paths}
    <line class="xhair" y1="${m.t}" y2="${h - m.b}" x1="-10" x2="-10"/><rect class="hit" x="${m.l}" y="0" width="${w - m.l - m.r}" height="${h}" fill="transparent"/></svg>`;
  const svg = host.querySelector("svg"), xh = svg.querySelector(".xhair");
  svg.querySelector(".hit").addEventListener("pointermove", (e) => {
    const r = svg.getBoundingClientRect(), px = ((e.clientX - r.left) / r.width) * w;
    const i = Math.max(0, Math.min(labels.length - 1, Math.round(((px - m.l) / (w - m.l - m.r)) * (labels.length - 1))));
    xh.setAttribute("x1", x(i)); xh.setAttribute("x2", x(i));
    const mon = new Date(labels[i] + "-01T00:00:00Z").toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
    tip(`<b>${mon}</b>` + series.map((s) => `<br><span class="sw" style="background:${s.color}"></span>${esc(s.name)} ${fmt(s.values[i])}`).join(""), e.clientX, e.clientY);
  });
  svg.querySelector(".hit").addEventListener("pointerleave", () => { tip(null); xh.setAttribute("x1", -10); xh.setAttribute("x2", -10); });
}

/** Strip plot: every major airport as a dot on one axis, this one highlighted. lowerIsBetter flips the reading. */
export function strip(host, values, highlight, { fmt = (v) => pct(v), lowerIsBetter = false, better = "better", worse = "worse", name = "" } = {}) {
  const w = W(host, 130, 520), h = 54, m = { l: 8, r: 8 };
  const vals = Object.values(values).filter((v) => v != null);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const x = (v) => m.l + ((v - lo) / (hi - lo || 1)) * (w - m.l - m.r);
  const dots = Object.entries(values).filter(([, v]) => v != null && v !== values[highlight]).map(([c, v]) =>
    `<circle cx="${x(v).toFixed(1)}" cy="22" r="4" fill="${C.quiet}" stroke="#EEF1F3" stroke-width="1.5"><title>${c} ${fmt(v)}</title></circle>`).join("");
  const hv = values[highlight];
  const leftLbl = lowerIsBetter ? better : worse, rightLbl = lowerIsBetter ? worse : better;
  host.innerHTML = `<svg viewBox="0 0 ${w} ${h}" class="strip" role="img" aria-label="${esc(`${name}: ${hv != null ? fmt(hv) : "no data"}. Large US airports range from ${fmt(lo)} to ${fmt(hi)}.`)}"><line x1="${m.l}" x2="${w - m.r}" y1="22" y2="22" class="grid"/>${dots}
    ${hv != null ? `<circle cx="${x(hv)}" cy="22" r="8" fill="${C.sign}" stroke="${C.ink}" stroke-width="2"/>` : ""}
    <text x="${m.l}" y="${h - 4}" class="axislbl">${esc(leftLbl)} ${fmt(lo)}</text><text x="${w - m.r}" y="${h - 4}" text-anchor="end" class="axislbl">${fmt(hi)} ${esc(rightLbl)}</text></svg>`;
}

/** 12 small monthly bars: grey, with the highest month in colour (and the lowest in blue if markLow). */
export function monthBars(host, values, { color = C.miss, markLow = false, unit = "h", fmt = null, label = null, name = "" } = {}) {
  const top = label ? 16 : 0;
  const w = W(host, 200, 360), h = 70 + top, bw = (w - 4) / 12;
  const raw = values;
  values = values.map((v) => v ?? 0);
  const mx = Math.max(1e-9, ...values);
  const real = raw.map((v, i) => [v, i]).filter(([v]) => v != null);
  const hi = real.length ? real.reduce((a, b) => (b[0] > a[0] ? b : a))[1] : -1, lo = real.length ? real.reduce((a, b) => (b[0] < a[0] ? b : a))[1] : -1;
  const M = "JFMAMJJASOND", names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  host.innerHTML = `<svg viewBox="0 0 ${w} ${h}" class="mbars" role="img" aria-label="${esc(`${name}. ${raw.map((v, i) => `${names[i]} ${v == null ? "no data" : label ? label(v) : `${v} ${unit}`}`).join(", ")}.`)}">${values.map((v, i) => {
    const bh = Math.max(1, (v / mx) * (h - 18 - top));
    const lab = label && (i === hi || i === lo) ? `<text x="${2 + i * bw + bw / 2}" y="${h - 18 - bh}" text-anchor="middle" class="axislbl strong">${label(raw[i])}</text>` : "";
    return `<rect data-i="${i}" x="${2 + i * bw + 1}" y="${h - 14 - bh}" width="${bw - 2}" height="${bh}" rx="2" fill="${i === hi && v > 0 ? color : markLow && i === lo ? C.route : C.quiet}"/>${lab}<text x="${2 + i * bw + bw / 2}" y="${h - 2}" text-anchor="middle" class="axislbl">${M[i]}</text>`;
  }).join("")}</svg>`;
  for (const r of host.querySelectorAll("rect")) {
    r.addEventListener("pointermove", (e) => { const v = raw[+r.dataset.i]; tip(`<b>${names[+r.dataset.i]}</b><br>${v == null ? "no data" : fmt ? fmt(v) : `${v} ${unit} per year`}`, e.clientX, e.clientY); });
    r.addEventListener("pointerleave", () => tip(null));
  }
}

/** One horizontal stacked bar with labelled parts [{label, value, color}]. */
export function stackBar(host, parts) {
  const tot = parts.reduce((a, p) => a + p.value, 0) || 1;
  host.innerHTML = `<div class="stack">${parts.map((p) => `<span style="flex:${p.value / tot};background:${p.color}" title="${esc(p.label)} ${Math.round((p.value / tot) * 100)}%"></span>`).join("")}</div>
    <div class="stack-key">${parts.map((p) => `<span><i style="background:${p.color}"></i>${esc(p.label)} <b>${Math.round((p.value / tot) * 100)}%</b></span>`).join("")}</div>`;
}
