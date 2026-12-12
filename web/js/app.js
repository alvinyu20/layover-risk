import { Engine, fmtHr } from "./engine.js";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const engine = new Engine();
let ready = null;

// ------------------------------------------------------------------ time helpers
function tzOffsetMin(tz, utcMs) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour12: false, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(utcMs));
  const g = (t) => +p.find((x) => x.type === t).value;
  const asUTC = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour") % 24, g("minute"), g("second"));
  return (asUTC - utcMs) / 60000;
}
function localToUTC(dateStr, hhmm, tz) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const [hh, mm] = hhmm.split(":").map(Number);
  let guess = Date.UTC(y, m - 1, d, hh, mm);
  for (let i = 0; i < 2; i++) guess = Date.UTC(y, m - 1, d, hh, mm) - tzOffsetMin(tz, guess) * 60000;
  return new Date(guess);
}
function localDate(d, tz) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
const hhmmToStr = (v) => (v == null ? "" : `${String(Math.floor(v / 100) % 24).padStart(2, "0")}:${String(v % 100).padStart(2, "0")}`);
const pct = (p) => (p < 0.01 ? "<1" : p < 0.1 ? (p * 100).toFixed(1) : Math.round(p * 100).toString());
const band = (p) => (p < 0.05 ? "Low risk" : p < 0.12 ? "Moderate risk" : p < 0.25 ? "High risk" : "Very high risk");

// ------------------------------------------------------------------ itinerary form
function addLeg(values = {}) {
  const li = $("#leg-tpl").content.firstElementChild.cloneNode(true);
  $("#legs").appendChild(li);
  for (const [k, v] of Object.entries(values)) { const el = $(`[name=${k}]`, li); if (el) el.value = v; }
  const prev = li.previousElementSibling;
  if (!values.date) $("[name=date]", li).value = prev ? $("[name=date]", prev).value : new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  if (prev && !values.origin) $("[name=origin]", li).value = $("[name=dest]", prev).value;
  $(".remove", li).addEventListener("click", () => { li.remove(); renumber(); });
  for (const n of ["carrier", "number"]) $(`[name=${n}]`, li).addEventListener("change", () => lookupLeg(li));
  for (const n of ["carrier", "origin", "dest"]) $(`[name=${n}]`, li).addEventListener("input", (e) => { e.target.value = e.target.value.toUpperCase(); });
  $("[name=dest]", li).addEventListener("change", () => { const nx = li.nextElementSibling; if (nx && !$("[name=origin]", nx).value) $("[name=origin]", nx).value = $("[name=dest]", li).value; });
  renumber();
  return li;
}
function renumber() {
  const legs = $$("#legs .leg");
  legs.forEach((li, i) => {
    $(".leg-no", li).textContent = `Flight ${i + 1}`;
    $(".remove", li).hidden = legs.length <= 2;
    const hub = $("[name=dest]", li).value;
    $(".conn-opts summary", li).textContent = hub ? `Your connection at ${hub}` : "Your connection after this flight";
  });
}

async function lookupLeg(li) {
  await ready;
  const c = $("[name=carrier]", li).value.trim().toUpperCase();
  const n = $("[name=number]", li).value.trim();
  const out = $(".lookup", li);
  out.textContent = "";
  if (!c || !n) return;
  const legs = await engine.lookup(c, n);
  if (!legs.length) {
    out.textContent = c === "NK" ? "Spirit Airlines stopped flying in May 2026."
      : `${c}${n} isn't in the US schedule data (normal for international flights). Enter the airports and times from your booking.`;
    return;
  }
  const prev = li.previousElementSibling;
  const want = prev ? $("[name=dest]", prev).value : $("[name=origin]", li).value;
  const fill = (g, force = false) => {
    const set = (n, v) => { const el = $(`[name=${n}]`, li); if (force || !el.value) el.value = v; };
    set("origin", g.origin); set("dest", g.dest); set("dep", hhmmToStr(g.dep)); set("arr", hhmmToStr(g.arr));
    li.dataset.block = g.block ?? "";
    const nx = li.nextElementSibling;
    if (nx && !$("[name=origin]", nx).value) $("[name=origin]", nx).value = g.dest;
    if (nx && g.arr < g.dep && $("[name=date]", nx).value === $("[name=date]", li).value) {
      const d = new Date($("[name=date]", li).value + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + 1);
      $("[name=date]", nx).value = d.toISOString().slice(0, 10);
    }
    const diff = $("[name=dep]", li).value !== hhmmToStr(g.dep) || $("[name=arr]", li).value !== hhmmToStr(g.arr);
    out.textContent = diff
      ? `The ${monthName()} schedule shows ${g.origin}–${g.dest} ${hhmmToStr(g.dep)}–${hhmmToStr(g.arr)}. We kept the times you entered.`
      : `Filled from the ${monthName()} schedule (flew ${g.days} days that month). Check the times against your booking.`;
    renumber();
  };
  const match = legs.filter((g) => !want || g.origin === want);
  if (match.length === 1) { fill(match[0]); return; }
  const list = match.length ? match : legs;
  out.textContent = match.length ? `${c}${n} flies several routes from ${want}. Pick yours: `
    : `In the latest schedule ${c}${n} doesn't depart from ${want || "that airport"}. Its routes: `;
  for (const g of list.slice(0, 6)) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "quiet"; b.textContent = `${g.origin}–${g.dest} ${hhmmToStr(g.dep)}`;
    b.addEventListener("click", () => fill(g, true));
    out.appendChild(b);
  }
}
const monthName = () => new Date(engine.meta.data_months[1].replace("_", "-") + "-01T00:00:00Z").toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

function readTrip() {
  const legs = $$("#legs .leg").map((li) => {
    const v = (n) => $(`[name=${n}]`, li).value.trim();
    return { li, carrier: v("carrier").toUpperCase(), number: v("number"), date: v("date"), origin: v("origin").toUpperCase(),
             dest: v("dest").toUpperCase(), dep: v("dep"), arr: v("arr"), block: li.dataset.block ? Number(li.dataset.block) : null,
             seat: v("seat"), gates: v("gates"), bags: v("bags"), tickets: v("tickets") };
  });
  const f = $("#trip");
  const who = { precheck: f.precheck.checked, globalEntry: f.globalEntry.checked, visitor: f.visitor.checked, kids: f.kids.checked, mobility: f.mobility.checked };
  return { legs, who };
}

function resolveTimes(leg, i) {
  const o = engine.apt(leg.origin), d = engine.apt(leg.dest);
  if (!o?.tz) throw new Error(`Flight ${i + 1}: we don't recognise the airport code ${leg.origin}.`);
  if (!d?.tz) throw new Error(`Flight ${i + 1}: we don't recognise the airport code ${leg.dest}.`);
  if (!leg.date || !leg.dep || !leg.arr) throw new Error(`Flight ${i + 1}: add the date, departure and arrival times.`);
  const depUTC = localToUTC(leg.date, leg.dep, o.tz);
  let arrUTC = localToUTC(leg.date, leg.arr, d.tz);
  while (arrUTC <= depUTC) arrUTC = new Date(arrUTC.getTime() + 864e5);
  const block = (arrUTC - depUTC) / 60000;
  if (block > 22 * 60) throw new Error(`Flight ${i + 1}: the arrival time gives a ${Math.round(block / 60)}-hour flight. Check the date and times.`);
  return { ...leg, depUTC, arrUTC, block };
}

// ------------------------------------------------------------------ scoring
async function run(e) {
  e?.preventDefault();
  const err = $("#form-error");
  err.hidden = true;
  const btn = $("#go");
  btn.disabled = true; btn.textContent = "Scoring…";
  try {
    await ready;
    const { legs, who } = readTrip();
    if (legs.length < 2) throw new Error("Add at least two flights to score a connection.");
    const R = legs.map(resolveTimes);
    const results = [];
    for (let i = 0; i < R.length - 1; i++) {
      const I = R[i], O = R[i + 1];
      if (I.dest !== O.origin) throw new Error(`Flight ${i + 2} leaves from ${O.origin}, but flight ${i + 1} lands at ${I.dest}. Connections between different airports aren't supported.`);
      const L = (O.depUTC - I.arrUTC) / 60000;
      if (L <= 0) {
        const arrDate = localDate(I.arrUTC, engine.apt(I.dest).tz);
        throw new Error(arrDate !== I.date
          ? `Flight ${i + 1} lands at ${I.dest} on ${arrDate} (local time), so flight ${i + 2}'s date should probably be ${arrDate}.`
          : `Flight ${i + 2} departs before flight ${i + 1} lands. Check the dates and times.`);
      }
      if (L > 24 * 60) throw new Error(`The stop at ${I.dest} is over 24 hours, which isn't a connection. Score the trips separately.`);
      const r = await engine.score({
        inbound: { carrier: I.carrier, number: I.number, origin: I.origin, dest: I.dest, depUTC: I.depUTC, arrUTC: I.arrUTC, block: I.block },
        outbound: { carrier: O.carrier, number: O.number, origin: O.origin, dest: O.dest, depUTC: O.depUTC, block: O.block },
        transfer: { seat: I.seat, gates: I.gates, bags: I.bags, tickets: I.tickets, ...who },
      });
      results.push({ I, O, r });
    }
    render(results);
  } catch (ex) {
    err.textContent = ex.message; err.hidden = false;
    console.error(ex);
  } finally {
    btn.disabled = false; btn.textContent = "Score my connections";
  }
}

// ------------------------------------------------------------------ rendering
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function render(results) {
  const root = $("#results");
  root.innerHTML = "";
  if (results.length > 1) {
    const all = results.reduce((a, x) => a * (1 - x.r.pMiss), 1);
    root.insertAdjacentHTML("beforeend", `<p class="overall">Chance you make every connection: <strong>${pct(all)}%</strong>. Each one is scored below.</p>`);
  }
  for (const { I, O, r } of results) {
    const el = renderConn(I, O, r);
    root.appendChild(el);
    el._draw(); // charts measure their container, so draw once attached
  }
  root.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
}

function renderConn(I, O, r) {
  const hub = I.dest;
  const A = engine.apt(hub) || {};
  const el = document.createElement("article");
  el.className = "conn";
  const L = Math.round(r.L);
  const conf = { high: "High confidence", medium: "Medium confidence", lower: "Lower confidence" }[r.confidence];
  el.innerHTML = `
    <div class="sign" role="group" aria-label="Risk of missing ${esc(O.carrier + O.number)} at ${esc(hub)}">
      <div class="apt">${esc(hub)} <span>${esc(A.city || A.name || "")}</span></div>
      <div class="pct">${pct(r.pMiss)}<small>%</small></div>
      <div class="what"><b>${band(r.pMiss)}</b>chance of missing ${O.number ? `${esc(O.carrier)}${esc(O.number)}` : `your ${esc(O.carrier)} flight`} to ${esc(O.dest)}</div>
      <div class="meta">
        <span>${Math.floor(L / 60) ? Math.floor(L / 60) + " h " : ""}${L % 60} min layover</span>
        <span>You need about ${Math.round(r.tMedian)} min to change planes</span>
        <span class="conf">${conf}</span>
      </div>
    </div>
    <div class="block ribbon"><h3>How much time you need versus the risk</h3><div class="chart"></div>
      <p class="caption">The pink area is the chance of missing this connection if you need the number of minutes along the bottom to get from the arriving gate to the departing door. The blue band is the range we estimate for you. Late arrivals, early or late onward departures, and cancellations are all included.</p></div>
    <div class="block"><h3>What's driving it</h3><ul class="drivers"></ul></div>
    <div class="block two">
      <div><h3>Your transfer time</h3><ol class="steps"></ol></div>
      <div><h3>If you miss it</h3><div class="miss"></div></div>
    </div>
    <div class="block curve"><h3>Risk at other layover lengths</h3><div class="chart"></div></div>
    <div class="block two"><div class="wx"><h3>Weather at ${esc(hub)}</h3></div><div class="about"><h3>About this estimate</h3></div></div>`;

  el._draw = () => { drawRibbon($(".ribbon .chart", el), r); drawCurve($(".curve .chart", el), r); };

  const ul = $(".drivers", el);
  if (!r.factors.length) ul.innerHTML = `<li><span></span><span>Close to a typical connection on every factor we measure.</span></li>`;
  for (const f of r.factors) {
    const pts = f.delta * 100;
    ul.insertAdjacentHTML("beforeend", `<li><span class="d ${pts > 0 ? "up" : "down"}">${pts > 0 ? "+" : "−"}${Math.abs(pts).toFixed(1)}</span>
      <span>${esc(f.label)}${f.detail ? `<small>${esc(f.detail)}</small>` : ""}</span></li>`);
  }
  ul.insertAdjacentHTML("afterend", `<p class="caption">Percentage points versus a typical connection on that factor alone.${r.pFloor >= 0.005 ? ` ${r.pFloor < 0.01 ? "Under 1%" : `About ${pct(r.pFloor)}%`} is the chance the inbound flight is cancelled or diverted, which no layover protects against.` : ""}</p>`);

  const ol = $(".steps", el);
  for (const s of r.transferSteps) ol.insertAdjacentHTML("beforeend", `<li>${esc(s.label)} <span class="r">${s.range[0]}–${s.range[2]} min, usually ${s.range[1]}</span></li>`);

  const miss = $(".miss", el);
  const sep = I.tickets === "separate";
  let mt = "";
  if (r.next) {
    mt += r.next.count ? `<p>${r.next.count} later ${esc(O.carrier)} flight${r.next.count > 1 ? "s" : ""} to ${esc(O.dest)} today (${r.next.times.slice(0, 4).map(hhmmToStr).join(", ")}${r.next.count > 4 ? ", …" : ""}).</p>`
      : `<p>This is the last ${esc(O.carrier)} flight to ${esc(O.dest)} of the day, so missing it likely means an overnight stay.</p>`;
  } else mt += `<p>We don't have the ${esc(O.carrier)} schedule from ${esc(hub)} to ${esc(O.dest)}, so we can't list backup flights.</p>`;
  mt += `<p>Chance the onward flight itself is cancelled: ${pct(r.pCx)}%.</p>`;
  if (sep) mt += `<p class="alert">On separate tickets the second airline doesn't have to rebook you if you miss it.</p>`;
  miss.innerHTML = mt;

  const wx = $(".wx", el);
  const w = r.weather.hub;
  const catName = ["clear or high cloud", "moderate cloud or haze", "low cloud or poor visibility", "very low cloud or fog"];
  if (w) {
    const b = w.base;
    wx.insertAdjacentHTML("beforeend", `<p>Forecast around your arrival: ${catName[b[0]]}${b[1] ? ", thunderstorms" : ""}${b[2] ? ", snow" : ""}${b[3] ? ", freezing conditions" : ""}${b[4] >= 25 ? `, gusts to ${b[4]} kt` : ""}.</p>`);
    if (w.adv) wx.insertAdjacentHTML("beforeend", `<p>${Math.round(w.p * 100)}% chance of temporarily worse: ${catName[w.adv[0]]}${w.adv[1] ? ", thunderstorms" : ""}${w.adv[2] ? ", snow" : ""}.</p>`);
  } else {
    wx.insertAdjacentHTML("beforeend", `<p>Your arrival is beyond the airport forecast (about 30 hours), so the score uses typical weather for the season.</p>`);
  }
  if (r.nas?.length) wx.insertAdjacentHTML("beforeend", `<p class="alert">FAA right now: ${r.nas.map(esc).join("; ")}</p>`);
  const raw = r.weather.raw;
  if (raw?.metar || raw?.taf) wx.insertAdjacentHTML("beforeend", `<details><summary>Raw METAR and TAF</summary><div class="raw">${esc(raw.metar || "")}\n\n${esc(raw.taf || "")}</div></details>`);

  const ab = $(".about", el);
  ab.insertAdjacentHTML("beforeend", `<p>${conf}. ${r.model === "A" ? "Scored with the full model trained on US flight records." : "Scored with the portable model, which uses airport and airline punctuality figures."}</p>`);
  if (r.notes.length) ab.insertAdjacentHTML("beforeend", `<ul class="notes">${r.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`);
  return el;
}

function svg(w, h, body) { return `<svg viewBox="0 0 ${w} ${h}" role="img">${body}</svg>`; }

const chartW = (host) => Math.round(Math.max(300, Math.min(680, host.clientWidth || 640)));

function drawRibbon(host, r) {
  const W = chartW(host), H = W < 460 ? 230 : 220, m = { l: 40, r: 12, t: 14, b: 34 };
  const pts = r.needCurve;
  const xMax = pts[pts.length - 1][0];
  const top = Math.max(0.1, ...pts.map((p) => p[1]));
  const step = top > 0.5 ? 0.25 : top > 0.2 ? 0.1 : 0.05;
  const yMax = Math.min(1, Math.ceil(top / step) * step);
  const x = (v) => m.l + (v / xMax) * (W - m.l - m.r);
  const y = (v) => H - m.b - (v / yMax) * (H - m.t - m.b);
  const q = r.Tq, lo = q[1], hi = q[q.length - 2], med = r.tMedian;
  let area = `M${x(pts[0][0])},${y(0)} ` + pts.map((p) => `L${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(" ") + ` L${x(xMax)},${y(0)} Z`;
  let line = pts.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(" ");
  const ticksX = [];
  const xs = xMax > 150 || W < 460 ? 30 : 15;
  for (let v = 0; v <= xMax; v += xs) ticksX.push(`<text x="${x(v)}" y="${H - m.b + 16}" text-anchor="middle">${v}</text>`);
  const yt = []; for (let v = 0; v <= yMax + 1e-9; v += step) yt.push(v);
  const ticksY = yt.map((v) => `<text x="${m.l - 6}" y="${y(v) + 4}" text-anchor="end">${Math.round(v * 100)}%</text><line x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}" stroke="#C9D0D7" stroke-width="1"/>`);
  host.innerHTML = svg(W, H, `
    <g class="axis">${ticksY.join("")}${ticksX.join("")}<text x="${(m.l + W - m.r) / 2}" y="${H - 2}" text-anchor="middle">${W < 460 ? "minutes you need, gate to closing door" : "minutes you need from gate arrival to the closing door"}</text></g>
    <rect x="${x(lo)}" y="${m.t}" width="${Math.max(2, x(hi) - x(lo))}" height="${H - m.t - m.b}" fill="#1F5FA8" opacity="0.14"/>
    <path d="${area}" fill="#B4236C" opacity="0.22"/>
    <path d="${line}" fill="none" stroke="#B4236C" stroke-width="2.5"/>
    <line x1="${x(med)}" x2="${x(med)}" y1="${m.t}" y2="${H - m.b}" stroke="#1F5FA8" stroke-width="2"/>
    <text class="lbl strong" x="${x(med) + 5}" y="${m.t + 12}">you, about ${Math.round(med)} min</text>
    ${r.L <= xMax ? `<line x1="${x(r.L)}" x2="${x(r.L)}" y1="${m.t}" y2="${H - m.b}" stroke="#1A2330" stroke-dasharray="4 3"/><text class="lbl" x="${x(r.L) - 5}" y="${m.t + 26}" text-anchor="end">layover ${Math.round(r.L)} min</text>` : ""}`);
}

function drawCurve(host, r) {
  const W = chartW(host), H = 170, m = { l: 40, r: 12, t: 12, b: 32 };
  const pts = r.layoverCurve;
  const top = Math.max(0.05, ...pts.map((p) => p[1]));
  const step = top > 0.5 ? 0.25 : top > 0.2 ? 0.1 : top > 0.1 ? 0.05 : 0.02;
  const yMax = Math.min(1, Math.ceil(top / step) * step);
  const x = (v) => m.l + ((v - 30) / 270) * (W - m.l - m.r);
  const y = (v) => H - m.b - (v / yMax) * (H - m.t - m.b);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(" ");
  const cur = Math.max(30, Math.min(300, r.L));
  const ticks = (W < 460 ? [30, 60, 120, 180, 240, 300] : [30, 60, 90, 120, 180, 240, 300]).map((v) => `<text x="${x(v)}" y="${H - m.b + 16}" text-anchor="middle">${v < 60 ? v + "m" : v / 60 + "h"}</text>`).join("");
  const yv = []; for (let v = 0; v <= yMax + 1e-9; v += step) yv.push(v);
  const ty = yv.map((v) => `<text x="${m.l - 6}" y="${y(v) + 4}" text-anchor="end">${Math.round(v * 100)}%</text><line x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}" stroke="#C9D0D7"/>`).join("");
  host.innerHTML = svg(W, H, `<g class="axis">${ty}${ticks}<text x="${(m.l + W - m.r) / 2}" y="${H - 2}" text-anchor="middle">layover length</text></g>
    <path d="${line}" fill="none" stroke="#1A2330" stroke-width="2"/>
    <circle cx="${x(cur)}" cy="${y(r.pMiss)}" r="5" fill="#FFC20E" stroke="#1A2330" stroke-width="2"/>`);
}

// ------------------------------------------------------------------ boot
let resizeT;
addEventListener("resize", () => {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => $$("#results .conn").forEach((el) => el._draw?.()), 150);
});

async function boot() {
  addLeg(); addLeg();
  $("#add-leg").addEventListener("click", () => addLeg());
  $("#trip").addEventListener("submit", run);
  $("#example").addEventListener("click", loadExample);
  ready = engine.load(".").then(() => {
    const m = engine.meta;
    const fmt = (s) => new Date(s.replace("_", "-") + "-01T00:00:00Z").toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
    const wxT = engine.wx?.generated ? new Date(engine.wx.generated).toLocaleString([], { hour: "numeric", minute: "2-digit", month: "short", day: "numeric" }) : null;
    $("#data-status").textContent = `Flight history through ${fmt(m.stats_months[m.stats_months.length - 1])}. ` +
      (wxT ? `Airport weather updated ${wxT}.` : "Live airport weather is unavailable right now.");
  }).catch((e) => {
    $("#data-status").textContent = `Couldn't load the flight data (${e.message}). Reload the page to try again.`;
    throw e;
  });
}

async function loadExample() {
  await ready;
  const ex = engine.meta.example;
  if (!ex) return;
  $("#legs").innerHTML = "";
  const d = new Date(Date.now() + 864e5 * 10).toISOString().slice(0, 10);
  for (const leg of ex) addLeg({ ...leg, date: d });
  renumber();
}

boot();
