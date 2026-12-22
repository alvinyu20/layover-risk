import { nav, icon, grade, getJSON, divColor, DIV_STEPS, pct, num, esc, tip, $, $$, C, CARRIER_NAMES } from "./ui.js";
import { WorldMap } from "./map.js";
import { delayClock } from "./charts.js";

nav("airports");
const [world, S, GR] = await Promise.all([getJSON("data/world.json"), getJSON("data/airport_stats.json"), getJSON("data/grades.json").catch(() => null)]);
const G = (c) => GR?.airports?.[c] || {};
const A = S.airports, nat = S.national, B = S.boards;
const href = (c) => `airport.html?code=${c}`;
const place = (a) => [a.city, a.sub || (a.country !== "US" ? a.country : "")].filter(Boolean).join(", ");

// ---------------------------------------------------------------- map
const map = new WorldMap($("#map"), world, {
  onHover: (d, e) => {
    if (!d) return tip(null);
    const a = A[d.code];
    tip(`<b class="tip-code">${d.code}</b> ${esc(place(a))}<br>${icon("clock")} ${pct(a.arr_ot)} on time` +
      (a.conn != null ? `<br>${icon("route")} ${pct(a.conn, 1)} miss a 1 h connection` : "") +
      (a.us ? `<br>${icon("plane")} ${num(Math.round(a.n_dep / 365))} departures a day` : "") +
      (G(d.code).t || G(d.code).c ? `<br><span class="tip-g">${G(d.code).t ? `${grade(G(d.code).t.g, "Transfer")} transfer ` : ""}${G(d.code).c ? `${grade(G(d.code).c, "Comfort")} comfort` : ""}</span>` : ""), e.clientX, e.clientY);
  },
  onClick: (d) => { location.href = href(d.code); },
});
const usAvg = nat.arr_ot;
const intlAvg = 1 - 0.24;
const dots = Object.entries(A).map(([code, a]) => ({
  code, lon: a.lon, lat: a.lat, title: `${code} ${place(a)}`,
  r: a.us ? Math.max(2.4, Math.min(9, Math.sqrt(a.n_dep / 365) / 2.2)) : 4.5,
  fill: divColor((a.us ? usAvg : intlAvg) - a.arr_ot, 0.03),
  ring: !a.us && (a.src === "est" || a.src === "euro"),
})).sort((a, b) => b.r - a.r);
map.setDots(dots);
// anchor labels: the busiest hubs
map.setLabels(B.busiest.slice(0, matchMedia("(max-width: 520px)").matches ? 6 : 10).map(([c]) => ({ lon: A[c].lon, lat: A[c].lat, text: c, size: 12, dx: 8 })));
map.region("na", false);
for (const b of $$(".regions [data-r]")) b.addEventListener("click", () => {
  map.region(b.dataset.r); $$(".regions [data-r]").forEach((x) => x.setAttribute("aria-pressed", x === b));
});
for (const b of $$(".regions [data-z]")) b.addEventListener("click", () => map.zoom(+b.dataset.z));

$("#legend").innerHTML = `<span class="lg-div"><span>more on time</span><span class="lg">${DIV_STEPS.map((c) => `<i style="background:${c}"></i>`).join("")}</span><span>less<span class="wide"> on time than average</span></span></span>
  <span class="lg-size"><i class="s1"></i><i class="s2"></i>traffic</span><span class="lg-ring"><i></i>estimated</span>`;

// search
$("#apts").innerHTML = Object.entries(A).map(([c, a]) => `<option value="${c}">${esc(place(a))}</option>`).join("");
$("#q").addEventListener("change", (e) => {
  const v = e.target.value.trim().toUpperCase();
  const hit = A[v] ? v : Object.keys(A).find((c) => (A[c].city || "").toUpperCase().startsWith(v));
  if (hit) location.href = href(hit);
});

// ---------------------------------------------------------------- superlatives
const peak = nat.hour.reduce((b, v, h) => (v != null && (b == null || v > nat.hour[b]) ? h : b), null);
const hh = (h) => (h % 12 === 0 ? 12 : h % 12) + (h < 12 ? "am" : "pm");
const facts = [
  ["clock", B.most_punctual[0][0], pct(B.most_punctual[0][1]), "on time"],
  ["fog", B.foggiest[0][0], `${num(B.foggiest[0][1])} h`, "fog a year"],
  ["storm", B.stormiest[0][0], `${B.stormiest[0][1]} h`, "thunder a year"],
  ["snow", B.snowiest[0][0], `${B.snowiest[0][1]} h`, "snow a year"],
  ["taxi", B.longest_taxi[0][0], `${B.longest_taxi[0][1]} min`, "taxi to takeoff"],
];
$("#facts").innerHTML = facts.map(([ic, code, v, l]) =>
  `<a class="fact" href="${href(code)}">${icon(ic)}<span class="fact-code">${code}</span><span class="fact-v">${v}</span><span class="fact-l">${l}</span></a>`).join("") +
  `<div class="fact">${icon("clock")}<span class="fact-code">${hh(peak)}</span><span class="fact-v">${pct(nat.hour[peak])}</span><span class="fact-l">late, the worst hour to fly</span></div>`;

// ---------------------------------------------------------------- boards
const boards = [
  ...(GR ? [["Smoothest transfers, international", "globe", GR.boards.transfer_intl, (v) => `${v} min`, false],
    ["Most pleasant", "seat", GR.boards.comfort.map((c) => [c, null]), null, false]] : []),
  ["Most on time", "clock", B.most_punctual, (v) => pct(v), false],
  ["Least on time", "clock", B.least_punctual, (v) => pct(v), true],
  ["Smoothest transfers, US", "route", B.easiest_connect, (v) => pct(v, 1), false],
  ["Toughest transfers, US", "route", B.hardest_connect, (v) => pct(v, 1), true],
  ["Most cancellations", "cancel", B.most_cancellations, (v) => pct(v, 1), true],
  ["Longest taxi out", "taxi", B.longest_taxi, (v) => `${v} min`, true],
  ["Stormiest", "storm", B.stormiest, (v) => `${v} h`, true],
  ["Foggiest", "fog", B.foggiest, (v) => `${num(v)} h`, true],
  ["Snowiest", "snow", B.snowiest, (v) => `${v} h`, true],
  ["Busiest", "plane", B.busiest, (v) => `${num(Math.round(v / 365))}/day`, null],
  ["Europe, most on time", "globe", B.europe_best, (v) => pct(v), false],
  ["Europe, least on time", "globe", B.europe_worst, (v) => pct(v), true],
];
$("#boards").innerHTML = boards.map(([title, ic, rows, fmt, bad], i) => {
  const mx = Math.max(...rows.map((r) => r[1]));
  const mn = Math.min(...rows.map((r) => r[1]));
  const col = bad === true ? C.miss : bad === false ? C.route : C.ink;
  return `<article class="board" data-open="false"><h3>${icon(ic)}${esc(title)}</h3><ol>${rows.map(([c, v], k) => {
    // the longest bar always belongs to the #1 entry: lateness for "least on time", ease (lowest miss rate) for "easiest"
    const w = /least on time/i.test(title) ? (1 - v) / Math.max(...rows.map((r) => 1 - r[1]))
      : /Smoothest/.test(title) ? mn / v : v / mx;
    if (v == null) return `<li class="named ${k >= 5 ? "more" : ""}"><a href="${href(c)}">${c}</a><span class="place">${esc(A[c]?.city || "")}</span>${grade(G(c).c, "Comfort")}</li>`;
    return `<li class="${k >= 5 ? "more" : ""}"><a href="${href(c)}" title="${esc(place(A[c] || {}))}">${c}</a><span class="bar"><i style="width:${(w * 100).toFixed(0)}%;background:${col}"></i></span><span class="v">${fmt(v)}</span></li>`;
  }).join("")}</ol>${rows.length > 5 ? `<button class="quiet more-btn" aria-expanded="false">Show ${rows.length}</button>` : ""}</article>`;
}).join("");
for (const b of $$(".more-btn")) b.addEventListener("click", () => {
  const art = b.closest(".board"), open = art.dataset.open !== "true";
  art.dataset.open = open; b.setAttribute("aria-expanded", open); b.textContent = open ? "Show 5" : `Show ${art.querySelectorAll("li").length}`;
});

// ---------------------------------------------------------------- national
delayClock($("#nat-clock"), nat.hour, { size: 280 });
const al = nat.airlines;
const amax = Math.max(...al.map((a) => a[2])), amin = Math.min(...al.map((a) => a[2]));
$("#airlines").innerHTML = `<ol class="airlines">${al.map(([m, n, ot, cx]) =>
  `<li><span class="al-name">${esc(CARRIER_NAMES[m] || m)}</span><span class="bar"><i style="width:${(20 + 80 * (ot - amin) / (amax - amin || 1)).toFixed(0)}%;background:${C.route}"></i></span><span class="v">${pct(ot)}</span></li>`).join("")}</ol>`;

const fmtM = (s) => new Date(s.replace("_", "-") + "-01T00:00:00Z").toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
$("#period").textContent = (GR ? `Most pleasant: ${GR.comfort_src.name} passenger survey. ` : "") + `US data: ${fmtM(S.period[0])} – ${fmtM(S.period[1])}, ${num(nat.n)} flights (BTS). Weather: 3 years of airport observations (IEM). Europe: ACI 2025.`;
