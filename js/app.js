import { Engine, DEFUNCT } from "./engine.js";
import { nav, icon, grade, esc, $, $$, C, reducedMotion, clockTime, CARRIER_NAMES } from "./ui.js";
import { parseBooking } from "./booking.js";
import { WorldMap, boundsFor } from "./map.js";
import { shareTrip } from "./share.js";
import { outcome, percent, range } from "./arrive.js";
import { encodeTrip, isBlank, tripFromHash, loadDraft, saveDraft, recentTrips, rememberTrip, forgetTrip } from "./trips.js";

nav("check");
const engine = new Engine();
let ready = null;
let heroMap = null;
let last = null;          // the trip on screen, for the share card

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
/** 0.058 -> "About 1 in 17 people" */
const people = (p) => (p < 0.01 ? "Fewer than 1 in 100 people" : p < 0.28 ? `About 1 in ${Math.round(1 / p)} people` : p < 0.95 ? `About ${Math.round(p * 10)} in 10 people` : "Nearly everyone");
/** Words for screen readers only. */
const sr = (t) => ` <span class="sr">${t} </span>`;
const parseCode = (s) => { const m = /^\s*([A-Za-z0-9]{2})\s*(\d{1,4})\s*$/.exec(s || ""); return m ? { carrier: m[1].toUpperCase(), number: String(+m[2]) } : null; };

// ------------------------------------------------------------------ option controls
const SEGS = {
  seat: [["", "Not sure"], ["front", "Front"], ["middle", "Middle"], ["back", "Back"]],
  gates: [["unknown", "Not sure"], ["same", "Same area"], ["concourse", "Other concourse"], ["terminal", "Other terminal"], ["landside", "Through security again"]],
  bags: [["none", "Carry-on"], ["through", "Checked"]],
  tickets: [["one", "One ticket"], ["separate", "Separate"]],
};
const SEG_ICON = { seat: "seat", gates: "walk", bags: "bag", tickets: "ticket" };
const YOU = [["precheck", "shield", "PreCheck"], ["globalEntry", "passport", "Global Entry"], ["visitor", "globe", "Visitor to the US"],
  ["kids", "child", "With kids"], ["mobility", "wheelchair", "Wheelchair"]];
const PLACEHOLDERS = ["UA 1234", "DL 456", "AA 78", "AS 901"];
let uid = 0;

function buildSegs(li) {
  const id = ++uid;
  for (const seg of $$(".seg", li)) {
    const name = seg.dataset.name;
    seg.setAttribute("role", "radiogroup"); seg.setAttribute("aria-label", seg.dataset.label);
    seg.innerHTML = `<span class="seg-l">${icon(SEG_ICON[name])}${seg.dataset.label}</span><span class="seg-o">${SEGS[name].map(([v, l], i) =>
      `<label><input type="radio" name="${name}-${id}" value="${v}" ${i === 0 ? "checked" : ""}><span>${l}</span></label>`).join("")}</span>`;
  }
  $(".remove", li).innerHTML = icon("close");
  $(".rt-line", li).innerHTML = icon("plane");
}
const segVal = (li, name) => $(`.seg[data-name=${name}] input:checked`, li)?.value ?? "";
const segLabel = (li, name) => SEGS[name].find(([v]) => v === segVal(li, name))?.[1] ?? "";

function stopSummary(li) {
  // what's set, as icon chips; defaults stay quiet
  const bits = [];
  if (segVal(li, "seat")) bits.push(`${icon("seat")}${segLabel(li, "seat")}`);
  if (segVal(li, "gates") !== "unknown") bits.push(`${icon("walk")}${segLabel(li, "gates")}`);
  if (segVal(li, "bags") === "through") bits.push(`${icon("bag")}Checked bags`);
  const open = !$(".stop-opts", li).hidden;
  $(".stop-toggle", li).innerHTML = (bits.length ? bits.map((b) => `<span class="sum">${b}</span>`).join("") : "")
    + `<span class="chev">${open ? "Done" : bits.length ? "Adjust" : "Adjust your transfer"}</span>`;
}

// ------------------------------------------------------------------ tickets
// A finished flight folds into a boarding pass; tapping it opens the fields again.
const dayName = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const isDone = (li) => !!parseCode(val(li, "code")) && !!tryResolve(li) && !$(".leg-status", li).matches(".ask, .warn");

function fold(li, on) {
  li.classList.toggle("is-ticket", on);
  $(".ticket", li).hidden = !on;
  $(".leg-edit", li).hidden = on;
  if (on) drawTicket(li);
}

function drawTicket(li) {
  const p = parseCode(val(li, "code")), r = tryResolve(li), dep = clockTime(val(li, "dep")), arr = clockTime(val(li, "arr")), day = dayName(val(li, "date"));
  const plus = $(".plus", li).hidden ? "" : $(".plus", li).textContent, t = $(".ticket", li);
  t.innerHTML = `<span class="tk-top"><b>${p.carrier} ${p.number}</b><span>${day}</span>${icon("edit")}</span>
    <span class="tk-apt">${esc(r.origin)}</span><span class="rt-line">${icon("plane")}${sr("to")}</span><span class="tk-apt end">${esc(r.dest)}</span>
    <span class="tk-time">${sr("departs")}${dep}</span><span class="tk-dur">${fmtDur(r.block)}</span><span class="tk-time end">${sr("arrives")}${arr}${plus ? `<small>${plus}</small>` : ""}</span>${sr("Edit this flight")}`;
}

// Fold once the traveller has left the card. Never mid-press: the card shrinks, and the button under the finger would move.
let pressing = false;
addEventListener("pointerdown", (e) => { pressing = true; for (const li of legsEl()) if (!li.contains(e.target)) settle(li); }, true);
for (const ev of ["pointerup", "pointercancel"]) addEventListener(ev, () => { pressing = false; }, true);
function settle(li) {
  clearTimeout(li._fold);
  li._fold = setTimeout(() => {
    if (pressing) return settle(li);
    if (!li.isConnected || li.classList.contains("is-ticket") || $(".leg-edit", li).contains(document.activeElement)) return;
    // we couldn't find it, but everything has now been typed in: that's enough
    if ($(".leg-status", li).matches(".ask") && parseCode(val(li, "code")) && tryResolve(li)) {
      li.dataset.times = "user"; li.dataset.confirmed = "1";
      setStatus(li, `${icon("check")}<span>Using the route and times you entered.</span>`, "ok");
    }
    if (isDone(li)) fold(li, true);
  }, 180);
}

// ------------------------------------------------------------------ itinerary
const legsEl = () => $$("#legs .leg");
const val = (li, n) => $(`[name=${n}]`, li).value.trim();
const startCode = () => $("[name=start]").value.trim().toUpperCase();
const originOf = (li) => { const p = li.previousElementSibling; return p ? val(p, "dest").toUpperCase() : startCode(); };

function addLeg(values = {}, { focus = false } = {}) {
  const li = $("#leg-tpl").content.firstElementChild.cloneNode(true);
  $("#legs").appendChild(li);
  buildSegs(li);
  const prev = li.previousElementSibling;
  $("[name=code]", li).placeholder = PLACEHOLDERS[(legsEl().length - 1) % PLACEHOLDERS.length];
  for (const [k, v] of Object.entries(values)) { const el = $(`[name=${k}]`, li); if (el && v != null) el.value = v; }
  if (!values.date && prev) $("[name=date]", li).value = nextDate(prev);
  if (values.confirmed) li.dataset.confirmed = "1";

  $(".remove", li).addEventListener("click", () => { const nx = li.nextElementSibling; li.remove(); refresh(); $("#add-leg").focus({ preventScroll: true }); nx && $("[name=code]", nx).value && lookupLeg(nx); });
  const code = $("[name=code]", li);
  let t;
  code.addEventListener("input", () => {
    code.value = code.value.toUpperCase();
    shorten(li);
    if (li.dataset.filled) { for (const k of ["filled", "times", "confirmed", "destSrc"]) delete li.dataset[k]; }      // a different flight, so not these times
    clearTimeout(t);
    if (parseCode(code.value)) t = setTimeout(() => lookupLeg(li), 350);
    else setStatus(li, "");
  });
  code.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault(); clearTimeout(t); lookupLeg(li);
    const d = $("[name=date]", li); if (!d.value) d.focus();
  });
  $("[name=date]", li).addEventListener("change", () => {
    const nx = li.nextElementSibling;
    if (nx && (!val(nx, "date") || nx.dataset.dateAuto)) { $("[name=date]", nx).value = nextDate(li); nx.dataset.dateAuto = "1"; }
    refresh();
    if (parseCode(code.value)) lookupLeg(li);
  });
  const dest = $("[name=dest]", li);
  dest.addEventListener("input", () => {
    dest.value = dest.value.toUpperCase().replace(/[^A-Z]/g, "");
    li.dataset.destSrc = dest.value ? "user" : "";
    if (dest.value.length === 3) { refresh(); relookNext(li); }
  });
  dest.addEventListener("change", () => { refresh(); relookNext(li); });
  for (const n of ["dep", "arr"]) $(`[name=${n}]`, li).addEventListener("input", () => { li.dataset.confirmed = "1"; li.dataset.times = "user"; refresh(); });
  for (const n of ["date", "dep", "arr"]) $(`[name=${n}]`, li).addEventListener("blur", () => markValues(li));
  const tog = $(".stop-toggle", li);
  tog.addEventListener("click", () => { const o = $(".stop-opts", li); o.hidden = !o.hidden; tog.setAttribute("aria-expanded", !o.hidden); stopSummary(li); });
  $(".stop-opts", li).addEventListener("change", () => { stopSummary(li); keep(); });
  $(".seg[data-name=tickets]", li).addEventListener("change", keep);
  stopSummary(li);
  refresh();
  $(".ticket", li).addEventListener("click", (e) => {
    fold(li, false);
    if (e.detail === 0 || matchMedia("(hover: hover)").matches) code.focus();      // on a phone, don't throw the keyboard up
  });
  $(".leg-edit", li).addEventListener("input", () => { delete li.dataset.was; });
  $(".leg-edit", li).addEventListener("focusout", () => settle(li));
  if (focus) code.focus();
  return li;
}

/** The next flight's date: same day, or the arrival day if this flight lands after midnight. */
function nextDate(li) {
  const d = val(li, "date");
  if (!d) return "";
  const r = tryResolve(li);
  return r ? localDate(r.arrUTC, engine.apt(r.dest).tz) : d;
}

function relookNext(li) {
  const nx = li.nextElementSibling;
  if (nx && parseCode(val(nx, "code"))) lookupLeg(nx);
}

/** Route and times in UTC for one card, or null if something is missing. */
function tryResolve(li) {
  const origin = originOf(li), dest = val(li, "dest").toUpperCase(), date = val(li, "date"), dep = val(li, "dep"), arr = val(li, "arr");
  if (!engine.airports) return null;
  const o = engine.apt(origin), d = engine.apt(dest);
  if (!o?.tz || !d?.tz || !date || !dep || !arr) return null;
  const depUTC = localToUTC(date, dep, o.tz);
  let arrUTC = localToUTC(date, arr, d.tz);
  while (arrUTC <= depUTC) arrUTC = new Date(arrUTC.getTime() + 864e5);
  return { origin, dest, depUTC, arrUTC, block: (arrUTC - depUTC) / 60000 };
}

const fmtDur = (m) => `${m >= 60 ? Math.floor(m / 60) + " h " : ""}${Math.round(m % 60)} min`;

/** Everything derived from the cards: origins, +1 days, layover readouts, remove buttons, hero map. */
/** Mark date/time fields that hold a value, so CSS can draw a hint in empty ones (iPhone shows none). */
function markValues(root = document) {
  for (const el of $$('input[type=date], input[type=time]', root)) el.parentElement.classList.toggle("has-value", !!el.value);
}

/** An untouched card asks only for the flight number and date; the lookup usually fills in the rest. */
function shorten(li) { li.classList.toggle("is-short", !parseCode(val(li, "code")) && !["dest", "dep", "arr"].some((n) => val(li, n))); }

function refresh() {
  markValues();
  const legs = legsEl();
  legs.forEach((li, i) => {
    shorten(li);
    const from = originOf(li);
    $(".apt-from", li).textContent = from || "–";
    $(".apt-from", li).classList.toggle("is-empty", !from);
    $(".remove", li).hidden = legs.length <= 2;
    const r = tryResolve(li);
    const plus = r ? Math.round((Date.parse(localDate(r.arrUTC, engine.apt(r.dest).tz)) - Date.parse(val(li, "date"))) / 864e5) : 0;
    const pl = $(".plus", li); pl.hidden = !plus; pl.textContent = plus > 0 ? `+${plus} day${plus > 1 ? "s" : ""}` : "";
    if (li.classList.contains("is-ticket")) { if (isDone(li)) drawTicket(li); else fold(li, false); }
    const stop = $(".stop", li), nx = li.nextElementSibling;
    stop.hidden = !nx;
    if (nx) {
      const hub = val(li, "dest").toUpperCase();
      const r2 = tryResolve(nx);
      const st = $(".stop-time", li);
      if (r && r2) {
        const L = (r2.depUTC - r.arrUTC) / 60000;
        st.className = "stop-time" + (L <= 0 || L > 1440 ? " bad" : L < 45 ? " tight" : "");
        st.innerHTML = L <= 0 ? `${icon("clock")}<b>Leaves before you land</b><span>check the dates</span>`
          : L > 1440 ? `${icon("clock")}<b>${Math.round(L / 60)} h</b><span>at ${esc(hub)}: that's a stopover, not a connection</span>`
          : `${icon("clock")}<b>${fmtDur(L)}</b><span>at ${esc(hub)}</span>`;
      } else st.innerHTML = `${icon("clock")}<span>${hub ? `Change planes at ${esc(hub)}` : "Change planes"}</span>`;
    }
  });
  $("#add-leg").innerHTML = `${icon("plus")}<span>Add a flight</span>`;
  drawHero();
  keep();
}

function setStatus(li, html, cls = "") {
  const el = $(".leg-status", li);
  // a button in here that was just pressed is about to go: carry on from the ticket, or from the button that checks the trip
  if (el.contains(document.activeElement)) setTimeout(() => { if (document.activeElement === document.body) ($(".ticket:not([hidden])", li) || $("#go")).focus({ preventScroll: true }); }, 240);
  el.className = "leg-status" + (cls ? " " + cls : "");
  el.innerHTML = html;
  if (cls === "ask" || cls === "warn") fold(li, false);
}

const monthName = (ym) => { if (!ym) return ""; const [y, m] = ym.split("_").map(Number); return new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }); };
const routeTxt = (c) => `${c.origin} → ${c.dest}${c.dep != null ? ` ${clockTime(c.dep)}` : ""}`;

let lookSeq = 0;
async function lookupLeg(li) {
  await ready;
  const p = parseCode(val(li, "code"));
  if (!p) return;
  const seq = ++lookSeq;
  li.dataset.seq = seq;
  if (DEFUNCT[p.carrier]) { setStatus(li, `${icon("cancel")}${DEFUNCT[p.carrier]}`, "warn"); return; }
  setStatus(li, `<span class="spin"></span>Looking up ${p.carrier} ${p.number}…`);
  const origin = originOf(li) || null;
  const fixedDest = ["user", "paste"].includes(li.dataset.destSrc) ? val(li, "dest").toUpperCase() || null : null;
  const res = await engine.findFlight(p.carrier, p.number, { date: val(li, "date") || null, origin, dest: fixedDest });
  if (li.dataset.seq !== String(seq)) return; // a newer lookup for this card is running
  li.dataset.found = res.status;
  const fill = (c, how) => {
    if (!originOf(li) && !li.previousElementSibling) $("[name=start]").value = c.origin;
    if (!fixedDest) { $("[name=dest]", li).value = c.dest; li.dataset.destSrc = "lookup"; }
    const userTimes = li.dataset.times === "user" || li.dataset.times === "paste";
    if (!userTimes) {
      $("[name=dep]", li).value = hhmmToStr(c.dep);
      $("[name=arr]", li).value = hhmmToStr(c.arr);
      li.dataset.times = c.dep != null || c.arr != null ? "schedule" : "";
      li.dataset.timesFrom = c.timesFrom || "";
      delete li.dataset.confirmed;
    }
    const nx = li.nextElementSibling;
    if (nx && (!val(nx, "date") || nx.dataset.dateAuto)) { refresh(); $("[name=date]", nx).value = nextDate(li); nx.dataset.dateAuto = "1"; }
    refresh();
    showFound(li, c, how, res);
    settle(li);
    relookNext(li);
  };
  if (res.status === "match" || res.status === "check") return fill(res.cands[0], res.status);
  if (res.status === "pick") {
    setStatus(li, `<span>${p.carrier} ${p.number} flies more than one route${origin ? ` from ${esc(origin)}` : ""}. Which is yours?</span><span class="picks"></span>`, "ask");
    for (const c of res.cands.slice(0, 5)) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "pick"; b.textContent = routeTxt(c);
      b.addEventListener("click", () => fill(c, "picked"));
      $(".picks", li).appendChild(b);
    }
    return;
  }
  // nothing usable
  if (fixedDest && origin) {
    const haveTimes = val(li, "dep") && val(li, "arr");
    setStatus(li, haveTimes ? `${icon("check")}<span>Using your route and times.</span>` : `${icon("route")}<span>${p.carrier} ${p.number} ${esc(origin)} → ${esc(fixedDest)} isn't in our schedules. Add the times from your booking.</span>`, haveTimes ? "ok" : "ask");
    if (!haveTimes) focusIfIdle($("[name=dep]", li), li);
    refresh(); relookNext(li);
    return;
  }
  const known = await engine.callsignsFor(p.carrier) || await engine.flightsFor(p.carrier);
  setStatus(li, origin
    ? `${icon("route")}<span>${known ? `We can't find ${p.carrier} ${p.number} leaving ${esc(origin)}.` : `We don't have routes for ${p.carrier}.`} Add where it goes and the times from your booking.</span>`
    : `${icon("route")}<span>Add where you're starting from, then we can look it up.</span>`, "ask");
  focusIfIdle(origin ? $("[name=dest]", li) : $("[name=start]"), li);
}

/** Move the cursor only if the traveller isn't typing somewhere else. */
function focusIfIdle(el, li) {
  const a = document.activeElement;
  if (!a || a === document.body || li.contains(a)) el.focus();
}

/** The week the flight times come from, e.g. "Dec 15–21": they aren't always last week's. */
function trackedWeek(last) {
  const end = new Date(`${last}T00:00:00Z`), start = new Date(end - 6 * 864e5), o = { month: "short", day: "numeric", timeZone: "UTC" };
  const same = start.getUTCMonth() === end.getUTCMonth();
  return `${start.toLocaleDateString("en-US", o)}${same ? `–${end.getUTCDate()}` : ` – ${end.toLocaleDateString("en-US", o)}`}`;
}

function showFound(li, c, how, res) {
  const times = li.dataset.times;
  const sched = monthName(res.schedMonth);
  let msg;
  if (times === "paste" || times === "user") msg = `${icon("check")}<span>Using your times.</span>`;
  else if (c.dep == null && c.arr != null) {
    setStatus(li, `${icon("clock")}<span>Arrival from flights tracked ${trackedWeek(res.seenDate)}. Add the departure time from your booking.</span>`, "ask");
    focusIfIdle($("[name=dep]", li), li);
    return;
  } else if (c.dep == null) {
    msg = `${icon("route")}<span>Usual route from flight-tracking data. Add the times from your booking.</span>`;
    setStatus(li, msg, "ask");
    if (!val(li, "dep")) focusIfIdle($("[name=dep]", li), li);
    return;
  } else if (c.arr == null) {
    setStatus(li, `${icon("clock")}<span>Departure from flights tracked ${trackedWeek(res.seenDate)}. Add the arrival time from your booking.</span>`, "ask");
    focusIfIdle($("[name=arr]", li), li);
    return;
  } else if (c.timesFrom === "seen") {
    // estimated from real takeoffs and landings, so never presented as the schedule
    const date = val(li, "date"), far = date && (Date.parse(date) - Date.parse(res.seenDate)) / 864e5 > 35;
    msg = `${icon("clock")}<span>${c.guess ? "Probably the right flight. " : ""}Estimated from flights tracked ${trackedWeek(res.seenDate)}${far ? ", and schedules can change before your trip" : ": about 3 in 4 are within 15 min"}. Check your booking.</span><button type="button" class="pick ok">They match</button>`;
  } else if (res.stale || how !== "match") {
    msg = `${icon("clock")}<span>Times from the ${sched} schedule. Airlines change them, so check your booking.</span><button type="button" class="pick ok">They match</button>`;
  } else msg = `${icon("check")}<span>Matches the ${sched} schedule.</span>`;
  setStatus(li, msg, times === "schedule" && !li.dataset.confirmed ? "check" : "ok");
  const ok = $(".ok", li);
  ok?.addEventListener("click", () => { li.dataset.confirmed = "1"; setStatus(li, `${icon("check")}<span>Times confirmed.</span>`, "ok"); });
}

/** Stop with a message about one field; run() then points to that field. */
function fail(field, msg) { throw Object.assign(new Error(msg), { field }); }
const formError = $("#form-error"), errorHome = formError.parentElement;
function showError(msg, field) {
  const li = field?.closest(".leg");
  if (li) $(".leg-card", li).after(formError); else if (field) field.closest(".trip-head").after(formError); else errorHome.prepend(formError);
  formError.textContent = msg; formError.hidden = false;
}
function markField(field) {
  for (const f of $$("#trip [aria-invalid]")) { f.removeAttribute("aria-invalid"); f.removeAttribute("aria-describedby"); }
  if (!field) return;
  const li = field.closest(".leg");
  if (li) fold(li, false);
  field.setAttribute("aria-invalid", "true"); field.setAttribute("aria-describedby", "form-error");
  field.addEventListener("input", () => { markField(null); formError.hidden = true; }, { once: true });
  field.focus({ preventScroll: true });
  field.scrollIntoView({ block: "center", behavior: reducedMotion() ? "instant" : "smooth" });
}

function readTrip() {
  const start = startCode();
  if (!start) fail($("[name=start]"), "Add the airport you're starting from.");
  const legs = legsEl().map((li, i) => {
    const p = parseCode(val(li, "code"));
    const leg = { li, ...(p || { carrier: null, number: null }), date: val(li, "date"), origin: originOf(li), dest: val(li, "dest").toUpperCase(),
      dep: val(li, "dep"), arr: val(li, "arr"), unconfirmed: li.dataset.times === "schedule" && !li.dataset.confirmed,
      seat: segVal(li, "seat"), gates: segVal(li, "gates"), bags: segVal(li, "bags"), tickets: segVal(li, "tickets") };
    const n = `Flight ${i + 1}`;
    if (!p) fail($("[name=code]", li), `${n}: add the flight number, like UA 1234.`);
    if (!leg.date) fail($("[name=date]", li), `${n}: add the date.`);
    if (!leg.dest) fail($("[name=dest]", li), `${n}: add where it lands.`);
    if (!leg.dep || !leg.arr) fail($(`[name=${leg.dep ? "arr" : "dep"}]`, li), `${n}: add the departure and arrival times from your booking.`);
    if (!engine.apt(leg.origin)?.tz) fail(i ? $("[name=dest]", li.previousElementSibling) : $("[name=start]"), `${n}: we don't recognise the airport code ${leg.origin}.`);
    if (!engine.apt(leg.dest)?.tz) fail($("[name=dest]", li), `${n}: we don't recognise the airport code ${leg.dest}.`);
    return leg;
  });
  const f = $("#trip");
  const who = Object.fromEntries(YOU.map(([k]) => [k, f[k].checked]));
  return { legs, who };
}

function resolveTimes(leg, i) {
  const r = tryResolve(leg.li);
  if (r.block > 22 * 60) fail($("[name=dep]", leg.li), `Flight ${i + 1}: those times give a ${Math.round(r.block / 60)}-hour flight. Check the date and times.`);
  return { ...leg, ...r };
}

// ------------------------------------------------------------------ paste from a booking
function openPaste(open) {
  $("#paste").hidden = !open;
  $("#paste-open").setAttribute("aria-expanded", open);
  if (open) $("#paste-text").focus();
  else if (document.activeElement === document.body || $("#paste").contains(document.activeElement)) $("#paste-open").focus({ preventScroll: true });
}

async function applyPaste() {
  await ready;
  const msg = $("#paste-msg");
  const airlines = await engine.airlineIndex();
  const legs = parseBooking($("#paste-text").value, { isAirport: (c) => !!engine.apt(c)?.tz, isAirline: (c) => c in airlines || !!CARRIER_NAMES[c] });
  if (!legs.length) { msg.textContent = "We couldn't find any flight numbers in that text. Try copying the part with the flight details."; return; }
  $("#legs").innerHTML = "";
  if (legs[0].origin) $("[name=start]").value = legs[0].origin;
  for (const l of legs) {
    const li = addLeg({ code: `${l.carrier} ${l.number}`, date: l.date || "", dest: l.dest || "", dep: l.dep || "", arr: l.arr || "" });
    if (l.dest) li.dataset.destSrc = "paste";
    if (l.dep && l.arr) { li.dataset.times = "paste"; li.dataset.confirmed = "1"; }
    if (l.date) delete li.dataset.dateAuto;
  }
  if (legs.length === 1) addLeg();
  refresh();
  const missing = legs.filter((l) => !(l.dest && l.dep && l.arr && l.date)).length;
  // look up anything the text didn't say; pasted times are kept
  for (const li of legsEl()) if (parseCode(val(li, "code"))) {
    if (li.dataset.times === "paste" && val(li, "dest")) setStatus(li, `${icon("check")}<span>From your booking.</span>`, "ok");
    else await lookupLeg(li);
    settle(li);
  }
  msg.textContent = `Found ${legs.length} flight${legs.length > 1 ? "s" : ""}.${missing ? " Fill in anything still blank below." : " Check them below."}`;
  openPaste(false);
  $("#paste-text").value = "";
}

// ------------------------------------------------------------------ hero map
/** Shares of the map that text or the form cover, so the route is framed in what's left. */
function clearOf() {
  const H = $("#hero-map").getBoundingClientRect();
  if (!H.width || !H.height) return {};
  if (document.body.dataset.view === "result") return { l: 0.1, r: 0.1, t: ($(".nav").offsetHeight + 14) / H.height, b: 0.24 };
  if (innerWidth <= 860) return { l: 0.1, r: 0.1, t: Math.min(0.7, ($(".hero .lede").getBoundingClientRect().bottom - H.top + (document.body.classList.contains("first") ? 96 : 14)) / H.height), b: document.body.classList.contains("first") ? 0.16 : 0.26 };
  return { l: Math.min(0.7, ($(".itinerary").getBoundingClientRect().right - H.left) / H.width + 0.04), r: 0.06, t: 0.18, b: document.body.classList.contains("first") ? 0.42 : 0.24 };
}

/** draw: milliseconds for the route to draw itself, 0 to just show it. */
function drawHero(draw = 0) {
  if (!heroMap || !engine.airports) return;
  const codes = [startCode(), ...legsEl().map((li) => val(li, "dest").toUpperCase())].filter((c) => engine.apt(c)?.lat != null);
  const path = [];
  for (let i = 1; i < codes.length; i++) if (codes[i] !== codes[i - 1]) path.push([codes[i - 1], codes[i]]);
  const sample = !path.length;
  const P = sample ? [["SEA", "ORD"], ["ORD", "BOS"]] : path;
  const key = `${document.body.dataset.view} ${P.join()}`;
  if (key === drawHero.key && !draw) return;                 // nothing on the map changed
  const newRoute = P.join() !== drawHero.route;
  drawHero.key = key; drawHero.route = P.join();
  const g = (c) => [engine.apt(c).lon, engine.apt(c).lat];
  const all = [...new Set(P.flat())];
  const ends = (i) => i === 0 || i === all.length - 1;
  heroMap.view(boundsFor(heroMap.world, all.map(g), 0.04, P.map(([o, d]) => [g(o), g(d)])), !drawHero.first, clearOf());
  drawHero.first = false;
  heroMap.setDots(all.map((c, i) => ({ code: c, lon: g(c)[0], lat: g(c)[1], r: ends(i) ? 5 : 7, fill: ends(i) ? C.ink : C.sign, cls: ends(i) ? "" : "here" })));
  heroMap.placeLabels(all.map((c) => ({ at: g(c), text: c, size: 16, gap: 12, to: P.flatMap(([o, d]) => (o === c ? [g(d)] : d === c ? [g(o)] : [])) })));
  heroMap.setArcs(P.map(([o, d]) => ({ from: g(o), to: g(d), color: sample ? "#9AA3AD" : C.ink, width: 2.5, opacity: 1 })), draw || (newRoute && !sample ? 700 : 0));
  placeOdds();
}
drawHero.first = true;

// ------------------------------------------------------------------ form <-> result
function setView(v) {
  document.body.dataset.view = v;
  $("#tripbar").hidden = v !== "result";
  if (v === "form") drawRecent();
  keep();
  scrollTo({ top: 0, behavior: "instant" });
}
/** After a change of view, carry on from its heading rather than the top of the page. */
const focusView = () => $(document.body.dataset.view === "result" ? "#results :is(.overall, h2)" : "#it-h")?.focus({ preventScroll: true });
addEventListener("popstate", () => {
  if (location.hash === "#result" && last) { setView("result"); drawHero(); focusView(); }
  else if (document.body.dataset.view === "result") { setView("form"); drawHero(); focusView(); }
});

function drawTripbar({ R }) {
  const stops = [R[0].origin, ...R.map((x) => x.dest)], d0 = dayName(R[0].date), d1 = dayName(R[R.length - 1].date);
  $("#tripbar").innerHTML = `<div class="tb-trip"><b>${stops.map(esc).join(`<i>${icon("arrow")}</i>`)}</b><span>${d0}${d1 !== d0 ? ` – ${d1}` : ""}</span></div>
    <button type="button" id="share">${icon("share")}<span>Share</span></button><button type="button" id="edit">${icon("edit")}<span>Edit</span></button>`;
  $("#edit").addEventListener("click", () => (location.hash === "#result" ? history.back() : (setView("form"), drawHero(), focusView())));
  $("#tripbar").insertAdjacentHTML("beforeend", `<div class="share-menu" id="share-menu" hidden>
    <button type="button" id="share-link">${icon("route")}<span><b>Send a link</b><small>Opens this trip, with its flights and dates</small></span></button>
    <button type="button" id="share-pic">${icon("ticket")}<span><b>Send a picture</b><small>The route and the odds</small></span></button>
    <input id="share-url" readonly aria-label="Link to this trip" hidden><p id="share-msg" role="status"></p></div>`);
  const b = $("#share"), menu = $("#share-menu"), msg = $("#share-msg");
  b.setAttribute("aria-expanded", "false"); b.setAttribute("aria-controls", "share-menu");
  const open = (on) => { menu.hidden = !on; b.setAttribute("aria-expanded", on); msg.textContent = ""; $("#share-url").hidden = true; };
  b.addEventListener("click", () => open(menu.hidden));
  $("#tripbar").onkeydown = (e) => { if (e.key === "Escape" && !menu.hidden) { open(false); b.focus(); } };
  $("#share-link").addEventListener("click", async () => {
    const url = `${location.origin}${location.pathname}#trip=${encodeTrip(tripOf(last.R))}`;
    // the phone's own share sheet; it only opens straight from a tap, so nothing may come before it
    if (navigator.share && matchMedia("(pointer: coarse)").matches) {
      try { await navigator.share({ title: "Layover Risk", text: shareText(last), url }); return open(false); }
      catch (ex) { if (ex.name === "AbortError") return; }
    }
    try { await navigator.clipboard.writeText(url); msg.textContent = "Link copied."; }
    catch { const f = $("#share-url"); f.value = url; f.hidden = false; f.focus(); f.select(); msg.textContent = "Copy this link."; }
  });
  $("#share-pic").addEventListener("click", async (e) => {
    const p = e.currentTarget; p.disabled = true;
    try { const how = await shareTrip(last, engine, heroMap.world); if (how === "saved") msg.textContent = "Picture saved."; else open(false); }
    catch (ex) { console.error(ex); msg.textContent = "Couldn't make the picture. Try the link instead."; }
    p.disabled = false;
  });
}
document.addEventListener("pointerdown", (e) => { const m = $("#share-menu"); if (m && !m.hidden && !e.target.closest("#share-menu, #share")) $("#share").click(); });

const shareText = ({ R, results }) => `${[R[0].origin, ...R.map((x) => x.dest)].join(" → ")}, ${dayName(R[0].date)}: ${results.length === 1
  ? "" : "all flights, "}${pct(results.reduce((a, x) => a * x.out.planned, 1))}% chance of arriving as planned`;

/** Settle a number into place like a departure board. The final value is there for screen readers from the start. */
function flap(el, text) {
  el.setAttribute("role", "img"); el.setAttribute("aria-label", `${text}%`);
  const show = (cs) => { el.innerHTML = `${cs.map((c) => `<span class="flap" aria-hidden="true">${esc(c)}</span>`).join("")}<small aria-hidden="true">%</small>`; };
  const goal = [...text];
  show(goal);
  if (reducedMotion()) return;
  $$(".flap", el).forEach((f, i) => {
    if (!/\d/.test(goal[i])) return;
    const n = 7 + i * 4;
    const turn = (k) => {
      f.textContent = k === n ? goal[i] : String((+goal[i] + n - k) % 10);
      f.classList.remove("turn"); void f.offsetWidth; f.classList.add("turn");
      if (k < n) setTimeout(turn, 62, k + 1);
    };
    turn(0);
  });
}

// ------------------------------------------------------------------ scoring
async function run(e, { tour = false, still = false } = {}) {
  e?.preventDefault();
  formError.hidden = true; markField(null);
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
      const L = (O.depUTC - I.arrUTC) / 60000;
      if (L <= 0) {
        const arrDate = localDate(I.arrUTC, engine.apt(I.dest).tz);
        fail($("[name=date]", O.li), arrDate !== I.date ? `Flight ${i + 1} lands on ${arrDate} local time, so flight ${i + 2}'s date is probably ${arrDate}.`
          : `Flight ${i + 2} departs before flight ${i + 1} lands. Check the dates and times.`);
      }
      if (L > 24 * 60) fail($("[name=date]", O.li), `The stop at ${I.dest} is over 24 hours, which isn't a connection.`);
      const r = await engine.score({
        inbound: { carrier: I.carrier, number: I.number, origin: I.origin, dest: I.dest, depUTC: I.depUTC, arrUTC: I.arrUTC, block: I.block },
        outbound: { carrier: O.carrier, number: O.number, origin: O.origin, dest: O.dest, depUTC: O.depUTC, block: O.block },
        transfer: { seat: I.seat, gates: I.gates, bags: I.bags, tickets: I.tickets, ...who },
      });
      const later = await laterFlights(I, O, who, R[i + 2]).catch((ex) => { console.error(ex); return []; });
      const own = I.tickets === "separate";      // nobody rebooks you, so later flights don't count
      results.push({ I, O, r, later, next: R[i + 2], own, out: outcome({ miss: r.pMiss, cx: r.pCx, later: own ? [] : later.all, complete: own || !!later.complete }) });
    }
    last = { results, R };
    if (!isExample) rememberTrip(tripOf(R), whoOn(), today());
    render(results);
    welcomeDone();
    if (tour) addTips();
    drawTripbar(last);
    if (location.hash !== "#result") history.pushState(null, "", "#result");      // Back returns to the form
    setView("result");
    drawHero(900);
    if (!still) focusView();
    if (!still) $$("#results .pct").forEach((el) => flap(el, el.dataset.v));
    return true;
  } catch (ex) {
    showError(ex.message, ex.field);
    console.error(ex);
    if (document.body.dataset.view === "result") { if (location.hash === "#result") history.replaceState(null, "", location.pathname + location.search); setView("form"); }
    if (ex.field) markField(ex.field); else { btn.disabled = false; btn.focus({ preventScroll: true }); formError.scrollIntoView({ block: "nearest" }); }
  } finally {
    btn.disabled = false; btn.textContent = "Check my layover";
  }
}

// ------------------------------------------------------------------ first visit
// The top of the page says what to do next: go to the form, or see a labelled example whose odds are pinned to the map.
// It shows for the first hour after the first visit, until the example is used or a trip is checked. Browsers that block storage show it each time, which does no harm.
const WELCOME = "layover-risk-welcome";
function welcome() {
  let v = null;
  try { v = localStorage.getItem(WELCOME); if (!v) localStorage.setItem(WELCOME, Date.now()); } catch { /* storage blocked */ }
  if (v && !(Date.now() - v < 36e5)) return;
  $("#tour").innerHTML = `See an example ${icon("arrow")}`;
  $("#new-here").hidden = false;
  document.body.classList.add("first");
  $("#start-here").addEventListener("click", () => {
    const start = $("[name=start]");
    start.focus({ preventScroll: true });
    scrollTo({ top: scrollY + $("#it-h").getBoundingClientRect().top - 16, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  });
  $("#trip").addEventListener("input", spendTour, { once: true });      // the example would wipe what they've typed
  exampleOdds();
  $("#tour").addEventListener("click", async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try { await loadExample(); await run(null, { tour: true }); } catch (ex) { console.error(ex); }      // a failed load is explained in the footer
    b.disabled = false;
  });
}
/** Take the example link away without moving what's being typed into. */
function spendTour() {
  const at = () => $("#it-h").getBoundingClientRect().top, was = at();
  $("#tour").classList.add("spent");
  requestAnimationFrame(() => requestAnimationFrame(() => { const d = at() - was; if (Math.abs(d) > 1) scrollBy({ top: d, behavior: "instant" }); }));
}
/** The example's real odds, pinned to its connection on the map: what you get, before you type anything. */
async function exampleOdds() {
  await ready;
  const legs = engine.meta.example, d = new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10), at = (c) => engine.apt(c).tz;
  const [i, o] = legs, arrUTC = localToUTC(d, i.arr, at(i.dest)), depUTC = localToUTC(d, o.dep, at(o.origin));
  const r = await engine.score({
    inbound: { ...i, depUTC: localToUTC(d, i.dep, at(i.origin)), arrUTC }, outbound: { ...o, depUTC, block: (localToUTC(d, o.arr, at(o.dest)) - depUTC) / 60000 },
    transfer: { seat: "", gates: "unknown", bags: "none", tickets: "one" },
  }, { quick: true });
  $("#hero-odds").innerHTML = `<small>Example: ${fmtDur(r.L)} layover</small><b>${pct((1 - r.pMiss) * (1 - r.pCx))}%</b><small>chance of arriving as planned</small>`;
  $("#hero-odds").dataset.ready = "1";
  placeOdds();
}
function placeOdds() {
  const el = $("#hero-odds"), dot = $("#hero-map .dots .here");
  el.hidden = !(el.dataset.ready && dot && document.body.classList.contains("first") && document.body.dataset.view !== "result" && drawHero.route === "SEA,ORD,ORD,BOS");
  if (el.hidden) return;
  const d = dot.getBoundingClientRect(), m = $(".home").getBoundingClientRect();
  el.style.left = `${d.left + d.width / 2 - m.left}px`; el.style.top = `${d.top - m.top - 14}px`;
}
function welcomeDone() {
  $("#new-here").hidden = true;
  document.body.classList.remove("first");
  placeOdds();
  try { localStorage.setItem(WELCOME, "done"); } catch { /* storage blocked */ }
}

/** Three labels on the example's result, and a way on to the traveller's own trip. */
function addTips() {
  const el = $("#results .conn");
  const tip = (at, where, text) => at?.insertAdjacentHTML(where, `<p class="guide">${text}</p>`);
  tip($(".sign", el), "beforebegin", "<b>Your chance</b> of catching the flight you booked. Higher is better.");
  tip($(".tl h3", el), "afterend", $(".tl-bar .spare", el) ? "<b>Your spare time</b> is the white part." : "<b>Your time to change planes</b>, step by step.");
  tip($(".drivers", el), "beforebegin", "<b>What's behind it.</b> Blue helps you, magenta hurts.");
  $(".conn-side", el).insertAdjacentHTML("beforeend", `<button type="button" class="primary" id="try-yours">Now try yours</button>`);
  $("#try-yours").addEventListener("click", () => {
    clearForm();
    if (location.hash === "#result") history.back(); else { setView("form"); drawHero(); focusView(); }
  });
}

// ------------------------------------------------------------------ rendering
function render(results) {
  const root = $("#results");
  root.innerHTML = "";
  if (results.length > 1) {
    const all = results.reduce((a, x) => a * x.out.planned, 1), end = results.at(-1).O;
    root.insertAdjacentHTML("beforeend", `<p class="overall" tabindex="-1">${icon("check")}<b>${pct(all)}%</b> <span>chance of reaching ${esc(cityOf(end.dest))} as planned, ${arrives(end, results[0].I.date)}</span></p>`);
  }
  const told = new Set();
  for (const x of results) {
    const { I, O } = x, el = renderConn(x, !told.size, results[0].I.date);
    const unc = [I, O].filter((x) => x.unconfirmed && !told.has(x)).map((x) => `${x.carrier} ${x.number}`);
    told.add(I).add(O);
    if (unc.length) $(".sign", el).insertAdjacentHTML("afterend", `<p class="alert">${icon("clock")} ${unc.join(" and ")} times are estimates. Check your booking.</p>`);
    root.appendChild(el);
  }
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

/** The connecting airport's letter grades; the airport page explains them. */
function hubGrades(hub) {
  const g = engine.grades?.airports?.[hub];
  if (!g) return "";
  return `<a class="hubg" href="airport.html?code=${esc(hub)}"><span>${esc(hub)} overall:</span>${g.t ? `<span>${grade(g.t.g, "Transfer")}transfers</span>` : ""}${g.c ? `<span>${grade(g.c, "Comfort")}comfort</span>` : ""}</a>`;
}

const desc = (f) => f[1] ? ["storm", "Thunderstorms"] : f[2] ? ["snow", "Snow"] : f[3] ? ["snow", "Freezing weather"] : f[0] >= 2 ? ["fog", "Low cloud or fog"] : f[0] === 1 ? ["cloud", "Cloudy"] : ["clear", "Clear"];

/**
 * The layover as one bar, landing on the left and departure on the right, to scale. Steps are the typical times,
 * scaled together so they add up to the median total (medians of skewed times don't add up on their own).
 */
function timeline(I, O, r, L) {
  const need = Math.round(r.tMedian), raw = r.transferSteps.filter((s) => s.range[1] > 0);
  const sum = raw.reduce((a, s) => a + s.range[1], 0) || 1;
  const exact = raw.map((s) => (s.range[1] / sum) * need), mins = exact.map(Math.floor);
  for (let k = need - mins.reduce((a, b) => a + b, 0); k > 0; k--) {
    const i = exact.reduce((b, v, j) => (v - mins[j] > exact[b] - mins[b] ? j : b), 0); mins[i]++;
  }
  const parts = raw.map((s, i) => ({ ic: STEP_ICON(s.label), l: SHORT(s.label), m: mins[i], door: /Boarding/.test(s.label), t: `${s.label}: ${s.range[0]}–${s.range[2]} min` })).filter((p) => p.m > 0);
  const before = parts.filter((p) => !p.door), door = parts.filter((p) => p.door), spare = L - need, total = Math.max(L, need);
  const seg = (p, cls = "") => `<i class="${cls}" style="flex:${p.m} 0 0" title="${esc(p.t || p.l)}">${p.m / total > 0.09 ? icon(p.ic) : ""}</i>`;
  const lo = Math.round(r.Tq[1]), hi = Math.round(r.Tq[r.Tq.length - 2]);
  return `<div class="block tl"><h3>Your layover</h3>
    <div class="tl-ends"><span><b>${clockTime(I.arr)}</b> land</span><span${spare < 0 ? ` style="margin-right:${Math.min(55, (1 - L / total) * 100).toFixed(1)}%"` : ""}><b>${clockTime(O.dep)}</b> depart</span></div>
    <div class="tl-bar" role="img" aria-label="${esc(parts.map((p) => `${p.l} ${p.m} min`).join(", "))}. ${spare >= 0 ? `${spare} min to spare` : `${-spare} min short`}.">${before.map((p) => seg(p)).join("")}${
      spare > 0 ? `<i class="spare" style="flex:${spare} 0 0">${spare / total > 0.24 ? `<b>${fmtDur(spare)} spare</b>` : ""}</i>` : ""}${door.map((p) => seg(p, "door")).join("")}${
      spare < 0 ? `<em style="left:${((L / total) * 100).toFixed(1)}%"></em>` : ""}</div>
    <ul class="tl-key">${[...before, ...door].map((p) => `<li title="${esc(p.t)}">${icon(p.ic)}<b>${p.m}</b> ${esc(p.l)}</li>`).join("")}${spare / total > 0.24 ? "" : `<li class="${spare < 0 ? "short" : ""}">${icon("clock")}<b>${Math.abs(spare)}</b> ${spare < 0 ? "Short" : "Spare"}</li>`}</ul>
    <p class="caption">${spare < 0 ? `You'd usually need ${lo} to ${hi} min, so you're counting on an early landing, a short walk or a late departure.` : `Minutes, on a typical day. You'd usually need ${lo} to ${hi} min in all.`}</p></div>`;
}

/** How odds like these have turned out, from the track record (US flights only, so nothing for other hubs). */
function recordLine(r) {
  const t = engine.record;
  if (r.model !== "A" || !t?.months?.length) return "";
  const b = t.bins.findIndex((lo, i) => i < t.bins.length - 1 && r.pMiss >= lo && (r.pMiss < t.bins[i + 1] || t.bins[i + 1] >= 1));
  const [n, , hit] = t.months.reduce((a, m) => a.map((v, i) => v + m.bins[b][i]), [0, 0, 0]);
  if (n < 300) return "";
  const P = (v) => Math.round(v * 100);
  const when = t.months.length > 1 ? "Our record so far" : `Our record for ${new Date(`${t.months[0].month}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "long", timeZone: "UTC" })}`;
  return `<a class="record-line" href="record.html">${icon("trend")}<span><b>${when}:</b> when we gave a ${P(t.bins[b])}–${P(t.bins[b + 1])}% chance of missing it, ${pct(hit / n)}% did. <u>Track record</u></span></a>`;
}

const cityOf = (code) => { const a = engine.apt(code) || {}; return a.city || a.name || code; };
/** "9:59 PM", with the weekday when it isn't the day the trip starts. */
const arrives = (l, day0) => { const d = localDate(l.arrUTC, engine.apt(l.dest).tz); return `${clockTime(l.arr)}${d === day0 ? "" : ` ${new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" })}`}`; };

/** What happens if it doesn't go as planned: one bar to scale, and a line for each part. */
function ladder({ O, r, later, next, own, out }) {
  const fl = `${esc(O.carrier)} ${esc(O.number)}`, rows = [];      // [class, share of the bar, words, small print, figure]
  const f = later.all?.[0], at = f && (f.arr ? `from ${clockTime(f.arr)}` : `leaving ${clockTime(f.dep)}`);
  if (own) rows.push(["either", (1 - r.pMiss) * r.pCx, `${fl} is cancelled`, "its airline rebooks you", percent((1 - r.pMiss) * r.pCx)], ["night", r.pMiss, "You miss it", "and buy a new ticket", percent(r.pMiss)]);
  else if (!out.overnight) rows.push(["either", 1 - out.planned, next ? "Later, maybe missing your next flight" : "Later that day, or overnight",
    f ? `the next we know of ${f.arr ? `lands ${clockTime(f.arr)}` : `leaves ${clockTime(f.dep)}`}` : `we don't know of a later flight${next ? " in time for it" : ""}`, percent(1 - out.planned)]);
  else {
    if (f) rows.push(["either", out.later, next ? "A later flight that still makes your next one" : "Later that day", at, out.later < 0.005 ? "<1%" : `up to ${percent(out.later)}`]);
    rows.push(["night", out.overnight[0], next ? "You miss your next flight too" : "Overnight wait", f ? "" : next && later.late ? "no later flight gets there in time" : "no later flight that day", range(out.overnight)]);
  }
  const bar = [["ok", out.planned], ...rows];
  return `<div class="ladder"><div class="ld-bar" role="img" aria-label="As planned ${percent(out.planned)}. ${rows.map((x) => `${x[2]}, ${x[4]}`).join(". ")}.">${bar.map(([c, v]) => `<i class="${c}" style="flex:${v.toFixed(4)} 0 0"></i>`).join("")}</div>
    <ul>${rows.map(([c, , w, small, v]) => `<li><i class="${c}"></i><span>${w}${small ? ` <small>${small}</small>` : ""}</span><b>${v}</b></li>`).join("")}</ul></div>`;
}

function renderConn(x, first, day0) {
  const { I, O, r, later, own, out } = x;
  const hub = I.dest;
  const el = document.createElement("article");
  el.className = "conn";
  const L = Math.round(r.L);
  const conf = { high: "High confidence", medium: "Medium confidence", lower: "Lower confidence" }[r.confidence];
  const fmax = Math.max(0.01, ...r.factors.map((f) => Math.abs(f.delta)));
  const w0 = r.weather.hub, bad = w0 && (w0.base[1] || w0.base[2] || w0.base[3] || w0.base[0] >= 2);
  // what a traveller must not miss stays out of "More detail"
  const alerts = [
    r.nas?.length && `${icon("tower")} ${r.nas.map(esc).join("; ")}`,
    bad && `${icon(desc(w0.base)[0])} ${desc(w0.base)[1]} forecast at ${esc(hub)} when you land.`,
  ].filter(Boolean);
  el.innerHTML = `
    <div class="conn-main">
      <div class="sign" role="group" aria-label="When you'll reach ${esc(O.dest)}">
        <h2 class="apt" tabindex="-1">${esc(cityOf(O.dest))} <span>${arrives(O, day0)}</span>${sr(`${esc(pct(out.planned))}% chance of being on your planned flight`)}</h2>
        <div class="pct" data-v="${esc(pct(out.planned))}">${esc(pct(out.planned))}<small>%</small></div>
        <div class="what"><b>On your planned flight</b>${esc(O.carrier)} ${esc(O.number)}, changing at <a href="airport.html?code=${esc(hub)}">${esc(hub)}</a></div>
        ${ladder(x)}
        ${hubGrades(hub)}
        <div class="meta"><span>${icon("clock")}${fmtDur(L)} layover</span><span>${icon("layers")}${conf}</span></div>
      </div>
      ${first && !own && out.overnight && later.all?.length ? `<p class="caption">It's a range because we can't see free seats. It counts only ${esc(O.carrier)}'s own flights to ${esc(O.dest)}, so the airline may find you another way.</p>` : ""}
      <div class="block why"><h3>What could go wrong</h3><ul>
        <li>${icon("clock")}<b>${pct(r.pMiss)}%</b><span>You miss the connection<small>${people(r.pMiss)}. ${band(r.pMiss)}.${r.pFloor >= 0.005 ? ` That includes ${pct(r.pFloor)}% for ${esc(I.carrier)} ${esc(I.number)} being cancelled or diverted.` : ""}</small></span></li>
        <li>${icon("cancel")}<b>${pct(r.pCx)}%</b><span>${esc(O.carrier)} ${esc(O.number)} is cancelled</span></li></ul></div>
      ${recordLine(r)}
      ${alerts.map((a) => `<p class="alert">${a}</p>`).join("")}
      ${laterBlock(O, r, later)}
    </div>
    <div class="conn-side">
      ${timeline(I, O, r, L)}
      <div class="block"><h3>What moves the odds</h3><ul class="drivers">${r.factors.length ? r.factors.map((f) => {
      const w = (Math.abs(f.delta) / fmax) * 50;
      return `<li title="${esc(f.detail || "")}">${icon(FACTOR_ICON(f.label))}<span class="dl">${esc(FACTOR_SHORT(f.label))}</span>
        <span class="dbar"><i class="${f.delta > 0 ? "up" : "down"}" style="width:${w.toFixed(1)}%"></i></span><span class="dv ${f.delta > 0 ? "up" : "down"}">${f.delta > 0 ? "+" : "−"}${Math.abs(f.delta * 100).toFixed(1)}</span></li>`;
    }).join("") : `<li class="none">${icon("check")}Typical on every factor</li>`}</ul>
        ${first && r.factors.length ? `<p class="caption">Percentage points added to your chance of missing it (+) or taken off (−), compared with a typical connection.</p>` : ""}</div>
    </div>
    <details class="more-detail"><summary><span>More detail</span><small>weather, risk by layover length</small></summary>
      <div class="md-grid">
        <div class="block wx"><h3>${esc(hub)} weather</h3></div>
        <div class="block curve"><h3>Risk by layover length</h3><div class="chart"></div></div>
      </div></details>`;
  const det = $(".more-detail", el);
  el._draw = () => { if (det.open) { drawCurve($(".curve .chart", el), r); } };
  det.addEventListener("toggle", el._draw);

  for (const b of $$(".later button[data-n]", el)) b.addEventListener("click", () => swapFlight(I, O, later.find((x) => x.number === b.dataset.n)));
  $(".swap-back", el)?.addEventListener("click", () => swapBack(I, O));

  const wx = $(".wx", el), w = r.weather.hub;
  if (w) {
    const [ic, word] = desc(w.base);
    wx.insertAdjacentHTML("beforeend", `<p class="wxnow">${icon(ic)}<b>${word}</b>${w.base[4] >= 25 ? `<span>gusts ${w.base[4]} kt</span>` : ""}<span>at arrival</span></p>`);
    if (w.adv) { const [ic2, word2] = desc(w.adv); wx.insertAdjacentHTML("beforeend", `<p class="wxnow sub">${icon(ic2)}${Math.round(w.p * 100)}% chance of ${word2.toLowerCase()}</p>`); }
  } else wx.insertAdjacentHTML("beforeend", `<p class="wxnow">${icon("clock")}<span>Forecast opens ~30 h before. Scored with typical weather for the season.</span></p>`);
  const raw = r.weather.raw;
  if (raw?.metar || raw?.taf) wx.insertAdjacentHTML("beforeend", `<details><summary>METAR / TAF</summary><div class="raw">${esc(raw.metar || "")}\n\n${esc(raw.taf || "")}</div></details>`);
  return el;
}

// ------------------------------------------------------------------ later flights
const SHOW_LATER = 5;
// a gate you told us about belongs to the flight you picked, not to a later one
const gatesFor = (g) => (g === "same" || g === "concourse" ? "unknown" : g);

/** The same airline's later flights that day, each with its own odds. after: the flight that follows, if there is one. */
async function laterFlights(I, O, who, after) {
  const tz = engine.apt(O.origin).tz, tzD = engine.apt(O.dest).tz;
  const all = await engine.laterOnDay(O.carrier, O.origin, O.dest, O.date, +O.dep.replace(":", ""), O.number), out = [];
  out.all = []; out.complete = all.complete;      // out: the few that are listed
  for (const f of all) {
    const dep = hhmmToStr(f.dep), depUTC = localToUTC(O.date, dep, tz), L = (depUTC - I.arrUTC) / 60000;
    if (L <= 0 || L > 1440) continue;
    const arr = f.arr != null ? hhmmToStr(f.arr) : "";
    let arrUTC = arr ? localToUTC(O.date, arr, tzD) : new Date(+depUTC + (engine.estBlock(O.origin, O.dest) || O.block) * 60000);
    while (arrUTC <= depUTC) arrUTC = new Date(+arrUTC + 864e5);
    if (after && arrUTC >= after.depUTC) { out.late = (out.late || 0) + 1; continue; }      // no use to this trip
    const r = await engine.score({
      inbound: { carrier: I.carrier, number: I.number, origin: I.origin, dest: I.dest, depUTC: I.depUTC, arrUTC: I.arrUTC, block: I.block },
      outbound: { carrier: O.carrier, number: f.number, origin: O.origin, dest: O.dest, depUTC, block: (arrUTC - depUTC) / 60000 },
      transfer: { seat: I.seat, gates: gatesFor(I.gates), bags: I.bags, tickets: I.tickets, ...who },
    }, { quick: true });
    const x = { number: f.number, dep, arr, L, p: r.pMiss, cx: r.pCx };
    out.all.push(x);
    if (out.length < SHOW_LATER) out.push(x); else out.more = (out.more || 0) + 1;
  }
  return out;
}

function laterBlock(O, r, later) {
  const was = O.li.dataset.was && JSON.parse(O.li.dataset.was);
  const undo = was ? `<button type="button" class="quiet swap-back">Back to ${esc(was.code)}, ${clockTime(was.dep)}</button>` : "";
  const title = `<h3>Later flights to ${esc(O.dest)}</h3>`;
  if (later.length) return `<div class="block later">${title}${undo}<ul>${later.map((x) => {
    const inner = `<b>${clockTime(x.dep)}</b><span>${esc(O.carrier)} ${esc(x.number)}<small>${fmtDur(x.L)} layover</small></span><b class="lp">${pct(x.p)}%</b>`;
    return `<li>${!x.arr ? `<div class="lrow">${inner}</div>` : `<button type="button" class="lrow" data-n="${esc(x.number)}">${inner}${icon("arrow")}${sr("chance of missing it. Check this flight instead")}</button>`}</li>`;
  }).join("")}</ul><p class="caption">Your odds of missing each one.${later.some((x) => x.arr) ? " Tap to check it instead." : ""}${later.more ? ` ${later.more} more after these.` : ""}</p></div>`;
  if (r.next?.count && !later.late) return `<div class="block later">${title}${undo}<div class="board-times">${r.next.times.slice(0, 6).map((t) => `<span>${icon("plane")}${clockTime(t)}</span>`).join("")}${r.next.count > 6 ? `<span>+${r.next.count - 6}</span>` : ""}</div></div>`;
  return undo ? `<div class="block later">${undo}</div>` : "";
}

/** Put another flight in this one's place and check the trip again. The first swap remembers what you had. */
function swapFlight(I, O, f) {
  const li = O.li;
  forgetTrip(tripOf(last.R), today());      // one recent trip, not one for each flight tried
  if (!li.dataset.was) li.dataset.was = JSON.stringify({ code: val(li, "code"), dep: O.dep, arr: O.arr, times: li.dataset.times || "", confirmed: li.dataset.confirmed || "", gates: segVal(I.li, "gates") });
  setGates(I.li, gatesFor(segVal(I.li, "gates")));
  setFlight(li, { code: `${O.carrier} ${f.number}`, dep: f.dep, arr: f.arr }, true);
  run();
}
function swapBack(I, O) {
  forgetTrip(tripOf(last.R), today());
  const was = JSON.parse(O.li.dataset.was);
  delete O.li.dataset.was;
  setGates(I.li, was.gates);
  setFlight(O.li, was, was.times === "schedule" && !was.confirmed);
  run();
}
const setGates = (li, v) => { const x = $(`.seg[data-name=gates] input[value="${v}"]`, li); if (x) x.checked = true; stopSummary(li); };

/** Fill one card with a flight whose times are known. est: they're our estimate, so ask the traveller to check them. */
function setFlight(li, { code, dep, arr }, est) {
  for (const [k, v] of Object.entries({ code, dep, arr })) $(`[name=${k}]`, li).value = v;
  li.dataset.filled = "1"; li.dataset.destSrc = "user";
  knownTimes(li, est);
  refresh();
  if (isDone(li)) fold(li, true);
}
function knownTimes(li, est) {
  li.dataset.times = est ? "schedule" : "user";
  if (est) delete li.dataset.confirmed; else li.dataset.confirmed = "1";
  setStatus(li, est ? `${icon("clock")}<span>Estimated times. Check your booking.</span><button type="button" class="pick ok">They match</button>` : `${icon("check")}<span>Using your route and times.</span>`, est ? "check" : "ok");
  $(".ok", li)?.addEventListener("click", () => { li.dataset.confirmed = "1"; setStatus(li, `${icon("check")}<span>Times confirmed.</span>`, "ok"); keep(); });
}

function svg(w, h, label, body) { return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}">${body}</svg>`; }
const chartW = (host) => Math.round(Math.max(300, Math.min(900, host.clientWidth || 640)));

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
  host.innerHTML = svg(W, H, `Chance of missing the flight by layover length. Yours is ${fmtDur(r.L)}, ${pct(r.pMiss)}%. ${[30, 60, 90, 120, 180, 240, 300].map((v) => [v, pts.find((p) => p[0] === v)]).filter((q) => q[1]).map(([v, p]) => `${fmtDur(v)}, ${pct(p[1])}%`).join("; ")}.`, `${ty}${ticks}<path d="${line}" fill="none" stroke="${C.ink}" stroke-width="2"/>
    <circle cx="${x(cur)}" cy="${y(r.pMiss)}" r="6" fill="${C.sign}" stroke="${C.ink}" stroke-width="2"/>`);
}

let resizeT;
addEventListener("resize", () => { clearTimeout(resizeT); resizeT = setTimeout(() => { $$("#results .conn").forEach((el) => el._draw?.()); drawHero.key = ""; drawHero(); }, 150); });

// ------------------------------------------------------------------ boot
async function boot() {
  history.scrollRestoration = "manual";      // the form always opens at its top, and restore() puts a result back where it was
  const link = tripFromHash(location.hash), draft = link ? null : loadDraft();
  const again = !link && draft?.shown && location.hash === "#result";
  if (location.hash && !again) history.replaceState(null, "", location.pathname + location.search);
  if (link || again) { document.body.dataset.view = "result"; $("#results").innerHTML = `<p class="hint">Getting ${link ? "the" : "your"} trip…</p>`; }
  $("#you").innerHTML = YOU.map(([k, ic, l]) => `<label class="chip"><input type="checkbox" name="${k}">${icon(ic)}<span>${l}</span></label>`).join("");
  $("#paste-open").innerHTML = `${icon("ticket")}<span>Paste<span class="wide"> from your</span> booking</span>`;
  addLeg(); addLeg();
  const start = $("[name=start]");
  start.addEventListener("input", () => {
    start.value = start.value.toUpperCase().replace(/[^A-Z]/g, "");
    if (start.value.length === 3) { refresh(); const li = legsEl()[0]; if (li && parseCode(val(li, "code"))) lookupLeg(li); }
  });
  start.addEventListener("change", refresh);
  $("#add-leg").addEventListener("click", () => addLeg({}, { focus: true }));
  $("#trip").addEventListener("submit", run);
  $("#example").addEventListener("click", () => loadExample().then(() => $("#go").focus({ preventScroll: true })));
  $("#clear").addEventListener("click", () => { clearForm(); drawRecent(); $(matchMedia("(hover: hover)").matches ? "[name=start]" : "#it-h").focus({ preventScroll: true }); scrollTo({ top: 0, behavior: "instant" }); });
  $("#you").addEventListener("change", keep);
  $("#legs").addEventListener("input", (e) => { if (e.target.closest(".leg-edit")) isExample = false; });      // changed, so it's theirs now
  $("#paste-open").addEventListener("click", () => openPaste($("#paste").hidden));
  $("#paste-cancel").addEventListener("click", () => openPaste(false));
  $("#paste-go").addEventListener("click", applyPaste);
  ready = Promise.all([engine.load("."), fetch("data/world.json").then((r) => r.json())]).then(([, world]) => {
    heroMap = new WorldMap($("#hero-map"), world, { interactive: false, fill: true });
    // airport suggestions: code with city, busiest first
    const A = Object.entries(engine.airports).filter(([, a]) => a.tz);
    A.sort((a, b) => (b[1].dep_n || 0) - (a[1].dep_n || 0) || (b[1].intl ? 1 : 0) - (a[1].intl ? 1 : 0));
    $("#apt-list").innerHTML = A.map(([c, a]) => `<option value="${c}">${esc(a.city || a.name || "")}</option>`).join("");
    refresh();
    const m = engine.meta;
    const fmt = (s) => new Date(s.replace("_", "-") + "-01T00:00:00Z").toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
    const wxT = engine.wx?.generated ? new Date(engine.wx.generated).toLocaleString([], { hour: "numeric", minute: "2-digit", month: "short", day: "numeric" }) : null;
    $("#data-status").textContent = `Flights through ${fmt(m.stats_months[m.stats_months.length - 1])}. ` + (wxT ? `Weather updated ${wxT}.` : "Live weather unavailable right now.");
  }).catch((e) => { $("#data-status").textContent = `Couldn't load the flight data (${e.message}). Reload to try again.`; throw e; });
  if (link) openTrip(link);
  else if (draft && !isBlank(draft.trip)) restore(draft, again);
  else { restored = true; welcome(); drawRecent(); }
}

// ------------------------------------------------------------------ remembering the trip
const today = () => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const whoOn = () => YOU.map(([k]) => k).filter((k) => $("#trip")[k]?.checked);
/** The trip in the form, finished or not. */
const formTrip = () => ({ start: /^[A-Z]{3}$/.test(startCode()) ? startCode() : "", legs: legsEl().slice(0, 8).map((li) => {
  const p = parseCode(val(li, "code")), dest = val(li, "dest").toUpperCase();
  return { carrier: p?.carrier || "", number: p?.number || "", date: val(li, "date"), dest: /^[A-Z]{3}$/.test(dest) ? dest : "", dep: val(li, "dep"), arr: val(li, "arr"),
    seat: segVal(li, "seat"), gates: segVal(li, "gates"), bags: segVal(li, "bags"), tickets: segVal(li, "tickets"), est: li.dataset.times === "schedule" && !li.dataset.confirmed };
}) });
const tripOf = (R) => ({ start: R[0].origin, legs: R.map((l) => ({ ...l, est: l.unconfirmed })) });

let restored = false, isExample = false;      // the example isn't one of the traveller's own trips
/** Keep what's in the form for this tab, so Back, a reload or another page doesn't lose it. */
function keep() {
  const blank = isBlank(formTrip());
  $("#clear").hidden = blank; $("#example").hidden = !blank;
  document.body.classList.toggle("blank", blank);
  if (restored) saveDraft(formTrip(), whoOn(), document.body.dataset.view === "result", scrollY, isExample);
}
addEventListener("pagehide", keep);

function clearForm() {
  isExample = false;
  $("#legs").innerHTML = ""; $("[name=start]").value = ""; formError.hidden = true;
  addLeg(); addLeg();
}

/** Put a trip into the form. Finished flights become tickets; anything missing is looked up. */
async function fillForm(trip, who = []) {
  await ready;
  $("#legs").innerHTML = ""; $("[name=start]").value = trip.start; formError.hidden = true;
  for (const [k] of YOU) $("#trip")[k].checked = who.includes(k);
  for (const l of trip.legs) {
    const li = addLeg({ code: l.carrier ? `${l.carrier} ${l.number}` : "", date: l.date, dest: l.dest, dep: l.dep, arr: l.arr });
    for (const k of ["seat", "gates", "bags", "tickets"]) $(`.seg[data-name=${k}] input[value="${l[k]}"]`, li).checked = true;
    stopSummary(li);
    li.dataset.filled = "1";
    if (l.dest) li.dataset.destSrc = "user";
    if (l.dep && l.arr) knownTimes(li, l.est);
  }
  refresh();
  for (const li of legsEl()) { if (!parseCode(val(li, "code"))) setStatus(li, ""); else if (isDone(li)) fold(li, true); else { delete li.dataset.filled; lookupLeg(li); } }
  restored = true;
  keep();
}

async function restore({ trip, who, y, example }, again) {
  try {
    isExample = example;
    await fillForm(trip, who);
    if (again && await run(null, { still: true })) scrollTo({ top: y, behavior: "instant" });
  } catch (ex) { console.error(ex); setView("form"); }
}

/** A trip from a link or from the recent ones: fill it in and check it. */
async function openTrip(trip, who) {
  const mine = who || whoOn();
  isExample = false;
  try {
    await fillForm(trip, mine);
    // a recent trip may be weeks old, so look its estimated times up again
    if (who) for (const li of legsEl()) if (li.dataset.times === "schedule" && !li.dataset.confirmed) {
      const old = { code: val(li, "code"), dep: val(li, "dep"), arr: val(li, "arr") };
      await lookupLeg(li);
      if (!val(li, "dep") || !val(li, "arr")) setFlight(li, old, true);
    }
    await run();
  }
  catch (ex) { console.error(ex); restored = true; setView("form"); }
}
addEventListener("hashchange", () => {      // a link opened in this same tab
  const t = tripFromHash(location.hash);
  if (t) { history.replaceState(null, "", location.pathname + location.search); openTrip(t); }
});

/** Trips checked before on this device, offered while the form is still empty. */
function drawRecent() {
  const box = $("#recent"), list = isBlank(formTrip()) ? recentTrips(today()) : [];
  box.hidden = !list.length;
  box.innerHTML = list.length ? `<h2>Recent trips</h2><ul>${list.map(({ trip }, i) => `<li><button type="button" class="rt" data-i="${i}"><b>${[trip.start, ...trip.legs.map((l) => l.dest)].map(esc).join(`<i>${icon("arrow")}</i>`)}</b><span>${dayName(trip.legs[0].date)}<small>${trip.legs.map((l) => `${l.carrier} ${l.number}`).map(esc).join(", ")}</small></span></button><button type="button" class="icon-btn rx" data-i="${i}" aria-label="Forget this trip">${icon("close")}</button></li>`).join("")}</ul>` : "";
  for (const b of $$(".rt", box)) b.addEventListener("click", () => openTrip(list[b.dataset.i].trip, list[b.dataset.i].who));
  for (const b of $$(".rx", box)) b.addEventListener("click", () => { forgetTrip(list[b.dataset.i].trip, today()); drawRecent(); ($(".rt", box) || $("#it-h")).focus({ preventScroll: true }); });
}

async function loadExample() {
  await ready;
  const ex = engine.meta.example;
  if (!ex) return;
  $("#legs").innerHTML = "";
  $("[name=start]").value = ex[0].origin;
  const d = new Date(Date.now() + 864e5 * 10).toISOString().slice(0, 10);
  for (const leg of ex) {
    const li = addLeg({ code: `${leg.carrier} ${leg.number}`, dest: leg.dest, dep: leg.dep, arr: leg.arr, date: d });
    li.dataset.times = "user"; li.dataset.confirmed = "1"; li.dataset.filled = "1";
    setStatus(li, `${icon("check")}<span>Example flight from the latest schedule.</span>`, "ok");
  }
  refresh();
  legsEl().forEach((li) => fold(li, true));
  isExample = true;
  keep();
}

boot();
