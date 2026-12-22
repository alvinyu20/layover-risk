"""Per-airport statistics and leaderboards for the Airports pages.

US airports (BTS + IEM weather + the trained model) over the latest 12 months; international hubs from
the curated punctuality/transfer table. Writes web/data/airport_stats.json.

Usage: python airport_stats.py raw/ wx/wx_hourly.parquet out/ models/ ../web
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

import grades
from common import airport_db, prepare_month

MIN_DEP = 3000        # departures in 12 months to get a page (about 8 a day)
MAJOR_DEP = 20000     # "major airport" for leaderboards (about 55 a day)
R = lambda x, n=4: None if x is None or not np.isfinite(x) else round(float(x), n)


def standard_transfer_quantiles(k=10, n=20000, seed=7):
    """Transfer-time quantiles for a 'standard traveller' at a generic airport (mirrors web/js/transfer.js):
    seat unknown, gate not known yet, generic walk, domestic boarding cutoff."""
    rng = np.random.default_rng(seed)
    tri = lambda a, c, b, size: rng.triangular(a, c, b, size)
    u = rng.random(n)
    dep = np.where(u < 0.25, tri(2, 4, 8, n), np.where(u < 0.7, tri(5, 9, 14, n), tri(8, 13, 20, n)))
    g = rng.random(n)
    walk = np.where(g < 0.40, tri(2, 5, 9, n), tri(5, 10, 18, n))
    door = tri(6, 10, 15, n)
    t = np.sort(dep + walk + door)
    return [float(t[int((i + 0.5) / k * n)]) for i in range(k)]


def intl_airports(db, skip):
    """Airport-page entries outside the US data, from intl_data.json and intl_measured.json."""
    out = {}
    intl = json.load(open(os.path.join(os.path.dirname(__file__), "intl_data.json")))
    mp = os.path.join(os.path.dirname(__file__), "intl_measured.json")
    meas = json.load(open(mp))["airports"] if os.path.exists(mp) else {}
    cr = intl.get("country_region", {})
    # curated hubs (transfer rules) plus every airport with measured or EUROCONTROL-based punctuality
    for c in list(intl["airports"]) + [c for c in meas if c not in intl["airports"]]:
        i = intl["airports"].get(c, {})
        info = db.get(c, {})
        if c in skip or not info.get("lat"):
            continue
        ms = meas.get(c)
        a15, d15, src = (ms["a15"], ms["d15"], ms["src"]) if ms else (i["a15"], i["d15"], i["src"])
        out[c] = {"name": info.get("name"), "city": info.get("city"), "country": info.get("country"),
                  "lat": R(info["lat"]), "lon": R(info["lon"]), "us": 0,
                  "arr_ot": R(1 - a15), "dep_ot": R(1 - d15), "src": src,
                  "region": i.get("region") or cr.get(info.get("country"), "AF"),
                  "ot_m": [None if v is None else R(1 - v) for v in ms["a15_m"]] if ms else None,
                  "n_meas": ms.get("n") if ms else None, "curated": bool(i),
                  "xsec": i.get("xsec"), "pp": i.get("pp"), "walk": i.get("walk"), "term": i.get("term"),
                  "precl": i.get("precl", False), "note": i.get("note")}
    return out


def main():
    ap = argparse.ArgumentParser()
    for a in ("raw", "wx", "out", "models", "web"):
        ap.add_argument(a)
    a = ap.parse_args()
    db = airport_db()
    files = sorted(glob.glob(os.path.join(a.raw, "bts_*.parquet")))
    last12, last36 = files[-12:], files[-36:]
    cols = ["date", "mkt", "origin", "dest", "crs_dep", "crs_arr", "crs_elapsed", "dep_delay", "arr_delay", "cancelled",
            "diverted", "div_reached", "div_arr_delay", "taxi_in", "taxi_out", "d_carrier", "d_weather", "d_nas", "d_late_ac"]
    df = pd.concat([pd.read_parquet(f, columns=cols) for f in last12], ignore_index=True)
    for c in ("mkt", "origin", "dest"):
        df[c] = df[c].astype(str)
    df = prepare_month(df)
    period = [re.search(r"(\d{4}_\d{2})", last12[0]).group(1), re.search(r"(\d{4}_\d{2})", last12[-1]).group(1)]

    df["dep_late"] = ((df["dep_delay"] > 15) | (df["cancelled"] == 1)).astype("int8")
    df["arr_late"] = ((df["arr_eff"] > 15) | (df["fail"] == 1)).astype("int8")
    dep_n = df.groupby("origin").size()
    codes = dep_n[dep_n >= MIN_DEP].index.tolist()

    dep = df.groupby("origin").agg(n_dep=("dep_late", "size"), dep_late=("dep_late", "mean"), cx=("cancelled", "mean"),
                                   taxi_out=("taxi_out", "median"))
    arr = df.groupby("dest").agg(n_arr=("arr_late", "size"), arr_late=("arr_late", "mean"), div=("diverted", "mean"),
                                 taxi_in=("taxi_in", "median"))
    late = df[df["arr_eff"] > 15].groupby("dest")["arr_eff"].median()
    df["dep_h"] = (df["crs_dep"].astype("float") // 100).clip(0, 23)
    hour = df.groupby(["origin", "dep_h"]).agg(n=("dep_late", "size"), late=("dep_late", "mean"))
    causes = df[df["arr_eff"] > 15].groupby("dest")[["d_carrier", "d_weather", "d_nas", "d_late_ac"]].sum()
    carriers = df.groupby(["origin", "mkt"]).size()
    routes = df.groupby(["origin", "dest"]).agg(n=("dep_late", "size"), late=("arr_late", "mean"))

    # 36-month arrival punctuality trend
    trend = {}
    months36 = []
    for f in last36:
        ym = re.search(r"(\d{4})_(\d{2})", f).group(0).replace("_", "-")
        months36.append(ym)
        d = pd.read_parquet(f, columns=["dest", "arr_delay", "cancelled", "diverted"])
        d["dest"] = d["dest"].astype(str)
        d["late"] = ((d["arr_delay"] > 15) | (d["cancelled"] == 1) | (d["diverted"] == 1)).astype("int8")
        for c, v in d.groupby("dest")["late"].mean().items():
            trend.setdefault(c, {})[ym] = v
    nat_trend = []
    for f in last36:
        d = pd.read_parquet(f, columns=["arr_delay", "cancelled", "diverted"])
        nat_trend.append(R(((d["arr_delay"] > 15) | (d["cancelled"] == 1) | (d["diverted"] == 1)).mean()))

    # weather climatology over the last 36 months (hours per year)
    wx = pd.read_parquet(a.wx)
    wx["station"] = wx["station"].astype(str)
    w0 = pd.Timestamp(months36[0] + "-01")
    wx = wx[wx["hour"] >= w0]
    years = (wx["hour"].max() - w0).days / 365.25
    wx["m"] = wx["hour"].dt.month
    wx["lowvis"] = (wx["cat"] >= 2).astype("int8")
    wx["gust30"] = (wx["gust"].fillna(0) >= 30).astype("int8")
    clim = wx.groupby("station")[["ts", "lowvis", "snow", "fz", "gust30"]].sum() / years
    clim_m = wx.groupby(["station", "m"])[["ts", "lowvis", "snow"]].sum() / years

    # connection risk index from the model: 60-min layover, standard traveller, no forecast
    Tq = standard_transfer_quantiles()
    bA = lgb.Booster(model_file=os.path.join(a.models, "model_A.txt"))
    feats = bA.feature_name()
    cat_names = [f for f in feats if f in ("hub", "org", "dst", "mkt")]
    pc = bA.pandas_categorical
    pairs = pd.concat([pd.read_parquet(f) for f in sorted(glob.glob(os.path.join(a.out, "pairs_*.parquet")))[-12:]])
    pairs = pairs[pairs["hub"].isin(codes)]
    samp = pairs.sample(frac=1.0, random_state=1).groupby("hub").head(300)
    counts = pairs.groupby("hub").size()
    samp = samp[samp["hub"].map(counts) >= 300].reset_index(drop=True)

    def predict(X):
        X = X[feats].copy()
        for i, c in enumerate(cat_names):
            v = X[c].astype(str)
            X[c] = pd.Categorical(v.where(v.isin(pc[i])), categories=pc[i])
        return bA.predict(X)

    base = samp.copy()
    base["L"] = 60.0
    base["dep_hr_out"] = (base["arr_hr"] + 1) % 24
    for c in [c for c in feats if c[:2] in ("h_", "o_")]:
        base[c] = np.nan
    conn = np.zeros(len(base))
    for t in Tq:
        conn += predict(base.assign(T=t)) / len(Tq)
    conn_idx = pd.Series(conn).groupby(base["hub"]).mean()
    hours = list(range(6, 23, 2))
    conn_hr = {}
    sub = base.groupby("hub").head(120).reset_index(drop=True)
    for h in hours:
        p = np.zeros(len(sub))
        for t in Tq[1::2]:
            p += predict(sub.assign(T=t, arr_hr=float(h), dep_hr_out=float(h + 1))) / len(Tq[1::2])
        for hub, v in pd.Series(p).groupby(sub["hub"]).mean().items():
            conn_hr.setdefault(hub, []).append(R(v))

    out_airports = {}
    for c in codes:
        info = db.get(c, {})
        if not info.get("lat"):
            continue
        hr = [None] * 24
        if c in hour.index.get_level_values(0):
            h = hour.loc[c]
            tot = h["n"].sum()
            for hh, r in h.iterrows():
                if r["n"] >= max(50, 0.01 * tot):
                    hr[int(hh)] = R(r["late"], 3)
        cz = causes.loc[c] if c in causes.index else None
        cz_tot = float(cz.sum()) if cz is not None else 0
        top_c = carriers.loc[c].sort_values(ascending=False) if c in carriers.index.get_level_values(0) else pd.Series(dtype=float)
        rt = routes.loc[c].sort_values("n", ascending=False).head(15) if c in routes.index.get_level_values(0) else None
        e = {
            "name": info.get("name"), "city": info.get("city"), "sub": info.get("subd"), "country": info.get("country"),
            "lat": R(info["lat"]), "lon": R(info["lon"]), "us": 1,
            "n_dep": int(dep.loc[c, "n_dep"]), "n_arr": int(arr.loc[c, "n_arr"]) if c in arr.index else None,
            "dep_ot": R(1 - dep.loc[c, "dep_late"]), "arr_ot": R(1 - arr.loc[c, "arr_late"]) if c in arr.index else None,
            "cx": R(dep.loc[c, "cx"]), "div": R(arr.loc[c, "div"]) if c in arr.index else None,
            "late_med": R(late.get(c), 0), "taxi_out": R(dep.loc[c, "taxi_out"], 0),
            "taxi_in": R(arr.loc[c, "taxi_in"], 0) if c in arr.index else None,
            "hour": hr,
            "trend": [R(trend.get(c, {}).get(m)) for m in months36],
            "causes": None if not cz_tot else {k: R(cz[k] / cz_tot, 3) for k in ["d_carrier", "d_weather", "d_nas", "d_late_ac"]},
            "carriers": [[m, R(v / top_c.sum(), 3)] for m, v in top_c.head(5).items()],
            "routes": [] if rt is None else [[d, int(r["n"]), R(1 - r["late"], 3)] for d, r in rt.iterrows()],
        }
        if c in clim.index:
            e["wx"] = {k: R(clim.loc[c, k], 0) for k in clim.columns}
            e["wx_m"] = {k: [R(clim_m.loc[(c, m), k], 0) if (c, m) in clim_m.index else 0 for m in range(1, 13)]
                         for k in ["ts", "lowvis", "snow"]}
        if c in conn_idx.index:
            e["conn"] = R(conn_idx[c])
            e["conn_hr"] = conn_hr.get(c)
        out_airports[c] = e

    out_airports.update(intl_airports(db, set(out_airports)))

    # leaderboards
    us = pd.DataFrame({c: e for c, e in out_airports.items() if e["us"]}).T
    major = us[us["n_dep"].astype(float) >= MAJOR_DEP]
    def board(frame, col, asc, k=10, fmt=None):
        s = frame[col].dropna().astype(float).sort_values(ascending=asc).head(k)
        return [[c, R(v)] for c, v in s.items()]
    wxs = pd.DataFrame({c: e["wx"] for c, e in out_airports.items() if e.get("wx") and e["us"] and e["n_dep"] >= MAJOR_DEP}).T
    # Europe boards rank measured figures only (published ACI levels and UK CAA), never the estimates
    eu = pd.DataFrame({c: e for c, e in out_airports.items() if not e["us"] and (e.get("src") == "aci2025"
                       or (e.get("src") == "ukcaa" and (e.get("n_meas") or 0) >= 30000))}).T
    boards = {
        "most_punctual": board(major, "arr_ot", False), "least_punctual": board(major, "arr_ot", True),
        "easiest_connect": board(major.dropna(subset=["conn"]), "conn", True),
        "hardest_connect": board(major.dropna(subset=["conn"]), "conn", False),
        "most_cancellations": board(major, "cx", False), "longest_taxi": board(major, "taxi_out", False),
        "busiest": board(major, "n_dep", False),
        "stormiest": [[c, R(v, 0)] for c, v in wxs["ts"].astype(float).sort_values(ascending=False).head(10).items()],
        "foggiest": [[c, R(v, 0)] for c, v in wxs["lowvis"].astype(float).sort_values(ascending=False).head(10).items()],
        "snowiest": [[c, R(v, 0)] for c, v in wxs["snow"].astype(float).sort_values(ascending=False).head(10).items()],
        "europe_best": board(eu, "arr_ot", False, 5), "europe_worst": board(eu, "arr_ot", True, 5),
    }
    nat_hour = df.groupby("dep_h").agg(n=("dep_late", "size"), late=("dep_late", "mean"))
    nat_hour = [R(nat_hour.loc[h, "late"], 3) if h in nat_hour.index and nat_hour.loc[h, "n"] > 2000 else None for h in range(24)]
    airlines = df.groupby("mkt").agg(n=("arr_late", "size"), late=("arr_late", "mean"), cx=("cancelled", "mean"))
    airlines = [[m, int(r["n"]), R(1 - r["late"], 3), R(r["cx"], 4)] for m, r in airlines.sort_values("late").iterrows() if r["n"] > 20000]
    national = {"arr_ot": R(1 - df["arr_late"].mean()), "cx": R(df["cancelled"].mean()), "n": int(len(df)),
                "hour": nat_hour, "trend": nat_trend, "months": months36, "airlines": airlines,
                "conn_median": R(float(np.median([e["conn"] for e in out_airports.values() if e.get("conn") and e["n_dep"] >= MAJOR_DEP])))}

    json.dump({"period": period, "major_min_dep": MAJOR_DEP, "national": national, "boards": boards,
               "airports": out_airports}, open(os.path.join(a.web, "data", "airport_stats.json"), "w"), separators=(",", ":"))
    print(f"{len(out_airports)} airports ({len(us)} US, {len(major)} major); conn index for {len(conn_idx)} hubs")
    grades.build(a.web)
    for k, v in boards.items():
        print(k, v[:5])


if __name__ == "__main__":
    main()
