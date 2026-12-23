// Scoring engine: assembles model features for each connection exactly as in
// pipeline/build_dataset.py, integrates over the traveller's transfer-time distribution,
// mixes in forecast weather scenarios, and explains the result.
import { prepareModel, predict, vectorize } from "./gbm.js";
import { transferTime, quantiles } from "./transfer.js";

// carrier networks in the BTS data; set from the model vocabulary at load time
let BTS_CARRIERS = new Set(["AA", "AS", "B6", "DL", "F9", "G4", "UA", "WN"]);
// Hawaiian merged into the Alaska network in Jan 2026; Spirit stopped flying in May 2026
export const CARRIER_ALIAS = { HA: "AS" };
export const DEFUNCT = { NK: "Spirit Airlines stopped flying in May 2026." };
const L_MIN = 25, L_MAX = 330, T_MIN = 5, T_MAX = 240;

export class Engine {
  async load(base = ".") {
    const j = async (p) => {
      const r = await fetch(`${base}/${p}`);
      if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`);
      return r.json();
    };
    const opt = async (p) => { try { return await j(p); } catch { return null; } };
    [this.A, this.B, this.C, this.airports, this.carriers, this.routes, this.meta, this.intl, this.wx, this.nas, this.grades, this.record] =
      await Promise.all([j("model/A.json"), j("model/B.json"), j("model/C.json"), j("data/airports.json"),
        j("data/carriers.json"), j("data/routes.json"), j("data/meta.json"), j("data/intl.json"),
        opt("data/live/wx.json"), opt("data/live/nas.json"), opt("data/grades.json"), opt("data/track_record.json")]);
    for (const m of [this.A, this.B, this.C]) prepareModel(m);
    if (this.A.vocab?.mkt?.length) BTS_CARRIERS = new Set(this.A.vocab.mkt.filter((c) => !(c in DEFUNCT)));
    this.base = base;
    this.shards = {};
    this.schengen = new Set(this.intl.schengen);
    this.entryCountries = new Set(this.intl.entry_required_for_domestic);
    this.preclOrigins = new Set(this.intl.precl_origins);
    return this;
  }

  async flightsFor(carrier) {
    if (!carrier) return null;
    if (!(carrier in this.shards)) {
      try {
        const r = await fetch(`${this.base}/data/flights/${carrier}.json`);
        this.shards[carrier] = r.ok ? await r.json() : null;
      } catch { this.shards[carrier] = null; }
    }
    return this.shards[carrier];
  }

  /** IATA airline codes we have worldwide routes for: {code: {icao, name, n}} */
  async airlineIndex() {
    if (!this._ai) { try { this._ai = (await (await fetch(`${this.base}/data/callsigns/index.json`)).json()).airlines; } catch { this._ai = {}; } }
    return this._ai;
  }

  /** Worldwide usual routes by flight number (community flight-tracking data), one file per airline. */
  async callsignsFor(carrier) {
    this.cs ??= {};
    if (!(carrier in this.cs)) {
      try {
        const r = await fetch(`${this.base}/data/callsigns/${carrier}.json`);
        this.cs[carrier] = r.ok ? await r.json() : null;
      } catch { this.cs[carrier] = null; }
    }
    return this.cs[carrier];
  }

  /** Usual local times by flight number from last week's tracked flights, worldwide, one file per airline. */
  async timesFor(carrier) {
    this.ft ??= {};
    if (!(carrier in this.ft)) {
      try {
        const r = await fetch(`${this.base}/data/times/${carrier}.json`);
        this.ft[carrier] = r.ok ? await r.json() : null;
      } catch { this.ft[carrier] = null; }
    }
    return this.ft[carrier];
  }

  /** Routes and times flown last week under this flight number: [{origin,dest,dep,arr,dow}] (hhmm, null if not heard) */
  async seenLastWeek(carrier, n, sched) {
    // US regional flights carry the operator's callsign, so look there when the schedule names one
    const ops = [...new Set([carrier, CARRIER_ALIAS[carrier], ...sched.map((g) => g.op)].filter(Boolean))];
    const hhmm = (m) => (m == null ? null : Math.floor(m / 60) * 100 + (m % 60));
    const out = [];
    for (const op of ops) {
      const f = await this.timesFor(op);
      for (const [k, [dep, arr, dow, , guess]] of Object.entries(f?.t?.[n] || {})) {
        const [origin, dest] = k.split("-");
        const own = op === carrier || op === CARRIER_ALIAS[carrier];
        if (!own && !sched.some((g) => g.op === op && g.origin === origin && g.dest === dest)) continue;
        if (!out.some((x) => x.origin === origin && x.dest === dest)) out.push({ origin, dest, dep: hhmm(dep), arr: hhmm(arr), dow, guess: !!guess, src: f.src });
      }
    }
    return out;
  }

  /** All legs for a flight number in the latest US schedule: [{origin,dest,dep,arr,block,dist,days,dow,op}] */
  async lookup(carrier, number) {
    carrier = CARRIER_ALIAS[carrier] || carrier;
    const s = await this.flightsFor(carrier);
    if (!s) return [];
    const F = s.fields, out = [];
    for (const [k, row] of Object.entries(s.rows)) {
      const [fl, o, d] = k.split("|");
      if (fl !== String(Number(number))) continue;
      const r = Object.fromEntries(F.map((f, i) => [f, row[i]]));
      if (r.crs_dep == null) continue;
      out.push({ origin: o, dest: d, dep: r.crs_dep, arr: r.crs_arr, block: r.block, dist: r.dist, days: r.days, dow: r.dow, op: r.op });
    }
    return out.sort((a, b) => (b.days || 0) - (a.days || 0));
  }

  /**
   * Find what a flight number most likely is on a given date.
   * Three free sources (accuracy of each in METHODOLOGY, "Looking up a flight number"):
   *   seen:     flights tracked last week (route and estimated times, worldwide, refreshed weekly)
   *   schedule: last month of US on-time data (times, US airlines only, months old)
   *   usual:    community flight-tracking routes (route only, worldwide, updated daily)
   * `near` narrows by a known origin/destination (e.g. the previous flight lands at the origin).
   * Returns {status, cands:[{origin,dest,dep,arr,block,src:Set,timesFrom,guess,dowOk}], schedMonth, seenDate, stale}
   *   status: "match" (flown last week, or two sources agree, and no rival) | "check" (one route, one weaker source)
   *           | "pick" (several routes) | "none"
   *   timesFrom: "seen" | "schedule" | null; guess: the tracked flight is only probably this number
   */
  async findFlight(carrier, number, { date = null, origin = null, dest = null } = {}) {
    const n = String(Number(number));
    const sched = await this.lookup(carrier, n);
    const cs = await this.callsignsFor(carrier) || (CARRIER_ALIAS[carrier] ? await this.callsignsFor(CARRIER_ALIAS[carrier]) : null);
    const usual = cs?.r?.[n]?.split("-") || [];
    const pairs = usual.slice(1).map((d, i) => [usual[i], d]);
    const bit = date ? 1 << ((new Date(date + "T12:00:00Z").getUTCDay() + 6) % 7) : 0;
    const m = new Map();
    for (const g of sched) m.set(`${g.origin}|${g.dest}`, { ...g, src: new Set(["schedule"]), timesFrom: "schedule", dowOk: bit && g.dow != null ? !!(g.dow & bit) : null });
    for (const [o, d] of pairs) {
      const k = `${o}|${d}`;
      if (m.has(k)) m.get(k).src.add("usual");
      else if (this.apt(o)?.tz && this.apt(d)?.tz) m.set(k, { origin: o, dest: d, dep: null, arr: null, block: null, days: 0, src: new Set(["usual"]), timesFrom: null, dowOk: null });
    }
    const seen = (await this.seenLastWeek(carrier, n, sched)).filter((x) => this.apt(x.origin)?.tz && this.apt(x.dest)?.tz);
    for (const x of seen) {
      const k = `${x.origin}|${x.dest}`, had = m.get(k), dowOk = bit && x.dow ? !!(x.dow & bit) : null;
      // last week's flights beat a months-old schedule, unless only one end was heard and the schedule has both
      const full = x.dep != null && x.arr != null;
      if (had) {
        had.src.add("seen"); had.dowOk = dowOk ?? had.dowOk;
        if (full || had.dep == null) { had.dep = x.dep; had.arr = x.arr; had.timesFrom = "seen"; had.guess = x.guess; }
      } else m.set(k, { origin: x.origin, dest: x.dest, dep: x.dep, arr: x.arr, block: null, days: 0, src: new Set(["seen"]), timesFrom: x.dep != null || x.arr != null ? "seen" : null, guess: x.guess, dowOk });
    }
    let cands = [...m.values()];
    if (origin) cands = cands.filter((c) => c.origin === origin);
    if (dest) cands = cands.filter((c) => c.dest === dest);
    // a schedule route that doesn't fly on this weekday is a weaker candidate, not an impossible one (schedules change)
    const score = (c) => (c.src.has("seen") ? 100 : 0) + (c.src.has("usual") ? 50 : 0) + (c.src.has("schedule") ? 20 + (c.days || 0) : 0) + (c.dowOk === true ? 15 : c.dowOk === false ? -25 : 0);
    cands.sort((a, b) => score(b) - score(a));
    const schedMonth = this.shards[CARRIER_ALIAS[carrier] || carrier]?.month || null;
    let stale = false;
    if (date && schedMonth) {
      const [y, mo] = schedMonth.split("_").map(Number);
      stale = (new Date(date + "T00:00:00Z") - Date.UTC(y, mo, 1)) / 864e5 > 21; // more than 3 weeks past the schedule month
    }
    let status = "none";
    if (cands.length === 1) status = cands[0].src.has("seen") || cands[0].src.size === 2 ? "match" : "check";
    else if (cands.length > 1) {
      const [a, b] = cands;
      // one route clearly ahead: the only one flown last week, or the only one in both other sources
      if (a.src.has("seen") ? !b.src.has("seen") : a.src.size === 2 && b.src.size < 2 && a.dowOk !== false) status = "match";
      else status = "pick";
    }
    return { status, cands, schedMonth, seenDate: seen[0]?.src || null, stale, usualDate: cs?.src || null };
  }

  /**
   * The same airline's later flights from o to d on a date, soonest first: [{number, dep, arr}] (hhmm local, arr may be null).
   * Flights tracked last week if there are any, since the schedule is months old; otherwise the schedule.
   */
  async laterOnDay(carrier, o, d, date, after, not) {
    const own = [...new Set([carrier, CARRIER_ALIAS[carrier] || carrier])], nums = new Set();
    const s = await this.flightsFor(own.at(-1)), at = s?.fields.indexOf("crs_dep");
    for (const [k, row] of Object.entries(s?.rows || {})) { const [n, a, b] = k.split("|"); if (a === o && b === d && row[at] != null) nums.add(n); }
    for (const c of own) for (const [n, r] of Object.entries((await this.timesFor(c))?.t || {})) if (r[`${o}-${d}`]) nums.add(n);
    nums.delete(String(not));
    let out = [];
    for (const number of nums) {
      const c = (await this.findFlight(carrier, number, { date, origin: o, dest: d })).cands[0];
      if (c?.dep != null && c.dowOk !== false) out.push({ number, dep: c.dep, arr: c.arr, seen: c.src.has("seen") });
    }
    if (out.some((x) => x.seen)) out = out.filter((x) => x.seen);
    out = out.filter((x) => x.dep > after).sort((p, q) => p.dep - q.dep);
    return out.filter((x, i) => !i || x.dep !== out[i - 1].dep);      // one plane can carry two numbers
  }

  async flightStats(carrier, number, o, d) {
    const s = await this.flightsFor(carrier);
    if (!s || !number) return null;
    const row = s.rows[`${Number(number)}|${o}|${d}`];
    return row ? Object.fromEntries(s.fields.map((f, i) => [f, row[i]])) : null;
  }

  route(carrier, o, d) {
    const r = this.routes.rows[`${carrier}|${o}|${d}`];
    return r ? Object.fromEntries(this.routes.fields.map((f, i) => [f, r[i]])) : null;
  }

  apt(code) { return this.airports[code] || null; }
  country(code) { return this.apt(code)?.country || null; }
  isUS(code) { const a = this.apt(code); return !!a && (a.country === "US" || a.country === "PR" || a.country === "VI" || a.country === "GU"); }
  hasUSStats(code) { const a = this.apt(code); return !!a && a.arr_a15 != null && a.dep_d15 != null; }

  /** On-time stats for any airport: measured (BTS) for US airports, published/estimated for others. */
  aptStats(code, month) {
    const a = this.apt(code) || {};
    if (a.arr_a15 != null) return { a15: a.arr_a15, a60: a.arr_a60, amean: a.arr_amean, d15: a.dep_d15, dmean: a.dep_dmean, cx: a.dep_cx, src: "bts" };
    const i = a.intl || this.intl.airports[code];
    const reg = this.intl.regions[i?.region ?? a.region] || null;
    const ms = this.intl.measured?.airports?.[code];
    let a15, d15, src;
    if (ms) {
      // measured (UK CAA) or estimated from EUROCONTROL delay data, with the airport's own month-by-month pattern
      a15 = (month && ms.a15_m?.[month - 1]) ?? ms.a15;
      d15 = (month && ms.d15_m?.[month - 1]) ?? ms.d15;
      src = ms.src;
    } else {
      a15 = i?.a15 ?? reg?.a15 ?? 0.24; d15 = i?.d15 ?? reg?.d15 ?? 0.27;
      src = i ? i.src : "est";
      if (i && (i.region === "EU" || i.region === "UK") && month) {
        a15 *= this.intl.season.europe_arr[month - 1];
        d15 *= this.intl.season.europe_dep[month - 1];
      }
    }
    const mm = this.meta.moments; // US cross-airport regressions: a60, amean from a15; dmean from d15
    return { a15, d15, a60: mm.a60[0] + mm.a60[1] * a15, amean: mm.amean[0] + mm.amean[1] * a15,
             dmean: mm.dmean[0] + mm.dmean[1] * d15, cx: null, src };
  }

  carrierStats(code) {
    const c = this.carriers.carriers[code];
    if (c) return { ...c, src: "bts" };
    const i = this.intl.carriers[code] || this.intl.carriers._default;
    return { a15: i.a15, d15: i.a15 * 1.1, cx: null, src: i.src, name: i.name };
  }

  /** FAA alerts now in force, for a landing in the next few hours. They end within the day, so never from an old snapshot. */
  alertsAt(code, when) {
    const H = 3600e3, age = Date.now() - Date.parse(this.wx?.generated), ahead = when - Date.now();
    return age < 12 * H && ahead > -2 * H && ahead < 12 * H ? this.nas?.airports?.[code] || null : null;
  }

  /** hourly weather features [cat,ts,snow,fz,gust] at airport for a UTC Date, with TEMPO/PROB overlay */
  weatherAt(code, when) {
    const w = this.wx?.stations?.[code];
    if (!w || !w.base || !this.wx.start) return null;
    const start = Date.parse(this.wx.start + ":00:00Z");
    const h = Math.floor((when.getTime() - start) / 3600e3);
    if (h < 0 || h >= w.base.length || !w.base[h]) return null;
    const base = w.base[h];
    const adv = w.adv?.[h];
    const worst = adv ? base.map((v, i) => Math.max(v, adv[i + 1])) : null;
    const changes = worst && worst.some((v, i) => v !== base[i]);
    return { base, adv: changes ? worst : null, p: changes ? adv[0] : 0, leadHours: (when.getTime() - Date.now()) / 3600e3 };
  }

  /**
   * conn: { inbound:{carrier,number,origin,dest,depUTC:Date,arrUTC:Date,block}, outbound:{carrier,number,origin,dest,depUTC,block},
   *         transfer:{...options} }
   */
  async score(conn, { quick = false } = {}) {
    const alias = (leg) => (CARRIER_ALIAS[leg.carrier] ? { ...leg, carrier: CARRIER_ALIAS[leg.carrier], aliasOf: leg.carrier } : leg);
    const I = alias(conn.inbound), O = alias(conn.outbound);
    const hub = I.dest;
    const hubA = this.apt(hub) || {};
    const tzHub = hubA.tz || "UTC";
    const local = (d, tz) => {
      const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour12: false, year: "numeric", month: "2-digit",
        day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short" }).formatToParts(d);
      const g = (t) => p.find((x) => x.type === t)?.value;
      return { y: +g("year"), m: +g("month"), d: +g("day"), hr: (+g("hour") % 24) + +g("minute") / 60,
               dow: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(g("weekday")) };
    };
    const arrL = local(I.arrUTC, tzHub);
    const depL = local(O.depUTC, tzHub);
    const L = (O.depUTC - I.arrUTC) / 60000;
    const month = arrL.m;

    const inKnown = BTS_CARRIERS.has(I.carrier) && this.hasUSStats(I.origin) && this.hasUSStats(hub);
    const outKnown = BTS_CARRIERS.has(O.carrier) && this.hasUSStats(O.dest) && this.hasUSStats(hub);
    const useA = this.hasUSStats(hub) && (inKnown || outKnown || BTS_CARRIERS.has(O.carrier) || BTS_CARRIERS.has(I.carrier));
    const model = useA ? this.A : this.B;

    const inFl = inKnown ? await this.flightStats(I.carrier, I.number, I.origin, hub) : null;
    const outFl = outKnown ? await this.flightStats(O.carrier, O.number, hub, O.dest) : null;
    const inRt = inKnown ? this.route(I.carrier, I.origin, hub) : null;
    const hubS = this.aptStats(hub, month);
    const orgS = this.aptStats(I.origin, month);
    const mkt = useA ? (BTS_CARRIERS.has(O.carrier) ? O.carrier : I.carrier) : (I.carrier || O.carrier);
    const mktS = this.carrierStats(mkt);
    const mh = this.carriers.mkt_hub[`${mkt}|${hub}`];
    const blockIn = I.block ?? (inFl?.block) ?? (inRt?.block) ?? this.estBlock(I.origin, hub);
    const distIn = inFl?.dist ?? inRt?.dist ?? this.dist(I.origin, hub);

    const f = {
      hub, org: inKnown ? I.origin : null, dst: outKnown ? O.dest : null, mkt,
      month, dow: arrL.dow, hol: holidayDistance(arrL.y, arrL.m, arrL.d),
      arr_hr: arrL.hr, L, dep_hr_out: depL.hr, block_in: blockIn, dist_in: inKnown ? distIn : null,
      block_out: outKnown ? (outFl?.block ?? O.block ?? null) : null,
      in_fl_n: inFl?.n, in_fl_a15: inFl?.a15, in_fl_a60: inFl?.a60, in_fl_amean: inFl?.amean, in_fl_cx: inFl?.cx,
      in_rt_a15: inRt?.a15, in_rt_a60: inRt?.a60, in_rt_amean: inRt?.amean,
      out_fl_n: outFl?.n, out_fl_d15: outFl?.d15, out_fl_dmean: outFl?.dmean, out_fl_dearly: outFl?.dearly, out_fl_cx: outFl?.cx,
      hub_arr_a15: hubS.a15, hub_arr_a60: hubS.a60, hub_arr_amean: hubS.amean, hub_dep_d15: hubS.d15, hub_dep_dmean: hubS.dmean,
      org_dep_d15: orgS.d15, org_dep_dmean: orgS.dmean, mkt_a15: mktS.a15, mkt_d15: mktS.d15,
      mkt_hub_d15: mh?.[0], mkt_hub_dearly: mh?.[1],
    };
    if (inFl && (inFl.n == null)) { for (const k of ["in_fl_n", "in_fl_a15", "in_fl_a60", "in_fl_amean", "in_fl_cx"]) f[k] = null; }

    // transfer time distribution
    const tt = transferTime({
      hub, hubCountry: this.country(hub) === "PR" ? "US" : this.country(hub), originCountry: this.country(I.origin),
      originCode: I.origin, destCountry: this.country(O.dest), hubIntl: this.intl.airports[hub],
      inboundLong: blockIn >= 300, schengen: this.schengen, entryCountries: this.entryCountries,
      cbp: this.intl.us_cbp, preclOrigins: this.preclOrigins,
    }, conn.transfer || {});
    const Tq = quantiles(tt.samples, 20);

    // weather scenarios at hub (arrival) and inbound origin (departure)
    const depIn = new Date(I.arrUTC.getTime() - blockIn * 60000);
    const wh = this.weatherAt(hub, I.arrUTC);
    const wo = this.weatherAt(I.origin, I.depUTC || depIn);
    const scen = weatherScenarios(wh, wo);

    const pAt = (fx, Tlist) => {
      let s = 0;
      for (const T of Tlist) s += predict(model, clampLT(fx, T));
      return s / Tlist.length;
    };
    const mixed = (fx, Tlist) => scen.reduce((acc, sc) => acc + sc.w * pAt({ ...fx, ...sc.feats }, Tlist), 0);

    const pMiss = mixed(f, Tq);
    if (quick) return { pMiss, L };      // just the odds, for comparing flights
    // probability the inbound is cancelled/diverted (miss even with unlimited slack)
    const pFloor = mixed({ ...f, L: L_MAX, dep_hr_out: (arrL.hr + L_MAX / 60) % 24 }, [T_MIN]);
    const pNoWx = pAt(withWx(f, null, null), Tq);

    // risk vs. minutes needed (the "ribbon") and vs. layover length
    const needCurve = [];
    for (let T = 5; T <= Math.min(240, Math.max(60, L + 30)); T += 5) needCurve.push([T, mixed(f, [T])]);
    const layoverCurve = [];
    for (let LL = 30; LL <= 300; LL += 10) {
      layoverCurve.push([LL, mixed({ ...f, L: LL, dep_hr_out: (arrL.hr + LL / 60) % 24 }, Tq)]);
    }

    // onward cancellation
    const c = {
      hub, dst: outKnown ? O.dest : null, mkt: BTS_CARRIERS.has(O.carrier) ? O.carrier : null, month, dow: depL.dow,
      hol: holidayDistance(depL.y, depL.m, depL.d), dep_hr_out: depL.hr, block_out: f.block_out,
      out_fl_n: outFl?.n, out_fl_d15: outFl?.d15, out_fl_cx: outFl?.cx, hub_dep_d15: hubS.d15, hub_dep_cx: hubS.cx,
      mkt_cx: this.carriers.carriers[O.carrier]?.cx,
    };
    const wd = this.weatherAt(hub, O.depUTC);
    const pCx = useA || this.hasUSStats(hub)
      ? weatherScenarios(wd, null).reduce((a, sc) => a + sc.w * predict(this.C, { ...c, h_cat: sc.feats.h_cat, h_ts: sc.feats.h_ts, h_snow: sc.feats.h_snow, h_fz: sc.feats.h_fz, h_gust: sc.feats.h_gust }), 0)
      : (this.carriers.carriers[O.carrier]?.cx ?? 0.015);

    const srcName = { bts: "US on-time data", aci2025: "ACI Europe 2025, adjusted for the month", cirium2025: "Cirium 2025", est: "regional estimate",
      ukcaa: "UK CAA, measured for this month", euro: "estimated from EUROCONTROL delay data", anac: "ANAC Brazil, measured for this month" };
    const factors = await this.explain(f, Tq, mixed, pMiss, { arrL, wh, wo, tt, inKnown, origin: I.origin, orgSrc: srcName[orgS.src] || orgS.src });
    const next = this.laterFlights(O.carrier, hub, O.dest, depL.hr);

    let confidence = "high";
    const notes = [];
    for (const leg of [conn.inbound, conn.outbound]) {
      if (DEFUNCT[leg.carrier]) notes.push(`${DEFUNCT[leg.carrier]} Its history isn't used.`);
      if (CARRIER_ALIAS[leg.carrier]) notes.push(`${leg.carrier} flights are scored as part of the ${CARRIER_ALIAS[leg.carrier]} network since the merger.`);
    }
    if (!inKnown) notes.push(`${I.carrier}${I.number || ""} from ${I.origin} isn't in the US on-time data, so its delay risk comes from ${orgS.src === "est" ? "regional estimates" : orgS.src === "euro" ? "estimates from EUROCONTROL delay data" : "measured airport punctuality"} and the airline's record.`);
    if (!outKnown) notes.push(`The onward flight to ${O.dest} isn't in the US on-time data; its departure punctuality is modelled from ${hub}'s overall record.`);
    if (!useA) notes.push(`${hub} is outside the US, so the score uses the portable model (validated on US data with airport-level punctuality only).`);
    if (inKnown && !inFl?.n) notes.push(`No recent history for ${I.carrier}${I.number}; using the ${I.origin}–${hub} route record.`);
    if (!inKnown || !outKnown) confidence = "medium";
    if (!useA || hubS.src === "est" || orgS.src === "est") confidence = useA ? "medium" : "lower";

    return {
      pMiss, pFloor, pNoWx, pCx, L, Tq, transferSteps: tt.steps, tMedian: tt.samples[Math.floor(tt.samples.length / 2)],
      needCurve, layoverCurve, factors, next, weather: { hub: wh, origin: wo, raw: this.wx?.stations?.[hub] },
      nas: this.alertsAt(hub, I.arrUTC), model: useA ? "A" : "B", confidence, notes, features: f,
    };
  }

  estBlock(o, d) {
    const dist = this.dist(o, d);
    if (dist == null) return null;
    const [a, b] = this.meta.block_from_dist;
    return a * dist + b;
  }

  dist(o, d) {
    const A = this.apt(o), B = this.apt(d);
    if (!A?.lat || !B?.lat) return null;
    const r = Math.PI / 180, R = 3958.8;
    const x = Math.sin((B.lat - A.lat) * r / 2) ** 2 + Math.cos(A.lat * r) * Math.cos(B.lat * r) * Math.sin((B.lon - A.lon) * r / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  }

  laterFlights(carrier, o, d, afterHr) {
    const r = this.route(carrier, o, d);
    if (!r) return null;
    const later = (r.deps || []).filter((t) => Math.floor(t / 100) + (t % 100) / 60 > afterHr + 0.05);
    return { count: later.length, times: later };
  }

  /** One-at-a-time comparisons with a typical connection (reference values from training data). */
  async explain(f, Tq, mixed, p, ctx) {
    const ref = this.meta.reference;
    const out = [];
    const cmp = (label, patch, detail) => {
      const q = mixed({ ...f, ...patch }, Tq);
      out.push({ label, delta: p - q, detail });
    };
    const inPatch = {
      in_fl_n: null, in_fl_a15: null, in_fl_a60: null, in_fl_amean: null, in_fl_cx: null,
      in_rt_a15: ref.in_rt_a15, in_rt_a60: ref.in_rt_a60, in_rt_amean: ref.in_rt_amean, org_dep_d15: ref.org_dep_d15, org_dep_dmean: ref.org_dep_dmean,
    };
    if (ctx.inKnown) {
      cmp("Your inbound flight's track record", inPatch,
        f.in_fl_a15 != null ? `${Math.round(f.in_fl_a15 * 100)}% arrived 15+ min late in the last 3 months`
          : f.in_rt_a15 != null ? `no recent record for this flight number; the route ran ${Math.round(f.in_rt_a15 * 100)}% late` : null);
    } else {
      cmp(`Punctuality leaving ${ctx.origin}`, { ...inPatch, mkt_a15: ref.mkt_a15 ?? f.mkt_a15 },
        `${Math.round(f.org_dep_d15 * 100)}% of departures 15+ min late (${ctx.orgSrc})`);
    }
    // airport effect: versus the busiest US connecting airports (each with its own real statistics)
    const own = this.meta.ref_hubs_by_mkt?.[f.mkt];
    const refs = own && own.some(([h]) => h === f.hub) ? own : (this.meta.ref_hubs || []);
    const refName = refs === own ? `${f.mkt}'s main hubs (${own.map(([h]) => h).join(", ")})` : "the 15 busiest US hubs";
    if (refs.length && f.hub_arr_a15 != null) {
      let q = 0, wsum = 0;
      for (const [h, w] of refs) {
        const a = this.apt(h);
        if (!a || a.arr_a15 == null) continue;
        const mh = this.carriers.mkt_hub[`${f.mkt}|${h}`];
        q += w * mixed({ ...f, hub: h, hub_arr_a15: a.arr_a15, hub_arr_a60: a.arr_a60, hub_arr_amean: a.arr_amean,
          hub_dep_d15: a.dep_d15, hub_dep_dmean: a.dep_dmean, mkt_hub_d15: mh?.[0] ?? f.mkt_hub_d15, mkt_hub_dearly: mh?.[1] ?? f.mkt_hub_dearly }, Tq);
        wsum += w;
      }
      if (wsum > 0) {
        const arr = Math.round(f.hub_arr_a15 * 100), dep = Math.round((f.hub_dep_d15 ?? 0) * 100);
        const delta = p - q / wsum;
        const why = delta < 0 && dep >= arr
          ? `${arr}% of arrivals and ${dep}% of departures run 15+ min late here; late departures offset late arrivals`
          : `${arr}% of arrivals and ${dep}% of departures run 15+ min late here`;
        out.push({ label: `Connecting at ${f.hub}`, delta, detail: `${why}; compared with ${refName}` });
      }
    }
    cmp("Time of day", { arr_hr: 10, dep_hr_out: 10 + f.L / 60 }, `arriving ${fmtHr(f.arr_hr)}`);
    cmp("Season and holidays", { month: 4, hol: 15 }, null);
    if (ctx.wh || ctx.wo) cmp("Forecast weather", withWx(f, null, null), null);
    const tRef = Tq.map((t) => t * (30 / Math.max(1, median(Tq))));
    const q = mixed(f, tRef);
    out.push({ label: "Time you need to change planes", delta: p - q, detail: `about ${Math.round(median(Tq))} min (typical same-terminal domestic: 30)` });
    return out.filter((x) => Math.abs(x.delta) >= 0.002).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  }
}

function median(a) { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }
export function fmtHr(h) { const hh = Math.floor(h), mm = Math.round((h - hh) * 60); return `${String(hh % 24).padStart(2, "0")}:${String(mm % 60).padStart(2, "0")}`; }

function withWx(f, h, o) {
  const g = { ...f };
  for (const [p, v] of [["h", h], ["o", o]]) {
    ["cat", "ts", "snow", "fz", "gust"].forEach((k, i) => { g[`${p}_${k}`] = v ? v[i] : null; });
  }
  return g;
}

function weatherScenarios(wh, wo) {
  // Blend toward the no-forecast model as lead time grows: TAFs beyond ~24 h are much less skilful,
  // and the model was trained on observed (not forecast) weather.
  const trust = (w) => (w ? Math.max(0, Math.min(1, 1 - (w.leadHours - 6) / 30)) : 0);
  const opts = (w) => {
    if (!w) return [[1, null]];
    const t = trust(w);
    const s = [[t * (1 - w.p), w.base]];
    if (w.adv) s.push([t * w.p, w.adv]);
    s.push([1 - t, null]);
    return s.filter((x) => x[0] > 0);
  };
  const out = [];
  for (const [w1, h] of opts(wh)) for (const [w2, o] of opts(wo)) {
    const feats = {};
    ["cat", "ts", "snow", "fz", "gust"].forEach((k, i) => { feats[`h_${k}`] = h ? h[i] : null; feats[`o_${k}`] = o ? o[i] : null; });
    out.push({ w: w1 * w2, feats });
  }
  return out;
}

function clampLT(f, T) {
  // keep (L, T) inside the training ranges while preserving the slack L - T. Training draws T up to
  // L + 60; needing even more time than that is a near-certain miss, so it is held at that edge.
  let L = f.L, t = Math.min(T, f.L + 60);
  if (L > L_MAX) { t -= L - L_MAX; L = L_MAX; }
  if (L < L_MIN) { t += L_MIN - L; L = L_MIN; }
  if (t > T_MAX) { L -= t - T_MAX; t = T_MAX; if (L < L_MIN) L = L_MIN; }
  if (t < T_MIN) t = T_MIN;
  return { ...f, L, T: t };
}

// Days to nearest major US holiday, matching pandas USFederalHolidayCalendar + Dec 24/31 (capped 15).
export function holidayDistance(y, m, d) {
  const day = Date.UTC(y, m - 1, d) / 864e5;
  let best = 15;
  for (const yy of [y - 1, y, y + 1]) {
    for (const h of usHolidays(yy)) best = Math.min(best, Math.abs(h - day));
  }
  return best;
}

function usHolidays(y) {
  const D = (m, d) => Date.UTC(y, m - 1, d) / 864e5;
  const obs = (t) => { const w = new Date(t * 864e5).getUTCDay(); return w === 6 ? t - 1 : w === 0 ? t + 1 : t; };
  const nth = (m, wd, n) => { const first = D(m, 1); const w = new Date(first * 864e5).getUTCDay(); return first + ((wd - w + 7) % 7) + 7 * (n - 1); };
  const last = (m, wd) => { const lastDay = D(m + 1, 1) - 1; const w = new Date(lastDay * 864e5).getUTCDay(); return lastDay - ((w - wd + 7) % 7); };
  const h = [obs(D(1, 1)), nth(1, 1, 3), nth(2, 1, 3), last(5, 1), obs(D(7, 4)), nth(9, 1, 1), nth(10, 1, 2),
             obs(D(11, 11)), nth(11, 4, 4), obs(D(12, 25)), D(12, 24), D(12, 31)];
  if (y >= 2021) h.push(obs(D(6, 19)));
  return h;
}
