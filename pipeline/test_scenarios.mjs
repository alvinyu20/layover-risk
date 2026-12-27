// Behaviour checks on the exported site, run by the Update model workflow before deploying.
// Usage: node test_scenarios.mjs http://localhost:8765
import { Engine } from "../web/js/engine.js";

const base = process.argv[2] || "http://localhost:8765";
const e = await new Engine().load(base);
e.wx = null; // deterministic: no live weather unless a test injects it

const day = (() => { const d = new Date(Date.now() + 20 * 864e5); return d.toISOString().slice(0, 10); })();
function utc(date, hhmm, apt) {
  const tz = e.apt(apt).tz;
  const [y, m, d] = date.split("-").map(Number), [hh, mm] = hhmm.split(":").map(Number);
  let g = Date.UTC(y, m - 1, d, hh, mm);
  for (let i = 0; i < 2; i++) {
    const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(g));
    const v = (t) => +p.find((x) => x.type === t).value;
    g = Date.UTC(y, m - 1, d, hh, mm) - (Date.UTC(v("year"), v("month") - 1, v("day"), v("hour") % 24, v("minute")) - g);
  }
  return new Date(g);
}
async function score({ c1 = "UA", o = "SEA", hub = "ORD", c2 = "UA", d = "BOS", date = day, arr = "14:00", L = 75, block = 240, transfer = {} }) {
  const arrUTC = utc(date, arr, hub);
  const depUTC = new Date(arrUTC.getTime() + L * 60000);
  return e.score({
    inbound: { carrier: c1, number: "", origin: o, dest: hub, arrUTC, depUTC: new Date(arrUTC - block * 60000), block },
    outbound: { carrier: c2, number: "", origin: hub, dest: d, depUTC, block: 150 },
    transfer,
  });
}

let failed = 0;
const check = (name, ok, detail) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}  ${detail}`); if (!ok) failed++; };
const f = (p) => (p * 100).toFixed(1) + "%";

// 1. more layover -> less risk
const r45 = await score({ L: 45 }), r75 = await score({ L: 75 }), r150 = await score({ L: 150 });
check("risk falls as the layover grows", r45.pMiss > r75.pMiss && r75.pMiss > r150.pMiss, `45m ${f(r45.pMiss)} > 75m ${f(r75.pMiss)} > 150m ${f(r150.pMiss)}`);

// 2. harder transfer -> more risk
const easy = await score({ transfer: { gates: "same", seat: "front" } }), hard = await score({ transfer: { gates: "landside", seat: "back" } });
check("risk rises with a harder transfer", hard.pMiss > easy.pMiss, `same gate/front ${f(easy.pMiss)} < terminal change/back ${f(hard.pMiss)}`);

// 3. separate tickets with checked bags
const sep = await score({ L: 90, transfer: { tickets: "separate", bags: "through" } }), one = await score({ L: 90 });
check("separate tickets with bags are riskier", sep.pMiss > one.pMiss * 1.5, `${f(one.pMiss)} -> ${f(sep.pMiss)}`);

// 4. thunderstorms at the hub
const now = new Date(); now.setUTCMinutes(0, 0, 0);
const soon = new Date(now.getTime() + 6 * 3600e3);
const hhmm = new Intl.DateTimeFormat("en-GB", { timeZone: e.apt("ORD").tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(soon);
const dateLocal = new Intl.DateTimeFormat("en-CA", { timeZone: e.apt("ORD").tz }).format(soon);
const mk = (row) => ({ generated: now.toISOString(), start: now.toISOString().slice(0, 13), stations: { ORD: { base: Array(36).fill(row), adv: Array(36).fill(null) } } });
e.wx = mk([0, 0, 0, 0, 0]); const clear = await score({ date: dateLocal, arr: hhmm });
e.wx = mk([2, 1, 0, 0, 35]); const storm = await score({ date: dateLocal, arr: hhmm });
e.wx = null;
check("thunderstorms at the hub raise risk", storm.pMiss > clear.pMiss * 1.1, `clear ${f(clear.pMiss)} -> storms ${f(storm.pMiss)}`);

// 5. plausible ranges
const atl = await score({ c1: "DL", o: "MCO", hub: "ATL", c2: "DL", d: "BOS", arr: "09:00", L: 60, block: 100 });
check("typical 1 h domestic connection is low-moderate", atl.pMiss > 0.005 && atl.pMiss < 0.15, `DL MCO-ATL-BOS 60m ${f(atl.pMiss)}`);
const tight = await score({ L: 35, arr: "18:30" });
check("35 min evening connection at ORD is high", tight.pMiss > 0.15, `${f(tight.pMiss)}`);

// 6. international: arriving from Frankfurt into Chicago, connecting domestically (US entry + bags)
const intl = await score({ c1: "LH", o: "FRA", hub: "ORD", c2: "UA", d: "SEA", L: 120, block: 540, transfer: { bags: "through" } });
check("FRA-ORD-SEA 2 h with US entry is plausible", intl.pMiss > 0.03 && intl.pMiss < 0.45 && intl.tMedian > 60, `${f(intl.pMiss)}, needs ~${Math.round(intl.tMedian)} min, model ${intl.model}`);
const ge = await score({ c1: "LH", o: "FRA", hub: "ORD", c2: "UA", d: "SEA", L: 120, block: 540, transfer: { bags: "none", globalEntry: true } });
check("Global Entry and no bags cut the international risk", ge.pMiss < intl.pMiss, `${f(intl.pMiss)} -> ${f(ge.pMiss)}`);

// 7. foreign hub: Seattle - Frankfurt - Munich (Schengen entry at FRA)
const fra = await score({ c1: "LH", o: "SEA", hub: "FRA", c2: "LH", d: "MUC", L: 90, block: 600 });
check("SEA-FRA-MUC 90 min uses the portable model and is plausible", fra.model === "B" && fra.pMiss > 0.01 && fra.pMiss < 0.5, `${f(fra.pMiss)} (${fra.confidence})`);

// 8. Asian hubs whose rules were checked against published ones (rules.checked in intl_data.json)
const labels = (r) => r.transferSteps.map((x) => x.label).join("; ");
const pr = await score({ c1: "PR", o: "CEB", hub: "MNL", c2: "PR", d: "LAX", L: 150, block: 80 });
check("MNL domestic to international on PAL changes terminals and leaves the Philippines", /Change terminals/.test(labels(pr)) && /leaving PH/.test(labels(pr)) && pr.tMedian > 100, `needs ~${Math.round(pr.tMedian)} min (PAL's minimum: 120)`);
const cebu = await score({ c1: "5J", o: "CEB", hub: "MNL", c2: "5J", d: "NRT", L: 150, block: 80 });
check("other airlines at MNL aren't assumed to change terminals", !/Change terminals:/.test(labels(cebu)), `needs ~${Math.round(cebu.tMedian)} min`);
const pus = await score({ c1: "KE", o: "SEA", hub: "ICN", c2: "KE", d: "PUS", L: 90, block: 700, transfer: { bags: "through" } });
check("ICN to a transit-only Busan flight has no border check or bag pick-up", !/Passport|bags/.test(labels(pus)), `needs ~${Math.round(pus.tMedian)} min (Asiana's minimum: 70)`);
const nrt = await score({ c1: "NH", o: "CTS", hub: "NRT", c2: "NH", d: "SEA", L: 90, block: 100 });
check("Japan domestic to international goes through passport control", /leaving JP/.test(labels(nrt)), `needs ~${Math.round(nrt.tMedian)} min`);
const sin = await score({ c1: "SQ", o: "NRT", hub: "SIN", c2: "SQ", d: "DPS", L: 75, block: 420 });
check("SIN counts security at the gate", /security/i.test(labels(sin)), `needs ~${Math.round(sin.tMedian)} min (published minimum: 60)`);

console.log(failed ? `${failed} check(s) failed` : "all behaviour checks passed");
process.exit(failed ? 1 : 0);
