"""Build the training/evaluation dataset of simulated connections from BTS data.

For every month M (with 3 months of history before it) we:
  1. take inbound flights arriving at airport H and pair each with up to K real outbound
     flights of the same marketing network departing H 25-330 minutes later (not back to
     the inbound's origin, not the same aircraft);
  2. attach features known *before* the travel month: trailing 3-month on-time statistics
     for the specific flight numbers, route, airports and carrier; calendar/time features;
     and hourly airport weather (randomly masked so the model also learns the no-forecast case);
  3. draw a passenger "required connection time" T ~ U(5, min(240, L + 60)) min and label the connection
     as failed if the inbound was cancelled/diverted-without-arrival, or if
        (inbound arrival delay) - (outbound departure delay) > layover - T.
     The model therefore learns P(X > L - T | features), a full survival curve in T, so the
     browser can integrate over each traveller's own transfer-time distribution.

Also emits outbound-departure rows to model the separate risk that the onward flight is
cancelled.

Usage: python build_dataset.py raw/ wx/wx_hourly.parquet out/ [--frac 0.5] [--k 2]
"""
from __future__ import annotations

import argparse
import glob
import os
import re

import numpy as np
import pandas as pd

from common import holiday_distance, month_aggregates, pool, prepare_month

RNG = np.random.default_rng(20261210)
L_MIN, L_MAX = 25, 330
T_MIN, T_MAX = 5, 240
WX_COLS = ["cat", "ts", "snow", "fz", "gust"]


def load_month(path):
    df = pd.read_parquet(path)
    for c in ["mkt", "origin", "dest", "tail"]:
        df[c] = df[c].astype(str)
    return prepare_month(df)


def wx_index(wx_path):
    if not wx_path or not os.path.exists(wx_path):
        return None
    wx = pd.read_parquet(wx_path)
    wx["station"] = wx["station"].astype(str)
    out = {}
    for st, g in wx.groupby("station"):
        g = g.set_index("hour").sort_index()
        g = g[~g.index.duplicated()]
        full = pd.date_range(g.index.min(), g.index.max(), freq="h")
        g = g.reindex(full)
        r = g[WX_COLS].rolling(3, center=True, min_periods=1).max()  # worst within +-1h
        r["gust"] = r["gust"].fillna(0)
        out[st] = r.astype("float32")
    return out


def attach_wx(df, wxi, station_col, time_col, prefix):
    cols = [f"{prefix}_{c}" for c in WX_COLS]
    res = pd.DataFrame(np.nan, index=df.index, columns=cols, dtype="float32")
    if wxi is None:
        return res
    hrs = df[time_col].dt.floor("h")
    for st, idx in df.groupby(station_col).groups.items():
        tab = wxi.get(st)
        if tab is None:
            continue
        v = tab.reindex(hrs.loc[idx].values)
        res.loc[idx, cols] = v.values
    return res


def sample_pairs(m: pd.DataFrame, frac: float, k: int) -> pd.DataFrame:
    """Return DataFrame of (i, o) row-position pairs."""
    m = m.reset_index(drop=True)
    tmin = (m["dep_utc"].astype("int64") // 60_000_000_000).to_numpy()
    amin = (m["arr_utc"].astype("int64") // 60_000_000_000).to_numpy()
    inbound_keep = RNG.random(len(m)) < frac
    out_groups = {key: np.asarray(idx) for key, idx in m.groupby(["mkt", "origin"]).groups.items()}
    pi, po = [], []
    for key, iidx in m[inbound_keep].groupby(["mkt", "dest"]).groups.items():
        oidx = out_groups.get(key)
        if oidx is None:
            continue
        iidx = np.asarray(iidx)
        order = np.argsort(tmin[oidx], kind="stable")
        oidx = oidx[order]
        ot = tmin[oidx]
        it = amin[iidx]
        lo = np.searchsorted(ot, it + L_MIN, "left")
        hi = np.searchsorted(ot, it + L_MAX, "right")
        cnt = hi - lo
        ok = cnt > 0
        if not ok.any():
            continue
        iidx, lo, cnt = iidx[ok], lo[ok], cnt[ok]
        draws = 3 * k
        pick = lo[:, None] + (RNG.random((len(iidx), draws)) * cnt[:, None]).astype(int)
        pi.append(np.repeat(iidx, draws))
        po.append(oidx[pick.ravel()])
    if not pi:
        return pd.DataFrame(columns=["i", "o"])
    p = pd.DataFrame({"i": np.concatenate(pi), "o": np.concatenate(po)})
    p = p.drop_duplicates()
    org = m["origin"].to_numpy()
    dst = m["dest"].to_numpy()
    tail = m["tail"].to_numpy()
    same_ac = (tail[p["i"]] == tail[p["o"]]) & (tail[p["i"]] != "nan") & (tail[p["i"]] != "<NA>")
    back = org[p["i"]] == dst[p["o"]]
    p["same_ac"] = same_ac
    p = p[~back]
    p = p.sample(frac=1.0, random_state=int(RNG.integers(1 << 30)))
    p = p[~p["same_ac"]].groupby("i", sort=False).head(k)
    return p.reset_index(drop=True)


def stat_features(df, stats, key_cols, name, cols, prefix):
    tab = stats[name]
    r = df[key_cols].merge(tab[key_cols + cols], on=key_cols, how="left")
    r = r[cols]
    r.columns = [f"{prefix}_{c}" for c in cols]
    r.index = df.index
    return r


def build_month(cur, hist_aggs, wxi, frac, k):
    stats = {
        "fl": pool([a["fl"] for a in hist_aggs], ["mkt", "mkt_fl", "origin", "dest"]),
        "route": pool([a["route"] for a in hist_aggs], ["mkt", "origin", "dest"]),
        "apt_arr": pool([a["apt_arr"] for a in hist_aggs], ["dest"]),
        "apt_dep": pool([a["apt_dep"] for a in hist_aggs], ["origin"]),
        "mkt_net": pool([a["mkt_net"] for a in hist_aggs], ["mkt"]),
        "mkt_hub_dep": pool([a["mkt_hub_dep"] for a in hist_aggs], ["mkt", "origin"]),
    }
    cur = cur.reset_index(drop=True)
    pairs = sample_pairs(cur, frac, k)
    I = cur.loc[pairs["i"].to_numpy()].reset_index(drop=True)
    O = cur.loc[pairs["o"].to_numpy()].reset_index(drop=True)
    O_ok = O["cancelled"].to_numpy() == 0  # onward-flight cancellation is modelled separately

    f = pd.DataFrame(index=I.index)
    f["date"] = I["date"]
    f["hub"] = I["dest"]
    f["org"] = I["origin"]
    f["dst"] = O["dest"]
    f["mkt"] = I["mkt"]
    f["month"] = I["date"].dt.month.astype("int8")
    f["dow"] = I["date"].dt.dayofweek.astype("int8")
    f["hol"] = holiday_distance(I["date"])
    f["arr_hr"] = I["arr_hr"]
    L = ((O["dep_utc"] - I["arr_utc"]).dt.total_seconds() / 60).astype("float32")
    f["L"] = L
    f["dep_hr_out"] = O["dep_hr"]
    f["block_in"] = I["crs_elapsed"].astype("float32")
    f["dist_in"] = I["distance"].astype("float32")
    f["block_out"] = O["crs_elapsed"].astype("float32")

    # identifiers for the flight-level lookups
    I_key = I[["mkt", "mkt_fl", "origin", "dest"]]
    O_key = O[["mkt", "mkt_fl", "origin", "dest"]]
    parts = [
        stat_features(I_key, stats, ["mkt", "mkt_fl", "origin", "dest"], "fl",
                      ["n", "a15", "a60", "amean", "cx"], "in_fl"),
        stat_features(I_key, stats, ["mkt", "origin", "dest"], "route", ["a15", "a60", "amean"], "in_rt"),
        stat_features(O_key, stats, ["mkt", "mkt_fl", "origin", "dest"], "fl",
                      ["n", "d15", "dmean", "dearly", "cx"], "out_fl"),
        stat_features(I.rename(columns={})[["dest"]], stats, ["dest"], "apt_arr", ["a15", "a60", "amean"], "hub_arr"),
        stat_features(O[["origin"]], stats, ["origin"], "apt_dep", ["d15", "dmean"], "hub_dep"),
        stat_features(I[["origin"]], stats, ["origin"], "apt_dep", ["d15", "dmean"], "org_dep"),
        stat_features(I[["mkt"]], stats, ["mkt"], "mkt_net", ["a15", "d15"], "mkt"),
        stat_features(O[["mkt", "origin"]], stats, ["mkt", "origin"], "mkt_hub_dep", ["d15", "dearly"], "mkt_hub"),
    ]
    f = pd.concat([f] + parts, axis=1)

    # weather at the hub around scheduled arrival, and at the inbound origin around departure
    f = pd.concat([f,
                   attach_wx(I, wxi, "dest", "arr_utc", "h"),
                   attach_wx(I, wxi, "origin", "dep_utc", "o")], axis=1)
    mask = RNG.random(len(f)) < 0.5
    f.loc[mask, [c for c in f.columns if c[:2] in ("h_", "o_")]] = np.nan
    f["wx_known"] = f["h_cat"].notna().astype("int8")

    # outcome
    X = (I["arr_eff"] - O["dep_delay"]).astype("float32")
    f["X"] = X
    f["in_fail"] = I["fail"].to_numpy()
    # required transfer time: uniform from T_MIN up to 60 min beyond the layover (cases needing even more
    # time are near-certain misses and only dilute training; the browser clamps to this range)
    T = (T_MIN + RNG.random(len(f)) * (np.minimum(T_MAX, L.to_numpy() + 60) - T_MIN)).astype("float32")
    f["T"] = T
    f["y"] = ((f["in_fail"] == 1) | (X > (L - T))).astype("int8")
    f = f[O_ok & (f["in_fail"].eq(1) | X.notna()).to_numpy()]

    # onward-flight cancellation rows
    d = cur.sample(frac=min(1.0, frac * 0.6), random_state=int(RNG.integers(1 << 30))).reset_index(drop=True)
    c = pd.DataFrame(index=d.index)
    c["date"] = d["date"]
    c["hub"] = d["origin"]
    c["dst"] = d["dest"]
    c["mkt"] = d["mkt"]
    c["month"] = d["date"].dt.month.astype("int8")
    c["dow"] = d["date"].dt.dayofweek.astype("int8")
    c["hol"] = holiday_distance(d["date"])
    c["dep_hr_out"] = d["dep_hr"]
    c["block_out"] = d["crs_elapsed"].astype("float32")
    dk = d[["mkt", "mkt_fl", "origin", "dest"]]
    c = pd.concat([c,
                   stat_features(dk, stats, ["mkt", "mkt_fl", "origin", "dest"], "fl", ["n", "d15", "cx"], "out_fl"),
                   stat_features(d[["origin"]], stats, ["origin"], "apt_dep", ["d15", "cx"], "hub_dep"),
                   stat_features(d[["mkt"]], stats, ["mkt"], "mkt_net", ["cx"], "mkt"),
                   attach_wx(d, wxi, "origin", "dep_utc", "h")], axis=1)
    mask = RNG.random(len(c)) < 0.5
    c.loc[mask, [x for x in c.columns if x.startswith("h_")]] = np.nan
    c["y"] = d["cancelled"].astype("int8")
    return f, c


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("raw")
    ap.add_argument("wx")
    ap.add_argument("out")
    ap.add_argument("--frac", type=float, default=0.5)
    ap.add_argument("--k", type=int, default=2)
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    files = sorted(glob.glob(os.path.join(args.raw, "bts_*.parquet")))
    wxi = wx_index(args.wx)
    aggs = []
    for i, f in enumerate(files):
        ym = re.search(r"(\d{4})_(\d{2})", f).group(0)
        cur = load_month(f)
        if len(aggs) >= 3:
            pairs, canc = build_month(cur, aggs[-3:], wxi, args.frac, args.k)
            pairs.to_parquet(os.path.join(args.out, f"pairs_{ym}.parquet"), index=False)
            canc.to_parquet(os.path.join(args.out, f"canc_{ym}.parquet"), index=False)
            import resource, time
            rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024
            print(f"{ym}: flights={len(cur):,} pairs={len(pairs):,} miss_rate={pairs['y'].mean():.3f} "
                  f"canc_rows={len(canc):,} peak_mem={rss:,.0f}MB t={time.strftime('%H:%M:%S')}", flush=True)
        aggs.append(month_aggregates(cur))
        # persist the latest aggregates for the web export
        if i >= len(files) - 3:
            for k_, v in aggs[-1].items():
                v.to_parquet(os.path.join(args.out, f"agg_{k_}_{ym}.parquet"), index=False)


if __name__ == "__main__":
    main()
