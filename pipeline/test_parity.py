"""Verify the browser GBM implementation reproduces LightGBM predictions exactly.
Usage: python test_parity.py models/ out/ ../web   (writes cases, runs node, reports max abs diff)"""
import json, subprocess, sys, os, glob
import numpy as np, pandas as pd, lightgbm as lgb
models, data, web = sys.argv[1:4]
cases = {}
for name, pat in (("A", "pairs_*.parquet"), ("B", "pairs_*.parquet"), ("C", "canc_*.parquet")):
    b = lgb.Booster(model_file=os.path.join(models, f"model_{name}.txt"))
    feats = b.feature_name()
    df = pd.concat([pd.read_parquet(f) for f in sorted(glob.glob(os.path.join(data, pat)))[-2:]]).sample(3000, random_state=1, replace=True)
    cat_names = [f for f in feats if f in ("hub", "org", "dst", "mkt")]
    pc = b.pandas_categorical or []
    X = df[feats].copy()
    for i, c in enumerate(cat_names):
        v = X[c].astype(str)
        X[c] = pd.Categorical(v.where(v.isin(pc[i])), categories=pc[i])
    # random extra NaNs to exercise missing-value paths
    rng = np.random.default_rng(0)
    for c in feats:
        if c not in cat_names:
            X.loc[rng.random(len(X)) < 0.1, c] = np.nan
    p = b.predict(X)
    rows = []
    for (_, r), pi in zip(X.iterrows(), p):
        d = {}
        for c in feats:
            v = r[c]
            d[c] = None if (v is None or (not isinstance(v, str) and pd.isna(v))) else (str(v) if c in cat_names else float(np.float64(v)))
        rows.append([d, float(pi)])
    cases[name] = rows
json.dump(cases, open("/tmp/parity_cases.json", "w"))
r = subprocess.run(["node", os.path.join(os.path.dirname(__file__), "test_parity.mjs"), web, "/tmp/parity_cases.json"], capture_output=True, text=True)
print(r.stdout, r.stderr)
sys.exit(r.returncode)
