"""Usual departure and arrival times for airline flight numbers, worldwide, from open flight tracking.

Source: https://github.com/adsblol/globe_history_<year> (adsb.lol, Open Database License 1.0): every
aircraft position heard by volunteer receivers, one ~3.5 GB archive per day. `adsb_events.cpp` reduces
each day to airline takeoffs and landings; this script turns the last 7 days into usual local gate times:

  departs = 25th percentile of the week's takeoff times - the airport's usual taxi-out (US airports: BTS
            median, taxi_out.json; elsewhere 18 min), to the nearest 5 min
  arrives = median landing time + 12 min, to the nearest 5 min

These are estimates of the schedule, not the schedule. docs/METHODOLOGY.md ("Looking up a flight number")
has the accuracy, measured against real schedules. Callsigns that spell the flight number (BAW49 = BA 49)
are used directly. Callsigns with letters (BAW48Q, UAE93Q) are matched to a number only when the usual
routes leave a single possible answer; see `resolve_letters`.

Writes web/data/times/<IATA airline>.json:
  {"src": last day, "t": {"49": {"LHR-SEA": [dep, arr, weekdays, days seen]}}}
  dep/arr are local minutes after midnight, null if no receiver heard that end; weekdays: bit 0 = Monday.
  A fifth value of 1 marks a less certain match of flight and number.

usage: python export_flight_times.py fetch <work dir> [--days 7]     # ~25 GB of downloads, kept one day at a time
       python export_flight_times.py build <work dir> --web <web dir>
"""
import argparse, collections, functools, glob, json, os, re, subprocess, sys
import numpy as np
import pandas as pd
import airportsdata
from scipy.spatial import cKDTree

HERE = os.path.dirname(os.path.abspath(__file__))
TAXI_OUT_ELSEWHERE, TAXI_IN, DEP_Q = 18, 12, 0.25
MAX_KM, MAX_AGL = 45, 7000


# ---------------------------------------------------------------- download and reduce
def releases(work):
    """{day: [archive part urls]} from the release lists of this year's and last year's repositories."""
    byday, year = {}, pd.Timestamp.now("UTC").year
    for y in (year - 1, year):
        d = os.path.join(work, f"globe_history_{y}")
        if not os.path.isdir(d) and subprocess.run(["git", "clone", "-q", "--depth", "1", f"https://github.com/adsblol/globe_history_{y}", d]).returncode:
            print(f"no {y} archive", file=sys.stderr)
            continue
        for line in open(os.path.join(d, "PREFERRED_RELEASES.txt")):
            m = re.search(r"/v(\d{4}\.\d\d\.\d\d)-planes-readsb-(prod|staging)-0/", line)
            if m:
                byday.setdefault(m.group(1), line.strip().split(","))
    return byday


def fetch(work, days):
    os.makedirs(work, exist_ok=True)
    exe = os.path.join(work, "adsb_events")
    subprocess.run(["g++", "-O3", "-o", exe, os.path.join(HERE, "adsb_events.cpp"), "-lz"], check=True)
    byday = releases(work)
    got = 0
    for day in sorted(byday, reverse=True):
        if got == days:
            break
        out = os.path.join(work, f"ev_{day}.txt")
        if not os.path.exists(out):
            parts = []
            try:
                for u in byday[day]:
                    f = os.path.join(work, os.path.basename(u))
                    parts.append(f)
                    for attempt in range(6):  # resume after dropped connections
                        if subprocess.run(["curl", "-sSfL", "-C", "-", "-o", f, u]).returncode == 0:
                            break
                    else:
                        raise RuntimeError(f"could not download {u}")
                with open(out + ".tmp", "w") as fh:
                    cat = subprocess.Popen(["cat", *parts], stdout=subprocess.PIPE)
                    subprocess.run([exe], stdin=cat.stdout, stdout=fh, check=True)
                os.replace(out + ".tmp", out)
            except (RuntimeError, subprocess.CalledProcessError) as err:
                print(f"{day}: skipped ({err})", file=sys.stderr)
                continue
            finally:
                for f in parts:
                    if os.path.exists(f):
                        os.remove(f)
        n = sum(1 for _ in open(out))
        if n < 60_000:  # a normal day has about 150,000 takeoffs and landings
            print(f"{day}: only {n:,} events, skipped", file=sys.stderr)
            continue
        got += 1
        print(f"{day}: {n:,} takeoffs and landings", flush=True)
    if got < 4:
        sys.exit(f"only {got} usable days")


# ---------------------------------------------------------------- build
def diff(a, b):
    return (a - b + 720) % 1440 - 720


def cq(m, q):
    """Quantile of clock times in minutes, safe across midnight."""
    m = np.asarray(m, float)
    a = np.angle(np.exp(2j * np.pi * m / 1440).mean()) * 720 / np.pi
    return (a + np.quantile(diff(m, a), q)) % 1440


r5 = lambda x: int(round(x / 5) * 5) % 1440


def load_events(files, known):
    db = airportsdata.load("IATA")
    codes = np.array([c for c in db if c in known])
    xyz = lambda la, lo: 6371 * np.column_stack([np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)])
    tree = cKDTree(xyz(*(np.radians([db[c][k] for c in codes]) for k in ("lat", "lon"))))
    elev = np.array([db[c]["elevation"] for c in codes])
    e = pd.concat([pd.read_csv(f, sep=" ", names=["k", "cs", "hex", "t", "lat", "lon", "alt", "g"]) for f in files], ignore_index=True)
    km, i = tree.query(xyz(np.radians(e.lat.to_numpy()), np.radians(e.lon.to_numpy())))
    e["apt"], agl = codes[i], (e.alt - elev[i]).clip(lower=0)
    # move to the runway: undo the climb already flown, add the descent still to fly
    e["t"] = np.where(e.k == "D", e.t - agl / 2000 * 60, e.t + agl / 800 * 60)
    e = e[(km < MAX_KM) & (agl < MAX_AGL)].drop_duplicates(["k", "cs", "hex", "t"]).copy()
    e["al"], e["num"] = e.cs.str[:3], e.cs.str[3:].map(lambda x: str(int(x)) if x.isdigit() else x)
    ts = pd.to_datetime(e.t, unit="s", utc=True)
    e["m"], e["wd"] = np.nan, 0
    for z, ix in e.groupby(e.apt.map(lambda c: db[c]["tz"])).groups.items():
        loc = ts.loc[ix].dt.tz_convert(z)
        e.loc[ix, "m"] = loc.dt.hour * 60 + loc.dt.minute + loc.dt.second / 60
        e.loc[ix, "wd"] = loc.dt.dayofweek
    return e.sort_values(["hex", "t"], ignore_index=True)


def usual(e, routes_of):
    """{airline ICAO: {number: {"ORG-DST": [dep, arr, weekday bits, days]}}}"""
    taxi = json.load(open(os.path.join(HERE, "taxi_out.json")))
    n = e.shift(-1)
    leg = (e.k == "D") & (n.k == "A") & (n.hex == e.hex) & (n.cs == e.cs) & (n.t - e.t).between(900, 19 * 3600) & (n.apt != e.apt)
    legs = collections.defaultdict(lambda: collections.defaultdict(list))
    for al, num, o, d, dm, am, wd in zip(e.al[leg], e.num[leg], e.apt[leg], n.apt[leg], e.m[leg], n.m[leg], e.wd[leg]):
        legs[al, num][o, d].append((dm, am, int(wd)))
    ends = {k: collections.defaultdict(list) for k in "DA"}
    for k, al, num, apt, m, wd in zip(e.k, e.al, e.num, e.apt, e.m, e.wd):
        ends[k][al, num, apt].append((m, int(wd)))
    out = collections.defaultdict(dict)
    for al, num in {(a, b) for a, b, _ in ends["D"]} | {(a, b) for a, b, _ in ends["A"]}:
        seen = dict(legs.get((al, num), {}))
        # one-off destinations beside a regular one are diversions or ferry flights
        best = collections.Counter()
        for (o, _), v in seen.items():
            best[o] = max(best[o], len(v))
        seen = {k: v for k, v in seen.items() if len(v) > 1 or best[k[0]] < 3}
        # routes where only one end was heard: believe the community route if that end agrees with it
        for o, d in routes_of(al, num):
            if (o, d) not in seen and not any(x == o or y == d for x, y in seen) and ((al, num, o) in ends["D"] or (al, num, d) in ends["A"]):
                seen[o, d] = []
        n_from, n_to = collections.Counter(o for o, _ in seen), collections.Counter(d for _, d in seen)
        rows = {}
        for (o, d), v in seen.items():
            dep = ends["D"].get((al, num, o), []) if n_from[o] == 1 else [(x[0], x[2]) for x in v]
            arr = ends["A"].get((al, num, d), []) if n_to[d] == 1 else [(x[1], x[2]) for x in v]
            days = {w for _, w in dep} or {w for _, w in arr}
            rows[f"{o}-{d}"] = [r5(cq([m for m, _ in dep], DEP_Q) - taxi.get(o, TAXI_OUT_ELSEWHERE)) if dep else None,
                                r5(cq([m for m, _ in arr], 0.5) + TAXI_IN) if arr else None,
                                sum(1 << w for w in {w for _, w in dep}), len(days)]
        if rows:
            out[al][num] = rows
    return out


iata_db = functools.lru_cache(maxsize=1)(lambda: airportsdata.load("IATA"))


def km(k):
    db = iata_db()
    (a, b), (c, d) = ((np.radians(db[x]["lat"]), np.radians(db[x]["lon"])) for x in k.split("-"))
    return 12742 * np.arcsin(np.sqrt(np.sin((c - a) / 2) ** 2 + np.cos(a) * np.cos(c) * np.sin((d - b) / 2) ** 2))


def resolve_letters(res, numbers_on, partner):
    """Give flights with letters in their callsign their flight number, or drop them.

    On one airline's route O-D, take the numbers the community routes list that weren't heard under their own
    callsign ("free"). A lettered flight gets a number when:
      1. its digits are a free number (BAW48Q -> 48); or
      2. it's the only lettered flight and there's one free number, and the match has support: the number's
         usual return flight was heard, or the flight ran 4+ days, or the route is over 3,000 km; or
      3. it's the airline's only flight on the route in each direction, and one free number is the usual return
         of the one heard the other way (EK 229 out, so 230 back).
    Everything else is dropped. Accuracy, by hiding known numbers and recovering them: see METHODOLOGY.
    """
    how = collections.Counter()
    for al, t in res.items():
        lettered = {k: t.pop(k) for k in [k for k in t if not k.isdigit()]}
        routes = collections.defaultdict(list)
        for cs, rows in lettered.items():
            for k, r in rows.items():
                if r[3] >= 2:
                    routes[k].append([cs, r])
        heard = collections.Counter(k for rows in t.values() for k in rows)
        for k, flights in routes.items():
            free = [n for n in numbers_on(al, k) if k not in t.get(n, {})]
            groups = []  # the same flight can use different letters on different days
            for cs, r in sorted(flights, key=lambda x: -x[1][3]):
                g = next((g for g in groups if None not in (g[0][1][0], r[0]) and abs(diff(g[0][1][0], r[0])) <= 45), None)
                if g:
                    g.append([cs, r])
                else:
                    groups.append([[cs, r]])
            left = []
            for g in groups:
                hit = {re.match(r"\d+", cs).group() for cs, _ in g} & set(free)
                if len(hit) == 1:
                    n = hit.pop()
                    free.remove(n)
                    t.setdefault(n, {})[k] = g[0][1]
                    how["digits"] += 1
                else:
                    left.append(g)
            if len(left) != 1:
                continue
            row, back = left[0][0][1], "-".join(k.split("-")[::-1])
            pair = [n for n in free if back in t.get(partner(al, n), {})]
            if len(free) == 1 and (pair or row[3] >= 4 or km(k) > 3000):
                n, rule = free[0], "only number left"
            elif len(pair) == 1 and len(groups) == 1 and heard[k] == 0 and heard[back] == 1 and back not in routes:
                n, rule = pair[0], "only flight each way"
            else:
                continue
            t.setdefault(n, {})[k] = row if rule == "only number left" else row + [1]  # 1 = "probably" on the site
            how[rule] += 1
    print("callsigns with letters matched:", dict(how))


def build(work, web):
    files = sorted(glob.glob(os.path.join(work, "ev_*.txt")))[-7:]
    last = re.search(r"ev_(\d{4})\.(\d\d)\.(\d\d)", files[-1]).groups()
    known = json.load(open(os.path.join(web, "data", "airports.json")))
    cs = os.path.join(web, "data", "callsigns")
    airlines = json.load(open(os.path.join(cs, "index.json")))["airlines"]
    iata = {v["icao"]: k for k, v in airlines.items()}
    vrs = {v["icao"]: json.load(open(os.path.join(cs, f"{k}.json")))["r"] for k, v in airlines.items()}

    def routes_of(al, num):
        a = vrs.get(al, {}).get(num, "").split("-")
        return list(zip(a, a[1:]))

    e = load_events(files, known)
    e = e[e.al.isin(iata)].reset_index(drop=True)
    res = usual(e, routes_of)
    on = collections.defaultdict(list)
    for al, r in vrs.items():
        for num in r:
            for o, d in routes_of(al, num):
                on[al, f"{o}-{d}"].append(num)
    # airlines number a flight and its return as neighbours, either 48/49 (BA) or 229/230 (EK): see which
    even_first = {}
    for al, r in vrs.items():
        rt = {num: set(routes_of(al, num)) for num in r}
        opp = lambda a, b: any((d, o) in rt.get(b, ()) for o, d in rt.get(a, ()))
        up = [opp(str(2 * i), str(2 * i + 1)) for i in range(1, 5000) if str(2 * i) in rt]
        dn = [opp(str(2 * i), str(2 * i - 1)) for i in range(1, 5000) if str(2 * i) in rt]
        even_first[al] = sum(up) >= sum(dn)
    partner = lambda al, n: str(int(n) ^ 1) if even_first[al] else str(((int(n) - 1) ^ 1) + 1)
    resolve_letters(res, lambda al, k: on.get((al, k), []), partner)
    out = os.path.join(web, "data", "times")
    os.makedirs(out, exist_ok=True)
    for f in glob.glob(os.path.join(out, "*.json")):
        os.remove(f)
    nums = both = 0
    for al, t in sorted(res.items()):
        rows = [r for x in t.values() for r in x.values()]
        nums += len(rows)
        both += sum(r[0] is not None and r[1] is not None for r in rows)
        json.dump({"src": "-".join(last), "t": dict(sorted(t.items(), key=lambda x: int(x[0])))},
                  open(os.path.join(out, f"{iata[al]}.json"), "w"), separators=(",", ":"))
    json.dump({"src": "-".join(last), "days": len(files), "airlines": sorted(iata[a] for a in res)}, open(os.path.join(out, "index.json"), "w"), separators=(",", ":"))
    size = sum(os.path.getsize(f) for f in glob.glob(os.path.join(out, "*.json")))
    print(f"{len(files)} days to {'-'.join(last)}: {len(res)} airlines, {nums:,} flights, both times for {both / nums:.0%}, {size / 1e6:.1f} MB")
    if nums < 30_000:
        sys.exit("far fewer flights than usual; keeping the previous files is safer")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["fetch", "build"])
    ap.add_argument("work")
    ap.add_argument("--days", type=int, default=7)
    ap.add_argument("--web", default=os.path.join(HERE, "..", "web"))
    x = ap.parse_args()
    fetch(x.work, x.days) if x.cmd == "fetch" else build(x.work, x.web)
