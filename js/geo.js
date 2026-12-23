// Equal Earth projection (Šavrič, Patterson & Jenny 2018), matching d3.geoEqualEarth so airports land
// exactly on the pre-projected outline in data/world.json.
const A1 = 1.340264, A2 = -0.081106, A3 = 0.000893, A4 = 0.003796, M = Math.sqrt(3) / 2;
export function project(world, lon, lat) {
  const l = (lon * Math.PI) / 180, p = (lat * Math.PI) / 180;
  const t = Math.asin(M * Math.sin(p)), t2 = t * t, t6 = t2 * t2 * t2;
  const x = (l * Math.cos(t)) / (M * (A1 + 3 * A2 * t2 + t6 * (7 * A3 + 9 * A4 * t2)));
  const y = t * (A1 + A2 * t2 + t6 * (A3 + A4 * t2));
  return [world.translate[0] + world.scale * x, world.translate[1] - world.scale * y];
}
// great-circle arc between two airports as an SVG path (projected densely, so it curves correctly)
export function arc(world, a, b, n = 48) {
  const r = Math.PI / 180;
  const [l1, p1, l2, p2] = [a[0] * r, a[1] * r, b[0] * r, b[1] * r];
  const d = 2 * Math.asin(Math.sqrt(Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin((l2 - l1) / 2) ** 2));
  if (d < 1e-9) return "";
  let s = "";
  let prev = null;
  for (let i = 0; i <= n; i++) {
    const f = i / n, A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
    const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
    const z = A * Math.sin(p1) + B * Math.sin(p2);
    const [px, py] = project(world, Math.atan2(y, x) / r, Math.atan2(z, Math.sqrt(x * x + y * y)) / r);
    const jump = prev && Math.abs(px - prev[0]) > world.w / 2; // dateline crossing
    s += `${i === 0 || jump ? "M" : "L"}${px.toFixed(1)},${py.toFixed(1)}`;
    prev = [px, py];
  }
  return s;
}
