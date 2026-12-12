"""Rolling-origin backtest: mimics how the deployed model is actually used.

For each test quarter Q, train only on months that would have been available when the model serving
Q was built (BTS publishes ~2 months after month end, plus up to a month before the next refresh,
so the last training month is 3 months before Q starts), then predict Q. Metrics are pooled over all
test quarters, overall and on the realistic slice.

Usage: python experiments.py out/ results.json --variants base,recency,stress,recency+stress
"""
from __future__ import annotations

import argparse
import json
import os

import lightgbm as lgb
import numpy as np
import pandas as pd

import train as T

QUARTERS = [("2025-10", "2025-12"), ("2026-01", "2026-03"), ("2026-04", "2026-06"), ("2026-07", "2026-09")]


def ym_add(ym, k):
    y, m = map(int, ym.split("-"))
    m += k
    while m > 12:
        y, m = y + 1, m - 12
    while m < 1:
        y, m = y - 1, m + 1 + 11
    return f"{y}-{m:02d}"


def add_stress(df):
    """System-stress features already present in the rows: nationwide trailing on-time levels.
    Computed per month from the hub-level trailing stats (weighted by row counts)."""
    g = df.groupby("ym").agg(nat_a15=("hub_arr_a15", "mean"), nat_d15=("hub_dep_d15", "mean"))
    return df.join(g, on="ym")


def run(data, variant, train_rows, test_rows, half_life, window=None):
    stress = "stress" in variant
    feats = T.FEATS_A + (["nat_a15", "nat_d15"] if stress else [])
    preds, ys, reals, metas = [], [], [], []
    for q0, q1 in QUARTERS:
        last_train = ym_add(q0, -3)
        first = ym_add(last_train, -(window - 1)) if window else "0000-00"
        tr = T.load(os.path.join(data, "pairs_*.parquet"), lambda m: first <= m <= last_train, train_rows, 1)
        te = T.load(os.path.join(data, "pairs_*.parquet"), lambda m: q0 <= m <= q1, test_rows // len(QUARTERS), 2)
        if stress:
            tr, te = add_stress(tr), add_stress(te)
        tr, vocab = T.set_cats(tr, T.CATS)
        te, _ = T.set_cats(te, T.CATS, vocab)
        tr = T.mask_legs(tr)
        va = T.valid_mask(tr)
        w = None
        if "recency" in variant:
            age = tr["ym"].map(lambda m: (int(last_train[:4]) - int(m[:4])) * 12 + int(last_train[5:]) - int(m[5:]))
            w = np.power(0.5, age.to_numpy() / half_life)
        params = dict(T.PARAMS, monotone_constraints=T.mono(feats), monotone_constraints_method="advanced")
        dtr = lgb.Dataset(tr.loc[~va, feats], tr.loc[~va, "y"], weight=None if w is None else w[~va],
                          categorical_feature=T.CATS)
        dva = lgb.Dataset(tr.loc[va, feats], tr.loc[va, "y"], weight=None if w is None else w[va], reference=dtr)
        b = lgb.train(params, dtr, 1500, valid_sets=[dva], callbacks=[lgb.early_stopping(60, verbose=False)])
        p = b.predict(te[feats], num_iteration=b.best_iteration)
        if "iso" in variant:
            from sklearn.isotonic import IsotonicRegression
            pv = b.predict(tr.loc[va, feats], num_iteration=b.best_iteration)
            iso = IsotonicRegression(out_of_bounds="clip", y_min=1e-4, y_max=1 - 1e-4).fit(pv, tr.loc[va, "y"])
            p = iso.predict(p)
        preds.append(p); ys.append(te["y"].to_numpy()); reals.append(T.realistic(te))
        metas.append(te[["ym", "hub", "L", "T"]])
        print(f"  {variant} {q0}: trained to {last_train}, iters={b.best_iteration}, "
              f"real logloss={T.metrics(ys[-1][reals[-1]], p[reals[-1]])['logloss']:.4f}", flush=True)
    p, y, r = np.concatenate(preds), np.concatenate(ys), np.concatenate(reals)
    rel = T.reliability(y[r], p[r])
    ece = sum(x["n"] * abs(x["pred"] - x["obs"]) for x in rel) / sum(x["n"] for x in rel)
    return {"all": T.metrics(y, p), "realistic": T.metrics(y[r], p[r]), "ece_realistic": ece,
            "reliability_realistic": rel}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("data")
    ap.add_argument("out")
    ap.add_argument("--variants", default="base,recency")
    ap.add_argument("--train-rows", type=int, default=2_000_000)
    ap.add_argument("--test-rows", type=int, default=1_000_000)
    ap.add_argument("--half-life", type=float, default=6.0)
    ap.add_argument("--leaves", type=int, default=63)
    ap.add_argument("--tag", default="")
    ap.add_argument("--window", type=int, default=0, help="only the last N training months")
    a = ap.parse_args()
    res = json.load(open(a.out)) if os.path.exists(a.out) else {}
    for v in a.variants.split(","):
        T.PARAMS["num_leaves"] = a.leaves
        key = (v if "recency" not in v else f"{v}@hl{a.half_life:g}") + a.tag
        res[key] = run(a.data, v, a.train_rows, a.test_rows, a.half_life, a.window or None)
        m = res[key]
        print(f"{key}: realistic logloss={m['realistic']['logloss']:.4f} brier={m['realistic']['brier']:.4f} "
              f"auc={m['realistic']['auc']:.4f} ece={m['ece_realistic']:.4f}", flush=True)
        json.dump(res, open(a.out, "w"), indent=1)


if __name__ == "__main__":
    main()
