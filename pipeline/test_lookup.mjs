// Checks that flight numbers fill in a route and times. Run after export_flight_times.py.
// Usage: node test_lookup.mjs http://localhost:8765
import { Engine } from "../web/js/engine.js";
const e = await new Engine().load(process.argv[2] || "http://localhost:8765");
const date = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
let failed = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${name}  ${detail}`); if (!ok) failed++; };

// Long-running daily long-haul flights. One can be cancelled or renumbered, so most must work, not all.
const FLIGHTS = [["BA", 49, "LHR", "SEA"], ["DL", 167, "SEA", "HND"], ["UA", 875, "SFO", "HND"], ["SQ", 28, "SIN", "SEA"], ["BA", 15, "LHR", "SIN"],
  ["QF", 1, "SYD", "SIN"], ["EK", 1, "DXB", "LHR"], ["LH", 400, "FRA", "JFK"], ["AF", 338, "CDG", "SEA"], ["NH", 118, "HND", "SEA"], ["JL", 1, "SFO", "HND"], ["AA", 100, "JFK", "LHR"]];
let right = 0, timed = 0;
for (const [c, n, o, d] of FLIGHTS) {
  const r = await e.findFlight(c, n, { date, origin: o }), x = r.cands[0];
  const ok = x?.dest === d;
  right += ok; timed += ok && x.dep != null && x.arr != null;
  console.log(`     ${c}${n} ${o}: ${r.status} ${x ? `${x.origin}-${x.dest} ${x.dep} ${x.arr} [${[...x.src]}] ${x.timesFrom}` : "nothing"}`);
}
check("long-haul routes found", right >= 9, `${right}/${FLIGHTS.length}`);
check("long-haul times filled", timed >= 7, `${timed}/${FLIGHTS.length}`);

// every stored time is a real clock time
const idx = await (await fetch(`${e.base}/data/times/index.json`)).json();
let bad = 0, rows = 0;
for (const c of idx.airlines) for (const t of Object.values((await e.timesFor(c)).t)) for (const [dep, arr] of Object.values(t)) {
  rows++; for (const v of [dep, arr]) if (v != null && !(Number.isInteger(v) && v >= 0 && v < 1440)) bad++;
}
check("stored times are valid", bad === 0 && rows > 30000, `${rows} flights`);
check("unknown number stays unknown", (await e.findFlight("BA", 9999, { date, origin: "LHR" })).status === "none");

// the site must still work if the file is missing
e.ft = { BA: null };
const r = await e.findFlight("BA", 49, { date, origin: "LHR" });
check("falls back without tracked times", r.cands.every((c) => !c.src.has("seen")), r.status);
process.exit(failed ? 1 : 0);
