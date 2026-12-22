"""Usual route for each airline flight number, worldwide, from Virtual Radar Server standing data.

Source: https://github.com/vradarserver/standing-data (CC0, crowd-maintained, updated daily).
Routes are keyed by ICAO callsign (e.g. UAL1234) and list the airports flown in order, with no times.
Measured against BTS for Sep 2026, the route matched the flown route for 76% of US mainline
flight-days (Alaska 98%, Delta 93%, American 88%, United 85%, Southwest 38%), so the site treats it
as a suggestion to confirm, never as fact.

Writes web/data/callsigns/<IATA airline>.json: {"src": date, "r": {"1234": "GEG-DEN", ...}}

usage: python export_callsign_routes.py <standing-data checkout> <web dir> [snapshot date]
"""
import csv, json, os, sys, glob, collections
import airportsdata

def main(sd, web, stamp=""):
    icao2iata = {k: v["iata"] for k, v in airportsdata.load("ICAO").items() if v.get("iata")}
    # one <ICAO>-all.csv per airline, or <ICAO>-1.csv ... -9.csv for the largest (Air France, Turkish, Ryanair...)
    files = collections.defaultdict(list)
    for f in sorted(glob.glob(os.path.join(sd, "routes", "schema-01", "*", "*-*.csv"))):
        files[os.path.basename(f).split("-")[0]].append(f)
    # IATA code -> the ICAO operator with the most routes (IATA codes get reused by defunct airlines)
    by_iata = collections.defaultdict(list)
    with open(os.path.join(sd, "airlines", "schema-01", "airlines.csv"), encoding="utf-8-sig") as fh:
        for r in csv.DictReader(fh):
            if r["ICAO"] and r["IATA"] and len(r["IATA"]) == 2 and r["ICAO"] in files:
                by_iata[r["IATA"].upper()].append((r["ICAO"], r["Name"]))
    out_dir = os.path.join(web, "data", "callsigns")
    os.makedirs(out_dir, exist_ok=True)
    for f in glob.glob(os.path.join(out_dir, "*.json")):
        os.remove(f)
    total = kept = 0
    index = {}
    for iata, cands in sorted(by_iata.items()):
        best = None
        for icao, name in cands:
            rows = []
            for f in files[icao]:
                with open(f, encoding="utf-8-sig") as fh:
                    rows += [r for r in csv.DictReader(fh) if r["Number"].isdigit()]
            if best is None or len(rows) > len(best[2]):
                best = (icao, name, rows)
        icao, name, rows = best
        routes = {}
        for r in rows:
            total += 1
            aps = [icao2iata.get(c) for c in r["AirportCodes"].split("-")]
            if len(aps) < 2 or any(a is None for a in aps):
                continue
            routes[str(int(r["Number"]))] = "-".join(aps)
        if len(routes) < 3:
            continue
        kept += len(routes)
        index[iata] = {"icao": icao, "name": name, "n": len(routes)}
        json.dump({"src": stamp, "icao": icao, "r": routes}, open(os.path.join(out_dir, f"{iata}.json"), "w"), separators=(",", ":"))
    json.dump({"src": stamp, "airlines": index}, open(os.path.join(out_dir, "index.json"), "w"), separators=(",", ":"))
    size = sum(os.path.getsize(f) for f in glob.glob(os.path.join(out_dir, "*.json")))
    print(f"{len(index)} airlines, {kept:,} of {total:,} numbered routes kept, {size/1e6:.1f} MB")

if __name__ == "__main__":
    main(*sys.argv[1:])
