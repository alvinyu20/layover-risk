// Minimal LightGBM inference for models exported by pipeline/export_web.py.
// Mirrors LightGBM's NumericalDecision / CategoricalDecision exactly (verified against
// Python predictions in pipeline/test_parity.mjs).

export function prepareModel(m) {
  m.index = Object.fromEntries(m.features.map((f, i) => [f, i]));
  m.catIndex = {};
  for (const [f, vocab] of Object.entries(m.vocab || {})) {
    m.catIndex[f] = new Map(vocab.map((v, i) => [String(v), i]));
  }
  for (const t of m.trees) {
    t.cs = {};
    for (const [k, arr] of Object.entries(t.c || {})) t.cs[k] = new Set(arr);
  }
  return m;
}

function treeValue(t, x) {
  let node = t.root;
  if (node < 0) return t.v[~node];
  while (node >= 0) {
    let fval = x[t.f[node]];
    const d = t.d[node];
    const isCat = (d >> 3) & 1;
    let goLeft;
    if (isCat) {
      const missingType = (d >> 1) & 3;
      const isNan = fval === null || fval === undefined || Number.isNaN(fval);
      if (isNan) {
        // LightGBM: NaN goes right when missing_type is NaN, otherwise it is treated as category 0
        goLeft = missingType === 2 ? false : t.cs[node].has(0);
      } else if (fval < 0) goLeft = false;
      else goLeft = t.cs[node].has(Math.trunc(fval));
    } else {
      const missingType = (d >> 1) & 3; // 0 none, 1 zero, 2 nan
      const isNan = fval === null || fval === undefined || Number.isNaN(fval);
      if (isNan && missingType !== 2) fval = 0.0;
      if ((missingType === 1 && Math.abs(fval) <= 1e-35) || (missingType === 2 && isNan)) {
        goLeft = (d & 1) === 1;
      } else {
        goLeft = fval <= t.t[node];
      }
    }
    node = goLeft ? t.l[node] : t.r[node];
  }
  return t.v[~node];
}

/** Build the numeric vector for a model from a {feature: value} object (strings for categoricals). */
export function vectorize(m, feats) {
  const x = new Float64Array(m.features.length).fill(NaN);
  m.features.forEach((f, i) => {
    const v = feats[f];
    if (m.catIndex[f]) {
      // pandas encodes unknown/missing categories as code -1, which LightGBM sends right
      const idx = v === null || v === undefined ? undefined : m.catIndex[f].get(String(v));
      x[i] = idx === undefined ? -1 : idx;
    } else {
      x[i] = v === null || v === undefined || v === "" ? NaN : Number(v);
    }
  });
  return x;
}

export function predictRaw(m, x) {
  let s = 0;
  for (const t of m.trees) s += treeValue(t, x);
  return s;
}

export function predict(m, feats) {
  const x = feats instanceof Float64Array ? feats : vectorize(m, feats);
  return 1 / (1 + Math.exp(-predictRaw(m, x)));
}
