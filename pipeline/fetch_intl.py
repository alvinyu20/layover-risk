"""Measured and estimated punctuality for airports outside the BTS data.

Sources (all free, official, monthly):
  ukcaa  UK Civil Aviation Authority punctuality statistics: every scheduled flight at 25 UK airports,
         by airport, route, airline and direction, in delay bands. Converted exactly to the training
         definitions: a15 = (arrived >15 min late + cancelled) / scheduled arrivals,
                      d15 = departed >15 min late / departures operated.
  euro   EUROCONTROL Performance Review Unit, "Total pre-departure delays by airport, all causes"
         (daily departures and delay minutes for ~330 European airports). Average delay per departure
         maps to d15/a15 through a logit-linear fit; see docs/METHODOLOGY.md for the validation:
           d15 fitted on UK airport-months (r = 0.97), tested on 23 continental hubs against ACI
           EUROPE 2025: mean error 2.5 points (regional average: 5.9).
           a15 fitted on the continental hubs, leave-one-airport-out error 2.1 points (regional: 3.2).
         For hubs with a published ACI 2025 level we keep that level and only take each airport's own
         month-by-month shape from EUROCONTROL.

Writes pipeline/intl_measured.json:
  {"generated", "period", "fits", "airports": {IATA: {"src", "a15", "d15", "a15_m": [12], "d15_m": [12], "n"}}}
  *_m are by calendar month (Jan..Dec) over the latest 12 months available.

usage: python fetch_intl.py <work dir> [--euro-xlsx path] [--caa-dir dir]
"""
import argparse, glob, html, json, os, re, subprocess, sys, time
import numpy as np
import pandas as pd
import airportsdata

UA = "Mozilla/5.0 (layover-risk; +https://github.com/alvinyu20/layover-risk)"
CAA_YEAR = "https://www.caa.co.uk/data-and-analysis/uk-aviation-market/flight-punctuality/uk-flight-punctuality-statistics/{y}/"
EURO_XLSX = "https://www.eurocontrol.int/performance/data/download/xls/All_Pre-Departure_Delay.xlsx"
UK = {"ABERDEEN": "ABZ", "BELFAST CITY (GEORGE BEST)": "BHD", "BELFAST INTERNATIONAL": "BFS", "BIRMINGHAM": "BHX", "BOURNEMOUTH": "BOH",
      "BRISTOL": "BRS", "CARDIFF WALES": "CWL", "EAST MIDLANDS INTERNATIONAL": "EMA", "EDINBURGH": "EDI", "EXETER": "EXT", "GLASGOW": "GLA",
      "ISLE OF MAN": "IOM", "JERSEY": "JER", "LEEDS BRADFORD": "LBA", "LIVERPOOL (JOHN LENNON)": "LPL", "GATWICK": "LGW", "HEATHROW": "LHR",
      "LONDON CITY": "LCY", "LUTON": "LTN", "STANSTED": "STN", "MANCHESTER": "MAN", "NEWCASTLE": "NCL", "SOUTHAMPTON": "SOU",
      "SOUTHEND": "SEN", "TEESSIDE INTERNATIONAL AIRPORT": "MME"}
BANDS = ["flights_between_16_and_30_minutes_late_percent", "flights_between_31_and_60_minutes_late_percent",
         "flights_between_61_and_120_minutes_late_percent", "flights_between_121_and_180_minutes_late_percent",
         "flights_between_181_and_360_minutes_late_percent", "flights_more_than_360_minutes_late_percent"]
lg = lambda p: np.log(p / (1 - p))
il = lambda z: 1 / (1 + np.exp(-z))
R4 = lambda x: None if x is None or not np.isfinite(x) else round(float(x), 4)


def get(url, out):
    subprocess.run(["curl", "-sfL", "--retry", "3", "-A", UA, "-o", out, url], check=True)
    time.sleep(1)


# ---------------------------------------------------------------- UK CAA
def caa(work, months=12):
    d = os.path.join(work, "caa")
    os.makedirs(d, exist_ok=True)
    links = {}
    this_year = pd.Timestamp.today().year
    for y in (this_year, this_year - 1):
        p = os.path.join(d, f"p{y}.html")
        try:
            get(CAA_YEAR.format(y=y), p)
        except subprocess.CalledProcessError:
            continue
        for h, t in re.findall(r'<a[^>]+href="(/Documents/Download/[^"]+)"[^>]*>(.*?)</a>', open(p, encoding="utf-8", errors="replace").read(), re.S):
            t = re.sub(r"<[^>]+>", "", html.unescape(t)).strip()
            m = re.match(r"(20\d{4}) Punctuality Statistics Full Analysis Arrival Departure", t)
            if m:
                links[m.group(1)] = "https://www.caa.co.uk" + h
    want = sorted(links)[-months:]
    frames = []
    for ym in want:
        f = os.path.join(d, f"{ym}.csv")
        if not os.path.exists(f):
            get(links[ym], f)
        x = pd.read_csv(f, encoding="utf-8-sig")
        x = x[x.scheduled_charter == "S"]
        x["late15"] = x.number_flights_matched * x[BANDS].sum(axis=1) / 100
        frames.append(x.groupby(["reporting_period", "reporting_airport", "arrival_departure"])[
            ["number_flights_matched", "number_flights_cancelled", "late15"]].sum().reset_index())
    u = pd.concat(frames)
    u["iata"] = u.reporting_airport.map(UK)
    u["month"] = u.reporting_period.astype(int) % 100
    out = {}
    for c, g in u.dropna(subset=["iata"]).groupby("iata"):
        A, D = g[g.arrival_departure == "A"], g[g.arrival_departure == "D"]
        sched = A.number_flights_matched + A.number_flights_cancelled
        a15_m, d15_m = [None] * 12, [None] * 12
        for r in A.itertuples():
            s = r.number_flights_matched + r.number_flights_cancelled
            if s >= 200:
                a15_m[r.month - 1] = R4((r.late15 + r.number_flights_cancelled) / s)
        for r in D.itertuples():
            if r.number_flights_matched >= 200:
                d15_m[r.month - 1] = R4(r.late15 / r.number_flights_matched)
        n = int(sched.sum())
        if n < 2000:
            continue
        out[c] = {"src": "ukcaa", "a15": R4((A.late15.sum() + A.number_flights_cancelled.sum()) / n),
                  "d15": R4(D.late15.sum() / max(1, D.number_flights_matched.sum())), "a15_m": a15_m, "d15_m": d15_m, "n": n}
    period = f"{want[0][:4]}-{want[0][4:]}..{want[-1][:4]}-{want[-1][4:]}"
    print(f"UK CAA: {len(out)} airports, {period}")
    return out, period, u


# ---------------------------------------------------------------- EUROCONTROL
def euro(work, xlsx=None):
    p = os.path.join(work, "euro_predep.parquet")
    if not os.path.exists(p):
        if not xlsx:
            xlsx = os.path.join(work, "All_Pre-Departure_Delay.xlsx")
            get(EURO_XLSX, xlsx)
        e = pd.read_excel(xlsx, "DATA", usecols=["YEAR", "MONTH_NUM", "APT_ICAO", "FLT_DEP_IFR_2", "DLY_ALL_PRE_2"], engine="openpyxl")
        e.to_parquet(p)
    e = pd.read_parquet(p)
    e["ym"] = e.YEAR.astype(int) * 100 + e.MONTH_NUM.astype(int)
    m = e.groupby(["APT_ICAO", "ym"])[["FLT_DEP_IFR_2", "DLY_ALL_PRE_2"]].sum().reset_index()
    m["avgdly"] = m.DLY_ALL_PRE_2 / m.FLT_DEP_IFR_2.replace(0, np.nan)
    return m


def fit(x, y, w=None):
    b, a = np.polyfit(np.log(x), lg(np.clip(y, 0.01, 0.99)), 1, w=None if w is None else np.sqrt(w))
    return float(a), float(b)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("work")
    ap.add_argument("--euro-xlsx")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "intl_measured.json"))
    args = ap.parse_args()
    os.makedirs(args.work, exist_ok=True)
    icao = {v["iata"]: k for k, v in airportsdata.load("ICAO").items() if v["iata"]}
    iata_of = {k: v["iata"] for k, v in airportsdata.load("ICAO").items() if v["iata"]}
    intl = json.load(open(os.path.join(os.path.dirname(__file__), "intl_data.json")))

    uk, uk_period, ukraw = caa(args.work)
    em = euro(args.work, args.euro_xlsx)
    last = int(em.ym.max())
    first = (pd.Timestamp(f"{last // 100}-{last % 100:02d}-01") - pd.DateOffset(months=11))
    first = first.year * 100 + first.month
    win = em[(em.ym >= first) & (em.ym <= last)].copy()
    win["month"] = win.ym % 100

    # d15 mapping: UK airport-months where both sources exist (same months)
    ukm = ukraw[ukraw.arrival_departure == "D"].copy()
    ukm["d15"] = ukm.late15 / ukm.number_flights_matched
    ukm["icao"] = ukm.iata.map(icao)
    ukm["ym"] = ukm.reporting_period.astype(int)
    pairs = ukm.merge(em, left_on=["icao", "ym"], right_on=["APT_ICAO", "ym"]).dropna(subset=["avgdly"])
    pairs = pairs[(pairs.number_flights_matched >= 300) & (pairs.FLT_DEP_IFR_2 >= 300)]
    fd = fit(pairs.avgdly.values, pairs.d15.values, pairs.number_flights_matched.values)
    # a15 mapping: continental hubs with a published ACI annual level, against the same calendar year
    yr = em[(em.ym // 100) == 2025].groupby("APT_ICAO")[["FLT_DEP_IFR_2", "DLY_ALL_PRE_2"]].sum()
    yr["avgdly"] = yr.DLY_ALL_PRE_2 / yr.FLT_DEP_IFR_2
    cont = [(c, yr.loc[icao[c], "avgdly"], a["a15"]) for c, a in intl["airports"].items()
            if a.get("src") == "aci2025" and a.get("region") != "UK" and icao.get(c) in yr.index and yr.loc[icao[c], "FLT_DEP_IFR_2"] > 2000]
    fa = fit(np.array([x[1] for x in cont]), np.array([x[2] for x in cont]))
    print(f"fits: d15 logit = {fd[0]:.3f} + {fd[1]:.3f} ln(delay) on {len(pairs)} UK airport-months; "
          f"a15 logit = {fa[0]:.3f} + {fa[1]:.3f} ln(delay) on {len(cont)} hubs")

    out = dict(uk)
    n_est = n_shape = 0
    for ic, g in win.groupby("APT_ICAO"):
        c = iata_of.get(ic)
        if not c or c in out or g.FLT_DEP_IFR_2.sum() < 3000:
            continue
        g = g[g.FLT_DEP_IFR_2 >= 100]
        ad_m = {int(r.month): r.avgdly for r in g.itertuples() if np.isfinite(r.avgdly) and r.avgdly > 0}
        if len(ad_m) < 10:
            continue
        ad = (g.DLY_ALL_PRE_2.sum() / g.FLT_DEP_IFR_2.sum())
        pd15 = lambda x: il(fd[0] + fd[1] * np.log(x))
        pa15 = lambda x: il(fa[0] + fa[1] * np.log(x))
        pub = intl["airports"].get(c)
        if pub and pub.get("src") == "aci2025":
            # keep the published level, take the airport's own seasonal shape (odds ratio vs its year)
            shape = lambda lev, f, x: il(lg(lev) + lg(f(x)) - lg(f(ad)))
            e = {"src": "aci2025", "a15": pub["a15"], "d15": pub["d15"],
                 "a15_m": [R4(shape(pub["a15"], pa15, ad_m[m])) if m in ad_m else None for m in range(1, 13)],
                 "d15_m": [R4(shape(pub["d15"], pd15, ad_m[m])) if m in ad_m else None for m in range(1, 13)]}
            n_shape += 1
        else:
            e = {"src": "euro", "a15": R4(pa15(ad)), "d15": R4(pd15(ad)),
                 "a15_m": [R4(pa15(ad_m[m])) if m in ad_m else None for m in range(1, 13)],
                 "d15_m": [R4(pd15(ad_m[m])) if m in ad_m else None for m in range(1, 13)]}
            n_est += 1
        e["n"] = int(g.FLT_DEP_IFR_2.sum())
        out[c] = e
    period_e = f"{first // 100}-{first % 100:02d}..{last // 100}-{last % 100:02d}"
    print(f"EUROCONTROL: {n_shape} published hubs given their own seasonality, {n_est} airports estimated, {period_e}")
    res = {"generated": pd.Timestamp.now("UTC").strftime("%Y-%m-%d"), "period": {"ukcaa": uk_period, "euro": period_e},
           "fits": {"d15": fd, "a15": fa, "n_d15": int(len(pairs)), "n_a15": len(cont)}, "airports": dict(sorted(out.items()))}
    json.dump(res, open(args.out, "w"), separators=(",", ":"))
    print(f"wrote {args.out}: {len(out)} airports")


if __name__ == "__main__":
    main()
