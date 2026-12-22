"""Has anything quietly stopped updating? Runs daily (.github/workflows/health.yml).

Each check returns a problem in plain words and what to do about it, or None. With --issue the result is kept in one
GitHub issue, assigned to the owner so GitHub emails him: opened when something breaks, commented on only when the list
of problems changes, closed when everything is fine again.
usage: python health.py [--site URL] [--today YYYY-MM-DD] [--pretend KEY] [--issue]
"""
import argparse, datetime as dt, json, os, subprocess, sys, urllib.request

SITE = "https://alvinyu20.github.io/layover-risk"
REPO = os.environ.get("GITHUB_REPOSITORY", "alvinyu20/layover-risk")
OWNER = REPO.split("/")[0]
TITLE = "Something on Layover Risk stopped updating"
MARK = "<!-- health:"


def get(url):
    r = urllib.request.Request(url, headers={"User-Agent": "layover-risk health check", "Cache-Control": "no-cache"})
    with urllib.request.urlopen(r, timeout=60) as f:
        return json.load(f)


def gh(*a, body=None):
    p = subprocess.run(["gh", *a], input=body, capture_output=True, text=True)
    if p.returncode:
        raise RuntimeError(p.stderr.strip()[:300])
    return p.stdout


def month_add(y, m, k):
    i = y * 12 + m - 1 + k
    return f"{i // 12}-{i % 12 + 1:02d}"


def nice(ym):
    return dt.date(int(ym[:4]), int(ym[5:7]), 1).strftime("%B %Y")


def flight_data(site, now):
    have = max(str(m) for m in get(f"{site}/data/meta.json")["data_months"]).replace("_", "-")[:7]
    d = now.date() - dt.timedelta(days=24)       # the Mac downloads on the 20th; four days' grace, then it's late
    due = month_add(d.year, d.month, -2)       # e.g. from 25 January, November
    if have >= due:
        return None
    return (f"**US flight data is late.** The site has flights through {nice(have)}; {nice(due)} should be in by now.",
            "Your Mac downloads this on the 20th. If it was asleep, offline or signed out of GitHub, open Terminal in the project folder and run "
            "`scripts/download_bts.sh --latest`. If that says there's nothing new, the government is late publishing and there's nothing to fix.")


def flight_times(site, now):
    src = get(f"{site}/data/times/index.json")["src"]
    age = (now.date() - dt.date.fromisoformat(src)).days
    if age <= 10:
        return None
    return (f"**Usual flight times are {age} days old.** They normally refresh every Tuesday.",
            f"Open [Flight times](https://github.com/{REPO}/actions/workflows/flight-times.yml) and press Run workflow.")


def weather(site, now):
    t = dt.datetime.fromisoformat(get(f"{site}/data/live/wx.json")["generated"].replace("Z", "+00:00"))
    if t.tzinfo is None:
        t = t.replace(tzinfo=dt.timezone.utc)
    h = (now - t).total_seconds() / 3600
    if h <= 26:
        return None
    return (f"**Live weather is {h:.0f} hours old.** It normally refreshes several times a day.",
            f"Open [Deploy site](https://github.com/{REPO}/actions/workflows/deploy.yml) and press Run workflow. If the button says the workflow is disabled, enable it first.")


def track_record(site, now):
    have = max(str(m) for m in get(f"{site}/data/meta.json")["data_months"]).replace("_", "-")[:7]
    graded = max((m["month"] for m in get(f"{site}/data/track_record.json")["months"]), default="none")
    if graded != "none" and graded >= have:
        return None
    return (f"**The track record wasn't updated.** Graded through {graded}, but flight data goes through {have}.",
            f"Look at the step \"Grade past odds\" in the last [Update model](https://github.com/{REPO}/actions/workflows/update-model.yml) run, or ask Claude to.")


def runs(site, now):
    bad = []
    for f, name in (("update-model.yml", "Update model"), ("flight-times.yml", "Flight times"), ("deploy.yml", "Deploy site")):
        rs = json.loads(gh("api", f"repos/{REPO}/actions/workflows/{f}/runs?branch=main&status=completed&per_page=10"))["workflow_runs"]
        rs = [r for r in rs if r["conclusion"] not in ("cancelled", "skipped", None)]       # newer deploys cancel older ones
        if rs and rs[0]["conclusion"] != "success":
            bad.append(f"[{name}]({rs[0]['html_url']})")
    if not bad:
        return None
    return (f"**The last run failed:** {', '.join(bad)}.", "Open the link to see the red step. Re-running it often fixes a hiccup; if it fails twice, ask Claude to look.")


CHECKS = {"flight data": flight_data, "flight times": flight_times, "weather": weather, "track record": track_record, "runs": runs}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--site", default=SITE); ap.add_argument("--today"); ap.add_argument("--issue", action="store_true")
    ap.add_argument("--pretend", default="", help="report this check as broken, to test the alert")
    a = ap.parse_args()
    now = dt.datetime.fromisoformat(a.today + "T16:00:00+00:00") if a.today else dt.datetime.now(dt.timezone.utc)
    found = {}
    for key, fn in CHECKS.items():
        try:
            r = ("**This is only a test of the alert.** Nothing is broken.", "Nothing to do. It closes itself.") if key == a.pretend else fn(a.site, now)
        except Exception as e:                     # a check that can't run is itself worth knowing about
            r = (f"**Couldn't check the {key}.** {type(e).__name__}: {str(e)[:200]}", "If the site opens normally for you, this is probably a hiccup that clears by tomorrow.")
        print(("PROBLEM " if r else "ok      ") + key + (f": {r[0]}" if r else ""))
        if r:
            found[key] = r
    if not a.issue:
        sys.exit(bool(found))
    keys = ",".join(found)
    old = [i for i in json.loads(gh("issue", "list", "-R", REPO, "--state", "open", "--json", "number,body,title")) if MARK in i["body"]]
    if not found:
        for i in old:
            gh("issue", "close", str(i["number"]), "-R", REPO, "-c", "Everything is updating again.")
        return
    body = "\n\n".join(f"{p}\n\n{fix}" for p, fix in found.values()) + f"\n\nChecked {now:%B %-d, %Y}. This closes by itself once everything is updating again.\n\n{MARK}{keys} -->"
    if not old:
        print(gh("issue", "create", "-R", REPO, "--title", ("Test: " if a.pretend else "") + TITLE, "--assignee", OWNER, "--body-file", "-", body=body))
        return
    before = old[0]["body"].split(MARK)[1].split(" -->")[0]
    gh("issue", "edit", str(old[0]["number"]), "-R", REPO, "--body-file", "-", body=body)
    if before != keys:
        gh("issue", "comment", str(old[0]["number"]), "-R", REPO, "--body", f"@{OWNER} the list of problems changed. It's now: {', '.join(found)}. Details are above.")


if __name__ == "__main__":
    main()
