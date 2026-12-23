// Track record: the odds this site gave, against what the flights then did (web/data/track_record.json).
import { getJSON, $, C, esc, num } from "./ui.js";

const P = (v) => (v < 0.0995 ? (v * 100).toFixed(1) : Math.round(v * 100)) + "%";
const name = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

try {
  const t = await getJSON("data/track_record.json"), M = t.months;
  if (!M.length) throw new Error("no months yet");
  const tot = t.bins.slice(1).map((_, b) => M.reduce((a, m) => a.map((v, i) => v + m.bins[b][i]), [0, 0, 0]));
  const [n, said, hit] = tot.reduce((a, r) => a.map((v, i) => v + r[i]), [0, 0, 0]), s = said / n, h = hit / n;
  const verdict = Math.abs(s - h) <= 0.15 * h ? ["About right", "What we said and what happened are close."]
    : s > h ? ["Too cautious so far", "Fewer people would have missed their flight than we said."]
    : ["Too hopeful so far", "More people would have missed their flight than we said."];
  const rows = tot.map(([k, a, b], i) => ({ lo: t.bins[i], hi: t.bins[i + 1], n: k, s: a / k, h: b / k })).filter((r) => r.n >= 100);
  const max = Math.max(...rows.flatMap((r) => [r.s, r.h])) * 1.06, x = (v) => ((v / max) * 100).toFixed(1);
  const pc = (v) => Math.round(v * 100);
  $("#rec").innerHTML = `
    <section class="rec-top"><div><span>We said</span><b>${P(s)}</b></div><div><span>It happened</span><b>${P(h)}</b></div>
      <p><strong>${verdict[0]}</strong>${verdict[1]} ${M.length === 1 ? "That's one month, so don't read too much into it yet." : `${M.length} months graded.`}</p></section>
    <h2>When we said…</h2>
    <div class="rec-key"><span><i class="said"></i>average odds we gave</span><span><i></i>happened less often</span><span><i class="bad"></i>happened more often</span></div>
    <ul class="rec-rows">${rows.map((r) => {
      const col = r.h > r.s ? C.miss : C.route;
      return `<li><span class="rng">${r.hi >= 1 ? `${pc(r.lo)}%+` : `${pc(r.lo)}–${pc(r.hi)}%`}</span>
        <span class="trk" role="img" aria-label="Said ${P(r.s)}, happened ${P(r.h)}"><i class="gap" style="left:${x(Math.min(r.s, r.h))}%;width:${x(Math.abs(r.s - r.h))}%;background:${col}"></i><i class="said" style="left:${x(r.s)}%"></i><i style="left:${x(r.h)}%;background:${col}"></i></span>
        <span class="nums"><b>${P(r.h)}</b> missed<br>${num(r.n)} trips</span></li>`;
    }).join("")}</ul>
    <h2>Month by month</h2>
    <table class="rec-months"><thead><tr><th>Month</th><th>We said</th><th>Happened</th><th>Connections</th></tr></thead><tbody>${[...M].reverse().map((m) =>
      `<tr><td>${esc(name(m.month))}</td><td><b>${P(m.said)}</b></td><td><b>${P(m.happened)}</b></td><td>${num(m.n)}</td></tr>`).join("")}</tbody></table>
    <h2>Good to know</h2>
    <ul class="rec-notes">
      <li>US flights only. We don't have flight-by-flight results for other countries every month, so international odds aren't graded here.</li>
      <li>The delays and cancellations are real. How long each person needs to change planes isn't recorded, so that part is still our estimate.</li>
      <li>These are odds given weeks ahead, without a weather forecast.</li>
      <li>One stormy or calm month can swing the result. The pattern over many months matters more.</li>
      ${M.some((m) => !m.ahead) ? `<li>${M.filter((m) => !m.ahead).map((m) => esc(name(m.month))).join(" and ")}: graded afterwards, with a version trained only on earlier months. From January 2027, the odds are fixed before the month starts.</li>` : ""}
      <li>A new month is added about seven weeks after it ends, when the US flight data comes out. Past results are never changed.</li>
    </ul>`;
} catch (e) {
  console.error(e);
  $("#rec").innerHTML = `<p class="hint">The track record couldn't be loaded. Try again in a minute.</p>`;
}
