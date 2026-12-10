import { readFileSync } from "node:fs";
import { prepareModel, predict } from "../web/js/gbm.js";
const [web, casesPath] = process.argv.slice(2);
const cases = JSON.parse(readFileSync(casesPath));
let bad = 0;
for (const [name, rows] of Object.entries(cases)) {
  const m = prepareModel(JSON.parse(readFileSync(`${web}/model/${name}.json`)));
  let maxd = 0;
  for (const [feats, py] of rows) maxd = Math.max(maxd, Math.abs(predict(m, feats) - py));
  console.log(`${name}: ${rows.length} cases, max |js - python| = ${maxd.toExponential(2)}`);
  if (maxd > 1e-6) bad++;
}
process.exit(bad ? 1 : 0);
