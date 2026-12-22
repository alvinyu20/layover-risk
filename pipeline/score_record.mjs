// Ask one frozen copy of the site for its odds on a list of connections. Used by track_record.py.
// usage: node score_record.mjs <base url of the copy> <connections.json> <out.json>
// Input rows:  [mkt, inNumber, org, hub, inDepMs, inArrMs, inBlock, outNumber, dst, outDepMs, outBlock]
// Output rows: [chance of missing it, chance the onward flight is cancelled, [minutes needed: 20 equally likely values]]
import fs from "node:fs";
const [base, inFile, outFile] = process.argv.slice(2);
const src = await (await fetch(`${base}/js/engine.js`)).text();
// load the copy's own modules, not this checkout's
const dir = fs.mkdtempSync("/tmp/engine-");
const seen = new Set();
async function pull(name) {
  if (seen.has(name)) return;
  seen.add(name);
  const r = await fetch(`${base}/js/${name}`);
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  const t = await r.text();
  fs.writeFileSync(`${dir}/${name}`, t);
  for (const m of t.matchAll(/from\s+"\.\/([\w.-]+)"/g)) await pull(m[1]);
}
fs.writeFileSync(`${dir}/package.json`, '{"type":"module"}');
if (!src) throw new Error("empty engine.js");
await pull("engine.js");
const { Engine } = await import(`${dir}/engine.js`);
const e = await new Engine().load(base);
if (e.wx || e.nas) throw new Error("the copy has live weather in it; the record is for odds given weeks ahead");
e.explain = async () => [];                                 // reasons aren't graded
const rows = JSON.parse(fs.readFileSync(inFile)), out = [];
for (const [mkt, n1, org, hub, d1, a1, b1, n2, dst, d2, b2] of rows) {
  const r = await e.score({
    inbound: { carrier: mkt, number: String(n1), origin: org, dest: hub, depUTC: new Date(d1), arrUTC: new Date(a1), block: b1 },
    outbound: { carrier: mkt, number: String(n2), origin: hub, dest: dst, depUTC: new Date(d2), block: b2 }, transfer: {},
  });
  out.push(r.model === "A" ? [+r.pMiss.toFixed(5), +r.pCx.toFixed(5), r.Tq.map((v) => +v.toFixed(1))] : null);
}
fs.writeFileSync(outFile, JSON.stringify(out));
fs.rmSync(dir, { recursive: true });
