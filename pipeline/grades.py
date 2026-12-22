"""Letter grades for airports: web/data/grades.json, from airport_grades.json and airport_stats.json.

transfer  US airports: share of simulated 1 h domestic connections missed (`conn`), graded on a curve.
          Elsewhere: the published minimum connection time, A <= 45 min, B <= 60, C <= 75, D <= 90, then F.
comfort   passenger survey, graded on the same curve (already letters in airport_grades.json).
curve     best 20% A, next 30% B, next 30% C, next 15% D, last 5% F.
Airports without a source get no grade. Runs at the end of airport_stats.py and refresh_intl.py.

usage: python grades.py ../web
"""
import json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))


def curve(vals):
    """{key: letter} for values where lower is better; ties share a letter."""
    v = sorted(vals.values())
    cuts = [v[max(0, int(len(v) * q) - 1)] for q in (0.20, 0.50, 0.80, 0.95)]
    return {k: "ABCDF"[sum(x > c for c in cuts)] for k, x in vals.items()}


def by_minutes(m):
    return "ABCDF"[sum(m > c for c in (45, 60, 75, 90))]


def build(web):
    src = json.load(open(os.path.join(HERE, "airport_grades.json"), encoding="utf-8"))
    st = json.load(open(os.path.join(web, "data", "airport_stats.json")))["airports"]
    out = {}
    us = {c: a["conn"] for c, a in st.items() if a["us"] and a.get("conn") is not None}
    for c, g in curve(us).items():
        out.setdefault(c, {})["t"] = {"g": g, "miss": us[c]}
    for c, (m, who, url, *note) in src["transfer"].items():
        if c in st:
            out.setdefault(c, {})["t"] = {"g": by_minutes(m), "min": m, "by": who, "url": url, **({"note": note[0]} if note else {})}
    for g, codes in src["comfort"].items():
        for c in codes.split():
            if c in st:
                out.setdefault(c, {})["c"] = g
    intl = sorted((c for c in src["transfer"] if c in st), key=lambda c: (src["transfer"][c][0], -(st[c]["arr_ot"] or 0)))
    res = {"checked": src["checked"], "comfort_src": src["comfort_src"], "airports": dict(sorted(out.items())),
           "boards": {"transfer_intl": [[c, src["transfer"][c][0]] for c in intl[:10]], "comfort": [c for c in src["comfort_top"] if c in st]}}
    json.dump(res, open(os.path.join(web, "data", "grades.json"), "w", encoding="utf-8"), separators=(",", ":"), ensure_ascii=False)
    print(f"grades: {sum('t' in x for x in out.values())} transfer ({len(us)} US), {sum('c' in x for x in out.values())} comfort")


if __name__ == "__main__":
    build(sys.argv[1])
