import { nav, jumpBar, icon, grade, getJSON, divColor, DIV_STEPS, pct, num, esc, tip, openAirport, $, $$, C, CARRIER_NAMES } from "./ui.js";
import { WorldMap } from "./map.js";
import { DEFUNCT } from "./engine.js";
import { delayClock, monthBars } from "./charts.js";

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
  onClick: (d, x, y) => openAirport(d.code, x, y),
  fill: true, label: "Map of airports, colored by how often flights arrive on time. The search box above opens any of them.",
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
$("#legend").innerHTML = `<span class="lg-div"><span>more on time</span><span class="lg">${DIV_STEPS.map((c) => `<i style="background:${c}"></i>`).join("")}</span><span>less<span class="wide"> on time than average</span></span></span>
  <span class="lg-size"><i class="s1"></i><i class="s2"></i>traffic</span><span class="lg-ring"><i></i>estimated</span>`;

// search
$("#apts").innerHTML = Object.entries(A).map(([c, a]) => `<option value="${c}">${esc(place(a))}</option>`).join("");
$("#q").addEventListener("change", (e) => {
  const v = e.target.value.trim().toUpperCase();
  const hit = A[v] ? v : Object.keys(A).find((c) => (A[c].city || "").toUpperCase().startsWith(v));
  if (hit) location.href = href(hit);
});

// ---------------------------------------------------------------- regions: one choice filters the whole page
const NAMES = { world: "worldwide", na: "North America", eu: "Europe", as: "Asia", me: "Middle East & Africa", oc: "Oceania", la: "Latin America" };
const REGION_OF = { CA: "na", EU: "eu", UK: "eu", NEA: "as", SEA: "as", SA: "as", ME: "me", AF: "me", OC: "oc", LATAM: "la" };
const area = (c) => (A[c].us ? "na" : REGION_OF[A[c].region]);
const HUBS = {
  world: ["LAX", "JFK", "LHR", "DXB", "SIN", "NRT", "GRU", "JNB", "SYD"], na: B.busiest.map(([c]) => c),
  eu: ["LHR", "CDG", "FRA", "MAD", "IST", "FCO", "ARN", "ATH", "WAW", "LIS"], as: ["NRT", "ICN", "PEK", "HKG", "SIN", "BKK", "DEL", "TPE", "MNL"],
  me: ["DXB", "CAI", "JNB", "ADD", "NBO", "LOS", "CMN", "RUH"], oc: ["SYD", "AKL", "PER", "BNE", "MEL", "NAN"], la: ["MEX", "GRU", "BOG", "LIM", "SCL", "PTY", "EZE", "BSB"],
};
const small = matchMedia("(max-width: 520px)").matches;
const hh = (h) => (h % 12 === 0 ? 12 : h % 12) + (h < 12 ? "am" : "pm");
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Ranked only if the figure is measured or published and the airport is big enough; estimates never rank.
const major = (a) => a.us && a.n_dep >= S.major_min_dep;
const onTimeOk = (a) => major(a) || a.src === "aci2025" || a.src === "cirium2025" || ((a.src === "ukcaa" || a.src === "anac") && a.n_meas >= 30000);
const wx = (k) => (a) => (major(a) ? a.wx?.[k] : null);
const minutes = (a, c) => G(c).t?.min;

/** Top rows [[code, value]] for one figure; best first, ties by punctuality. */
function rank(codes, get, dir, k = 10) {
  return codes.map((c) => [c, get(A[c], c)]).filter((r) => r[1] != null)
    .sort((p, q) => dir * (p[1] - q[1]) || (A[q[0]].arr_ot || 0) - (A[p[0]].arr_ot || 0)).slice(0, k);
}

/** Share of arrivals 15+ min late in each month across a region's airports, weighted by flights. */
function lateByMonth(codes) {
  const src = codes.filter((c) => A[c].ot_m && A[c].n_meas);
  if (src.length < 5) return null;
  const v = MON.map((_, m) => {
    let s = 0, n = 0;
    for (const c of src) if (A[c].ot_m[m] != null) { s += (1 - A[c].ot_m[m]) * A[c].n_meas; n += A[c].n_meas; }
    return n ? s / n : null;
  });
  return { v, n: src.length, est: src.some((c) => A[c].src === "euro") };
}

const FIRST = 4;        // lists shown on a phone before "Show all"
function allBoards(open = $("#boards").classList.contains("all")) {
  $("#boards").classList.toggle("all", open);
  $("#all-boards").setAttribute("aria-expanded", open);
  $("#all-boards").textContent = open ? "Show fewer lists" : `Show all ${allBoards.n} lists`;
}
$("#all-boards").addEventListener("click", () => {
  const open = !$("#boards").classList.contains("all");
  allBoards(open);
  if (!open) $("#boards-h").scrollIntoView({ block: "center", behavior: "instant" });
  redraw?.();
});

let redraw = null;      // the jump bar, whose sections depend on the region
function show(r, animate = true) {
  const codes = Object.keys(A).filter((c) => r === "world" || area(c) === r), inR = new Set(codes);
  const us = r === "world" || r === "na";
  $$(".regions [data-r]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.r === r));
  $("#map").classList.toggle("is-world", r === "world");
  map.region(r, animate); map.filter((c) => inR.has(c));
  map.setLabels(HUBS[r].slice(0, small ? 6 : 10).map((c) => ({ lon: A[c].lon, lat: A[c].lat, text: c, size: 12, dx: 8 })));

  const ot = (a) => (onTimeOk(a) ? a.arr_ot : null), nOt = codes.filter((c) => ot(A[c]) != null).length;
  const kOt = nOt < 6 ? 0 : Math.min(10, Math.floor(nOt / 2));      // best and worst lists never overlap
  const best = rank(codes, ot, -1, kOt), worst = rank(codes, ot, 1, kOt);
  const quick = rank(codes, minutes, 1), pleasant = GR?.comfort_top?.[r] || [];
  const months = us ? null : lateByMonth(codes);

  // ---- fact tiles
  const first = (rows, f) => (rows.length ? [rows[0][0], f(rows[0][1])] : null);
  const tile = (ic, x, l) => x && [ic, x[0], x[1], l];
  const storm = rank(codes, wx("ts"), -1), fog = rank(codes, wx("lowvis"), -1), snow = rank(codes, wx("snow"), -1), taxi = rank(codes, (a) => (major(a) ? a.taxi_out : null), -1);
  const by = (m, dir) => m.v.reduce((b, v, i) => (v != null && (b == null || dir * (v - m.v[b]) > 0) ? i : b), null);
  const peak = nat.hour.reduce((b, v, h) => (v != null && (b == null || v > nat.hour[b]) ? h : b), null);
  const facts = [
    tile("clock", first(best, (v) => pct(v)), "on time"),
    pleasant.length && ["seat", pleasant[0], A[pleasant[0]].city, "most pleasant"],
    quick.length > 2 && quick[0][1] < quick[1][1] && ["route", quick[0][0], `${quick[0][1]} min`, "shortest connection"],
    tile("storm", first(storm, (v) => `${v} h`), "thunder a year"),
    tile("snow", first(snow, (v) => `${v} h`), "snow a year"),
    tile("taxi", first(taxi, (v) => `${v} min`), "taxi to takeoff"),
    us && ["clock", null, pct(nat.hour[peak]), "late, the worst US hour to fly", hh(peak)],
    months && ["clock", null, pct(months.v[by(months, 1)]), `late, the worst month${r === "la" ? " in Brazil" : ""}`, MON[by(months, 1)]],
    months && ["check", null, pct(months.v[by(months, -1)]), `late, the best month${r === "la" ? " in Brazil" : ""}`, MON[by(months, -1)]],
  ].filter(Boolean).slice(0, 6);
  $("#facts").hidden = facts.length < 2;
  $("#facts").innerHTML = facts.map(([ic, code, v, l, big]) => {
    const inner = `${icon(ic)}<span class="fact-code">${code || big}</span><span class="fact-v">${esc(v)}</span><span class="fact-l">${l}</span>`;
    return code ? `<a class="fact" href="${href(code)}">${inner}</a>` : `<div class="fact">${inner}</div>`;
  }).join("");

  // ---- top 10s: [title, icon, rows, format, bad?, bar length, US only?]
  // only the first bar of a list is coloured; the rest are there to compare with it
  const share = (v, rows) => v / rows[0][1], inv = (v, rows) => rows[0][1] / v, late = (v, rows) => (1 - v) / (1 - rows[0][1]);
  const P = (d) => (v) => pct(v, d), H = (v) => `${num(v)} h`;
  const conn = (a) => (major(a) ? a.conn : null);
  const boards = [
    ["Most pleasant", "seat", pleasant.map((c) => [c, null]), null, false],
    ["Shortest official connections", "globe", quick.length > 2 && quick[0][1] < quick.at(-1)[1] ? quick : [], (v) => `${v} min`, false, inv],
    ["Most on time", "clock", best, P(0), false, share],
    ["Least on time", "clock", worst, P(0), true, late],
    ["Smoothest transfers", "route", rank(codes, conn, 1), P(1), false, inv, true],
    ["Toughest transfers", "route", rank(codes, conn, -1), P(1), true, share, true],
    ["Most cancellations", "cancel", rank(codes, (a) => (major(a) ? a.cx : null), -1), P(1), true, share, true],
    ["Longest taxi out", "taxi", taxi, (v) => `${v} min`, true, share, true],
    ["Stormiest", "storm", storm, H, true, share, true],
    ["Foggiest", "fog", fog, H, true, share, true],
    ["Snowiest", "snow", snow, H, true, share, true],
    ["Busiest", "plane", rank(codes, (a) => (major(a) ? a.n_dep : null), -1), (v) => `${num(Math.round(v / 365))}/day`, null, share, true],
  ].filter((b) => b[2].length);
  $("#boards-h").textContent = `Top 10s, ${NAMES[r]}`;
  $("#boards").innerHTML = boards.map(([title, ic, rows, fmt, bad, len, usOnly], n) => {
    const col = bad === true ? C.miss : bad === false ? C.route : C.ink;
    return `<article class="board${n >= FIRST ? " extra" : ""}" data-open="false"><h3>${icon(ic)}${esc(title)}${usOnly ? `<span class="tag">US</span>` : ""}</h3><ol>${rows.map(([c, v], k) => {
      const more = k >= 5 ? "more" : "";
      if (v == null) return `<li class="named ${more}"><a href="${href(c)}">${c}</a><span class="place">${esc(A[c].city || "")}</span>${grade(G(c).c, "Comfort")}</li>`;
      return `<li class="${more}"><a href="${href(c)}" title="${esc(place(A[c]))}">${c}</a><span class="bar"><i style="width:${(len(v, rows) * 100).toFixed(0)}%;background:${k ? C.quiet : col}"></i></span><span class="v">${fmt(v)}</span></li>`;
    }).join("")}</ol>${rows.length > 5 ? `<button class="quiet more-btn" aria-expanded="false">Show ${rows.length}</button>` : ""}</article>`;
  }).join("");
  $("#all-boards").hidden = boards.length <= FIRST;
  allBoards.n = boards.length; allBoards();
  $("#gaps").textContent = us ? "" : kOt ? "Cancellations, taxi times and weather are only available for US airports."
    : `On-time figures for ${NAMES[r]} are mostly estimates, so they aren't ranked. Cancellations, taxi times and weather are only available for US airports.`;

  // ---- charts
  const nGr = codes.filter((c) => G(c).c).length;
  const byG = [..."ABCDF"].map((g) => [g, codes.filter((c) => G(c).c === g).sort((p, q) => (pleasant.indexOf(p) + 1 || 99) - (pleasant.indexOf(q) + 1 || 99))]);
  const gMax = Math.max(1, ...byG.map(([, l]) => l.length));
  $("#nat").innerHTML = (us ? `<div class="nat-block" data-jump="Delays"><h2>When delays happen <span class="tag">US</span></h2><div id="nat-clock"></div></div>
      <div class="nat-block" data-jump="Airlines"><h2>Airlines, on time <span class="tag">US</span></h2><div id="airlines"></div></div>` : "")
    + (months ? `<div class="nat-block" data-jump="Delays"><h2>Late arrivals by month</h2><div class="mbar-wide" id="nat-months"></div>
      <p class="hint">${r === "la" ? `${months.n} Brazilian airports, measured. Cancelled flights count as late.` : `${months.n} airports, weighted by flights.${months.est ? " Partly estimated from EUROCONTROL data." : ""}`}</p></div>` : "")
    + (nGr ? `<div class="nat-block" data-jump="Comfort"><h2>Comfort grades</h2><ol class="gdist">${byG.map(([g, l]) => `<li>${grade(g, "Comfort")}${nGr <= 30
      ? `<span class="codes">${l.map((c) => `<a href="${href(c)}" title="${esc(place(A[c]))}">${c}</a>`).join("") || "–"}</span>`
      : `<span class="bar"><i style="width:${((l.length / gMax) * 100).toFixed(0)}%;background:${C.ink}"></i></span><span class="v">${l.length}</span>`}</li>`).join("")}</ol></div>` : "");
  if (us) { delayClock($("#nat-clock"), nat.hour, { size: 280 }); drawAirlines($("#airlines")); }
  if (months) monthBars($("#nat-months"), months.v, { name: "Late arrivals by month", markLow: true, fmt: (v) => `${pct(v)} more than 15 min late`, label: (v) => pct(v) });

  $("#period").textContent = [
    GR && pleasant.length ? `Comfort: ${GR.comfort_src.name} passenger survey.` : "",
    us ? `US: ${fmtM(S.period[0])} – ${fmtM(S.period[1])}, ${num(nat.n)} flights (BTS). Weather: 3 years of airport observations (IEM).` : "",
    r === "eu" || r === "world" ? "Europe: ACI 2025, UK CAA and EUROCONTROL." : "", r === "la" || r === "world" ? "Brazil: ANAC." : "",
  ].filter(Boolean).join(" ");
  redraw?.();
}

function drawAirlines(host) {
  const al = nat.airlines.filter(([m]) => !DEFUNCT[m]), amax = Math.max(...al.map((a) => a[2])), amin = Math.min(...al.map((a) => a[2]));
  host.innerHTML = `<ol class="airlines">${al.map(([m, , o]) =>
    `<li><span class="al-name">${esc(CARRIER_NAMES[m] || m)}</span><span class="bar"><i style="width:${(20 + 80 * (o - amin) / (amax - amin || 1)).toFixed(0)}%;background:${o === amax ? C.route : C.quiet}"></i></span><span class="v">${pct(o)}</span></li>`).join("")}</ol>`;
}
function fmtM(s) { return new Date(s.replace("_", "-") + "-01T00:00:00Z").toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }); }

$("#boards").addEventListener("click", (e) => {
  const b = e.target.closest(".more-btn"); if (!b) return;
  const art = b.closest(".board"), open = art.dataset.open !== "true";
  art.dataset.open = open; b.setAttribute("aria-expanded", open); b.textContent = open ? "Show 5" : `Show ${art.querySelectorAll("li").length}`;
});
for (const b of $$(".regions [data-r]")) b.addEventListener("click", () => {
  show(b.dataset.r); history.replaceState(null, "", `#${b.dataset.r}`);   // Back from an airport page returns to this region
  b.scrollIntoView({ block: "nearest", inline: "center" });
});
for (const b of $$(".zoom [data-z]")) b.addEventListener("click", () => map.zoom(+b.dataset.z));
const fromHash = () => (NAMES[location.hash.slice(1)] ? location.hash.slice(1) : "na");
addEventListener("hashchange", () => show(fromHash()));
show(fromHash(), false);
redraw = jumpBar($("#jump"));
