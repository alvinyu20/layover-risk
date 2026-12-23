// World map: pre-projected land outline + projected airport dots and great-circle arcs.
import { project, arc } from "./geo.js";
import { reducedMotion } from "./ui.js";

const REGIONS = {
  world: [[-180, -56], [180, 80]],
  na: [[-128, 17], [-62, 56]],
  eu: [[-25, 34], [42, 70]],
  as: [[60, -12], [150, 52]],
  la: [[-115, -56], [-32, 30]],
  me: [[-20, -36], [62, 42]],
  oc: [[112, -48], [179, -8]],
};

/** routes: [[from, to]] whose curves must fit too, since long ones bow well above both ends. */
export function boundsFor(world, lonlats, pad = 0.12, routes = []) {
  const pts = lonlats.map(([lo, la]) => project(world, lo, la));
  for (const [a, b] of routes) {
    const d = arc(world, a, b);
    if (d.lastIndexOf("M") === 0) for (const p of d.slice(1).split("L")) pts.push(p.split(",").map(Number));      // not across the dateline
  }
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const w = Math.max(40, x1 - x0), h = Math.max(20, y1 - y0);
  return [x0 - w * pad, y0 - h * pad, w * (1 + 2 * pad), h * (1 + 2 * pad)];
}

export class WorldMap {
  /** fill: take the host's own height (set in CSS) instead of the world's proportions. */
  constructor(host, world, { onHover, onClick, interactive = true, fill = false } = {}) {
    this.world = world; this.host = host; this.fill = fill;
    this.onHover = onHover; this.onClick = onClick;
    host.classList.add("map"); host.classList.toggle("fill", fill);
    host.innerHTML = `<svg viewBox="0 0 ${world.w} ${world.h}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="World map of airports">
      <path class="land" d="${world.land}"/><path class="borders" d="${world.borders}"/>
      <g class="arcs"></g><g class="dots"></g><g class="labels"></g></svg>`;
    this.svg = host.querySelector("svg");
    this.vb = [0, 0, world.w, world.h];
    this.dots = [];
    if (interactive) this.enablePan();
    new ResizeObserver(() => {
      if (this.fill && this.box && Math.abs(this.ratio() - this.usedRatio) > 0.005) this.view(this.box, false, this.inset);
      else this.rescale();
    }).observe(this.svg);
  }

  setDots(items) {
    // items: [{code, lon, lat, r, fill, ring?, label?}]
    this.dots = items.map((d) => ({ ...d, xy: project(this.world, d.lon, d.lat) }));
    const g = this.svg.querySelector(".dots");
    g.innerHTML = this.dots.map((d, i) =>
      `<circle data-i="${i}" cx="${d.xy[0].toFixed(2)}" cy="${d.xy[1].toFixed(2)}" r="${d.r}" fill="${d.ring ? "none" : d.fill}" stroke="${d.ring ? d.fill : "#EEF1F3"}" class="${d.cls || ""}" tabindex="${this.onClick ? 0 : -1}"><title>${d.title || d.code}</title></circle>`).join("");
    for (const c of g.querySelectorAll("circle")) {
      const d = this.dots[+c.dataset.i];
      if (this.onHover) {
        c.addEventListener("pointerenter", (e) => this.onHover(d, e));
        c.addEventListener("pointermove", (e) => this.onHover(d, e));
        c.addEventListener("pointerleave", () => this.onHover(null));
        c.addEventListener("focus", () => { const r = c.getBoundingClientRect(); this.onHover(d, { clientX: r.right, clientY: r.bottom }); });
        c.addEventListener("blur", () => this.onHover(null));
      }
      if (this.onClick) {
        const open = () => { const r = c.getBoundingClientRect(); this.onClick(d, r.x + r.width / 2, r.y + r.height / 2); };
        c.addEventListener("click", () => { if (!this.dragged) open(); });
        c.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); });
      }
    }
    this.rescale();
  }

  /** Fade and switch off the dots that fail the test. */
  filter(keep) {
    for (const c of this.svg.querySelectorAll(".dots circle")) {
      const on = keep(this.dots[+c.dataset.i].code);
      c.classList.toggle("off", !on); c.setAttribute("tabindex", on && this.onClick ? 0 : -1);
    }
  }

  /** list: [{from:[lon,lat], to:[lon,lat], color, width}]. draw: milliseconds to draw them one after another. */
  setArcs(list, draw = 0) {
    const g = this.svg.querySelector(".arcs"), segs = list.map((a) => arc(this.world, a.from, a.to).match(/[ML][^ML]+/g) || []);
    const anim = draw > 0 && !reducedMotion() && list.length;
    g.innerHTML = list.map((a, i) =>
      `<path d="${anim ? "" : segs[i].join("")}" fill="none" stroke="${a.color}" stroke-width="${a.width || 1.5}" stroke-linecap="round" vector-effect="non-scaling-stroke" opacity="${a.opacity ?? 0.85}"/>`).join("");
    if (!anim) return;
    const paths = [...g.children], t0 = performance.now();
    const step = (t) => {
      if (!paths[0].isConnected) return;                       // replaced by newer routes
      const f = Math.max(0, Math.min(1, (t - t0) / draw)), at = (f < 0.5 ? 2 * f * f : 1 - 2 * (1 - f) ** 2) * paths.length;
      paths.forEach((p, i) => p.setAttribute("d", segs[i].slice(0, Math.round(Math.max(0, Math.min(1, at - i)) * segs[i].length)).join("")));
      if (f < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /**
   * Airport labels placed so that no route line runs through them and none cover each other.
   * items: [{at:[lon,lat], to:[[lon,lat],...], text, size, cls, optional}]; optional ones are left out if there's no room.
   * Call after view(): positions are worked out for the view being moved to.
   */
  placeLabels(items) {
    const k = (this.host.clientWidth || this.world.w) / (this.goal || this.vb)[2], used = [];
    const hit = (b) => used.some((u) => b[0] < u[2] && b[2] > u[0] && b[1] < u[3] && b[3] > u[1]);
    const pos = (at) => project(this.world, at[0], at[1]).map((v) => v * k);
    for (const it of items) if (!it.optional) { const [x, y] = pos(it.at); used.push([x - 5, y - 5, x + 5, y + 5]); }
    const out = [];
    for (const it of items) {
      const s = it.size || 12, w = it.text.length * s * 0.56, [px, py] = pos(it.at);
      const lines = (it.to || []).map((t) => {
        const p = (arc(this.world, it.at, t).match(/[-\d.]+,[-\d.]+/g) || []).map((q) => q.split(",").map(Number));
        if (p.length < 2) return null;
        const q = p[Math.min(6, p.length - 1)];
        return (Math.atan2(q[1] - p[0][1], q[0] - p[0][0]) * 180) / Math.PI;
      }).filter((v) => v != null);
      const gap = (a) => Math.min(180, ...lines.map((l) => Math.abs(((a - l + 540) % 360) - 180)));
      const best = [0, 180, 90, -90, 45, -45, 135, -135].map((a, i) => [a, gap(a) - i * 3]).sort((p, q) => q[1] - p[1]);
      let done = null;
      for (const [a] of best) {
        const c = Math.cos((a * Math.PI) / 180), sn = Math.sin((a * Math.PI) / 180), r = it.gap ?? 10;
        const dx = c * r, dy = Math.abs(sn) < 0.1 ? s * 0.34 : sn < 0 ? sn * r : sn * r + s * 0.72;
        const anchor = Math.abs(c) < 0.1 ? "middle" : c < 0 ? "end" : null;
        const x0 = px + dx - (anchor === "end" ? w : anchor ? w / 2 : 0), box = [x0 - 2, py + dy - s * 0.8, x0 + w + 2, py + dy + s * 0.12];
        const lab = { lon: it.at[0], lat: it.at[1], text: it.text, size: s, cls: it.cls, dx, dy, anchor, box };
        if (!hit(box)) { done = lab; break; }
        if (!it.optional) done ??= lab;
      }
      if (done) { used.push(done.box); out.push(done); }
    }
    this.setLabels(out);
  }

  setLabels(list) {
    this.labels = list.map((l) => ({ ...l, xy: project(this.world, l.lon, l.lat) }));
    this.drawLabels();
  }

  // screen pixels per map unit, so dots and labels keep a constant on-screen size on any device
  pxPerUnit() {
    const w = this.svg.getBoundingClientRect().width || this.world.w;
    return w / this.vb[2];
  }

  drawLabels() {
    const k = this.pxPerUnit();
    this.svg.querySelector(".labels").innerHTML = (this.labels || []).map((l) =>
      `<text x="${(l.xy[0] + (l.dx ?? 6) / k).toFixed(2)}" y="${(l.xy[1] + (l.dy ?? 4) / k).toFixed(2)}"${l.anchor ? ` text-anchor="${l.anchor}"` : ""} font-size="${((l.size || 12) / k).toFixed(3)}" stroke-width="${(3 / k).toFixed(3)}" class="${l.cls || "maplabel"}">${l.text}</text>`).join("");
  }

  rescale() {
    // keep dots a constant on-screen size as the view zooms
    const k = this.pxPerUnit();
    for (const c of this.svg.querySelectorAll(".dots circle")) {
      const d = this.dots[+c.dataset.i];
      c.setAttribute("r", (d.r / k).toFixed(3));
      c.setAttribute("stroke-width", ((d.ring ? 2 : 1.2) / k).toFixed(3));
    }
    this.drawLabels();
  }

  /** Height over width of the drawing area. */
  ratio() {
    const r = this.host.getBoundingClientRect();
    return this.fill && r.width && r.height ? r.height / r.width : this.world.h / this.world.w;
  }

  /** Fit a box in view. inset {l,r,t,b}: shares of the area to keep clear, where text sits over the map. */
  view(box, animate = true, inset = {}) {
    const from = [...this.vb], ar = this.ratio(), { l = 0, r = 0, t = 0, b = 0 } = inset;
    this.box = box; this.inset = inset; this.usedRatio = ar;
    const w = Math.max(box[2] / (1 - l - r), box[3] / (1 - t - b) / ar), h = w * ar;      // same scale both ways, never distorted
    const cx = box[0] + box[2] / 2, cy = box[1] + box[3] / 2;
    const to = this.goal = [cx - w * (l + (1 - l - r) / 2), cy - h * (t + (1 - t - b) / 2), w, h];
    if (!animate || reducedMotion()) { this.vb = to; this.apply(); return; }
    const t0 = performance.now(), dur = 450;
    const step = (now) => {
      if (this.goal !== to) return;                            // a newer move took over
      const f = Math.max(0, Math.min(1, (now - t0) / dur)), e = 1 - Math.pow(1 - f, 3);
      this.vb = from.map((v, i) => v + (to[i] - v) * e);
      this.apply();
      if (f < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  region(name, animate = true) {
    const [[lo0, la0], [lo1, la1]] = REGIONS[name];
    this.view(boundsFor(this.world, [[lo0, la0], [lo1, la1], [lo0, la1], [lo1, la0], [(lo0 + lo1) / 2, la0], [(lo0 + lo1) / 2, la1]], 0.02), animate);
  }

  zoom(f) {
    const [x, y, w, h] = this.vb, cx = x + w / 2, cy = y + h / 2;
    const nw = Math.min(Math.max(this.world.w, this.world.h * w / h), Math.max(40, w / f));
    this.view([cx - nw / 2, cy - (nw * h / w) / 2, nw, nw * h / w]);
  }

  apply() {
    this.svg.setAttribute("viewBox", this.vb.map((v) => v.toFixed(2)).join(" "));
    this.rescale();
  }

  enablePan() {
    let start = null;
    // a fingertip is much bigger than a dot, so a near miss opens the closest one
    this.svg.addEventListener("click", (e) => {
      if (!this.onClick || this.dragged || e.target.closest(".dots circle:not(.off)")) return;
      let best = null, d = 22;
      for (const c of this.svg.querySelectorAll(".dots circle:not(.off)")) {
        const r = c.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2, h = Math.hypot(x - e.clientX, y - e.clientY);
        if (h < d) { d = h; best = [this.dots[+c.dataset.i], x, y]; }
      }
      if (best) this.onClick(...best);
    });
    this.svg.addEventListener("pointerdown", (e) => { start = [e.clientX, e.clientY, [...this.vb]]; this.dragged = false; });
    addEventListener("pointermove", (e) => {
      if (!start) return;
      const dx = e.clientX - start[0], dy = e.clientY - start[1];
      if (Math.abs(dx) + Math.abs(dy) > 4) this.dragged = true;
      if (!this.dragged) return;
      const s = start[2][2] / this.svg.getBoundingClientRect().width;
      this.goal = null;
      this.vb = [start[2][0] - dx * s, start[2][1] - dy * s, start[2][2], start[2][3]];
      this.apply();
    });
    // a vertical swipe on a phone scrolls the page: the browser then cancels the pointer
    addEventListener("pointercancel", () => { start = null; this.dragged = false; });
    addEventListener("pointerup", () => { start = null; setTimeout(() => { this.dragged = false; }, 0); });
  }
}
