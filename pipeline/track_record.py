"""Grade the site's odds against what happened: web/data/track_record.json.

For each month of US flight data the model hasn't been graded on yet:
  1. take the whole site as it stood before that month began (from git), or, for months before the site had been
     running long enough, the newest version whose data stops before that month. Either way it never saw the month.
  2. draw real connections from that month's flights (as build_dataset.py does: same airline, 30-240 min layover)
     and ask that version for its odds, exactly as a visitor checking weeks ahead would get them (no forecast).
  3. replay each connection with the flights' actual times. How long this traveller needed can't be known, so the
     outcome is the share of the site's own 20 equally likely transfer times that would have missed the flight.
     This grades the delay side of the odds; the transfer times themselves are taken as given.

Numbers are never revised once written: a month already in the file is skipped.
usage: python track_record.py ../raw ../web [--n 20000] [--month 2026-10 --dry]
"""
import argparse, datetime as dt, glob, json, os, re, shutil, subprocess, sys, tempfile, time

import numpy as np
import pandas as pd

import build_dataset as bd

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
FIRST = "2026-10"
BINS = [0, .02, .05, .10, .20, .35, 1.0001]
L_LO, L_HI = 30, 240


def git(*a, **k):
    return subprocess.run(["git", "-C", REPO, *a], check=True, capture_output=True, **k).stdout


def version_for(month):
    """(commit, last data month, committed, ahead?) of the site to grade on `month` (YYYY-MM)."""
    start = dt.datetime.fromisoformat(month + "-01T00:00:00+00:00")
    commits = [c.split() for c in git("log", "--first-parent", "--format=%H %cI", "--", "web").decode().splitlines()]
    commits = [(h, dt.datetime.fromisoformat(t)) for h, t in commits]
    def through(h):
        try:
            m = json.loads(git("show", f"{h}:web/data/meta.json"))
            git("cat-file", "-e", f"{h}:web/model/A.json")
        except subprocess.CalledProcessError:
            return None
        return max(str(x) for x in m["data_months"]).replace("_", "-")[:7]
    for ahead in (True, False):
        for h, t in commits:                                   # newest first
            if ahead and t >= start:
                continue
            last = through(h)
            if last and last < month:
                return h, last, t, ahead
    return None


def connections(path, n, seed):
    bd.RNG = np.random.default_rng(seed)
    m = bd.load_month(path).reset_index(drop=True)
    p = bd.sample_pairs(m, 0.2, 1)
    I, O = m.loc[p["i"]].reset_index(drop=True), m.loc[p["o"]].reset_index(drop=True)
    L = (O["dep_utc"] - I["arr_utc"]).dt.total_seconds() / 60
    ok = L.between(L_LO, L_HI)
    I, O = I[ok], O[ok]
    pick = np.random.default_rng(seed).permutation(len(I))[:n]
    return I.iloc[pick].reset_index(drop=True), O.iloc[pick].reset_index(drop=True)


def ask(commit, I, O, port=8790, procs=os.cpu_count() or 2):
    ms = lambda s: ((s - pd.Timestamp("1970-01-01")) // pd.Timedelta("1ms")).astype("int64")
    rows = list(zip(I["mkt"], I["mkt_fl"].astype(int), I["origin"], I["dest"], ms(I["dep_utc"]), ms(I["arr_utc"]), I["crs_elapsed"].astype(float),
                    O["mkt_fl"].astype(int), O["dest"], ms(O["dep_utc"]), O["crs_elapsed"].astype(float)))
    rows = [[x.item() if hasattr(x, "item") else x for x in r] for r in rows]
    with tempfile.TemporaryDirectory() as tmp:
        tar = git("archive", commit, "web")
        subprocess.run(["tar", "x", "-C", tmp], input=tar, check=True)
        srv = subprocess.Popen([sys.executable, "-m", "http.server", str(port), "--bind", "127.0.0.1", "-d", f"{tmp}/web"],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            time.sleep(1.5)
            jobs = []
            for k in range(procs):
                json.dump(rows[k::procs], open(f"{tmp}/in{k}.json", "w"))
                jobs.append(subprocess.Popen(["node", os.path.join(HERE, "score_record.mjs"), f"http://127.0.0.1:{port}", f"{tmp}/in{k}.json", f"{tmp}/out{k}.json"]))
            if any([j.wait() for j in jobs]):
                raise RuntimeError("scoring failed")
            out = [None] * len(rows)
            for k in range(procs):
                out[k::procs] = json.load(open(f"{tmp}/out{k}.json"))
        finally:
            srv.terminate(); srv.wait()
    return out


def grade(month, path, n):
    v = version_for(month)
    if not v:
        print(f"{month}: no earlier version of the site to grade")
        return None
    commit, last, when, ahead = v
    I, O = connections(path, n, seed=int(month.replace("-", "")))
    res = ask(commit, I, O)
    L = ((O["dep_utc"] - I["arr_utc"]).dt.total_seconds() / 60).to_numpy()
    flew = (O["cancelled"] == 0).to_numpy()
    fail = (I["fail"] == 1).to_numpy()
    X = (I["arr_eff"] - O["dep_delay"]).to_numpy(dtype=float)      # minutes of layover lost
    scored = np.array([r is not None for r in res])
    use = scored & flew & (fail | np.isfinite(X))
    said = np.array([r[0] if r else np.nan for r in res])
    T = np.array([r[2] if r else [np.nan] * 20 for r in res], dtype=float)
    missed = np.where(fail, 1.0, (X[:, None] > (L[:, None] - T)).mean(axis=1))
    p, y = said[use], missed[use]
    cx_said = np.array([r[1] if r else np.nan for r in res])[scored]
    idx = np.digitize(p, BINS) - 1
    row = {"month": month, "n": int(use.sum()), "commit": commit[:7], "version": when.date().isoformat(), "data_through": last,
           "ahead": ahead, "said": round(float(p.mean()), 4), "happened": round(float(y.mean()), 4),
           "bins": [[int((idx == b).sum()), round(float(p[idx == b].sum()), 2), round(float(y[idx == b].sum()), 2)] for b in range(len(BINS) - 1)],
           "cancel": {"n": int(scored.sum()), "said": round(float(cx_said.mean()), 4), "happened": round(float(1 - flew[scored].mean()), 4)},
           "graded": dt.datetime.now(dt.timezone.utc).date().isoformat()}
    print(json.dumps(row))
    for b, (k, s, h) in enumerate(row["bins"]):
        if k:
            print(f"   {BINS[b]:.0%}-{min(BINS[b + 1], 1):.0%}: {k:6d}  said {s / k:.1%}  happened {h / k:.1%}")
    return row


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("raw"); ap.add_argument("web")
    ap.add_argument("--n", type=int, default=20000)
    ap.add_argument("--month"); ap.add_argument("--dry", action="store_true")
    a = ap.parse_args()
    out = os.path.join(a.web, "data", "track_record.json")
    rec = json.load(open(out)) if os.path.exists(out) else {"bins": [min(b, 1) for b in BINS], "layover": [L_LO, L_HI], "months": []}
    done = {m["month"] for m in rec["months"]}
    for f in sorted(glob.glob(os.path.join(a.raw, "bts_*.parquet"))):
        month = "-".join(re.search(r"(\d{4})_(\d{2})", f).groups())
        if (a.month and month != a.month) or month < FIRST or (month in done and not a.dry):
            continue
        row = grade(month, f, a.n)
        if row:
            rec["months"].append(row)
    if not a.dry:
        rec["months"].sort(key=lambda m: m["month"])
        json.dump(rec, open(out, "w"), separators=(",", ":"))


if __name__ == "__main__":
    main()
