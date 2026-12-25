import { DEFUNCT } from "./engine.js";
import { nav, jumpBar, icon, grade, getJSON, divColor, pct, num, esc, tip, openAirport, $, C, CARRIER_NAMES } from "./ui.js";
import { WorldMap, boundsFor } from "./map.js";
import { delayClock, lineChart, strip, monthBars } from "./charts.js";

nav("airports");
const code = (new URLSearchParams(location.search).get("code") || "").toUpperCase();
const [world, S, wx, nas, GR] = await Promise.all([
  getJSON("data/world.json"), getJSON("data/airport_stats.json"),
  getJSON("data/live/wx.json").catch(() => null), getJSON("data/live/nas.json").catch(() => null), getJSON("data/grades.json").catch(() => null)]);
const A = S.airports, a = A[code], nat = S.national, root = $("#apt");
const place = (x) => [x.city, x.sub || (x.country !== "US" ? x.country : "")].filter(Boolean).join(", ");

if (!a) {
  root.innerHTML = `<div class="apt-head"><h1>${esc(code || "?")}</h1></div><p>We don't have data for this airport. <a href="airports.html">Browse all airports</a>.</p>`;
} else {
  document.title = `${code} ${a.city || ""} · Layover Risk`;
  const major = Object.entries(A).filter(([, x]) => x.us && x.n_dep >= S.major_min_dep);
  const col = (k) => Object.fromEntries(major.map(([c, x]) => [c, x[k]]));
  const hh = (h) => (h % 12 === 0 ? 12 : h % 12) + (h < 12 ? "am" : "pm");

  // live conditions from the hourly TAF/METAR snapshot
  const live = wx?.stations?.[code];
  const cond = live?.base?.[Math.floor((Date.now() - Date.parse(`${wx.start}:00:00Z`)) / 3600e3)];      // this hour, not the snapshot's
  let now = "";
  if (cond) {
    const [cat, ts, snow, fz, gust] = cond;
    const [ic, word] = ts ? ["storm", "Thunderstorms"] : snow ? ["snow", "Snow"] : fz ? ["snow", "Freezing"] : cat >= 2 ? ["fog", "Low cloud or fog"] : cat === 1 ? ["cloud", "Cloudy"] : ["clear", "Clear"];
    now = `<span class="now">${icon(ic)}${word}${gust >= 25 ? `, gusts ${gust} kt` : ""}<small>now</small></span>`;
  }
  const alerts = Date.now() - Date.parse(wx?.generated) < 12 * 3600e3 ? nas?.airports?.[code] || [] : [];      // alerts end within the day

  root.innerHTML = `
    <section class="apt-stage">
      <div id="amap" class="amap"></div>
      <div class="apt-head">
        <h1>${code}</h1>
        <div class="apt-name"><b>${esc(place(a))}</b><span>${esc(a.name || "")}</span></div>
        <div class="apt-live">${now}${alerts.map((t) => `<span class="now alert">${icon("tower")}${esc(t)}</span>`).join("")}</div>
      </div>
    </section>
    <div class="amap-key" id="amap-key"></div>
    <nav class="jump" id="jump" aria-label="On this page" hidden></nav>
    ${gradeCards()}
    <section class="tiles" id="tiles"></section>
    <section id="body"></section>`;

  // ------------------------------------------------------------ route map
  const m = new WorldMap($("#amap"), world, { onHover: (d, e) => {
    if (!d) return tip(null);
    const r = (a.routes || []).find((x) => x[0] === d.code);
    tip(`<b class="tip-code">${d.code}</b> ${esc(place(A[d.code] || {}))}` + (r ? `<br>${icon("plane")} ${num(Math.round(r[1] / 365 * 10) / 10)} flights a day<br>${icon("clock")} ${pct(r[2])} on time` : ""), e.clientX, e.clientY);
  }, onClick: (d, x, y) => { if (A[d.code] && d.code !== code) openAirport(d.code, x, y); }, fill: true });
  const routes = (a.routes || []).filter((r) => A[r[0]] || r[0]);
  const geo = (c) => (A[c] ? [A[c].lon, A[c].lat] : null);
  const dests = routes.map((r) => ({ r, g: geo(r[0]) })).filter((x) => x.g);
  const maxN = Math.max(1, ...routes.map((r) => r[1]));
  m.setArcs(dests.map(({ r, g }) => ({ from: [a.lon, a.lat], to: g, color: divColor(nat.arr_ot - r[2], 0.03), width: 1 + 3 * Math.sqrt(r[1] / maxN) })));
  m.describe(dests.length ? `Map of the ${dests.length} busiest routes from ${code}, with the share of flights on time: ${routes.filter((r) => geo(r[0])).map((r) => `${A[r[0]].city || r[0]} ${pct(r[2])}`).join(", ")}.` : `Map of the airports around ${code}.`);
  const near = dests.length ? [] : Object.entries(A).filter(([c, x]) => c !== code && Math.abs(x.lat - a.lat) < 14 && Math.abs(x.lon - a.lon) < 28)
    .map(([c, x]) => ({ code: c, lon: x.lon, lat: x.lat, r: 3.5, fill: "#9AA3AD" }));
  m.setDots([...near, ...dests.map(({ r, g }) => ({ code: r[0], lon: g[0], lat: g[1], r: 3.5, fill: C.mute })),
    { code, lon: a.lon, lat: a.lat, r: 8, fill: C.sign, cls: "here" }]);
  const pts = [[a.lon, a.lat], ...dests.map((x) => x.g)];
  // the headline sits on the map, so frame the routes in what it leaves free
  const H = $("#amap").getBoundingClientRect(), T = $(".apt-head").getBoundingClientRect(), wide = innerWidth > 860;
  const inset = wide ? { l: 0.4, r: 0.06, t: 0.1, b: 0.08 } : { l: 0.08, r: 0.1, t: Math.min(0.6, (T.bottom - H.top) / H.height + 0.05), b: 0.08 };
  m.view(dests.length ? boundsFor(world, pts, 0.03) : boundsFor(world, [[a.lon - 25, a.lat - 12], [a.lon + 25, a.lat + 12]], 0), false, inset);
  const busy = (n) => (A[n.code].n_dep || A[n.code].n_meas || 0);
  m.placeLabels([{ at: [a.lon, a.lat], text: code, size: 17, gap: 13, to: dests.map((x) => x.g) },
    ...dests.filter(({ r }) => A[r[0]]).map(({ r, g }) => ({ at: g, text: r[0], size: 12, gap: 8, cls: "maplabel small", to: [[a.lon, a.lat]], optional: true })),
    ...near.filter((n) => { const x = A[n.code]; return x.curated || (x.n_dep || 0) >= 20000 || (x.n_meas || 0) >= 30000; }).sort((p, q) => busy(q) - busy(p)).slice(0, wide ? 30 : 14)
      .map((n) => ({ at: [n.lon, n.lat], text: n.code, size: 12, gap: 7, cls: "maplabel small", optional: true }))]);
  if (dests.length) $("#amap-key").innerHTML = `${icon("route")} <span>top ${dests.length} routes</span> <span class="lg">${["#1F5FA8", "#7FA3D1", "#9AA3AD", "#D488AE", "#B4236C"].map((c) => `<i style="background:${c}"></i>`).join("")}</span> <span>more → less on time</span>`;

  // ------------------------------------------------------------ tiles
  const tile = (ic, label, val, k, opts = {}) => `<div class="tile">${icon(ic)}<span class="tile-l">${label}</span><span class="tile-v">${val}</span><div class="tile-strip" data-k="${k || ""}" data-opts='${JSON.stringify(opts)}'></div></div>`;
  if (a.us) {
    $("#tiles").innerHTML =
      tile("clock", "on time", pct(a.arr_ot), "arr_ot", { name: "On time", better: "more", worse: "less" }) +
      tile("route", "miss a 1 h connection", a.conn != null ? pct(a.conn, 1) : "–", a.conn != null ? "conn" : "", { name: "Miss a 1 hour connection", lower: true, better: "easier", worse: "harder", d: 1 }) +
      tile("cancel", "cancelled", pct(a.cx, 1), "cx", { name: "Cancelled", lower: true, better: "fewer", worse: "more", d: 1 }) +
      tile("taxi", "taxi to takeoff", `${a.taxi_out ?? "–"}<small>min</small>`, "taxi_out", { name: "Minutes of taxi to takeoff", lower: true, better: "shorter", worse: "longer", min: true });
    for (const el of root.querySelectorAll(".tile-strip[data-k]")) {
      const k = el.dataset.k; if (!k) continue;
      const o = JSON.parse(el.dataset.opts);
      const vals = col(k); if (!(code in vals)) vals[code] = a[k];
      strip(el, vals, code, { fmt: o.min ? (v) => `${v}m` : (v) => pct(v, o.d || 0), lowerIsBetter: !!o.lower, better: o.better, worse: o.worse, name: o.name });
    }
  } else {
    const src = { aci2025: "ACI Europe 2025", cirium2025: "Cirium 2025", est: "regional estimate", ukcaa: "UK CAA, measured",
      euro: "estimated from EUROCONTROL", anac: "ANAC Brazil, measured" }[a.src] || a.src;
    $("#tiles").innerHTML = tile("clock", "arrivals on time", pct(a.arr_ot)) + tile("plane", "departures on time", pct(a.dep_ot)) +
      `<div class="tile src">${icon("layers")}<span class="tile-l">source</span><span class="tile-v small">${esc(src)}</span></div>`;
  }

  // ------------------------------------------------------------ body
  const body = $("#body");
  if (a.us) {
    const bestIdx = a.conn_hr ? a.conn_hr.reduce((b, v, i) => (v != null && (b == null || v < a.conn_hr[b]) ? i : b), null) : null;
    const hours = [6, 8, 10, 12, 14, 16, 18, 20, 22];
    body.innerHTML = `
      <section class="row2">
        <div data-jump="Delays"><h2>Late departures by hour</h2><div id="clock"></div></div>
        <div data-jump="Best time"><h2>Connection risk through the day</h2><div id="connhr"></div>
          ${bestIdx != null ? `<p class="callout">${icon("check")} Best time to connect: <b>${hh(hours[bestIdx])}</b> (${pct(a.conn_hr[bestIdx], 1)})</p>` : ""}</div>
      </section>
      <section data-jump="Trend"><h2>Three years on time</h2><div id="trend"></div></section>
      <section data-jump="Causes"><h2>Why flights here run late</h2><div class="causes" id="causes"></div></section>
      <section data-jump="Weather"><h2>Weather year</h2><div class="wxyear" id="wxyear"></div></section>
      <section data-jump="Airlines"><h2>Airlines</h2><ol class="airlines" id="carriers"></ol></section>`;
    delayClock($("#clock"), a.hour, { size: 300 });
    if (a.conn_hr) {
      connHour($("#connhr"), hours, a.conn_hr);
    } else $("#connhr").innerHTML = `<p class="hint">Not enough connecting traffic to estimate.</p>`;
    const ot = (arr) => arr.map((v) => (v == null ? null : 1 - v));
    lineChart($("#trend"), [{ name: code, values: ot(a.trend), color: C.ink }, { name: "US", values: ot(nat.trend), color: "#9AA3AD", dash: true }], nat.months,
      { fmt: (v) => pct(v), height: 190, name: "Flights on time by month" });
    const cz = a.causes || {};
    const parts = [["plane", "Airline", cz.d_carrier], ["storm", "Weather", cz.d_weather], ["tower", "Air traffic", cz.d_nas], ["clock", "Late aircraft", cz.d_late_ac]];
    const top = Math.max(...parts.map((p) => p[2] || 0));
    $("#causes").innerHTML = parts.map(([ic, l, v]) => `<div class="cause">${icon(ic)}<span class="cause-v">${pct(v)}</span><span class="cause-l">${l}</span><span class="bar"><i style="width:${((v || 0) * 100).toFixed(0)}%;background:${v === top ? C.miss : C.quiet}"></i></span></div>`).join("");
    const W = a.wx_m;
    if (W) {
      const items = [["storm", "thunder", W.ts, a.wx.ts], ["fog", "low cloud & fog", W.lowvis, a.wx.lowvis], ["snow", "snow", W.snow, a.wx.snow]].filter((x) => x[3] > 0);
      $("#wxyear").innerHTML = items.map(([ic, l, , tot], i) => `<div class="wxm">${icon(ic)}<span class="wxm-v">${num(tot)}<small> h/yr</small></span><span class="wxm-l">${l}</span><div id="wxm${i}"></div></div>`).join("");
      items.forEach(([, , vals], i) => monthBars($(`#wxm${i}`), vals, { name: `Hours of ${items[i][1]} by month` }));
    } else $("#wxyear").innerHTML = `<p class="hint">No weather history for this airport.</p>`;
    $("#carriers").innerHTML = (a.carriers || []).filter(([m]) => !DEFUNCT[m]).map(([m, sh], i) => `<li><span class="al-name">${esc(CARRIER_NAMES[m] || m)}</span><span class="bar"><i style="width:${(sh * 100).toFixed(0)}%;background:${i ? C.quiet : C.route}"></i></span><span class="v">${pct(sh)}</span></li>`).join("");
  } else {
    const walkR = a.walk || [6, 12, 22];
    const steps = [["plane", "off the plane", [3, 9, 20]], a.pp && ["passport", "passport check", a.pp], a.xsec && a.xsec !== "none" && ["shield", a.xsec === "all" ? "transfer security" : "security*", [6, 12, 30]],
      ["walk", "to the gate", walkR], a.term && ["terminal", "terminal change", a.term], a.precl && ["passport", "US preclearance", [15, 30, 60]], ["door", "boarding closes", [12, 16, 22]]].filter(Boolean);
    const late = a.ot_m ? a.ot_m.map((v) => (v == null ? null : Math.round((1 - v) * 100))) : null;
    body.innerHTML = (late ? `<section data-jump="Delays"><h2>Late arrivals by month</h2><div class="mbar-wide" id="latem"></div>
      <p class="hint">${a.src === "euro" ? "Estimated from EUROCONTROL departure-delay data." : a.src === "ukcaa" ? "Measured: every scheduled arrival, UK CAA." : a.src === "anac" ? "Measured: every scheduled arrival, ANAC Brazil. Cancelled flights count as late." : "Published yearly level, shaped by this airport's own monthly EUROCONTROL data."}</p></section>` : "")
      + `<section data-jump="Connecting"><h2>Connecting here</h2><ol class="flow">${steps.map(([ic, l, r], i) =>
      `<li>${icon(ic)}<span class="flow-v">${r ? r[1] : "–"}<small> min</small></span><span class="flow-l">${l}</span>${r ? `<span class="flow-r">${r[0]}–${r[2]}</span>` : ""}</li>`).join("")}</ol>
      ${a.xsec === "intl" ? `<p class="hint">* only when arriving from outside Schengen</p>` : ""}
      ${a.note ? `<p class="note">${icon("layers")} ${esc(a.note)}</p>` : ""}
      ${a.curated === false ? `<p class="hint">Typical times: this airport's transfer rules haven't been written up yet.</p>` : ""}</section>`;
    if (late) monthBars($("#latem"), late, { name: "Late arrivals by month", markLow: true, fmt: (v) => `${v}% more than 15 min late`, label: (v) => `${v}%` });
  }
  jumpBar($("#jump"));
  if (live?.metar || live?.taf) body.insertAdjacentHTML("beforeend", `<details class="rawwx"><summary>Raw METAR and TAF</summary><div class="raw">${esc(live.metar || "")}\n\n${esc(live.taf || "")}</div></details>`);
}

/** Transfer and comfort grades, each with the number or survey behind it. */
function gradeCards() {
  const g = GR?.airports?.[code];
  if (!GR || (!g && !a.curated)) return "";
  const t = g?.t, link = (u, s) => `<a href="${esc(u)}">${esc(s)}</a>`;
  const how = !t ? "Not graded yet: no connection time checked for this airport." : t.min
    ? `<b>${t.min} min</b> is the published minimum for an international connection (${link(t.url, t.by)}). ${esc(t.note || "")}`
    : `<b>${pct(t.miss, 1)}</b> miss a 1 h domestic connection. Arriving from abroad adds customs and bag re-check.`;
  const feel = g?.c ? `How passengers rated the experience, facilities and comfort (${link(GR.comfort_src.url, GR.comfort_src.name)}).` : "Not graded: not in the passenger survey.";
  return `<section class="grades" data-jump="Grades" aria-label="Airport grades">
    <div class="gcard">${grade(t?.g, "Transfer")}<div><h2>Transfer</h2><p>${how}</p></div></div>
    <div class="gcard">${grade(g?.c, "Comfort")}<div><h2>Comfort</h2><p>${feel}</p></div></div></section>`;
}

function connHour(host, hours, vals) {
  const w = Math.max(260, Math.min(560, host.clientWidth || 480)), h = 200, m = { l: 40, r: 12, t: 14, b: 26 };
  const vmax = Math.max(...vals.filter((v) => v != null)) * 1.15, vmin = Math.min(...vals.filter((v) => v != null)) * 0.85;
  const x = (i) => m.l + (i / (hours.length - 1)) * (w - m.l - m.r), y = (v) => m.t + (1 - (v - vmin) / (vmax - vmin)) * (h - m.t - m.b);
  const best = vals.reduce((b, v, i) => (v != null && (b == null || v < vals[b]) ? i : b), null);
  const worst = vals.reduce((b, v, i) => (v != null && (b == null || v > vals[b]) ? i : b), null);
  const d = vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const area = d + `L${x(vals.length - 1)},${h - m.b}L${x(0)},${h - m.b}Z`;
  const lab = (H) => (H % 12 === 0 ? 12 : H % 12) + (H < 12 ? "a" : "p");
  host.innerHTML = `<svg viewBox="0 0 ${w} ${h}" class="line" role="img" aria-label="Chance of missing a 1 hour connection by arrival time. ${hours.map((H, i) => `${lab(H)}m, ${pct(vals[i], 1)}`).join("; ")}.">
    ${[vmin, (vmin + vmax) / 2, vmax].map((v) => `<line x1="${m.l}" x2="${w - m.r}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${m.l - 6}" y="${y(v) + 4}" text-anchor="end" class="axislbl">${pct(v, 0)}</text>`).join("")}
    ${hours.map((H, i) => `<text x="${x(i)}" y="${h - 6}" text-anchor="middle" class="axislbl">${lab(H)}</text>`).join("")}
    <path d="${area}" fill="${C.quiet}" opacity="0.22"/><path d="${d}" fill="none" stroke="${C.ink}" stroke-width="2.5"/>
    ${vals.map((v, i) => `<circle data-i="${i}" cx="${x(i)}" cy="${y(v)}" r="${i === best ? 7 : 4}" fill="${i === best ? C.sign : i === worst ? C.miss : C.ink}" stroke="${i === best ? C.ink : "#EEF1F3"}" stroke-width="2"/>`).join("")}</svg>`;
  for (const c of host.querySelectorAll("circle")) {
    c.addEventListener("pointermove", (e) => tip(`<b>arriving ${lab(hours[+c.dataset.i])}m</b><br>${pct(vals[+c.dataset.i], 1)} miss a 1 h connection`, e.clientX, e.clientY));
    c.addEventListener("pointerleave", () => tip(null));
  }
}
