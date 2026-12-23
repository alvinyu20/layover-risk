"""Fetch current METARs/TAFs (aviationweather.gov) and FAA airport status, and write compact
JSON for the site. Runs in the deploy workflow, four times a day.

Output web/data/live/wx.json:
  {"generated": iso, "start": "YYYY-MM-DDTHH" (UTC), "stations": {IATA: {
      "metar": raw, "taf": raw, "issued": iso,
      "base": [[cat,ts,snow,fz,gust] per hour for 36 h],     # prevailing conditions
      "adv":  [[p, cat,ts,snow,fz,gust] or null per hour]}}}  # TEMPO/PROB overlay and its probability
Features follow pipeline/fetch_weather_hist.py exactly (worst conditions within +-1 h).
"""
from __future__ import annotations

import gzip
import io
import json
import os
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone

HOURS = 36
UA = "layover-risk-scorer (github.com/alvinyu20/layover-risk)"


def get(url, timeout=120):
    r = subprocess.run(["curl", "-sSfL", "--retry", "3", "--max-time", str(timeout), "-A", UA, url],
                       capture_output=True)
    if r.returncode != 0:
        raise RuntimeError(f"{url}: {r.stderr.decode()[:200]}")
    return r.stdout


def vis_num(v):
    if v is None or v == "":
        return None
    s = str(v).replace("+", "").strip()
    try:
        if " " in s:  # "1 1/2"
            a, b = s.split(" ", 1)
            n, d = b.split("/")
            return float(a) + float(n) / float(d)
        if "/" in s:
            n, d = s.split("/")
            return float(n) / float(d)
        return float(s)
    except ValueError:
        return None


def parse_ts(s):
    if isinstance(s, (int, float)):
        return datetime.fromtimestamp(s, tz=timezone.utc)
    return datetime.fromisoformat(str(s).replace("Z", "+00:00"))


def periods_from_xml(tafs_xml):
    out = {}
    root = ET.fromstring(tafs_xml)
    for t in root.iter("TAF"):
        st = t.findtext("station_id")
        ps = []
        for f in t.findall("forecast"):
            clouds = [(c.get("sky_cover"), c.get("cloud_base_ft_agl")) for c in f.findall("sky_condition")]
            ps.append(dict(
                start=parse_ts(f.findtext("fcst_time_from")), end=parse_ts(f.findtext("fcst_time_to")),
                kind=(f.findtext("change_indicator") or "FM").upper(),
                prob=f.findtext("probability"), vis=vis_num(f.findtext("visibility_statute_mi")),
                wx=f.findtext("wx_string") or "", gust=f.findtext("wind_gust_kt"), clouds=clouds))
        out[st] = dict(raw=t.findtext("raw_text"), issued=t.findtext("issue_time"), periods=ps)
    return out


def periods_from_json(items):
    out = {}
    for t in items:
        ps = []
        for f in t.get("fcsts", []):
            clouds = [(c.get("cover"), c.get("base")) for c in (f.get("clouds") or [])]
            ps.append(dict(start=parse_ts(f["timeFrom"]), end=parse_ts(f["timeTo"]),
                           kind=(f.get("fcstChange") or "FM").upper(), prob=f.get("probability"),
                           vis=vis_num(f.get("visib")), wx=f.get("wxString") or "", gust=f.get("wgst"),
                           clouds=clouds))
        out[t["icaoId"]] = dict(raw=t.get("rawTAF"), issued=t.get("issueTime"), periods=ps)
    return out


def features(p):
    ceil = 99999.0
    for cover, base in p["clouds"]:
        if cover in ("BKN", "OVC", "VV", "OVX") and base not in (None, ""):
            ceil = min(ceil, float(base))
    vis = p["vis"] if p["vis"] is not None else 10.0
    cat = 3 if (ceil < 500 or vis < 1) else 2 if (ceil < 1000 or vis < 3) else 1 if (ceil <= 3000 or vis <= 5) else 0
    wx = p["wx"] or ""
    gust = float(p["gust"]) if p["gust"] not in (None, "") else 0.0
    return [cat, int("TS" in wx), int(bool(re.search(r"SN|PL|SG|GS", wx))), int("FZ" in wx), gust]


def worst(a, b):
    return [max(x, y) for x, y in zip(a, b)]


def hourly(taf, start):
    hours = [start + timedelta(hours=h) for h in range(HOURS)]
    base = [None] * HOURS
    adv = [None] * HOURS
    prevailing = [p for p in taf["periods"] if p["kind"] in ("FM", "BECMG", "") or p["kind"] is None]
    temps = [p for p in taf["periods"] if p["kind"] in ("TEMPO", "PROB")]
    for i, h in enumerate(hours):
        cur = None
        for p in prevailing:  # last prevailing group that has started
            if p["start"] <= h < p["end"]:
                cur = p
        if cur is None:
            continue
        base[i] = features(cur)
        for p in temps:
            if p["start"] <= h < p["end"]:
                prob = float(p["prob"]) / 100 if p["prob"] not in (None, "") else (0.5 if p["kind"] == "TEMPO" else 0.3)
                f = worst(base[i], features({**cur, **{k: v for k, v in p.items() if v not in (None, "", [])}}))
                if adv[i] is None or prob * sum(f) > adv[i][0] * sum(adv[i][1:]):
                    adv[i] = [round(prob, 2)] + f
    # worst within +-1 h, as in training
    def smooth(arr, has_p):
        out = []
        for i in range(HOURS):
            win = [arr[j] for j in (i - 1, i, i + 1) if 0 <= j < HOURS and arr[j] is not None]
            if not win:
                out.append(None)
                continue
            if has_p:
                p = max(w[0] for w in win)
                f = win[0][1:]
                for w in win[1:]:
                    f = worst(f, w[1:])
                out.append([p] + f)
            else:
                f = win[0]
                for w in win[1:]:
                    f = worst(f, w)
                out.append(f)
        return out
    return smooth(base, False), smooth(adv, True)


def nas_status():
    try:
        x = get("https://nasstatus.faa.gov/api/airport-status-information", 60)
    except Exception as e:  # noqa
        print("nas status unavailable:", e)
        return None
    root = ET.fromstring(x)
    out = {"updated": root.findtext("Update_Time"), "airports": {}}
    for dt in root.iter("Delay_type"):
        name = dt.findtext("Name") or ""
        for prog in list(dt):
            for el in prog.iter():
                arpt = el.findtext("ARPT")
                if not arpt:
                    continue
                reason = el.findtext("Reason") or el.findtext("Reason ") or ""
                avg = el.findtext("Avg") or ""
                end = el.findtext("End_Time") or el.findtext("Reopen") or ""
                txt = " ".join(x for x in [name.replace("_", " "), avg and f"avg {avg}", reason and f"({reason.strip()})",
                                           end and f"until {end}"] if x)
                out["airports"].setdefault(arpt, [])
                if txt not in out["airports"][arpt]:
                    out["airports"][arpt].append(txt)
    return out


def main():
    web = sys.argv[1] if len(sys.argv) > 1 else "web"
    apts = json.load(open(os.path.join(web, "data", "airports.json")))
    icao2iata = {v.get("icao"): k for k, v in apts.items() if v.get("icao")}
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    tafs = {}
    try:
        tafs = periods_from_xml(gzip.decompress(get("https://aviationweather.gov/data/cache/tafs.cache.xml.gz")))
    except Exception as e:  # noqa
        print("TAF cache failed, falling back to API:", e)
        ids = sorted(icao2iata)
        for i in range(0, len(ids), 200):
            try:
                tafs.update(periods_from_json(json.loads(get(
                    "https://aviationweather.gov/api/data/taf?format=json&ids=" + ",".join(ids[i:i + 200])))))
            except Exception as e2:  # noqa
                print("TAF batch failed:", e2)
    metars = {}
    try:
        ids = sorted(icao2iata)
        for i in range(0, len(ids), 300):
            for m in json.loads(get("https://aviationweather.gov/api/data/metar?format=json&ids=" + ",".join(ids[i:i + 300]))):
                metars[m["icaoId"]] = m.get("rawOb")
    except Exception as e:  # noqa
        print("METAR fetch failed:", e)
    st = {}
    for icao, iata in icao2iata.items():
        t = tafs.get(icao)
        if not t and icao not in metars:
            continue
        e = {"metar": metars.get(icao)}
        if t:
            base, adv = hourly(t, now)
            e.update(taf=t["raw"], issued=t["issued"], base=base, adv=adv)
        st[iata] = e
    os.makedirs(os.path.join(web, "data", "live"), exist_ok=True)
    json.dump({"generated": datetime.now(timezone.utc).isoformat(), "start": now.strftime("%Y-%m-%dT%H"),
               "stations": st}, open(os.path.join(web, "data", "live", "wx.json"), "w"), separators=(",", ":"))
    nas = nas_status()
    if nas is not None:
        json.dump(nas, open(os.path.join(web, "data", "live", "nas.json"), "w"), separators=(",", ":"))
    print(f"wx stations={len(st)} with_taf={sum(1 for v in st.values() if 'base' in v)}")


if __name__ == "__main__":
    main()
