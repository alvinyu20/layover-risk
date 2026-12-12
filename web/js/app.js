import { Engine } from "./engine.js";
import { nav, icon, esc, $, $$, C, reducedMotion } from "./ui.js";
import { WorldMap, boundsFor } from "./map.js";

nav("check");
const engine = new Engine();
let ready = null;
let heroMap = null;

// ------------------------------------------------------------------ time helpers
function tzOffsetMin(tz, utcMs) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour12: false, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(utcMs));
  const g = (t) => +p.find((x) => x.type === t).value;
  return (Date.UTC(g("year"), g("month") - 1, g("day"), g("hour") % 24, g("minute"), g("second")) - utcMs) / 60000;
}
function localToUTC(dateStr, hhmm, tz) {
  const [y, m, d] = dateStr.split("-").map(Number), [hh, mm] = hhmm.split(":").map(Number);
  let guess = Date.UTC(y, m - 1, d, hh, mm);
  for (let i = 0; i < 2; i++) guess = Date.UTC(y, m - 1, d, hh, mm) - tzOffsetMin(tz, guess) * 60000;
  return new Date(guess);
}
const localDate = (d, tz) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const hhmmToStr = (v) => (v == null ? "" : `${String(Math.floor(v / 100) % 24).padStart(2, "0")}:${String(v % 100).padStart(2, "0")}`);
const pct = (p) => (p < 0.01 ? "<1" : p > 0.99 ? ">99" : p < 0.1 ? (p * 100).toFixed(1) : Math.round(p * 100).toString());
const band = (p) => (p < 0.05 ? "Low risk" : p < 0.12 ? "Moderate risk" : p < 0.25 ? "High risk" : "Very high risk");
const parseCode = (s) => { const m = /^\s*([A-Za-z0-9]{2})\s*(\d{1,4})\s*$/.exec(s || ""); return m ? { carrier: m[1].toUpperCase(), number: String(+m[2]) } : null; };

// ------------------------------------------------------------------ option controls
const SEGS = {
  seat: [["", "Not sure"], ["front", "Front"], ["middle", "Middle"], ["back", "Back"]],
  gates: [["unknown", "Not sure"], ["same", "Same area"], ["concourse", "Other concourse"], ["terminal", "Other terminal"], ["landside", "+ security"]],
  bags: [["none", "Carry-on"], ["through", "Checked"]],
  tickets: [["one", "One booking"], ["separate", "Separate"]],
};
const SEG_ICON = { seat: "seat", gates: "walk", bags: "bag", tickets: "ticket" };
const YOU = [["precheck", "shield", "PreCheck"], ["globalEntry", "passport", "Global Entry"], ["visitor", "globe", "Visitor to the US"],
  ["kids", "child", "With kids"], ["mobility", "wheelchair", "Wheelchair"]];
let uid = 0;

function buildSegs(li) {
  const id = ++uid;
  for (const seg of $$(".seg", li)) {
    const name = seg.dataset.name;
    seg.innerHTML = `<span class="seg-l">${icon(SEG_ICON[name])}${seg.dataset.label}</span><span class="seg-o">${SEGS[name].map(([v, l], i) =>
      `<label><input type="radio" name="${name}-${id}" value="${v}" ${i === 0 ? "checked" : ""}><span>${l}</span></label>`).join("")}</span>`;
  }
  $(".edit", li).innerHTML = icon("edit");
  $(".remove", li).innerHTML = icon("close");
}
const segVal = (li, name) => $(`.seg[data-name=${name}] input:checked`, li)?.value ?? "";

// ------------------------------------------------------------------ itinerary
function addLeg(values = {}) {
  const li = $("#leg-tpl").content.firstElementChild.cloneNode(true);
  $("#legs").appendChild(li);
  buildSegs(li);
  $("[name=code]", li).placeholder = ["UA 1234", "DL 456", "AA 78", "AS 901"][($$("#legs .leg").length - 1) % 4];
  for (const [k, v] of Object.entries(values)) { const el = $(`[name=${k}]`, li); if (el) el.value = v; }
  const prev = li.previousElementSibling;
  if (!values.date) $("[name=date]", li).value = prev ? $("[name=date]", prev).value : new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  if (prev && !values.origin) $("[name=origin]", li).value = $("[name=dest]", prev).value;
  $(".remove", li).addEventListener("click", () => { li.remove(); renumber(); drawHero(); });
  $(".edit", li).addEventListener("click", () => showDetail(li, $(".leg-detail", li).hidden));
  const code = $("[name=code]", li);
  let t;
  code.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => { if (parseCode(code.value)) lookupLeg(li); }, 450); });
  code.addEventListener("change", () => lookupLeg(li));
  for (const n of ["origin", "dest"]) $(`[name=${n}]`, li).addEventListener("input", (e) => { e.target.value = e.target.value.toUpperCase(); });
  for (const n of ["origin", "dest", "dep", "arr"]) $(`[name=${n}]`, li).addEventListener("change", () => { routeLine(li); renumber(); drawHero(); });
  renumber();
  routeLine(li);
  return li;
}

function showDetail(li, open) {
  $(".leg-detail", li).hidden = !open;
  $(".edit", li).setAttribute("aria-expanded", open);
}

function renumber() {
  const legs = $$("#legs .leg");
  legs.forEach((li) => {
    $(".remove", li).hidden = legs.length <= 2;
    const hub = $("[name=dest]", li).value;
    $(".conn-at", li).innerHTML = hub ? `${icon("route")}<span>Connecting at <b>${esc(hub)}</b></span>` : `${icon("route")}<span>Your connection</span>`;
  });
  $("#add-leg").innerHTML = `${icon("plus")}<span>Add a flight</span>`;
}

function routeLine(li) {
  const v = (n) => $(`[name=${n}]`, li).value;
  const el = $(".leg-route", li);
  if (v("origin") && v("dest")) {
    el.innerHTML = `<span class="rt-apt">${esc(v("origin"))}</span><span class="rt-t">${esc(v("dep") || "--:--")}</span>
      <span class="rt-line">${icon("plane")}</span><span class="rt-apt">${esc(v("dest"))}</span><span class="rt-t">${esc(v("arr") || "--:--")}</span>`;
    el.classList.add("on");
  } else { el.innerHTML = ""; el.classList.remove("on"); }
}

async function lookupLeg(li) {
  await ready;
  const out = $(".lookup", li);
  out.textContent = "";
  const p = parseCode($("[name=code]", li).value);
  if (!p) { if ($("[name=code]", li).value.trim()) out.textContent = "Use the airline code and number, like UA 1234."; return; }
  const { carrier: c, number: n } = p;
  const legs = await engine.lookup(c, n);
  if (!legs.length) {
    out.innerHTML = c === "NK" ? "Spirit Airlines stopped flying in May 2026." : `${icon("globe")} Not in the US schedule. Add the route and times from your booking.`;
    showDetail(li, true);
    return;
  }
  const prev = li.previousElementSibling;
  const want = prev ? $("[name=dest]", prev).value : $("[name=origin]", li).value;
  const fill = (g) => {
    $("[name=origin]", li).value = g.origin; $("[name=dest]", li).value = g.dest;
    $("[name=dep]", li).value = hhmmToStr(g.dep); $("[name=arr]", li).value = hhmmToStr(g.arr);
    li.dataset.block = g.block ?? "";
    const nx = li.nextElementSibling;
    if (nx) {
      const o = $("[name=origin]", nx);
      if (!o.value || o.value === want) o.value = g.dest;
      if (g.arr < g.dep && $("[name=date]", nx).value === $("[name=date]", li).value) {
        const d = new Date($("[name=date]", li).value + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + 1);
        $("[name=date]", nx).value = d.toISOString().slice(0, 10);
      }
    }
    out.innerHTML = "";
    showDetail(li, false);
    routeLine(li); renumber(); drawHero();
  };
  const match = legs.filter((g) => !want || g.origin === want);
  if (match.length === 1 || (!want && legs.length === 1)) { fill(match[0] || legs[0]); return; }
  const list = match.length ? match : legs;
  out.innerHTML = match.length ? `${c} ${n} flies several routes. Pick one: ` : `${c} ${n} doesn't leave ${esc(want)} in the latest schedule. Its routes: `;
  for (const g of list.slice(0, 6)) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "pick"; b.textContent = `${g.origin}–${g.dest} ${hhmmToStr(g.dep)}`;
    b.addEventListener("click", () => fill(g));
    out.appendChild(b);
  }
}

function readTrip() {
  const legs = $$("#legs .leg").map((li, i) => {
    const v = (n) => $(`[name=${n}]`, li).value.trim();
    const p = parseCode(v("code"));
    if (!p) throw new Error(`Flight ${i + 1}: add the flight number, like UA 1234.`);
    return { li, ...p, date: v("date"), origin: v("origin").toUpperCase(), dest: v("dest").toUpperCase(), dep: v("dep"), arr: v("arr"),
             block: li.dataset.block ? Number(li.dataset.block) : null,
             seat: segVal(li, "seat"), gates: segVal(li, "gates"), bags: segVal(li, "bags"), tickets: segVal(li, "tickets") };
  });
  const f = $("#trip");
  const who = Object.fromEntries(YOU.map(([k]) => [k, f[k].checked]));
  return { legs, who };
}

function resolveTimes(leg, i) {
  const o = engine.apt(leg.origin), d = engine.apt(leg.dest);
  if (!leg.origin || !leg.dest || !leg.dep || !leg.arr) { showDetail(leg.li, true); throw new Error(`Flight ${i + 1}: add the route and times.`); }
  if (!o?.tz) throw new Error(`Flight ${i + 1}: we don't recognise the airport code ${leg.origin}.`);
  if (!d?.tz) throw new Error(`Flight ${i + 1}: we don't recognise the airport code ${leg.dest}.`);
  if (!leg.date) throw new Error(`Flight ${i + 1}: add the date.`);
  const depUTC = localToUTC(leg.date, leg.dep, o.tz);
  let arrUTC = localToUTC(leg.date, leg.arr, d.tz);
  while (arrUTC <= depUTC) arrUTC = new Date(arrUTC.getTime() + 864e5);
  const block = (arrUTC - depUTC) / 60000;
  if (block > 22 * 60) throw new Error(`Flight ${i + 1}: those times give a ${Math.round(block / 60)}-hour flight. Check the date and times.`);
  return { ...leg, depUTC, arrUTC, block };
}

// ------------------------------------------------------------------ hero map
function drawHero() {
  if (!heroMap || !engine.airports) return;
  const legs = $$("#legs .leg").map((li) => [$("[name=origin]", li).value, $("[name=dest]", li).value]).filter(([o, d]) => engine.apt(o)?.lat && engine.apt(d)?.lat);
  const sample = !legs.length;
  const path = sample ? [["SEA", "ORD"], ["ORD", "BOS"]] : legs;
  const g = (c) => [engine.apt(c).lon, engine.apt(c).lat];
  heroMap.setArcs(path.map(([o, d]) => ({ from: g(o), to: g(d), color: sample ? "#9AA3AD" : C.ink, width: 2.5, opacity: 1 })));
  const codes = [...new Set(path.flat())];
  const ends = (i) => i === 0 || i === codes.length - 1;
  heroMap.setDots(codes.map((c, i) => ({ code: c, lon: g(c)[0], lat: g(c)[1], r: ends(i) ? 5 : 7, fill: ends(i) ? C.ink : C.sign, cls: ends(i) ? "" : "here" })));
  // airports close together (FRA and MUC, say) get their labels pushed apart
  const placed = [];
  heroMap.setLabels(codes.map((c) => {
    const [lon, lat] = g(c);
    const near = placed.filter(([x, y]) => Math.hypot(x - lon, y - lat) < 6).length;
    placed.push([lon, lat]);
    return { lon, lat, text: c, size: 15, dx: near % 2 ? -10 : 10, anchor: near % 2 ? "end" : null, dy: near ? 4 + 16 * Math.ceil(near / 2) : 4 };
  }));
  heroMap.view(boundsFor(heroMap.world, codes.map(g), 0.35), !reducedMotion());
}

// ------------------------------------------------------------------ scoring
async function run(e) {
  e?.preventDefault();
  const err = $("#form-error");
  err.hidden = true;
  const btn = $("#go");
  btn.disabled = true; btn.textContent = "Checking…";
  try {
    await ready;
    const { legs, who } = readTrip();
    if (legs.length < 2) throw new Error("Add at least two flights to check a connection.");
    const R = legs.map(resolveTimes);
    const results = [];
    for (let i = 0; i < R.length - 1; i++) {
      const I = R[i], O = R[i + 1];
      if (I.dest !== O.origin) throw new Error(`Flight ${i + 2} leaves from ${O.origin}, but flight ${i + 1} lands at ${I.dest}. Connections between different airports aren't supported.`);
      const L = (O.depUTC - I.arrUTC) / 60000;
      if (L <= 0) {
        const arrDate = localDate(I.arrUTC, engine.apt(I.dest).tz);
        throw new Error(arrDate !== I.date ? `Flight ${i + 1} lands on ${arrDate} local time, so flight ${i + 2}'s date is probably ${arrDate}.`
          : `Flight ${i + 2} departs before flight ${i + 1} lands. Check the dates and times.`);
      }
      if (L > 24 * 60) throw new Error(`The stop at ${I.dest} is over 24 hours, which isn't a connection.`);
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
    btn.disabled = false; btn.textContent = "Check my connections";
  }
}

// ------------------------------------------------------------------ rendering
function render(results) {
  const root = $("#results");
  root.innerHTML = "";
  if (results.length > 1) {
    const all = results.reduce((a, x) => a * (1 - x.r.pMiss), 1);
    root.insertAdjacentHTML("beforeend", `<div class="overall">${icon("check")}<b>${pct(all)}%</b><span>chance you make every connection</span></div>`);
  }
  for (const { I, O, r } of results) {
    const el = renderConn(I, O, r);
    root.appendChild(el);
    el._draw();
  }
  root.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
}

const FACTOR_ICON = (label) => /track record|Punctuality leaving/.test(label) ? "plane" : /Connecting at/.test(label) ? "tower"
  : /Time of day/.test(label) ? "clock" : /Season/.test(label) ? "clear" : /weather/i.test(label) ? "storm" : "walk";
const STEP_ICON = (label) => /Get off/.test(label) ? "plane" : /immigration|Passport|passport|preclearance|entry|Entry/.test(label) ? "passport"
  : /bags/i.test(label) ? "bag" : /[Ss]ecurity/.test(label) ? "shield" : /terminal/i.test(label) ? "terminal" : /Boarding|door/.test(label) ? "door"
  : /Separate/.test(label) ? "ticket" : /Wheelchair/.test(label) ? "wheelchair" : "walk";
const SHORT = (label) => {
  const rules = [[/Get off/, "Off plane"], [/Walk/, "Walk"], [/Boarding/, "Boarding"], [/re-screening/, "Security"], [/Global Entry/, "Global Entry"],
    [/US immigration/, "Customs"], [/bags/i, "Bags"], [/Transfer security/, "Security"], [/re-clear security/, "Terminal + security"],
    [/terminals/, "Terminal"], [/Schengen/, "Passport"], [/Passport/, "Passport"], [/preclearance/, "Preclearance"], [/Separate/, "Re-check in"],
    [/Wheelchair/, "Assistance"]];
  for (const [re, s] of rules) if (re.test(label)) return s;
  return label;
};
const FACTOR_SHORT = (label) => label.replace("Your inbound flight's track record", "Inbound flight's record").replace("Time you need to change planes", "Your transfer time")
  .replace("Season and holidays", "Season & holidays").replace(/^Connecting at (\w+)$/, "$1 vs other hubs");

function renderConn(I, O, r) {
  const hub = I.dest, A = engine.apt(hub) || {};
  const el = document.createElement("article");
  el.className = "conn";
  const L = Math.round(r.L);
  const conf = { high: "High confidence", medium: "Medium confidence", lower: "Lower confidence" }[r.confidence];
  const steps = r.transferSteps;
  const tot = steps.reduce((a, s) => a + Math.max(s.range[1], 4), 0) || 1;
  const fmax = Math.max(0.01, ...r.factors.map((f) => Math.abs(f.delta)));
  el.innerHTML = `
    <div class="sign" role="group" aria-label="Risk of missing ${esc(O.carrier + O.number)} at ${esc(hub)}">
      <div class="apt"><a href="airport.html?code=${esc(hub)}">${esc(hub)}</a> <span>${esc(A.city || A.name || "")}</span></div>
      <div class="pct">${pct(r.pMiss)}<small>%</small></div>
      <div class="what"><b>${band(r.pMiss)}</b>of missing ${esc(O.carrier)} ${esc(O.number)} to ${esc(O.dest)}</div>
      <div class="meta"><span>${icon("clock")}${Math.floor(L / 60) ? Math.floor(L / 60) + " h " : ""}${L % 60} min layover</span>
        <span>${icon("walk")}~${Math.round(r.tMedian)} min to change planes</span><span>${icon("layers")}${conf}</span></div>
    </div>
    <div class="block ribbon"><h3>Time you need vs risk</h3><div class="chart"></div></div>
    <div class="block"><h3>What moves the odds</h3><ul class="drivers">${r.factors.length ? r.factors.map((f) => {
      const w = (Math.abs(f.delta) / fmax) * 50;
      return `<li title="${esc(f.detail || "")}">${icon(FACTOR_ICON(f.label))}<span class="dl">${esc(FACTOR_SHORT(f.label))}</span>
        <span class="dbar"><i class="${f.delta > 0 ? "up" : "down"}" style="width:${w.toFixed(1)}%"></i></span><span class="dv ${f.delta > 0 ? "up" : "down"}">${f.delta > 0 ? "+" : "−"}${Math.abs(f.delta * 100).toFixed(1)}</span></li>`;
    }).join("") : `<li class="none">${icon("check")}Typical on every factor</li>`}</ul>
      <p class="caption">percentage points vs a typical connection${r.pFloor >= 0.005 ? `. ${r.pFloor < 0.01 ? "Under 1" : pct(r.pFloor)}% is the inbound being cancelled.` : ""}</p></div>
    <div class="block"><h3>Your transfer, ~${Math.round(r.tMedian)} min</h3><div class="xfer">${steps.map((s) => `<div class="xs" style="flex:${Math.max(s.range[1], 4) / tot}" title="${esc(s.label)}: ${s.range[0]}–${s.range[2]} min, usually ${s.range[1]}">
      ${icon(STEP_ICON(s.label))}<b>${s.range[1]}</b><span>${esc(SHORT(s.label))}</span></div>`).join("")}</div></div>
    <div class="block two">
      <div class="missbox"><h3>If you miss it</h3><div class="miss"></div></div>
      <div class="wx"><h3>${esc(hub)} weather</h3></div>
    </div>
    <div class="block curve"><h3>Risk by layover length</h3><div class="chart"></div></div>
    ${r.notes.length ? `<details class="about"><summary>${icon("layers")} About this estimate</summary><ul class="notes">${r.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></details>` : ""}`;
  el._draw = () => { drawRibbon($(".ribbon .chart", el), r); drawCurve($(".curve .chart", el), r); };

  const miss = $(".miss", el);
  let mt = "";
  if (r.next) {
    mt += r.next.count ? `<div class="board-times">${r.next.times.slice(0, 6).map((t) => `<span>${icon("plane")}${hhmmToStr(t)}</span>`).join("")}${r.next.count > 6 ? `<span>+${r.next.count - 6}</span>` : ""}</div><p class="caption">later ${esc(O.carrier)} flights to ${esc(O.dest)} that day</p>`
      : `<p class="lastf">${icon("cancel")} Last ${esc(O.carrier)} flight to ${esc(O.dest)} that day</p>`;
  }
  mt += `<p class="cx">${icon("cancel")} ${pct(r.pCx)}% chance the onward flight is cancelled</p>`;
  if (I.tickets === "separate") mt += `<p class="alert">${icon("ticket")} Separate tickets: no rebooking protection</p>`;
  miss.innerHTML = mt;

  const wx = $(".wx", el), w = r.weather.hub;
  const desc = (f) => f[1] ? ["storm", "Thunderstorms"] : f[2] ? ["snow", "Snow"] : f[3] ? ["snow", "Freezing"] : f[0] >= 2 ? ["fog", "Low cloud or fog"] : f[0] === 1 ? ["cloud", "Cloudy"] : ["clear", "Clear"];
  if (w) {
    const [ic, word] = desc(w.base);
    wx.insertAdjacentHTML("beforeend", `<p class="wxnow">${icon(ic)}<b>${word}</b>${w.base[4] >= 25 ? `<span>gusts ${w.base[4]} kt</span>` : ""}<span>at arrival</span></p>`);
    if (w.adv) { const [ic2, word2] = desc(w.adv); wx.insertAdjacentHTML("beforeend", `<p class="wxnow sub">${icon(ic2)}${Math.round(w.p * 100)}% chance of ${word2.toLowerCase()}</p>`); }
  } else wx.insertAdjacentHTML("beforeend", `<p class="wxnow">${icon("clock")}<span>Forecast opens ~30 h before. Scored with typical weather for the season.</span></p>`);
  if (r.nas?.length) wx.insertAdjacentHTML("beforeend", `<p class="alert">${icon("tower")} ${r.nas.map(esc).join("; ")}</p>`);
  const raw = r.weather.raw;
  if (raw?.metar || raw?.taf) wx.insertAdjacentHTML("beforeend", `<details><summary>METAR / TAF</summary><div class="raw">${esc(raw.metar || "")}\n\n${esc(raw.taf || "")}</div></details>`);
  return el;
}

function svg(w, h, body) { return `<svg viewBox="0 0 ${w} ${h}" role="img">${body}</svg>`; }
const chartW = (host) => Math.round(Math.max(300, Math.min(900, host.clientWidth || 640)));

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
  const area = `M${x(pts[0][0])},${y(0)} ` + pts.map((p) => `L${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(" ") + ` L${x(xMax)},${y(0)} Z`;
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(" ");
  const ticksX = [];
  const xs = xMax > 150 || W < 460 ? 30 : 15;
  for (let v = 0; v <= xMax; v += xs) ticksX.push(`<text x="${x(v)}" y="${H - m.b + 16}" text-anchor="middle" class="axislbl">${v}</text>`);
  const yt = []; for (let v = 0; v <= yMax + 1e-9; v += step) yt.push(v);
  const ticksY = yt.map((v) => `<text x="${m.l - 6}" y="${y(v) + 4}" text-anchor="end" class="axislbl">${Math.round(v * 100)}%</text><line x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}" class="grid"/>`);
  host.innerHTML = svg(W, H, `
    ${ticksY.join("")}${ticksX.join("")}<text x="${(m.l + W - m.r) / 2}" y="${H - 2}" text-anchor="middle" class="axislbl">minutes you need, gate to closing door</text>
    <rect x="${x(lo)}" y="${m.t}" width="${Math.max(2, x(hi) - x(lo))}" height="${H - m.t - m.b}" fill="${C.route}" opacity="0.14"/>
    <path d="${area}" fill="${C.miss}" opacity="0.22"/><path d="${line}" fill="none" stroke="${C.miss}" stroke-width="2.5"/>
    <line x1="${x(med)}" x2="${x(med)}" y1="${m.t}" y2="${H - m.b}" stroke="${C.route}" stroke-width="2"/>
    <text class="axislbl strong" x="${x(med) + 5}" y="${m.t + 12}">you ~${Math.round(med)} min</text>
    ${r.L <= xMax ? `<line x1="${x(r.L)}" x2="${x(r.L)}" y1="${m.t}" y2="${H - m.b}" stroke="${C.ink}" stroke-dasharray="4 3"/><text class="axislbl" x="${x(r.L) - 5}" y="${m.t + 26}" text-anchor="end">layover ${Math.round(r.L)}</text>` : ""}`);
}

function drawCurve(host, r) {
  const W = chartW(host), H = 170, m = { l: 40, r: 12, t: 12, b: 32 };
  const pts = r.layoverCurve;
  const top = Math.max(0.05, ...pts.map((p) => p[1]));
  const step = top > 0.5 ? 0.25 : top > 0.2 ? 0.1 : top > 0.1 ? 0.05 : 0.02;
  const yMax = Math.min(1, Math.ceil(top / step) * step);
  const x = (v) => m.l + ((v - 30) / 270) * (W - m.l - m.r);
  const y = (v) => H - m.b - (v / yMax) * (H - m.t - m.b);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join("");
  const cur = Math.max(30, Math.min(300, r.L));
  const ticks = (W < 460 ? [30, 60, 120, 180, 240, 300] : [30, 60, 90, 120, 180, 240, 300]).map((v) => `<text x="${x(v)}" y="${H - m.b + 16}" text-anchor="middle" class="axislbl">${v < 60 ? v + "m" : v / 60 + "h"}</text>`).join("");
  const yv = []; for (let v = 0; v <= yMax + 1e-9; v += step) yv.push(v);
  const ty = yv.map((v) => `<text x="${m.l - 6}" y="${y(v) + 4}" text-anchor="end" class="axislbl">${Math.round(v * 100)}%</text><line x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}" class="grid"/>`).join("");
  host.innerHTML = svg(W, H, `${ty}${ticks}<path d="${line}" fill="none" stroke="${C.ink}" stroke-width="2"/>
    <circle cx="${x(cur)}" cy="${y(r.pMiss)}" r="6" fill="${C.sign}" stroke="${C.ink}" stroke-width="2"/>`);
}

let resizeT;
addEventListener("resize", () => { clearTimeout(resizeT); resizeT = setTimeout(() => $$("#results .conn").forEach((el) => el._draw?.()), 150); });

// ------------------------------------------------------------------ boot
async function boot() {
  $("#you").innerHTML = YOU.map(([k, ic, l]) => `<label class="chip"><input type="checkbox" name="${k}">${icon(ic)}<span>${l}</span></label>`).join("");
  $("#empty").innerHTML = `<div class="empty-art">${icon("plane")}<span class="dash"></span>${icon("clock")}<span class="dash"></span>${icon("plane")}</div><p>Your odds land here.</p>`;
  addLeg(); addLeg();
  $("#add-leg").addEventListener("click", () => addLeg());
  $("#trip").addEventListener("submit", run);
  $("#example").addEventListener("click", loadExample);
  ready = Promise.all([engine.load("."), fetch("data/world.json").then((r) => r.json())]).then(([, world]) => {
    heroMap = new WorldMap($("#hero-map"), world, { interactive: false });
    drawHero();
    const m = engine.meta;
    const fmt = (s) => new Date(s.replace("_", "-") + "-01T00:00:00Z").toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
    const wxT = engine.wx?.generated ? new Date(engine.wx.generated).toLocaleString([], { hour: "numeric", minute: "2-digit", month: "short", day: "numeric" }) : null;
    $("#data-status").textContent = `Flights through ${fmt(m.stats_months[m.stats_months.length - 1])}. ` + (wxT ? `Weather updated ${wxT}.` : "Live weather unavailable right now.");
  }).catch((e) => { $("#data-status").textContent = `Couldn't load the flight data (${e.message}). Reload to try again.`; throw e; });
}

async function loadExample() {
  await ready;
  const ex = engine.meta.example;
  if (!ex) return;
  $("#legs").innerHTML = "";
  const d = new Date(Date.now() + 864e5 * 10).toISOString().slice(0, 10);
  for (const leg of ex) addLeg({ code: `${leg.carrier} ${leg.number}`, origin: leg.origin, dest: leg.dest, dep: leg.dep, arr: leg.arr, date: d });
  renumber(); drawHero();
}

boot();
