// A trip as short text, used three ways: links, coming back to the form, and recent trips. All of it stays on this device
// unless the traveller sends a link. Links never include the "You" choices (Global Entry, wheelchair, kids).
//   SEA_UA2835.20270101.ORD.1042.1700_UA2331.20270101.BOS.1824.2159[.fsbse]
const OPT = {
  seat: { "": "-", front: "f", middle: "m", back: "b" }, gates: { unknown: "-", same: "s", concourse: "c", terminal: "t", landside: "l" },
  bags: { none: "-", through: "b" }, tickets: { one: "-", separate: "s" },
};
const NAMES = Object.keys(OPT), MAX_LEGS = 8;
const back = (k, ch) => Object.keys(OPT[k]).find((v) => OPT[k][v] === ch);

/** trip: {start, legs: [{carrier, number, date, dest, dep, arr, seat, gates, bags, tickets, est}]}; est: times we filled in, not yet checked. */
export function encodeTrip({ start, legs }) {
  return [start || "", ...legs.map((l) => {
    const opts = NAMES.map((k) => OPT[k][l[k]] ?? "-").join("") + (l.est ? "e" : "-");
    return [l.carrier ? `${l.carrier}${l.number}` : "", (l.date || "").replaceAll("-", ""), l.dest || "", (l.dep || "").replace(":", ""), (l.arr || "").replace(":", ""),
      ...(opts === "-----" ? [] : [opts])].join(".");
  })].join("_");
}

const LEG = /^(?:([A-Z0-9]{2})(\d{1,4}))?\.(\d{8})?\.([A-Z]{3})?\.(\d{4})?\.(\d{4})?(?:\.([-fmb])([-sctl])([-b])([-s])([-e]))?$/;
const date = (s) => { const d = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}`, t = new Date(`${d}T00:00:00Z`); return !isNaN(t) && t.toISOString().slice(0, 10) === d ? d : null; };
const time = (s) => (+s.slice(0, 2) < 24 && +s.slice(2) < 60 ? `${s.slice(0, 2)}:${s.slice(2)}` : null);

/** Back to a trip, or null if the text isn't one. whole: every flight must be complete, as in a link. */
export function decodeTrip(text, { whole = false } = {}) {
  if (typeof text !== "string" || text.length > 600) return null;
  const [start, ...rest] = text.split("_");
  if (!/^([A-Z]{3})?$/.test(start) || !rest.length || rest.length > MAX_LEGS) return null;
  const legs = [];
  for (const r of rest) {
    const m = LEG.exec(r);
    if (!m) return null;
    const l = { carrier: m[1] || "", number: m[2] ? String(+m[2]) : "", date: m[3] ? date(m[3]) : "", dest: m[4] || "", dep: m[5] ? time(m[5]) : "", arr: m[6] ? time(m[6]) : "", est: m[11] === "e" };
    NAMES.forEach((k, i) => { l[k] = back(k, m[7 + i] || "-"); });
    if (l.date == null || l.dep == null || l.arr == null) return null;
    if (whole && !(l.carrier && l.date && l.dest && l.dep && l.arr)) return null;
    legs.push(l);
  }
  return whole && (!start || legs.length < 2) ? null : { start, legs };
}

export const isBlank = (t) => !t || (!t.start && t.legs.every((l) => !l.carrier && !l.dest && !l.dep && !l.arr));
export const tripFromHash = (hash) => (hash.startsWith("#trip=") ? decodeTrip(hash.slice(6), { whole: true }) : null);

// ---- storage. Private windows can refuse it, and then the site just doesn't remember.
const read = (s, k) => { try { return JSON.parse(globalThis[s].getItem(k)); } catch { return null; } };
const write = (s, k, v) => { try { globalThis[s].setItem(k, JSON.stringify(v)); } catch { /* not kept */ } };

/** What's in the form in this tab: {t, who, shown, y, example}. shown: its result was on screen, scrolled to y. */
export const loadDraft = () => { const d = read("sessionStorage", "layover-risk-draft"), trip = decodeTrip(d?.t); return trip && { trip, who: d.who || [], shown: !!d.shown, y: +d.y || 0, example: !!d.example }; };
export const saveDraft = (trip, who, shown, y = 0, example = false) => write("sessionStorage", "layover-risk-draft", { t: encodeTrip(trip), who, shown, y, example });

const KEY = "layover-risk-trips", KEEP = 3;
const same = (t) => [t.start, ...t.legs.map((l) => `${l.carrier}${l.number}${l.date}`)].join();
/** Trips checked on this device, newest first, until the day after they end. */
export function recentTrips(today) {
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - 864e5).toISOString().slice(0, 10), all = read("localStorage", KEY);
  return (Array.isArray(all) ? all : []).map((x) => ({ trip: decodeTrip(x?.t, { whole: true }), who: Array.isArray(x?.who) ? x.who : [] }))
    .filter((x) => x.trip && x.trip.legs.at(-1).date >= from).slice(0, KEEP);
}
const put = (list) => write("localStorage", KEY, list.map((x) => ({ t: encodeTrip(x.trip), who: x.who })));
export const rememberTrip = (trip, who, today) => put([{ trip, who }, ...recentTrips(today).filter((x) => same(x.trip) !== same(trip))].slice(0, KEEP));
export const forgetTrip = (trip, today) => put(recentTrips(today).filter((x) => same(x.trip) !== same(trip)));
