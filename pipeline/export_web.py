"""Export trained models + lookup tables as compact JSON for the static site.

Usage: python export_web.py models/ out/ raw/ ../web
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import re
import shutil

import lightgbm as lgb
import numpy as np
import pandas as pd

from common import airport_db, pool

R4 = lambda x: None if x is None or (isinstance(x, float) and not np.isfinite(x)) else round(float(x), 4)


def flatten_tree(node, feats):
    """LightGBM tree dict -> parallel arrays. child >= 0: internal node, child < 0: leaf ~child."""
    F, T, D, L, R, C = [], [], [], [], [], []
    V = []

    def walk(n):
        if "split_feature" not in n:
            V.append(float(f"{n['leaf_value']:.9g}"))
            return -len(V)  # == ~(len(V)-1)
        i = len(F)
        F.append(n["split_feature"])
        is_cat = n["decision_type"] == "=="
        mt = {"None": 0, "Zero": 1, "NaN": 2}[n.get("missing_type", "None")]
        D.append((1 if n.get("default_left") else 0) | (mt << 1) | ((1 if is_cat else 0) << 3))
        if is_cat:
            T.append(0.0)
            C.append(sorted(int(x) for x in str(n["threshold"]).split("||")))
        else:
            T.append(float(n["threshold"]))
            C.append(None)
        L.append(None)
        R.append(None)
        L[i] = walk(n["left_child"])
        R[i] = walk(n["right_child"])
        return i

    root = walk(node)
    cats = {str(i): c for i, c in enumerate(C) if c is not None}
    return {"f": F, "t": [float(np.float64(x)) for x in T], "d": D, "l": L, "r": R,
            "v": V, "c": cats, "root": root}


def export_model(path, out):
    b = lgb.Booster(model_file=path)
    dm = b.dump_model()
    feats = dm["feature_names"]
    infos = dm.get("feature_infos", {})
    # numeric features report "[min:max]", categorical ones a list of category codes "a:b:c"
    cat_names = [f for f in feats if isinstance(infos.get(f), dict) and infos[f].get("values")]
    pc = b.pandas_categorical or []
    assert len(pc) == len(cat_names), (cat_names, len(pc))
    vocab = {name: list(map(str, pc[i])) for i, name in enumerate(cat_names)} if pc else {}
    trees = [flatten_tree(t["tree_structure"], feats) for t in dm["tree_info"]]
    obj = {"features": feats, "vocab": vocab, "trees": trees}
    with open(out, "w") as f:
        json.dump(obj, f, separators=(",", ":"))
    return b, obj


def latest_aggs(outdir):
    files = glob.glob(os.path.join(outdir, "agg_*_*.parquet"))
    by = {}
    for f in files:
        m = re.search(r"agg_(.+)_(\d{4}_\d{2})\.parquet", os.path.basename(f))
        by.setdefault(m.group(1), []).append((m.group(2), f))
    return {k: [pd.read_parquet(f) for _, f in sorted(v)[-3:]] for k, v in by.items()}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("models")
    ap.add_argument("data")
    ap.add_argument("raw")
    ap.add_argument("web")
    args = ap.parse_args()
    os.makedirs(os.path.join(args.web, "model"), exist_ok=True)
    os.makedirs(os.path.join(args.web, "data", "flights"), exist_ok=True)

    for name in ("A", "B", "C"):
        p = os.path.join(args.models, f"model_{name}.txt")
        if os.path.exists(p):
            _, obj = export_model(p, os.path.join(args.web, "model", f"{name}.json"))
            print(name, len(obj["trees"]), "trees", os.path.getsize(os.path.join(args.web, "model", f"{name}.json")) // 1024, "KB")

    aggs = latest_aggs(args.data)
    fl = pool(aggs["fl"], ["mkt", "mkt_fl", "origin", "dest"])
    rt = pool(aggs["route"], ["mkt", "origin", "dest"])
    aa = pool(aggs["apt_arr"], ["dest"])
    ad = pool(aggs["apt_dep"], ["origin"])
    mn = pool(aggs["mkt_net"], ["mkt"])
    mh = pool(aggs["mkt_hub_dep"], ["mkt", "origin"])

    # schedules from the most recent month: typical times per flight + all departures per route
    last = sorted(glob.glob(os.path.join(args.raw, "bts_*.parquet")))[-1]
    sch = pd.read_parquet(last, columns=["date", "mkt", "mkt_fl", "op", "origin", "dest", "crs_dep", "crs_arr",
                                         "crs_elapsed", "distance"])
    for c in ["mkt", "op", "origin", "dest"]:
        sch[c] = sch[c].astype(str)
    days = sch["date"].nunique()
    g = sch.groupby(["mkt", "mkt_fl", "origin", "dest"])
    typ = g.agg(crs_dep=("crs_dep", lambda s: int(s.mode().iloc[0])), crs_arr=("crs_arr", lambda s: int(s.mode().iloc[0])),
                block=("crs_elapsed", "median"), dist=("distance", "first"), days=("date", "nunique"),
                op=("op", lambda s: s.mode().iloc[0])).reset_index()
    # weekdays flown (bit 0 = Monday) so a lookup can prefer the route flown on the traveller's weekday
    sch["dowbit"] = 2 ** pd.to_datetime(sch["date"]).dt.dayofweek.astype("int64")
    dow = sch.drop_duplicates(["mkt", "mkt_fl", "origin", "dest", "dowbit"]).groupby(["mkt", "mkt_fl", "origin", "dest"])["dowbit"].sum()
    typ = typ.merge(dow.rename("dow").reset_index(), on=["mkt", "mkt_fl", "origin", "dest"], how="left")
    fl = fl.merge(typ, on=["mkt", "mkt_fl", "origin", "dest"], how="outer")

    by_mkt = {}
    for r in fl.itertuples(index=False):
        k = f"{int(r.mkt_fl)}|{r.origin}|{r.dest}"
        by_mkt.setdefault(r.mkt, {})[k] = [R4(r.n), R4(r.a15), R4(r.a60), R4(r.amean), R4(r.cx), R4(r.d15), R4(r.dmean),
                                           R4(r.dearly), None if pd.isna(r.crs_dep) else int(r.crs_dep),
                                           None if pd.isna(r.crs_arr) else int(r.crs_arr), R4(r.block), R4(r.dist),
                                           None if pd.isna(r.days) else int(r.days), None if pd.isna(r.op) else r.op,
                                           None if pd.isna(r.dow) else int(r.dow)]
    for m, d in by_mkt.items():
        json.dump({"fields": ["n", "a15", "a60", "amean", "cx", "d15", "dmean", "dearly", "crs_dep", "crs_arr",
                              "block", "dist", "days", "op", "dow"], "month": os.path.basename(last)[4:11], "rows": d},
                  open(os.path.join(args.web, "data", "flights", f"{m}.json"), "w"), separators=(",", ":"))

    # routes: stats + list of departure times (local hhmm) operating on >= 25% of days last month
    dep_counts = sch.groupby(["mkt", "origin", "dest", "crs_dep"])["date"].nunique().reset_index()
    dep_counts = dep_counts[dep_counts["date"] >= max(2, days * 0.25)]
    deps = dep_counts.groupby(["mkt", "origin", "dest"])["crs_dep"].apply(lambda s: sorted(int(x) for x in s)).to_dict()
    blk = sch.groupby(["mkt", "origin", "dest"]).agg(block=("crs_elapsed", "median"), dist=("distance", "first"))
    routes = {}
    for r in rt.itertuples(index=False):
        k = f"{r.mkt}|{r.origin}|{r.dest}"
        b = blk.loc[(r.mkt, r.origin, r.dest)] if (r.mkt, r.origin, r.dest) in blk.index else None
        routes[k] = [R4(r.a15), R4(r.a60), R4(r.amean), None if b is None else R4(b["block"]),
                     None if b is None else R4(b["dist"]), deps.get((r.mkt, r.origin, r.dest), [])]
    json.dump({"fields": ["a15", "a60", "amean", "block", "dist", "deps"], "rows": routes},
              open(os.path.join(args.web, "data", "routes.json"), "w"), separators=(",", ":"))

    # airports: US stats + metadata for every airport we may be asked about
    db = airport_db()
    intl = json.load(open(os.path.join(os.path.dirname(__file__), "intl_data.json")))
    apts = {}
    codes = set(aa["dest"]) | set(ad["origin"]) | set(intl["airports"].keys())
    aa_i, ad_i = aa.set_index("dest"), ad.set_index("origin")
    for c in sorted(codes):
        info = db.get(c, {})
        e = {"name": info.get("name"), "city": info.get("city"), "country": info.get("country"), "tz": info.get("tz"),
             "lat": R4(info.get("lat")), "lon": R4(info.get("lon")), "icao": info.get("icao")}
        if c in aa_i.index:
            r = aa_i.loc[c]
            e.update(arr_a15=R4(r["a15"]), arr_a60=R4(r["a60"]), arr_amean=R4(r["amean"]), arr_n=int(r["n"]))
        if c in ad_i.index:
            r = ad_i.loc[c]
            e.update(dep_d15=R4(r["d15"]), dep_dmean=R4(r["dmean"]), dep_cx=R4(r["cx"]), dep_n=int(r["n"]))
        if c in intl["airports"]:
            e["intl"] = intl["airports"][c]
        apts[c] = e
    # every other airport a worldwide flight-number route can name: metadata + region for the regional estimate
    cr = intl.get("country_region", {})
    cs_dir = os.path.join(args.web, "data", "callsigns")
    world = set()
    for f in glob.glob(os.path.join(cs_dir, "*.json")):
        if not f.endswith("index.json"):
            for r in json.load(open(f))["r"].values():
                world.update(r.split("-"))
    for c in sorted(world - set(apts)):
        info = db.get(c)
        if not info or not info.get("tz"):
            continue
        apts[c] = {"name": info.get("name"), "city": info.get("city"), "country": info.get("country"), "tz": info.get("tz"),
                   "lat": R4(info.get("lat")), "lon": R4(info.get("lon")), "icao": info.get("icao")}
        if info.get("country") not in ("US", "PR", "VI", "GU", "AS", "MP"):
            apts[c]["region"] = cr.get(info.get("country"), "AF")
    for c, e in apts.items():
        if "region" not in e and e.get("country") and e["country"] not in ("US", "PR", "VI", "GU", "AS", "MP") and "intl" not in e:
            e["region"] = cr.get(e["country"], "AF")
    json.dump(apts, open(os.path.join(args.web, "data", "airports.json"), "w"), separators=(",", ":"))

    carriers = {r.mkt: {"a15": R4(r.a15), "d15": R4(r.d15), "cx": R4(r.cx), "n": int(r.n)} for r in mn.itertuples()}
    hubdep = {f"{r.mkt}|{r.origin}": [R4(r.d15), R4(r.dearly)] for r in mh.itertuples()}
    json.dump({"carriers": carriers, "intl_carriers": intl.get("carriers", {}), "mkt_hub": hubdep},
              open(os.path.join(args.web, "data", "carriers.json"), "w"), separators=(",", ":"))

    # block-time estimate from distance for flights we have no schedule for (incl. long-haul)
    b = sch.dropna(subset=["crs_elapsed", "distance"])
    coef = np.polyfit(b["distance"], b["crs_elapsed"], 1)
    # cross-airport regressions used to fill delay moments for airports outside BTS
    big_a = aa[aa["n"] >= 2000]
    big_d = ad[ad["n"] >= 2000]
    w_a = np.sqrt(big_a["n"].to_numpy())
    w_d = np.sqrt(big_d["n"].to_numpy())
    moments = {"a60": np.polyfit(big_a["a15"], big_a["a60"], 1, w=w_a)[::-1].tolist(),
               "amean": np.polyfit(big_a["a15"], big_a["amean"], 1, w=w_a)[::-1].tolist(),
               "dmean": np.polyfit(big_d["d15"], big_d["dmean"], 1, w=w_d)[::-1].tolist()}
    # "typical connection" reference values (medians over recent simulated connections)
    pf = sorted(glob.glob(os.path.join(args.data, "pairs_*.parquet")))[-6:]
    pairs = pd.concat([pd.read_parquet(f) for f in pf]) if pf else pd.DataFrame()
    ref_cols = ["mkt_a15", "in_rt_a15", "in_rt_a60", "in_rt_amean", "org_dep_d15", "org_dep_dmean", "hub_arr_a15", "hub_arr_a60",
                "hub_arr_amean", "hub_dep_d15", "hub_dep_dmean", "mkt_hub_d15", "mkt_hub_dearly"]
    reference = {c: R4(pairs[c].median()) for c in ref_cols if c in pairs}
    # the busiest connecting airports, weighted by simulated connections: the "typical airport" comparison
    top = pairs["hub"].astype(str).value_counts().head(15)
    ref_hubs = [[h, round(float(n / top.sum()), 4)] for h, n in top.items()]
    # each airline's own main connecting airports (where its passengers actually connect)
    ref_hubs_by_mkt = {}
    for mk, g in pairs.groupby(pairs["mkt"].astype(str)):
        t = g["hub"].astype(str).value_counts()
        t = t[t >= 0.03 * len(g)].head(8)
        if len(t) >= 2:
            ref_hubs_by_mkt[mk] = [[h, round(float(n / t.sum()), 4)] for h, n in t.items()]
    # curated rules + measured/estimated punctuality (fetch_intl.py) in one file for the site
    idata = json.load(open(os.path.join(os.path.dirname(__file__), "intl_data.json")))
    mp = os.path.join(os.path.dirname(__file__), "intl_measured.json")
    if os.path.exists(mp):
        idata["measured"] = json.load(open(mp))
    json.dump(idata, open(os.path.join(args.web, "data", "intl.json"), "w"), separators=(",", ":"))
    rep = json.load(open(os.path.join(args.models, "report.json"))) if os.path.exists(os.path.join(args.models, "report.json")) else {}
    months = sorted(re.search(r"(\d{4}_\d{2})", f).group(1) for f in glob.glob(os.path.join(args.raw, "bts_*.parquet")))
    # example itinerary for the "Load an example" button: a real Seattle-Chicago-Boston connection
    example = None
    try:
        t = typ[(typ["mkt"] == "UA") & (typ["origin"] == "SEA") & (typ["dest"] == "ORD")
                & (typ["crs_arr"] >= 1000) & (typ["crs_arr"] <= 1800) & (typ["crs_dep"] < typ["crs_arr"])].sort_values("days", ascending=False)
        for r1 in t.itertuples():
            a = (r1.crs_arr // 100) * 60 + r1.crs_arr % 100
            o = typ[(typ["mkt"] == "UA") & (typ["origin"] == "ORD") & (typ["dest"] == "BOS")].copy()
            o["gap"] = (o["crs_dep"] // 100) * 60 + o["crs_dep"] % 100 - a
            o = o[(o["gap"] >= 55) & (o["gap"] <= 95)].sort_values("days", ascending=False)
            if len(o):
                r2 = o.iloc[0]
                hh = lambda v: f"{int(v)//100:02d}:{int(v)%100:02d}"
                example = [dict(carrier="UA", number=str(int(r1.mkt_fl)), origin="SEA", dest="ORD", dep=hh(r1.crs_dep), arr=hh(r1.crs_arr)),
                           dict(carrier="UA", number=str(int(r2.mkt_fl)), origin="ORD", dest="BOS", dep=hh(r2.crs_dep), arr=hh(r2.crs_arr))]
                break
    except Exception as e:  # noqa
        print("example skipped:", e)
    meta = {"example": example, "ref_hubs": ref_hubs, "ref_hubs_by_mkt": ref_hubs_by_mkt, "block_from_dist": [float(coef[0]), float(coef[1])], "moments": moments, "reference": reference, "data_months": [months[0], months[-1]],
            "stats_months": sorted(set(re.search(r"(\d{4}_\d{2})", f).group(1)
                                       for f in glob.glob(os.path.join(args.data, "agg_fl_*.parquet")))),
            "generated": pd.Timestamp.now('UTC').isoformat(), "report": {k: v for k, v in rep.items() if k.startswith(("model_", "baseline_"))}}
    json.dump(meta, open(os.path.join(args.web, "data", "meta.json"), "w"), indent=1)
    print("exported", len(by_mkt), "carriers,", len(routes), "routes,", len(apts), "airports")


if __name__ == "__main__":
    main()
