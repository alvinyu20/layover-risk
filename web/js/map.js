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

export function boundsFor(world, lonlats, pad = 0.12) {
  const pts = lonlats.map(([lo, la]) => project(world, lo, la));
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const w = Math.max(40, x1 - x0), h = Math.max(20, y1 - y0);
  return [x0 - w * pad, y0 - h * pad, w * (1 + 2 * pad), h * (1 + 2 * pad)];
}

export class WorldMap {
  constructor(host, world, { aspect = 0.5, onHover, onClick, interactive = true } = {}) {
    this.world = world; this.host = host; this.aspect = aspect;
    this.onHover = onHover; this.onClick = onClick;
    host.classList.add("map");
    host.innerHTML = `<svg viewBox="0 0 ${world.w} ${world.h}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="World map of airports">
      <path class="land" d="${world.land}"/><path class="borders" d="${world.borders}"/>
      <g class="arcs"></g><g class="dots"></g><g class="labels"></g></svg>`;
    this.svg = host.querySelector("svg");
    this.vb = [0, 0, world.w, world.h];
    this.dots = [];
    if (interactive) this.enablePan();
    new ResizeObserver(() => this.rescale()).observe(this.svg);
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
        c.addEventListener("click", () => { if (!this.dragged) this.onClick(d); });
        c.addEventListener("keydown", (e) => { if (e.key === "Enter") this.onClick(d); });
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

  setArcs(list) {
    // list: [{from:[lon,lat], to:[lon,lat], color, width}]
    this.svg.querySelector(".arcs").innerHTML = list.map((a) =>
      `<path d="${arc(this.world, a.from, a.to)}" fill="none" stroke="${a.color}" stroke-width="${a.width || 1.5}" stroke-linecap="round" vector-effect="non-scaling-stroke" opacity="${a.opacity ?? 0.85}"/>`).join("");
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

  view(box, animate = true) {
    const from = [...this.vb];
    // match the container aspect so zooming never distorts
    const ar = this.ar ?? this.world.h / this.world.w;
    let [x, y, w, h] = box;
    if (h / w > ar) { const nw = h / ar; x -= (nw - w) / 2; w = nw; } else { const nh = w * ar; y -= (nh - h) / 2; h = nh; }
    const to = [x, y, w, h];
    if (!animate || reducedMotion()) { this.vb = to; this.apply(); return; }
    const t0 = performance.now(), dur = 450;
    const step = (t) => {
      const f = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - f, 3);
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
    const nw = Math.min(this.world.w, Math.max(40, w / f));
    this.view([cx - nw / 2, cy - (nw * h / w) / 2, nw, nw * h / w]);
  }

  apply() {
    this.svg.setAttribute("viewBox", this.vb.map((v) => v.toFixed(2)).join(" "));
    this.rescale();
  }

  enablePan() {
    let start = null;
    this.svg.addEventListener("pointerdown", (e) => { start = [e.clientX, e.clientY, [...this.vb]]; this.dragged = false; });
    addEventListener("pointermove", (e) => {
      if (!start) return;
      const dx = e.clientX - start[0], dy = e.clientY - start[1];
      if (Math.abs(dx) + Math.abs(dy) > 4) this.dragged = true;
      if (!this.dragged) return;
      const s = start[2][2] / this.svg.getBoundingClientRect().width;
      this.vb = [start[2][0] - dx * s, start[2][1] - dy * s, start[2][2], start[2][3]];
      this.apply();
    });
    // a vertical swipe on a phone scrolls the page: the browser then cancels the pointer
    addEventListener("pointercancel", () => { start = null; this.dragged = false; });
    addEventListener("pointerup", () => { start = null; setTimeout(() => { this.dragged = false; }, 0); });
  }
}
