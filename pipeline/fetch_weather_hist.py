"""Download historical hourly airport weather (METAR) from the Iowa Environmental Mesonet
for every airport present in the BTS data, and reduce it to hourly operational features.

Features per station per UTC hour (worst conditions observed in that hour):
  vis   - min visibility (statute miles)
  ceil  - min ceiling (ft AGL; lowest BKN/OVC/VV layer; 99999 if none)
  cat   - flight category 0=VFR 1=MVFR 2=IFR 3=LIFR
  ts    - thunderstorm reported (TS in present weather)
  snow  - snow / ice pellets / snow grains
  fz    - freezing precipitation or fog
  hvy   - heavy precipitation (+)
  gust  - max gust (kt), wind - max sustained wind (kt)

Usage: python fetch_weather_hist.py raw/ 2023-10-01 2026-10-01 --out wx/
"""
from __future__ import annotations

import argparse
import glob
import io
import os
import subprocess
import time

import numpy as np
import pandas as pd

URL = ("https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py?station={st}"
       "&data=vsby&data=sknt&data=gust&data=skyc1&data=skyc2&data=skyc3&data=skyc4"
       "&data=skyl1&data=skyl2&data=skyl3&data=skyl4&data=wxcodes"
       "&year1={y1}&month1={m1}&day1={d1}&year2={y2}&month2={m2}&day2={d2}"
       "&tz=Etc%2FUTC&format=onlycomma&latlon=no&elev=no&missing=empty&trace=empty"
       "&direct=no&report_type=3&report_type=4")


def fetch(st, a, b, tries=5):
    url = URL.format(st=st, y1=a.year, m1=a.month, d1=a.day, y2=b.year, m2=b.month, d2=b.day)
    for i in range(tries):
        r = subprocess.run(["curl", "-sS", "--max-time", "600", url], capture_output=True)
        if r.returncode == 0 and r.stdout[:7] == b"station":
            return pd.read_csv(io.BytesIO(r.stdout), low_memory=False)
        time.sleep(15 * (i + 1))
    return None


def ceiling(df):
    ceil = np.full(len(df), 99999.0)
    for k in range(1, 5):
        c = df.get(f"skyc{k}")
        h = pd.to_numeric(df.get(f"skyl{k}"), errors="coerce")
        if c is None:
            continue
        m = c.isin(["BKN", "OVC", "VV "]) | c.astype(str).str.strip().isin(["BKN", "OVC", "VV"])
        ceil = np.where(m & h.notna(), np.minimum(ceil, h.fillna(99999)), ceil)
    return ceil


def reduce_hourly(df):
    df = df.copy()
    df["valid"] = pd.to_datetime(df["valid"], errors="coerce")
    df = df.dropna(subset=["valid"])
    df["hour"] = df["valid"].dt.floor("h")
    df["vis"] = pd.to_numeric(df["vsby"], errors="coerce")
    df["ceil"] = ceiling(df)
    wx = df["wxcodes"].fillna("").astype(str)
    df["ts"] = wx.str.contains("TS").astype("int8")
    df["snow"] = wx.str.contains(r"SN|PL|SG|GS", regex=True).astype("int8")
    df["fz"] = wx.str.contains("FZ").astype("int8")
    df["hvy"] = wx.str.contains(r"\+", regex=True).astype("int8")
    df["gust"] = pd.to_numeric(df["gust"], errors="coerce")
    df["wind"] = pd.to_numeric(df["sknt"], errors="coerce")
    g = df.groupby("hour").agg(vis=("vis", "min"), ceil=("ceil", "min"), ts=("ts", "max"),
                               snow=("snow", "max"), fz=("fz", "max"), hvy=("hvy", "max"),
                               gust=("gust", "max"), wind=("wind", "max"))
    vis = g["vis"].fillna(10)
    c = g["ceil"]
    cat = np.select([(c < 500) | (vis < 1), (c < 1000) | (vis < 3), (c <= 3000) | (vis <= 5)],
                    [3, 2, 1], 0)
    g["cat"] = cat.astype("int8")
    g = g.reset_index()
    g["vis"] = g["vis"].astype("float32")
    g["ceil"] = g["ceil"].astype("float32")
    g["gust"] = g["gust"].astype("float32")
    g["wind"] = g["wind"].astype("float32")
    return g


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("raw")
    ap.add_argument("start")
    ap.add_argument("end")
    ap.add_argument("--out", default="wx")
    ap.add_argument("--min-flights", type=int, default=3000)
    ap.add_argument("--existing", help="previous wx_hourly.parquet; only missing periods are fetched")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    counts = None
    for f in sorted(glob.glob(os.path.join(args.raw, "bts_*.parquet"))):
        d = pd.read_parquet(f, columns=["origin"])
        c = d["origin"].value_counts()
        counts = c if counts is None else counts.add(c, fill_value=0)
    stations = counts[counts >= args.min_flights].index.tolist()
    print(f"{len(stations)} stations", flush=True)
    import airportsdata
    ap_db = airportsdata.load("IATA")
    a, b = pd.Timestamp(args.start), pd.Timestamp(args.end)
    frames, missing = [], []
    have_until = {}
    if args.existing and os.path.exists(args.existing):
        old = pd.read_parquet(args.existing)
        old["station"] = old["station"].astype(str)
        old = old[old["hour"] >= a]
        frames.append(old)
        have_until = old.groupby("station")["hour"].max().to_dict()
        print(f"existing: {len(old):,} rows for {len(have_until)} stations", flush=True)
    for i, st in enumerate(sorted(stations)):
        a_st = a
        if st in have_until:
            if have_until[st] >= b - pd.Timedelta(hours=3):
                continue  # already complete up to the end of the window
            a_st = max(a, (have_until[st] - pd.Timedelta(days=1)).normalize())
        info = ap_db.get(st, {})
        ids = [x for x in [info.get("lid"), st, info.get("icao")] if x]
        got = None
        for sid in dict.fromkeys(ids):
            raw = fetch(sid, a_st, b)
            if raw is not None and len(raw) > 20:
                got = raw
                break
        if got is None:
            missing.append(st)
            print(f"[{i+1}/{len(stations)}] {st}: no data", flush=True)
            continue
        h = reduce_hourly(got)
        h.insert(0, "station", st)
        frames.append(h)
        print(f"[{i+1}/{len(stations)}] {st}: {len(got):,} obs -> {len(h):,} hours", flush=True)
        time.sleep(1.0)
    out = pd.concat(frames, ignore_index=True)
    out["station"] = out["station"].astype(str)
    out = out.drop_duplicates(["station", "hour"], keep="last").sort_values(["station", "hour"])
    out["station"] = out["station"].astype("category")
    out.to_parquet(os.path.join(args.out, "wx_hourly.parquet"), index=False, compression="zstd")
    print("missing:", missing)


if __name__ == "__main__":
    main()
