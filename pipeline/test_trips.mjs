// Checks web/js/trips.js: trips survive the round trip to text, and bad links are refused. usage: node test_trips.mjs
import assert from "node:assert/strict";
const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };
Object.defineProperty(globalThis, "localStorage", { value: mem(), configurable: true }); Object.defineProperty(globalThis, "sessionStorage", { value: mem(), configurable: true });
const T = await import("../web/js/trips.js");
const leg = (o) => ({ carrier: "UA", number: "2835", date: "2027-01-01", dest: "ORD", dep: "10:42", arr: "17:00", seat: "", gates: "unknown", bags: "none", tickets: "one", est: false, ...o });
const trip = { start: "SEA", legs: [leg({ seat: "front", gates: "landside", bags: "through", tickets: "separate", est: true }), leg({ carrier: "B6", number: "5", dest: "BOS", dep: "18:24", arr: "00:05" })] };
const ok = (n, f) => { f(); console.log("ok  ", n); };
ok("a full trip survives", () => assert.deepEqual(T.decodeTrip(T.encodeTrip(trip), { whole: true }), trip));
ok("the text is safe in a link", () => assert.match(T.encodeTrip(trip), /^[A-Za-z0-9._-]+$/));
const half = { start: "SEA", legs: [leg({ carrier: "", number: "", dep: "", arr: "" }), leg({ date: "", dest: "" })] };
ok("a half-filled form survives", () => assert.deepEqual(T.decodeTrip(T.encodeTrip(half)), half));
ok("a half-filled link is refused", () => assert.equal(T.decodeTrip(T.encodeTrip(half), { whole: true }), null));
ok("bad links are refused", () => {
  const g = "UA2331.20270101.BOS.1824.2159";
  for (const s of ["", "SEA", "SEA_x", `SEA_${g}`, `<b>_${g}_${g}`, `SEA_${g}_<img src=x>`, `SEA_${g}_UA1.20270230.BOS.1824.2159`, `SEA_${g}_UA1.20270101.BOS.2561.2159`, `SEA_${g}_UA1.20270101.BOS.1824.2159.zzzzz`, `SEA${`_${g}`.repeat(9)}`, "A".repeat(900)])
    assert.equal(T.decodeTrip(s, { whole: true }), null, s);
  assert.equal(T.tripFromHash("#result"), null); assert.ok(T.tripFromHash(`#trip=${T.encodeTrip(trip)}`));
});
ok("recent trips: newest first, no repeats, three at most, past ones dropped", () => {
  const on = (d, n) => ({ start: "SEA", legs: [leg({ date: d }), leg({ date: d, number: String(n) })] });
  for (const n of [1, 2, 3, 4, 3]) T.rememberTrip(on("2027-01-01", n), ["kids"], "2026-12-23");
  assert.deepEqual(T.recentTrips("2026-12-23").map((x) => x.trip.legs[1].number), ["3", "4", "2"]);
  assert.equal(T.recentTrips("2027-01-02").length, 3); assert.equal(T.recentTrips("2027-01-03").length, 0);
  T.forgetTrip(on("2027-01-01", 4), "2026-12-23"); assert.equal(T.recentTrips("2026-12-23").length, 2);
  localStorage.setItem("layover-risk-trips", '{"oops":1}'); assert.deepEqual(T.recentTrips("2026-12-23"), []);
});
ok("the form in this tab comes back", () => { T.saveDraft(trip, ["globalEntry"], true, 300); assert.deepEqual(T.loadDraft(), { trip, who: ["globalEntry"], shown: true, y: 300, example: false }); });
console.log("all trip checks passed");
