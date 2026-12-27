// Passenger transfer-time model: how many minutes, from the inbound aircraft reaching the gate to
// the outbound door closing, this traveller needs. Built from components; every range is
// [min, typical, max] minutes and is sampled as a triangular distribution. Sources and reasoning
// for each range are in docs/METHODOLOGY.md.

// gate-to-gate walk for a typical change of concourse within the connecting complex (US hubs)
const US_WALK = {
  ATL: [8, 15, 26], DFW: [8, 14, 25], DEN: [8, 15, 26], ORD: [8, 15, 28], CLT: [5, 10, 18],
  IAH: [8, 14, 25], EWR: [6, 12, 22], SFO: [6, 12, 22], LAX: [8, 15, 28], JFK: [5, 10, 18],
  SEA: [6, 12, 22], MSP: [6, 12, 22], DTW: [6, 13, 24], PHX: [5, 10, 18], LAS: [6, 12, 22],
  MIA: [8, 15, 28], PHL: [6, 12, 22], IAD: [8, 15, 26], BOS: [5, 10, 18], SLC: [8, 15, 26],
  MCO: [10, 18, 30], BWI: [6, 12, 20], DCA: [5, 10, 18], LGA: [5, 10, 18], MDW: [5, 9, 16],
  HOU: [4, 8, 14], DAL: [4, 8, 14], BNA: [5, 10, 18], AUS: [4, 8, 14], SAN: [5, 10, 18],
  PDX: [5, 10, 18], STL: [5, 10, 18], TPA: [6, 10, 18], FLL: [6, 12, 22], HNL: [8, 15, 26],
  ANC: [5, 10, 18], RDU: [5, 10, 18], MCI: [5, 9, 16], SMF: [5, 9, 16], SJC: [5, 9, 16],
  OAK: [5, 9, 16], SNA: [5, 9, 16], CLE: [5, 10, 18], PIT: [6, 12, 20], CVG: [6, 12, 20],
  IND: [5, 10, 18], CMH: [5, 9, 16], MSY: [5, 10, 18], SAT: [5, 9, 16], MKE: [5, 9, 16],
};
// share of same-airline connections that involve a landside terminal change (re-clear security)
const LANDSIDE_SHARE = { JFK: 0.10, LAX: 0.04, EWR: 0.05, MSP: 0.03, DTW: 0.02, LGA: 0.05, ORD: 0.04, SFO: 0.03, MCO: 0.06 };

const SEAT = { front: [2, 4, 8], middle: [5, 9, 14], back: [8, 13, 20] };
const DOOR_DOM = [6, 10, 15];
const DOOR_INTL = [12, 16, 22];
const TSA = [8, 15, 35], TSA_PRE = [5, 8, 20];

function tri(rng, [a, c, b]) {
  const u = rng();
  const f = (c - a) / (b - a || 1);
  return u < f ? a + Math.sqrt(u * (b - a) * (c - a)) : b - Math.sqrt((1 - u) * (b - a) * (b - c));
}

export function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * ctx: { hub, hubCountry, originCountry, destCountry, hubIntl (intl_data airport entry or undefined),
 *        originCode, destCode, inCarrier, outCarrier, inboundLong (bool), outboundIntl (bool), schengen:Set, entryCountries:Set, cbp, preclOrigins:Set }
 * opt: { seat, gates, bags ('none'|'through'|'separate'), tickets ('one'|'separate'), precheck, globalEntry,
 *        visitor, mobility, kids }
 * Returns { samples:Float64Array (sorted), steps:[{label, range:[lo,typ,hi]}] }
 */
export function transferTime(ctx, opt, n = 4000, seed = 12345) {
  const rng = mulberry32(seed);
  const steps = [];
  const add = (label, range, when = true) => { if (when && range) steps.push({ label, range }); };
  const isUS = ctx.hubCountry === "US";
  const S = ctx.schengen;
  const inboundIntl = ctx.originCountry && ctx.originCountry !== ctx.hubCountry &&
    !(S.has(ctx.originCountry) && S.has(ctx.hubCountry) && !isUS);
  const outboundIntl = ctx.destCountry && ctx.destCountry !== ctx.hubCountry &&
    !(S.has(ctx.destCountry) && S.has(ctx.hubCountry));
  const hi = ctx.hubIntl || {};
  // connections between a domestic and an international flight (hub rules `transit`, `split` and `exit` in intl_data.json)
  const domIn = !isUS && ctx.originCountry === ctx.hubCountry && outboundIntl;
  const domOut = !isUS && ctx.destCountry === ctx.hubCountry && inboundIntl;
  const airside = !!hi.transit?.includes(domIn ? ctx.originCode : domOut ? ctx.destCode : null);   // border checks happen at the other airport
  const split = hi.split?.[domIn ? ctx.inCarrier : domOut ? ctx.outCarrier : null];       // minutes: its domestic flights use another terminal

  // 1. getting off the plane
  let seatR = SEAT[opt.seat];
  const wide = ctx.inboundLong ? 1.35 : 1;
  const deplane = (r) => {
    let v;
    if (seatR) v = tri(r, seatR);
    else { const u = r(); v = tri(r, u < 0.25 ? SEAT.front : u < 0.7 ? SEAT.middle : SEAT.back); }
    return v * wide;
  };
  add(ctx.inboundLong ? "Get off a wide-body aircraft" : "Get off the aircraft",
      (seatR || [3, 9, 20]).map((x) => Math.round(x * wide)));

  // 2. border / security processes at the connecting airport
  const procs = []; // functions of rng -> minutes
  const usEntry = isUS && inboundIntl && !ctx.preclOrigins.has(ctx.originCode);
  if (usEntry) {
    let q = ctx.cbp[ctx.hub] || ctx.cbp.default;
    if (opt.globalEntry) q = [2, 5, 12];
    else if (opt.visitor) q = q.map((x) => x * 2);
    procs.push((r) => tri(r, q)); add(opt.globalEntry ? "US entry with Global Entry" : "US immigration and customs", q);
    if (opt.bags !== "none") {
      procs.push((r) => tri(r, [10, 18, 35]) + tri(r, [2, 4, 8]));
      add("Collect and re-check bags (required at first US airport)", [12, 22, 43]);
    }
    const t = opt.precheck ? TSA_PRE : TSA;
    procs.push((r) => tri(r, t) + tri(r, [5, 10, 20]));
    add("Security re-screening and walk from customs", [t[0] + 5, t[1] + 10, t[2] + 20]);
  } else if (!isUS) {
    const hubS = S.has(ctx.hubCountry);
    const fromS = S.has(ctx.originCountry || "");
    const toS = S.has(ctx.destCountry || "");
    const domesticOut = ctx.destCountry === ctx.hubCountry;
    const entryNeeded = inboundIntl && domesticOut && (ctx.entryCountries.has(ctx.hubCountry) || hubS) && !airside;
    const pp = hi.pp || [5, 15, 40];
    if (entryNeeded) {
      const q = opt.visitor ? pp.map((x) => x * 1.4) : pp;
      procs.push((r) => tri(r, q)); add("Passport control (entering " + ctx.hubCountry + ")", q.map(Math.round));
      if (ctx.entryCountries.has(ctx.hubCountry) && opt.bags !== "none") {
        procs.push((r) => tri(r, [12, 20, 40])); add("Customs: collect and re-check bags", [12, 20, 40]);
      }
    } else if (hubS && (fromS !== toS)) {
      const q = (toS ? pp : pp.map((x) => x * 0.7));
      procs.push((r) => tri(r, q)); add(toS ? "Schengen entry passport check" : "Schengen exit passport check", q.map(Math.round));
    }
    if (hi.exit && domIn && !airside) {
      const q = pp.map((x) => x * 0.7);
      procs.push((r) => tri(r, q)); add("Passport control (leaving " + ctx.hubCountry + ")", q.map(Math.round));
    }
    const needSec = hi.xsec === "all" || (hi.xsec === "intl" && (inboundIntl || (hubS && !fromS))) || entryNeeded;
    if (needSec && hi.xsec !== "none") {
      procs.push((r) => tri(r, [6, 12, 30])); add("Transfer security screening", [6, 12, 30]);
    }
    if (hi.precl && ctx.destCountry === "US") {
      procs.push((r) => tri(r, [15, 30, 60])); add("US preclearance before departure", [15, 30, 60]);
    }
  }

  // 3. walking between gates
  const walkR = isUS ? (US_WALK[ctx.hub] || [5, 10, 18]) : (hi.walk || [6, 12, 22]);

  const secR = opt.precheck ? TSA_PRE : TSA;
  const kids = opt.kids ? 1.25 : 1;
  const gates = split && (!opt.gates || opt.gates === "unknown") ? "split" : opt.gates;
  const termR = isUS ? [5, 8, 15] : gates === "split" ? split : (hi.term || [10, 20, 35]);
  const walk = (r) => {
    let g = gates;
    if (!g || g === "unknown") {
      const u = r();
      const ls = isUS ? (LANDSIDE_SHARE[ctx.hub] ?? 0.02) : (hi.term ? 0.08 : 0);
      g = u < 0.40 ? "same" : u < 1 - ls ? "concourse" : "landside";
    }
    if (g === "same") return tri(r, [2, 5, 9]) * kids;
    if (g === "concourse") return tri(r, walkR) * kids;
    if (g === "terminal" || g === "split") return (tri(r, walkR) + tri(r, termR)) * kids;
    return (tri(r, walkR) + tri(r, termR)) * kids + tri(r, secR) + tri(r, [3, 6, 12]);
  };
  const gl = { same: "Walk to a nearby gate", concourse: "Walk to another concourse",
               terminal: "Change terminals airside", split: "Change terminals: this airline's domestic flights use another one", landside: "Change terminals and re-clear security" };
  add(gl[gates] || "Walk to the connecting gate (gate not known yet)",
      gates === "same" ? [2, 5, 9] : gates === "terminal" || gates === "split" ? [walkR[0] + termR[0], walkR[1] + termR[1], walkR[2] + termR[2]]
        : gates === "landside" ? [walkR[0] + termR[0] + secR[0] + 3, walkR[1] + termR[1] + secR[1] + 6, walkR[2] + termR[2] + secR[2] + 12]
          : [2, Math.round((5 + walkR[1]) / 2), walkR[2]]);

  // 4. extras
  if (opt.mobility) add("Wheelchair or mobility assistance", [5, 10, 25]);
  const door = outboundIntl ? DOOR_INTL : DOOR_DOM;
  add(outboundIntl ? "Boarding closes before an international departure" : "Boarding door closes before departure", door);

  // separate tickets with checked bags: bag must be dropped by the outbound airline's cutoff
  const sepBags = opt.tickets === "separate" && opt.bags !== "none";
  if (sepBags) {
    const cutoff = outboundIntl ? 60 : 45;
    add(`Separate tickets: collect bags, check in again (bag drop closes ${cutoff} min before departure)`, [cutoff, cutoff + 15, cutoff + 35]);
  } else if (opt.tickets === "separate") {
    add("Separate tickets: no airline protection if you miss it", [0, 2, 5]);
  }

  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let t = deplane(rng);
    for (const p of procs) t += p(rng);
    if (sepBags) {
      const cutoff = outboundIntl ? 60 : 45;
      const toCounter = tri(rng, [12, 20, 40]) + tri(rng, [4, 8, 15]);
      const afterCounter = Math.max(cutoff, tri(rng, [3, 8, 20]) + tri(rng, secR) + tri(rng, walkR) + tri(rng, door));
      t += toCounter + afterCounter;
    } else {
      t += walk(rng) + tri(rng, door);
    }
    if (opt.mobility) t += tri(rng, [5, 10, 25]);
    out[i] = t;
  }
  out.sort();
  return { samples: out, steps };
}

export function quantiles(sorted, k = 20) {
  const q = [];
  for (let i = 0; i < k; i++) q.push(sorted[Math.min(sorted.length - 1, Math.floor(((i + 0.5) / k) * sorted.length))]);
  return q;
}
