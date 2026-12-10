"""Download BTS on-time performance data (one month per file) and save a slim parquet.

Primary source: the BTS "Marketing Carrier On-Time Performance (Beginning January 2018)"
pre-zipped monthly files, which carry the marketing carrier + marketing flight number a
passenger actually sees (e.g. UA 5432 operated by SkyWest). Falls back to the reporting
carrier file if the marketing file is unavailable.

Usage: python fetch_bts.py 2023-10 2026-09 --out raw/
"""
from __future__ import annotations

import argparse
import io
import os
import subprocess
import sys
import time
import zipfile

import numpy as np
import pandas as pd

BASE = "https://transtats.bts.gov/PREZIP/"
MKT = "On_Time_Marketing_Carrier_On_Time_Performance_Beginning_January_2018_{y}_{m}.zip"
REP = "On_Time_Reporting_Carrier_On_Time_Performance_1987_present_{y}_{m}.zip"

# standard name -> candidate source column names (first match wins, case-insensitive)
COLS = {
    "date": ["FlightDate"],
    "mkt": ["Marketing_Airline_Network", "IATA_Code_Marketing_Airline", "Reporting_Airline"],
    "mkt_fl": ["Flight_Number_Marketing_Airline", "Flight_Number_Reporting_Airline"],
    "op": ["Operating_Airline", "IATA_Code_Operating_Airline", "Reporting_Airline"],
    "op_fl": ["Flight_Number_Operating_Airline", "Flight_Number_Reporting_Airline"],
    "tail": ["Tail_Number"],
    "origin": ["Origin"],
    "dest": ["Dest"],
    "crs_dep": ["CRSDepTime"],
    "crs_arr": ["CRSArrTime"],
    "dep_delay": ["DepDelay"],
    "arr_delay": ["ArrDelay"],
    "cancelled": ["Cancelled"],
    "ccode": ["CancellationCode"],
    "diverted": ["Diverted"],
    "crs_elapsed": ["CRSElapsedTime"],
    "distance": ["Distance"],
    "taxi_in": ["TaxiIn"],
    "taxi_out": ["TaxiOut"],
    "div_reached": ["DivReachedDest"],
    "div_arr_delay": ["DivArrDelay"],
    "d_carrier": ["CarrierDelay"],
    "d_weather": ["WeatherDelay"],
    "d_nas": ["NASDelay"],
    "d_late_ac": ["LateAircraftDelay"],
}


def download(url: str, dest: str, tries: int = 6) -> bool:
    for i in range(tries):
        r = subprocess.run(
            ["curl", "-sSfL", "--retry", "3", "--max-time", "900", "-A",
             "Mozilla/5.0 (layover-risk-scorer research pipeline)", "-o", dest, url],
            capture_output=True, text=True)
        if r.returncode == 0 and os.path.getsize(dest) > 100_000:
            return True
        print(f"  attempt {i+1} failed: {r.stderr.strip()[:200]}", flush=True)
        time.sleep(10 * (i + 1))
    return False


def slim(csv_bytes: bytes) -> pd.DataFrame:
    head = pd.read_csv(io.BytesIO(csv_bytes), nrows=0).columns
    lower = {c.lower(): c for c in head}
    use, rename = [], {}
    for std, cands in COLS.items():
        for c in cands:
            if c.lower() in lower:
                src = lower[c.lower()]
                if src not in use:
                    use.append(src)
                rename.setdefault(src, []).append(std)
                break
        else:
            print(f"  warning: no column for {std}", flush=True)
    df = pd.read_csv(io.BytesIO(csv_bytes), usecols=use, low_memory=False,
                     dtype={lower.get("tail_number", "Tail_Number"): "string"})
    out = pd.DataFrame(index=df.index)
    for src, stds in rename.items():
        for std in stds:
            out[std] = df[src]
    out["date"] = pd.to_datetime(out["date"]).dt.date.astype("datetime64[ns]")
    for c in ["mkt", "op", "tail", "origin", "dest", "ccode"]:
        if c in out:
            out[c] = out[c].astype("string")
    for c in ["mkt_fl", "op_fl", "crs_dep", "crs_arr"]:
        out[c] = pd.to_numeric(out[c], errors="coerce").astype("Int32")
    for c in ["dep_delay", "arr_delay", "crs_elapsed", "distance", "taxi_in", "taxi_out",
              "div_arr_delay", "d_carrier", "d_weather", "d_nas", "d_late_ac"]:
        if c in out:
            out[c] = pd.to_numeric(out[c], errors="coerce").astype("float32")
    for c in ["cancelled", "diverted", "div_reached"]:
        if c in out:
            out[c] = pd.to_numeric(out[c], errors="coerce").fillna(0).astype("int8")
    return out


def months(a: str, b: str):
    y, m = map(int, a.split("-"))
    y2, m2 = map(int, b.split("-"))
    while (y, m) <= (y2, m2):
        yield y, m
        m += 1
        if m == 13:
            y, m = y + 1, 1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("start")
    ap.add_argument("end")
    ap.add_argument("--out", default="raw")
    ap.add_argument("--skip-existing", action="store_true")
    ap.add_argument("--zips", help="convert already-downloaded BTS zip files from this folder instead of downloading")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    failed = []
    for y, m in months(args.start, args.end):
        target = os.path.join(args.out, f"bts_{y}_{m:02d}.parquet")
        if args.skip_existing and os.path.exists(target):
            print(f"{y}-{m:02d}: exists", flush=True)
            continue
        ok = False
        for tmpl, kind in ((MKT, "marketing"), (REP, "reporting")):
            name = tmpl.format(y=y, m=m)
            if args.zips:
                src = os.path.join(args.zips, name)
                if not os.path.exists(src):
                    continue
                print(f"{y}-{m:02d}: converting {kind} file", flush=True)
            else:
                src = "/tmp/bts.zip"
                print(f"{y}-{m:02d}: fetching {kind} file", flush=True)
                if not download(BASE + name, src):
                    continue
            with zipfile.ZipFile(src) as z:
                name = [n for n in z.namelist() if n.lower().endswith(".csv")][0]
                df = slim(z.read(name))
            df["src"] = kind
            df.to_parquet(target, index=False, compression="zstd")
            print(f"  rows={len(df):,} cols={len(df.columns)} -> {target} "
                  f"({os.path.getsize(target)/1e6:.1f} MB)", flush=True)
            ok = True
            break
        if not ok:
            failed.append(f"{y}-{m:02d}")
    if failed:
        print("FAILED months:", failed)
        sys.exit(1 if len(failed) > 2 else 0)


if __name__ == "__main__":
    main()
