// The share card: one picture of the trip and its odds, handed to the phone's share sheet or saved as a file.
import { boundsFor } from "./map.js";
import { project, arc } from "./geo.js";
import { C, clockTime } from "./ui.js";
import { range, percent } from "./arrive.js";

const W = 1080, H = 1350, SITE = "alvinyu20.github.io/layover-risk";
const pct = (p) => (p < 0.01 ? "<1" : p > 0.99 ? ">99" : p < 0.1 ? (p * 100).toFixed(1) : Math.round(p * 100).toString());
const cond = (w, s) => `${w} ${s}px "Barlow Condensed", "Arial Narrow", sans-serif`;
const sans = (s, w = 400) => `${w} ${s}px "Atkinson Hyperlegible", system-ui, sans-serif`;
const dur = (m) => `${m >= 60 ? `${Math.floor(m / 60)} h ` : ""}${Math.round(m % 60)} min`;

export async function drawCard({ results, R }, engine, world) {
  await Promise.allSettled([document.fonts.load(cond(700, 80), "SEA 92%"), document.fonts.load(sans(34), "layover"), document.fonts.load(sans(34, 700), "layover")]);
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const x = cv.getContext("2d");
  /** Text that shrinks to fit. Returns its width. */
  const text = (s, px, py, font, size, max, { align = "left", color = C.ink, weight } = {}) => {
    let z = size; x.font = font(...(weight ? [weight, z] : [z]));
    while (z > 14 && x.measureText(s).width > max) { z -= 2; x.font = font(...(weight ? [weight, z] : [z])); }
    x.textAlign = align; x.fillStyle = color; x.fillText(s, px, py);
    return x.measureText(s).width;
  };
  x.fillStyle = C.paper; x.fillRect(0, 0, W, H);

  // the route on the map
  const stops = [R[0].origin, ...R.map((l) => l.dest)], g = (c) => [engine.apt(c).lon, engine.apt(c).lat], mapH = 600;
  const b = boundsFor(world, stops.map(g), 0.06), k = Math.min((W * 0.76) / b[2], (mapH * 0.5) / b[3]);
  const at = ([px, py]) => [W / 2 + (px - b[0] - b[2] / 2) * k, mapH * 0.52 + (py - b[1] - b[3] / 2) * k];
  x.save(); x.beginPath(); x.rect(0, 0, W, mapH); x.clip();
  const [ox, oy] = at([0, 0]); x.translate(ox, oy); x.scale(k, k);
  x.fillStyle = C.land; x.fill(new Path2D(world.land));
  x.strokeStyle = C.paper; x.lineWidth = 1 / k; x.stroke(new Path2D(world.borders));
  x.strokeStyle = C.ink; x.lineWidth = 6 / k; x.lineCap = "round"; x.lineJoin = "round";
  for (const l of R) x.stroke(new Path2D(arc(world, g(l.origin), g(l.dest))));
  x.restore();
  const fade = x.createLinearGradient(0, mapH - 130, 0, mapH); fade.addColorStop(0, "rgba(238,241,243,0)"); fade.addColorStop(1, C.paper);
  x.fillStyle = fade; x.fillRect(0, mapH - 130, W, 131);
  stops.forEach((c, i) => {
    const [px, py] = at(project(world, ...g(c))), end = i === 0 || i === stops.length - 1;
    x.beginPath(); x.arc(px, py, end ? 12 : 17, 0, 7); x.fillStyle = end ? C.ink : C.sign; x.fill(); x.lineWidth = 5; x.strokeStyle = end ? C.paper : C.ink; x.stroke();
  });

  // the trip
  text(stops.join("  →  "), 64, 672, cond, 92, W - 128, { weight: 700 });
  text(new Date(`${R[0].date}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }), 64, 726, sans, 34, W - 128, { color: C.mute });

  // the sign
  const sy = 770, sh = 440; x.fillStyle = C.sign; x.beginPath(); x.roundRect(64, sy, W - 128, sh, 18); x.fill();
  if (results.length === 1) {
    const { O, r, I, own, out } = results[0], city = engine.apt(O.dest)?.city || O.dest;
    text(O.arr ? `${city}, ${clockTime(O.arr)}` : city, 112, sy + 78, cond, 56, W - 224, { weight: 700 });
    const w = text(`${pct(out.planned)}%`, 104, sy + 300, cond, 260, 540, { weight: 700 });
    const tx = 104 + w + 44;
    text("As planned", tx, sy + 236, cond, 62, W - 112 - tx, { weight: 700 });
    text(`on ${O.carrier} ${O.number}`, tx, sy + 286, sans, 34, W - 112 - tx);
    text(`${own ? `You miss it, on a separate ticket: ${percent(r.pMiss)}` : out.overnight ? `Overnight wait: ${range(out.overnight)}` : `Later than planned: ${percent(1 - out.planned)}`}  ·  ${dur(r.L)} in ${I.dest}`, 112, sy + 390, sans, 36, W - 224);
  } else {
    const rows = results.slice(0, 4), rh = (sh - 60) / rows.length;
    rows.forEach(({ O, r, out }, i) => {
      const y = sy + 30 + rh * (i + 0.5), z = Math.min(150, rh * 0.86);
      text(O.dest, 112, y + z * 0.34, cond, z * 0.62, 260, { weight: 700 });
      text(`${dur(r.L)} layover`, 112 + z * 1.35, y + z * 0.3, sans, 34, 400);
      text(`${pct(out.planned)}%`, W - 112, y + z * 0.36, cond, z, 420, { weight: 700, align: "right" });
    });
  }
  text(`chance of being on ${results.length === 1 ? "the" : "each"} planned flight${R.some((l) => l.unconfirmed) ? ", using estimated flight times" : ""}`, 64, 1268, sans, 32, W - 128);
  text(`${SITE} · an estimate, not a guarantee`, 64, 1312, sans, 28, W - 128, { color: C.mute });
  return cv;
}

/** "shared", "saved" (no share sheet for pictures here) or "closed". */
export async function shareTrip(trip, engine, world) {
  const cv = await drawCard(trip, engine, world);
  const blob = await new Promise((ok, no) => cv.toBlob((b) => (b ? ok(b) : no(new Error("no picture"))), "image/png"));
  const name = `layover-${[trip.R[0].origin, ...trip.R.map((l) => l.dest)].join("-")}.png`, file = new File([blob], name, { type: "image/png" });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: "Layover Risk" }); return "shared"; }
    catch (e) { if (e.name === "AbortError") return "closed"; if (e.name !== "NotAllowedError") throw e; }
  }
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return "saved";
}
