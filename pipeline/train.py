"""Train and evaluate the connection-risk models.

Model A ("full")      : uses airport/carrier identities + flight-number history (US network).
Model B ("portable")  : uses only aggregate on-time statistics, time-of-day, layover, block
                        time and weather, so it can be applied to airports/airlines outside
                        the BTS data (international) using published punctuality figures.
Model C ("onward cxl"): probability the onward flight is cancelled.

Evaluation is strictly out-of-time: train on months <= --split, test on later months.

Usage: python train.py out/ models/ --split 2025-09 [--final]
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import re

import lightgbm as lgb
import numpy as np
import pandas as pd
from sklearn.metrics import brier_score_loss, log_loss, roc_auc_score

CATS = ["hub", "org", "dst", "mkt"]
WX = [f"{p}_{c}" for p in ("h", "o") for c in ("cat", "ts", "snow", "fz", "gust")]
FEATS_A = CATS + [
    "month", "dow", "hol", "arr_hr", "L", "T", "dep_hr_out", "block_in", "dist_in", "block_out",
    "in_fl_n", "in_fl_a15", "in_fl_a60", "in_fl_amean", "in_fl_cx",
    "in_rt_a15", "in_rt_a60", "in_rt_amean",
    "out_fl_n", "out_fl_d15", "out_fl_dmean", "out_fl_dearly", "out_fl_cx",
    "hub_arr_a15", "hub_arr_a60", "hub_arr_amean", "hub_dep_d15", "hub_dep_dmean",
    "org_dep_d15", "org_dep_dmean", "mkt_a15", "mkt_d15", "mkt_hub_d15", "mkt_hub_dearly",
] + WX
FEATS_B = ["arr_hr", "L", "T", "dep_hr_out", "block_in", "hub_arr_a15", "hub_dep_d15",
           "org_dep_d15", "mkt_a15"] + WX
CANC_CATS = ["hub", "dst", "mkt"]
FEATS_C = CANC_CATS + ["month", "dow", "hol", "dep_hr_out", "block_out", "out_fl_n", "out_fl_d15",
                       "out_fl_cx", "hub_dep_d15", "hub_dep_cx", "mkt_cx",
                       "h_cat", "h_ts", "h_snow", "h_fz", "h_gust"]


def mono(feats):
    return [(-1 if f == "L" else 1 if f == "T" else 0) for f in feats]


def load(pattern, months_filter=None, max_rows=None, seed=0):
    files = sorted(glob.glob(pattern))
    frames = []
    for f in files:
        ym = re.search(r"(\d{4})_(\d{2})", f).group(0).replace("_", "-")
        if months_filter and not months_filter(ym):
            continue
        frames.append(pd.read_parquet(f).assign(ym=ym))
    df = pd.concat(frames, ignore_index=True)
    if max_rows and len(df) > max_rows:
        df = df.sample(max_rows, random_state=seed).reset_index(drop=True)
    return df


def valid_mask(df):
    """Last 2 training months for early stopping (random 15% if history is too short)."""
    ms = sorted(df["ym"].unique())
    if len(ms) >= 4:
        return (df["ym"] >= ms[-2]).to_numpy()
    return np.random.default_rng(0).random(len(df)) < 0.15


IN_ID = ["org", "in_fl_n", "in_fl_a15", "in_fl_a60", "in_fl_amean", "in_fl_cx", "in_rt_a15", "in_rt_a60",
         "in_rt_amean", "dist_in"]
OUT_ID = ["dst", "out_fl_n", "out_fl_d15", "out_fl_dmean", "out_fl_dearly", "out_fl_cx", "block_out"]


def mask_legs(df, p_in=0.1, p_out=0.1, seed=11):
    """Hide the identity of the inbound and/or outbound leg on a random subset so the model learns
    sensible behaviour when a leg is outside the BTS data (international / foreign carriers)."""
    rng = np.random.default_rng(seed)
    mi = rng.random(len(df)) < p_in
    mo = rng.random(len(df)) < p_out
    for c in IN_ID:
        if c in df:
            df.loc[mi, c] = np.nan
    for c in OUT_ID:
        if c in df:
            df.loc[mo, c] = np.nan
    return df


def set_cats(df, cats, vocab=None):
    vocab = vocab or {}
    for c in cats:
        if c not in vocab:
            vc = df[c].astype(str).value_counts()
            vocab[c] = vc[vc >= 200].index.tolist()
        v = df[c].astype(str)
        df[c] = pd.Categorical(v.where(v.isin(vocab[c])), categories=vocab[c])
    return df, vocab


def metrics(y, p):
    p = np.clip(p, 1e-6, 1 - 1e-6)
    return {"n": int(len(y)), "base_rate": float(np.mean(y)), "logloss": float(log_loss(y, p)),
            "brier": float(brier_score_loss(y, p)), "auc": float(roc_auc_score(y, p)) if len(set(y)) > 1 else None}


def reliability(y, p, bins=None):
    bins = bins or [0, .01, .02, .05, .1, .15, .2, .3, .4, .5, .6, .8, 1.0001]
    idx = np.digitize(p, bins) - 1
    rows = []
    for b in range(len(bins) - 1):
        m = idx == b
        if m.sum() < 50:
            continue
        rows.append({"bin": f"{bins[b]:.2f}-{min(bins[b+1],1):.2f}", "n": int(m.sum()),
                     "pred": float(p[m].mean()), "obs": float(y[m].mean())})
    return rows


def sliced(df, p, col, top=None):
    out = []
    keys = df[col].astype(str)
    order = keys.value_counts().index[:top] if top else sorted(keys.unique())
    for k in order:
        m = (keys == k).to_numpy()
        if m.sum() < 300:
            continue
        out.append({col: k, "n": int(m.sum()), "pred": float(p[m].mean()), "obs": float(df["y"].to_numpy()[m].mean()),
                    "brier": float(np.mean((p[m] - df["y"].to_numpy()[m]) ** 2))})
    return out


PARAMS = dict(objective="binary", learning_rate=0.05, num_leaves=63, min_data_in_leaf=400,
              feature_fraction=0.85, bagging_fraction=0.8, bagging_freq=1, lambda_l2=5.0,
              cat_smooth=20, cat_l2=10, max_bin=255, verbose=-1, num_threads=os.cpu_count(),
              seed=7)


def fit(train, valid, feats, cats, rounds=1500):
    params = dict(PARAMS, monotone_constraints=mono(feats), monotone_constraints_method="advanced")
    dtr = lgb.Dataset(train[feats], train["y"], categorical_feature=[c for c in cats if c in feats],
                      free_raw_data=False)
    dva = lgb.Dataset(valid[feats], valid["y"], reference=dtr)
    b = lgb.train(params, dtr, rounds, valid_sets=[dva],
                  callbacks=[lgb.early_stopping(60, verbose=False), lgb.log_evaluation(100)])
    return b


def baselines(train, test):
    out = {}
    # 1) slack-only logistic curve (what a rule of thumb captures)
    from sklearn.linear_model import LogisticRegression
    s_tr = (train["L"] - train["T"]).to_numpy()[:, None]
    s_te = (test["L"] - test["T"]).to_numpy()[:, None]
    lr = LogisticRegression(max_iter=1000).fit(np.hstack([s_tr, np.log1p(np.clip(s_tr, 0, None))]), train["y"])
    out["slack_only"] = lr.predict_proba(np.hstack([s_te, np.log1p(np.clip(s_te, 0, None))]))[:, 1]
    # 2) empirical table: hub x month x slack bucket (what a careful spreadsheet would do)
    def bucket(d):
        return pd.cut(d["L"] - d["T"], [-999, 0, 10, 20, 30, 45, 60, 90, 120, 999], labels=False)
    tab = train.assign(b=bucket(train)).groupby([train["hub"].astype(str), "month", "b"])["y"].agg(["sum", "count"])
    glob_ = train.assign(b=bucket(train)).groupby("b")["y"].mean()
    t = test.assign(b=bucket(test))
    k = pd.MultiIndex.from_arrays([t["hub"].astype(str), t["month"], t["b"]])
    s = tab.reindex(k)
    prior = glob_.reindex(t["b"]).to_numpy()
    out["hub_month_table"] = ((s["sum"].fillna(0).to_numpy() + 20 * prior) /
                              (s["count"].fillna(0).to_numpy() + 20))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("data")
    ap.add_argument("models")
    ap.add_argument("--split", default="2025-09")
    ap.add_argument("--train-rows", type=int, default=4_000_000)
    ap.add_argument("--test-rows", type=int, default=1_500_000)
    ap.add_argument("--final", action="store_true", help="also fit production models on all data")
    args = ap.parse_args()
    os.makedirs(args.models, exist_ok=True)
    report = {"split": args.split}

    tr = load(os.path.join(args.data, "pairs_*.parquet"), lambda m: m <= args.split, args.train_rows, 1)
    te = load(os.path.join(args.data, "pairs_*.parquet"), lambda m: m > args.split, args.test_rows, 2)
    va_mask = valid_mask(tr)
    tr, vocab = set_cats(tr, CATS)
    te, _ = set_cats(te, CATS, vocab)
    tr = mask_legs(tr)
    print(f"train {len(tr):,} rows  test {len(te):,} rows", flush=True)

    results = {}
    for name, feats in (("A", FEATS_A), ("B", FEATS_B)):
        b = fit(tr[~va_mask], tr[va_mask], feats, CATS)
        p = b.predict(te[feats], num_iteration=b.best_iteration)
        results[name] = p
        report[f"model_{name}"] = {
            "best_iteration": int(b.best_iteration), "features": feats,
            "test": metrics(te["y"].to_numpy(), p),
            "reliability": reliability(te["y"].to_numpy(), p),
            "importance_gain": dict(sorted(zip(feats, map(float, b.feature_importance("gain"))),
                                           key=lambda x: -x[1])),
        }
        b.save_model(os.path.join(args.models, f"model_{name}_backtest.txt"), num_iteration=b.best_iteration)
        if name == "A":  # accuracy when a leg is unknown (international / foreign carrier)
            for tag, kw in (("inbound_unknown", dict(p_in=1.0, p_out=0.0)), ("outbound_unknown", dict(p_in=0.0, p_out=1.0))):
                tm = mask_legs(te[feats].copy(), **kw)
                report[f"model_A_{tag}"] = {"test": metrics(te["y"].to_numpy(), b.predict(tm, num_iteration=b.best_iteration))}
                print(f"A[{tag}]", json.dumps(report[f"model_A_{tag}"]["test"]), flush=True)
        print(name, json.dumps(report[f"model_{name}"]["test"]), flush=True)

    for name, p in baselines(tr, te).items():
        report[f"baseline_{name}"] = {"test": metrics(te["y"].to_numpy(), p),
                                      "reliability": reliability(te["y"].to_numpy(), p)}
        print(name, json.dumps(report[f"baseline_{name}"]["test"]), flush=True)

    pA = results["A"]
    report["slices_A"] = {
        "hub_top25": sliced(te, pA, "hub", 25),
        "month": sliced(te, pA, "month"),
        "mkt": sliced(te, pA, "mkt", 12),
        "slack": sliced(te.assign(slack=pd.cut(te["L"] - te["T"], [-999, 0, 15, 30, 45, 60, 90, 120, 999])), pA, "slack"),
        "wx_known": sliced(te, pA, "wx_known"),
    }
    # weather-scenario sanity: thunderstorms at hub vs clear
    if "h_ts" in te:
        m_ts = te["h_ts"] == 1
        m_clr = te["h_cat"] == 0
        report["wx_effect"] = {
            "ts_at_hub": {"n": int(m_ts.sum()), "obs": float(te.loc[m_ts, "y"].mean()) if m_ts.any() else None,
                          "pred": float(pA[m_ts.to_numpy()].mean()) if m_ts.any() else None},
            "vfr_at_hub": {"n": int(m_clr.sum()), "obs": float(te.loc[m_clr, "y"].mean()) if m_clr.any() else None,
                           "pred": float(pA[m_clr.to_numpy()].mean()) if m_clr.any() else None},
        }

    # onward cancellation model
    ctr = load(os.path.join(args.data, "canc_*.parquet"), lambda m: m <= args.split, 3_000_000, 3)
    cte = load(os.path.join(args.data, "canc_*.parquet"), lambda m: m > args.split, 1_000_000, 4)
    ctr, cvocab = set_cats(ctr, CANC_CATS)
    cte, _ = set_cats(cte, CANC_CATS, cvocab)
    cva = valid_mask(ctr)
    bc = fit(ctr[~cva], ctr[cva], FEATS_C, CANC_CATS)
    pc = bc.predict(cte[FEATS_C], num_iteration=bc.best_iteration)
    report["model_C"] = {"best_iteration": int(bc.best_iteration), "test": metrics(cte["y"].to_numpy(), pc),
                         "reliability": reliability(cte["y"].to_numpy(), pc,
                                                    [0, .005, .01, .02, .03, .05, .1, .2, .5, 1.0001])}
    print("C", json.dumps(report["model_C"]["test"]), flush=True)

    if args.final:
        all_ = load(os.path.join(args.data, "pairs_*.parquet"), None, int(args.train_rows * 1.3), 5)
        all_, vocab = set_cats(all_, CATS)
        all_ = mask_legs(all_)
        for name, feats in (("A", FEATS_A), ("B", FEATS_B)):
            n_it = int(report[f"model_{name}"]["best_iteration"] * 1.1)
            params = dict(PARAMS, monotone_constraints=mono(feats), monotone_constraints_method="advanced")
            b = lgb.train(params, lgb.Dataset(all_[feats], all_["y"], categorical_feature=[c for c in CATS if c in feats]), n_it)
            b.save_model(os.path.join(args.models, f"model_{name}.txt"))
        call = load(os.path.join(args.data, "canc_*.parquet"), None, 4_000_000, 6)
        call, cvocab = set_cats(call, CANC_CATS)
        params = dict(PARAMS, monotone_constraints=mono(FEATS_C), monotone_constraints_method="advanced")
        b = lgb.train(params, lgb.Dataset(call[FEATS_C], call["y"], categorical_feature=CANC_CATS),
                      int(report["model_C"]["best_iteration"] * 1.1))
        b.save_model(os.path.join(args.models, "model_C.txt"))
        json.dump({"pairs": vocab, "canc": cvocab}, open(os.path.join(args.models, "vocab.json"), "w"))

    json.dump(report, open(os.path.join(args.models, "report.json"), "w"), indent=1)
    print("done")


if __name__ == "__main__":
    main()
