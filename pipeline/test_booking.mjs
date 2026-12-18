// node pipeline/test_booking.mjs  — checks the booking-text parser on typical confirmation formats
import { parseBooking } from "../web/js/booking.js";
import fs from "fs";
const A = JSON.parse(fs.readFileSync(new URL("../web/data/airports.json", import.meta.url)));
const L = JSON.parse(fs.readFileSync(new URL("../web/data/callsigns/index.json", import.meta.url))).airlines;
const opts = { isAirport: (c) => c in A, isAirline: (c) => c in L || ["AA","AS","B6","DL","F9","G4","UA","WN","HA"].includes(c), today: new Date("2026-12-18T12:00:00Z") };
const cases = [
  ["United confirmation", `Sat, Jan 10, 2027
UA 1234
Seattle, WA, US (SEA) 8:05 AM
Chicago, IL, US (ORD) 2:10 PM
Boeing 737-900
UA 567
Chicago, IL, US (ORD) 3:20 PM
Boston, MA, US (BOS) 6:45 PM`,
   [["UA","1234","SEA","ORD","08:05","14:10","2027-01-10"],["UA","567","ORD","BOS","15:20","18:45","2027-01-10"]]],
  ["Delta app copy", `DL 2421 SEA → ATL Depart 11:30PM Arrive 7:15AM +1 Fri, Feb 6
DL 1088 ATL → MCO Depart 9:05AM Arrive 10:40AM Sat, Feb 7`,
   [["DL","2421","SEA","ATL","23:30","07:15","2027-02-06"],["DL","1088","ATL","MCO","09:05","10:40","2027-02-07"]]],
  ["Google Flights style (times first)", `8:05 AM – 2:10 PM
SEA–ORD
United · UA 1234
3:20 PM – 6:45 PM
ORD–BOS
United · UA 567`,
   [["UA","1234","SEA","ORD","08:05","14:10",null],["UA","567","ORD","BOS","15:20","18:45",null]]],
  ["Lufthansa e-ticket", `Flight LH 491 Seattle (SEA) - Frankfurt (FRA) 12 March 2027 13:50 - 08:50 (+1)
Flight LH 1234 Frankfurt (FRA) - Munich (MUC) 13 March 2027 10:30 - 11:25`,
   [["LH","491","SEA","FRA","13:50","08:50","2027-03-12"],["LH","1234","FRA","MUC","10:30","11:25","2027-03-13"]]],
  ["Overnight first flight, one date for both", `Fri, Mar 12, 2027
LH 491  Seattle (SEA) 1:50 PM  →  Frankfurt (FRA) 8:50 AM +1
LH 2010  Frankfurt (FRA) 10:30 AM  →  Munich (MUC) 11:25 AM`,
   [["LH","491","SEA","FRA","13:50","08:50","2027-03-12"],["LH","2010","FRA","MUC","10:30","11:25","2027-03-13"]]],
  ["Airline name, no code", `Alaska Airlines Flight 801  Mon, Apr 5  SEA 7:00a → HNL 10:30a`,
   [["AS","801","SEA","HNL","07:00","10:30","2027-04-05"]]],
  ["Weekday SAT vs San Antonio", `SAT, JAN 9 2027  AA 1555  DFW 9:15 AM  SAT 10:20 AM`,
   [["AA","1555","DFW","SAT","09:15","10:20","2027-01-09"]]],
  ["airline-style 10JAN", `1 UA1234 10JAN SEAORD 0805 1410\n2 UA 567 10JAN ORD BOS 15:20 18:45`,
   [["UA","1234","SEA","ORD",null,null,"2027-01-10"],["UA","567","ORD","BOS","15:20","18:45","2027-01-10"]]],
];
let bad = 0;
for (const [name, text, want] of cases) {
  const got = parseBooking(text, opts).map((l) => [l.carrier, l.number, l.origin, l.dest, l.dep, l.arr, l.date]);
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
  if (!ok) { console.log("   got ", JSON.stringify(got)); console.log("   want", JSON.stringify(want)); }
}
process.exit(bad ? 1 : 0);
