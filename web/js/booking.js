// Pull flights out of text pasted from a booking confirmation, airline app or travel site.
// Pure function: parseBooking(text, {isAirport, isAirline, today}) -> [{carrier, number, origin, dest, dep, arr, date, plusDays}]
// Every field may be null; the page shows the result for the traveller to check.

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_RE = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const WEEKDAYS = /^(MON|TUE|WED|THU|FRI|SAT|SUN)$/;
const STOP = new Set(["THE", "AND", "FOR", "ARR", "DEP", "NON", "TBA", "PNR", "USD", "EUR", "CAD", "GBP", "AUD", "JPY", "SEAT", "ALL", "NEW",
  "YOU", "ONE", "TWO", "AIR", "VIA", "OUT", "OFF", "GMT", "UTC", "PST", "PDT", "EST", "EDT", "CST", "CDT", "MST", "MDT", "BST", "CET", "JAN",
  "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC", "ECO", "BUS", "FIR", "ECON", "MIN", "HRS", "STD", "STA", "ETA", "ETD"]);

function pad(n) { return String(n).padStart(2, "0"); }
function addDays(iso, n) { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

/** Every date mentioned, with its position. Year-less dates take the next occurrence on or after `today`. */
function findDates(text, today) {
  const out = [];
  const add = (idx, len, y, m, d) => {
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return;
    if (!y) {
      y = today.getUTCFullYear();
      if (Date.UTC(y, m - 1, d) < Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) - 864e5) y += 1;
    } else if (y < 100) y += 2000;
    out.push({ idx, len, date: `${y}-${pad(m)}-${pad(d)}` });
  };
  let r;
  const iso = /\b(20\d\d)-(\d\d)-(\d\d)\b/g;
  while ((r = iso.exec(text))) add(r.index, r[0].length, +r[1], +r[2], +r[3]);
  const mdy = new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(20\\d\\d))?\\b`, "gi");
  while ((r = mdy.exec(text))) add(r.index, r[0].length, r[3] ? +r[3] : null, MONTHS.indexOf(r[1].slice(0, 3).toLowerCase()) + 1, +r[2]);
  const dmy = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_RE}(?:,?\\s+(20\\d\\d))?\\b`, "gi");
  while ((r = dmy.exec(text))) add(r.index, r[0].length, r[3] ? +r[3] : null, MONTHS.indexOf(r[2].slice(0, 3).toLowerCase()) + 1, +r[1]);
  const dmyc = new RegExp(`\\b(\\d{1,2})${MONTH_RE}(\\d{2,4})?\\b`, "gi"); // 10JAN27 (airline style)
  while ((r = dmyc.exec(text))) if (!out.some((o) => o.idx === r.index)) add(r.index, r[0].length, r[3] ? +r[3] : null, MONTHS.indexOf(r[2].slice(0, 3).toLowerCase()) + 1, +r[1]);
  const us = /\b(\d{1,2})\/(\d{1,2})\/(20\d\d|\d\d)\b/g; // US m/d/y
  while ((r = us.exec(text))) add(r.index, r[0].length, +r[3], +r[1], +r[2]);
  return out.sort((a, b) => a.idx - b.idx);
}

function findTimes(text) {
  const out = [];
  const re = /\b(\d{1,2})(?::|\.|h)(\d{2})\s*([ap])?\.?\s*(m\b\.?)?/gi;
  let r;
  while ((r = re.exec(text))) {
    let h = +r[1];
    const m = +r[2];
    if (h > 23 || m > 59) continue;
    const ap = r[3]?.toLowerCase();
    if (ap === "p" && h < 12) h += 12;
    if (ap === "a" && h === 12) h = 0;
    const after = text.slice(re.lastIndex, re.lastIndex + 14);
    const plus = /^\s*(?:\(?\s*\+\s*(\d)\s*\)?|next day)/i.exec(after);
    out.push({ idx: r.index, len: r[0].length, hhmm: `${pad(h)}:${pad(m)}`, plus: plus ? (+plus[1] || 1) : 0 });
  }
  return out;
}

function findAirports(text, isAirport, dateSpans) {
  const out = [];
  const re = /\b([A-Z]{3})\b/g;
  let r;
  while ((r = re.exec(text))) {
    const c = r[1];
    if (!isAirport(c) || dateSpans.some((d) => r.index >= d.idx && r.index < d.idx + d.len)) continue;
    // "SAT, Jan 10" is a weekday, but "SAT" alone or "(SAT)" is San Antonio
    if (WEEKDAYS.test(c) && /^,?\s*(\d{1,2}(?![\d:.h])|[A-Za-z]{3,}\.?\s+\d)/.test(text.slice(r.index + 3, r.index + 14))) continue;
    if (STOP.has(c) && text[r.index - 1] !== "(") continue;
    out.push({ idx: r.index, code: c });
  }
  // airline-style city pairs: "SEAORD"
  const pair = /\b([A-Z]{3})([A-Z]{3})\b/g;
  while ((r = pair.exec(text))) if (isAirport(r[1]) && isAirport(r[2])) out.push({ idx: r.index, code: r[1] }, { idx: r.index + 3, code: r[2] });
  return out.sort((a, b) => a.idx - b.idx);
}

function findFlights(text, isAirline) {
  const out = [];
  const re = /\b([A-Z][A-Z0-9]|[0-9][A-Z])\s?-?\s?(\d{1,4})\b(?![:.]\d)/g;
  let r;
  while ((r = re.exec(text))) {
    if (!isAirline(r[1])) continue;
    out.push({ idx: r.index, len: r[0].length, carrier: r[1], number: String(+r[2]) });
  }
  // "United 1234", "Alaska Airlines flight 801": airline names, for the big ones
  const names = { united: "UA", delta: "DL", american: "AA", alaska: "AS", southwest: "WN", jetblue: "B6", frontier: "F9", hawaiian: "HA",
    allegiant: "G4", lufthansa: "LH", "british airways": "BA", "air canada": "AC", "air france": "AF", klm: "KL", emirates: "EK",
    "qatar airways": "QR", "singapore airlines": "SQ", "cathay pacific": "CX", "japan airlines": "JL", ana: "NH", "korean air": "KE",
    "eva air": "BR", "turkish airlines": "TK", qantas: "QF", "aer lingus": "EI", iberia: "IB", "swiss": "LX", "virgin atlantic": "VS" };
  const nre = new RegExp(`\\b(${Object.keys(names).join("|")})(?:\\s+air(?:lines|ways)?)?(?:\\s+flight)?\\s*#?\\s*(\\d{1,4})\\b(?![:.]\\d)`, "gi");
  while ((r = nre.exec(text))) {
    if (out.some((f) => Math.abs(f.idx - r.index) < 30 && f.number === String(+r[2]))) continue;
    out.push({ idx: r.index, len: r[0].length, carrier: names[r[1].toLowerCase()], number: String(+r[2]) });
  }
  return out.sort((a, b) => a.idx - b.idx);
}

export function parseBooking(text, { isAirport, isAirline, today = new Date() }) {
  text = text.replace(/\u00a0/g, " ");
  const dates = findDates(text, today);
  const times = findTimes(text);
  const apts = findAirports(text, isAirport, dates);
  const flights = findFlights(text, isAirline);
  if (!flights.length) return [];
  // the same flight can appear twice (summary + detail): keep the first mention
  const seen = new Set();
  const fl = flights.filter((f) => { const k = f.carrier + f.number; if (seen.has(k)) return false; seen.add(k); return true; });

  // Each flight owns the text up to the next flight. Some sites put airports and times after the
  // flight number, some before it: pick whichever reading finds more complete flights.
  const windows = (after) => fl.map((f, i) => after
    ? [f.idx, i + 1 < fl.length ? fl[i + 1].idx : text.length]
    : [i ? fl[i - 1].idx + fl[i - 1].len : 0, f.idx + f.len]);
  const build = (after) => windows(after).map(([a, b], i) => {
    const A = apts.filter((x) => x.idx >= a && x.idx < b).map((x) => x.code).filter((c, j, arr) => c !== arr[j - 1]);
    const T = times.filter((x) => x.idx >= a && x.idx < b);
    const D = dates.filter((x) => x.idx >= a && x.idx < b);
    const before = dates.filter((x) => x.idx < a);
    return { carrier: fl[i].carrier, number: fl[i].number, origin: A[0] || null, dest: A[1] || null,
             dep: T[0]?.hhmm || null, arr: T[1]?.hhmm || null, plusDays: T[1]?.plus || 0,
             date: D[0]?.date || before[before.length - 1]?.date || null,
             dateIdx: D[0] ? D[0].idx : before.length ? before[before.length - 1].idx : -1 };
  });
  const quality = (legs) => legs.reduce((q, l) => q + (l.origin && l.dest ? 2 : 0) + (l.dep && l.arr ? 2 : 0), 0);
  const fwd = build(true), back = build(false);
  const legs = quality(back) > quality(fwd) ? back : fwd;
  // A flight with no date of its own takes the previous flight's day, moved on if that flight landed after midnight.
  for (let i = 1; i < legs.length; i++) {
    const p = legs[i - 1], l = legs[i];
    if (p.date && (!l.date || l.dateIdx === p.dateIdx)) l.date = addDays(p.date, p.plusDays || 0);
  }
  return legs.map(({ dateIdx, ...l }) => l);
}
