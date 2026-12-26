// Checks web/js/arrive.js: the chances of arriving as planned, later that day, or after a night's wait. Usage: node test_arrive.mjs
import { outcome, percent, range } from "../web/js/arrive.js";
let bad = 0;
const ok = (name, yes, got) => { console.log(`${yes ? "ok  " : "FAIL"} ${name}`, yes ? "" : JSON.stringify(got)); if (!yes) bad++; };
const near = (a, b) => Math.abs(a - b) < 1e-9;

const a = outcome({ miss: 0.058, cx: 0.026, later: [{ p: 0.043, cx: 0.02 }] });
ok("as planned needs both the connection and the flight", near(a.planned, 0.942 * 0.974), a);
ok("full flights leave you waiting overnight", near(a.overnight[1], 1 - a.planned), a);
ok("with free seats, only those who miss the last flight wait, or whose later flight is cancelled too", near(a.overnight[0], 0.043 + (0.942 * 0.026 + 0.015) * 0.02), a);
ok("the parts add up", near(a.planned + a.later + a.overnight[0], 1), a);
const none = outcome({ miss: 0.06, cx: 0.02, later: [] });
ok("no later flight: any trouble means a night's wait", near(none.overnight[0], none.overnight[1]) && near(none.later, 0), none);
ok("partial schedule: no claim about the night", outcome({ miss: 0.06, cx: 0.02, later: [{ p: 0.01 }], complete: false }).overnight === null);
const many = outcome({ miss: 0.1, cx: 0.02, later: [{ p: 0.06 }, { p: 0.07 }, { p: 0.02 }] });
ok("a later flight can't be harder to catch than the one before", near(many.overnight[0], 0.02), many);
const more = outcome({ miss: 0.1, cx: 0.02, later: [{ p: 0.06 }] });
ok("more later flights never raise the chance of a night", many.overnight[0] <= more.overnight[0] && many.overnight[1] === more.overnight[1], [many, more]);
for (let i = 0; i < 2000; i++) {
  const r = () => Math.random(), o = outcome({ miss: r(), cx: r() * 0.3, later: Array.from({ length: i % 6 }, () => ({ p: r(), cx: r() * 0.3 })) });
  if (!(o.overnight[0] >= 0 && o.overnight[0] <= o.overnight[1] && o.overnight[1] <= 1 && o.later >= 0)) { ok("always between 0 and 1, low before high", false, o); break; }
}
ok("ranges read well", range([0.043, 0.083]) === "4–8%" && range([0.081, 0.083]) === "8%" && range([0.001, 0.03]) === "up to 3%" && range([0, 0.002]) === "<1%" && percent(0.999) === ">99%", range([0.043, 0.083]));
if (bad) { console.error(`${bad} failed`); process.exit(1); }
console.log("all arrival checks passed");
