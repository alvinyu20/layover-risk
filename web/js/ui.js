// Shared UI kit: icons, nav, colour scales, tooltip, formatting.

const P = {
  plane: '<path d="M21 15.5 13.5 11V5.5a1.5 1.5 0 0 0-3 0V11L3 15.5V17l7.5-2.3V19L8.5 20.5V22l3.5-1 3.5 1v-1.5L13.5 19v-4.3L21 17z"/>',
  tower: '<path d="M9 22l1-12h4l1 12M8 10h8l1-4H7zM12 6V2M10 2h4M9 16h6"/>',
  storm: '<path d="M7 16a4 4 0 1 1 1-7.9A5 5 0 0 1 17.6 9 3.5 3.5 0 0 1 17 16M13 13l-3 5h4l-3 5"/>',
  fog: '<path d="M4 9h16M6 13h12M4 17h16M8 5h8"/>',
  snow: '<path d="M12 2v20M3.3 7l17.4 10M3.3 17 20.7 7M9 4l3 2 3-2M9 20l3-2 3 2"/>',
  wind: '<path d="M3 8h11a3 3 0 1 0-3-3M3 12h16a3 3 0 1 1-3 3M3 16h8"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  clear: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  cloud: '<path d="M7 18a4 4 0 1 1 1-7.9A5 5 0 0 1 17.6 11 3.5 3.5 0 0 1 17 18z"/>',
  passport: '<rect x="5" y="3" width="14" height="18" rx="2"/><circle cx="12" cy="10" r="3"/><path d="M9 16h6"/>',
  bag: '<rect x="5" y="7" width="14" height="13" rx="2"/><path d="M9 7V4h6v3M9 11v5M15 11v5"/>',
  shield: '<path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z"/><path d="m9 12 2 2 4-4"/>',
  walk: '<circle cx="13" cy="4" r="2"/><path d="m9 21 2-6 3 3v3M10 9l-3 3M10 9l4-1 3 4M11 15l-1-6"/>',
  terminal: '<path d="M4 7h13l-3-3M20 17H7l3 3"/>',
  door: '<rect x="6" y="3" width="12" height="18" rx="1"/><path d="M14 12h1"/>',
  cancel: '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/>',
  taxi: '<path d="M4 20 8 4M20 20 16 4M12 6v2M12 11v2M12 16v2"/>',
  route: '<circle cx="5" cy="18" r="2"/><circle cx="19" cy="6" r="2"/><path d="M7 17c6-1 8-5 10.5-9.5"/>',
  seat: '<path d="M7 4v9a2 2 0 0 0 2 2h7l2 5M7 13h9M16 15V9"/>',
  ticket: '<path d="M3 8a2 2 0 0 0 0 4v4h18v-4a2 2 0 0 1 0-4V4H3z" transform="translate(0 2)"/><path d="M14 6v12" stroke-dasharray="2 2"/>',
  wheelchair: '<circle cx="11" cy="4" r="2"/><path d="M11 7v6h6l2 5M15 17a5 5 0 1 1-6-6"/>',
  child: '<circle cx="12" cy="5" r="2.5"/><path d="M8 10h8M12 10v5M9 21l3-6 3 6"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  share: '<path d="M12 15V3M8 7l4-4 4 4M6 11H5v10h14V11h-1"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  trend: '<path d="M3 17l6-6 4 4 8-8M15 7h6v6"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5zM3 13l9 5 9-5"/>',
};

export function icon(name, cls = "") {
  return `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${P[name] || ""}</svg>`;
}

export const C = {
  paper: "#EEF1F3", ink: "#1A2330", sign: "#FFC20E", miss: "#B4236C", route: "#1F5FA8", mute: "#566270",
  land: "#DCE2E7", rule: "#C9D0D7", quiet: "#7F8A96",   // quiet: every bar that isn't the point of the chart
};
// diverging: better than average (blue) <- neutral gray -> worse (magenta)
const DIV = ["#1F5FA8", "#7FA3D1", "#9AA3AD", "#D488AE", "#B4236C"];
export function divColor(delta, step = 0.03) {
  // delta > 0 means worse than average
  const i = delta <= -2 * step ? 0 : delta <= -step / 1.5 ? 1 : delta < step / 1.5 ? 2 : delta < 2 * step ? 3 : 4;
  return DIV[i];
}
export const DIV_STEPS = DIV;
// sequential grey, light -> dark (magnitude); the one worst value is drawn in magenta by the chart
export function seqColor(t) {
  t = Math.max(0, Math.min(1, t));
  const a = [0xD5, 0xDB, 0xE1], b = [0x7C, 0x88, 0x96];
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(",")})`;
}

export const pct = (v, d = 0) => (v == null ? "–" : `${(v * 100).toFixed(d)}%`);
export const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
export const num = (v) => (v == null ? "–" : v >= 1e6 ? (v / 1e6).toFixed(1) + "M" : v >= 1e4 ? Math.round(v / 1e3) + "k" : v >= 1e3 ? (v / 1e3).toFixed(1) + "k" : String(v));
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A clock time the way this device writes them (6:24 PM or 18:24). t: 1824 or "18:24". */
const CLOCK = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
export function clockTime(t) {
  if (t == null || t === "") return "";
  const [h, m] = typeof t === "string" ? t.split(":").map(Number) : [Math.floor(t / 100) % 24, t % 100];
  return CLOCK.format(new Date(Date.UTC(2000, 0, 1, h, m)));
}

// ---- page changes: the airport code you tap grows into the airport page's headline (browsers with view transitions)
const VT = "apt-code";
const clearNames = () => { for (const e of document.querySelectorAll("[data-vt]")) { e.style.viewTransitionName = ""; delete e.dataset.vt; } document.querySelector(".vt-ghost")?.remove(); };
function nameFor(el) {
  clearNames();
  for (const h of document.querySelectorAll(".apt-head h1")) { h.style.viewTransitionName = "none"; h.dataset.vt = "1"; }
  el.style.viewTransitionName = VT; el.dataset.vt = "1";
}
/** Open an airport from a map dot at (x, y) on screen. */
export function openAirport(code, x, y) {
  if (x != null) {
    const g = document.createElement("span");
    g.className = "vt-ghost"; g.textContent = code; g.style.left = `${x}px`; g.style.top = `${y}px`;
    document.body.appendChild(g); nameFor(g);
  }
  location.href = `airport.html?code=${code}`;
}
document.addEventListener("click", (e) => {
  const a = e.target.closest?.('a[href*="airport.html?code="]');
  if (a && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) nameFor(a.querySelector(".fact-code") || a);
});
// coming back: shrink into the same place first, then forget it
for (const ev of ["pageswap", "pagereveal"]) addEventListener(ev, (e) => { e.viewTransition?.ready?.catch(() => {}); e.viewTransition?.finished?.catch(() => {}); });   // a skipped one is fine
addEventListener("pagereveal", (e) => { e.viewTransition ? e.viewTransition.finished.then(clearNames, clearNames) : clearNames(); });
addEventListener("pageshow", (e) => { if (e.persisted && !("onpagereveal" in window)) clearNames(); });

/** The header is written into each page, so it's there from the first frame; this only covers a page without one. */
export function nav(active) {
  if (document.querySelector(".nav")) return;
  const el = document.createElement("header");
  el.className = "nav";
  el.innerHTML = `<a class="brand" href="index.html">${icon("plane", "brand-ic")}<span>Layover Risk</span></a>
    <nav aria-label="Main"><a href="index.html" ${active === "check" ? 'aria-current="page"' : ""}>${icon("route")}<span>Check<span class="wide"> a connection</span></span></a>
    <a href="airports.html" ${active === "airports" ? 'aria-current="page"' : ""}>${icon("globe")}<span>Airports</span></a>
    <a href="record.html" ${active === "record" ? 'aria-current="page"' : ""}>${icon("trend")}<span>Track record</span></a></nav>`;
  document.body.prepend(el);
}

// Skip link. Without the address change: the airports page keeps its region there, and the front page its result.
document.addEventListener("click", (e) => { if (e.target.closest?.(".skip")) { e.preventDefault(); $("main").focus(); } });

/**
 * A bar of links to a long page's sections, kept in view while it scrolls. Sections name themselves with data-jump.
 * Buttons rather than #links, because the airports page keeps its region in the address. Returns a function to call when sections change.
 */
export function jumpBar(bar) {
  let hold = 0;
  const sections = () => $$("[data-jump]").filter((e) => e.offsetParent);
  // whatever is stuck to the top of the window sits over the section's start
  const top = () => parseFloat(getComputedStyle(bar).top) + bar.offsetHeight + 12;
  const mark = (name) => { for (const b of $$("button", bar)) { const on = b.dataset.to === name, was = b.getAttribute("aria-current") === "true"; b.setAttribute("aria-current", on);
    if (on && !was) bar.scrollTo({ left: b.offsetLeft - (bar.clientWidth - b.offsetWidth) / 2, behavior: "instant" }); } };
  const edge = () => bar.classList.toggle("more", bar.scrollLeft + bar.clientWidth < bar.scrollWidth - 8);
  const spy = () => {
    if (Date.now() < hold) return;
    const S = sections(), end = scrollY + innerHeight >= document.documentElement.scrollHeight - 4;
    const past = S.filter((e) => e.getBoundingClientRect().top <= top() + 8), lead = end ? S.at(-1) : past.at(-1);
    // side by side, the first one counts
    mark(lead ? S.find((e) => Math.abs(e.getBoundingClientRect().top - lead.getBoundingClientRect().top) < 4).dataset.jump : null);
  };
  const draw = () => {
    const S = sections();
    bar.hidden = S.length < 3;
    bar.innerHTML = S.map((e) => `<button type="button" data-to="${esc(e.dataset.jump)}">${esc(e.dataset.jump)}</button>`).join("");
    spy(); edge();
  };
  bar.addEventListener("click", (e) => {
    const b = e.target.closest("button"), to = b && sections().find((s) => s.dataset.jump === b.dataset.to);
    if (!to) return;
    hold = Date.now() + 900; mark(b.dataset.to);
    scrollTo({ top: scrollY + to.getBoundingClientRect().top - top(), behavior: reducedMotion() ? "instant" : "smooth" });
  });
  let raf; addEventListener("scroll", () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(spy); }, { passive: true });
  bar.addEventListener("scroll", edge, { passive: true });
  addEventListener("resize", () => { spy(); edge(); });
  draw();
  return draw;
}

let tipEl;
export function tip(html, x, y) {
  if (!tipEl) { tipEl = document.createElement("div"); tipEl.className = "tip"; tipEl.setAttribute("role", "tooltip"); document.body.appendChild(tipEl); }
  if (html == null) { tipEl.hidden = true; return; }
  tipEl.innerHTML = html; tipEl.hidden = false;
  const r = tipEl.getBoundingClientRect();
  let left = x + 14, top = y + 14;
  if (left + r.width > innerWidth - 8) left = x - r.width - 14;
  if (top + r.height > innerHeight - 8) top = y - r.height - 14;
  tipEl.style.left = `${left + scrollX}px`; tipEl.style.top = `${top + scrollY}px`;
}

export async function getJSON(p) {
  const r = await fetch(p);
  if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`);
  return r.json();
}

/** Letter-grade badge. Blue is better, magenta is worse, like everywhere else on the site. */
export const grade = (g, label) => g ? `<span class="grade g-${g}" role="img" aria-label="${label} grade ${g}">${g}</span>`
  : `<span class="grade g-none" role="img" aria-label="${label} not graded">–</span>`;

export const CARRIER_NAMES = { AA: "American", AS: "Alaska", B6: "JetBlue", DL: "Delta", F9: "Frontier", G4: "Allegiant",
  HA: "Hawaiian", NK: "Spirit", UA: "United", WN: "Southwest" };
