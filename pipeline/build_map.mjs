// Builds web/data/world.json: a pre-projected world outline (Natural Earth 1:110m via world-atlas,
// public domain) in the Equal Earth projection, plus the projection parameters so the browser can
// place airports with the same math (web/js/geo.js).  Run once:  npm i d3-geo topojson-client world-atlas
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { geoEqualEarth, geoPath } from "d3-geo";
import { feature, merge, mesh } from "topojson-client";
const require = createRequire(import.meta.url);
const topo = JSON.parse(readFileSync(require.resolve("world-atlas/countries-110m.json")));
const out = process.argv[2] || "web/data/world.json";
const geoms = topo.objects.countries.geometries.filter((g) => g.id !== "010"); // drop Antarctica
const land = merge(topo, geoms);
const borders = mesh(topo, { type: "GeometryCollection", geometries: geoms }, (a, b) => a !== b);
const W = 1000, H = 500;
const proj = geoEqualEarth().fitExtent([[6, 6], [W - 6, H - 6]], { type: "FeatureCollection", features: geoms.map((g) => feature(topo, g)) });
const round = (s) => s.replace(/(\d+\.\d{1})\d+/g, "$1");
const path = geoPath(proj);
const res = { w: W, h: H, scale: proj.scale(), translate: proj.translate(), land: round(path(land)), borders: round(path(borders)),
  check: [[-122.31, 47.45], [8.57, 50.03], [139.78, 35.55], [-46.47, -23.43], [151.18, -33.95]].map((p) => [p, proj(p)]) };
writeFileSync(out, JSON.stringify(res));
console.log(out, (JSON.stringify(res).length / 1024).toFixed(0) + " KB", "scale", proj.scale().toFixed(2), proj.translate());
