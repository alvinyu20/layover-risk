"""Put new international punctuality on the site without a full rebuild.

Rewrites web/data/intl.json and the non-US entries of web/data/airport_stats.json from intl_data.json and
intl_measured.json, exactly as export_web.py and airport_stats.py do. US data and the models are untouched.

usage: python refresh_intl.py ../web
"""
import json, os, sys
import airportsdata
from airport_stats import intl_airports
import grades

here, web = os.path.dirname(os.path.abspath(__file__)), sys.argv[1]
idata = json.load(open(os.path.join(here, "intl_data.json")))
idata["measured"] = json.load(open(os.path.join(here, "intl_measured.json")))
json.dump(idata, open(os.path.join(web, "data", "intl.json"), "w"), separators=(",", ":"))
p = os.path.join(web, "data", "airport_stats.json")
st = json.load(open(p))
us = {c: a for c, a in st["airports"].items() if a["us"]}
st["airports"] = {**us, **intl_airports(airportsdata.load("IATA"), set(us))}
json.dump(st, open(p, "w"), separators=(",", ":"))
print(len(st["airports"]), "airports,", len(us), "in the US data")
grades.build(web)
