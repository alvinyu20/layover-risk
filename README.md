# Layover Risk

**Live site:** https://alvinyu20.github.io/layover-risk/

Enter your flights (or paste them from your booking confirmation) and get the probability that
you'll miss each connection, with the reasons behind the number. Start from your departure airport
and type flight numbers: the route fills in from the latest US schedule and worldwide flight-tracking
routes, and times from an old schedule are flagged until you check them against your booking.

- **Measured, not guessed.** The core model is built from roughly three years of US Bureau of
  Transportation Statistics (BTS) on-time records: every domestic flight by the major US airlines
  (the deployed model trains on the latest 12 months, weighted toward recent ones).
  From those it simulates millions of real connections (each inbound flight paired with real later
  departures of the same airline) and learns how often each one would have failed.
- **Personal.** Your transfer time (seat position, gate change, customs, transfer security, bag
  recheck, PreCheck or Global Entry, separate tickets) is modelled as a distribution, and the risk is
  integrated over it.
- **Live weather.** Airport forecasts (TAF) for the next ~30 hours feed the same weather features the
  model learned from historical observations.
- **International.** Foreign hubs and international legs use a portable version of the model driven by
  airport and airline punctuality (measured monthly for UK and Brazilian airports, EUROCONTROL-based for much of
  Europe, published or regional figures elsewhere), plus transfer procedures for 125 hubs (Schengen
  passport control, transfer security, US preclearance, entry and bag-recheck rules). Every score
  shows its confidence level.

The **Airports** page is a world map of every airport the site knows, with top-10 boards for the region you pick (most and
least punctual, hardest to connect, stormiest, foggiest and more). Airports also get letter grades for transfers and comfort. Each airport has its own page:
delays by hour, the best time of day to connect, a three-year trend, delay causes, a weather year,
its top routes on a map and, for international hubs, what a connection there involves.

See [docs/METHODOLOGY.md](docs/METHODOLOGY.md) for the research behind each factor and the
out-of-sample accuracy results. Coding agents: start with [CLAUDE.md](CLAUDE.md) (architecture,
commands, current status, next steps).

## Repository layout

| Path | What it is |
| --- | --- |
| `pipeline/fetch_bts.py` | Downloads monthly BTS on-time files and slims them to parquet |
| `pipeline/fetch_weather_hist.py` | Downloads hourly airport weather history (Iowa Environmental Mesonet) |
| `pipeline/build_dataset.py` | Builds simulated connections with trailing-history and weather features |
| `pipeline/train.py` | Trains the models and runs the out-of-time backtest (`models/report.json`) |
| `pipeline/export_web.py` | Exports models and lookup tables as JSON for the site |
| `pipeline/airport_stats.py` | Builds the per-airport statistics and top-10 boards for the Airports pages |
| `pipeline/build_map.mjs` | One-off: projects the world outline (Equal Earth) to `web/data/world.json` |
| `pipeline/test_parity.py` / `.mjs` | Checks the browser model gives the same predictions as LightGBM |
| `pipeline/test_scenarios.mjs` | Behaviour checks on the exported site (run before every deploy) |
| `pipeline/gate.py` | Quality gate: blocks deploying a model that is worse or miscalibrated |
| `pipeline/experiments.py` | Rolling-origin experiments behind the design choices (`docs/rolling_experiments.json`) |
| `pipeline/common.py` | Shared helpers (time zones, holidays, monthly statistics) |
| `pipeline/track_record.py` | Grades past odds against what the flights did (`record.html`) |
| `scripts/publish_branch.sh` | Publishes the site from the `gh-pages` branch when GitHub Actions is unavailable |
| `pipeline/health.py` | Daily check that nothing has quietly stopped updating |
| `pipeline/grades.py` | Letter grades for airports (transfer and comfort), from `airport_grades.json` |
| `pipeline/fetch_live.py` | Live METAR/TAF + FAA airport status for the site |
| `pipeline/intl_data.json` | Curated international punctuality and transfer-procedure data (125 hubs) |
| `pipeline/fetch_intl.py` | UK CAA, EUROCONTROL and ANAC (Brazil) punctuality -> `pipeline/intl_measured.json` |
| `pipeline/export_callsign_routes.py` | Worldwide flight-number routes (Virtual Radar Server data) -> `web/data/callsigns/` |
| `pipeline/refresh_intl.py` | Puts new international punctuality on the site without a full rebuild |
| `pipeline/adsb_events.cpp`, `export_flight_times.py` | Usual flight times worldwide from tracked flights (adsb.lol) -> `web/data/times/` |
| `pipeline/test_lookup.mjs` | Checks that flight numbers fill in routes and times |
| `pipeline/test_arrive.mjs` | Checks the arrival odds and overnight range (`web/js/arrive.js`) |
| `pipeline/test_trips.mjs` | Checks saved trips and trip links (`web/js/trips.js`) |
| `pipeline/test_booking.mjs` | Checks the "paste from your booking" parser (`web/js/booking.js`) |
| `web/` | The static site (no build step) |
| `scripts/download_bts.sh` / `.ps1` | Run locally: download BTS months, upload them, start the update |
| `scripts/install_monthly_*` | Schedule that download monthly (macOS launchd / Windows Task Scheduler) |
| `.github/workflows/update-model.yml` | Convert, add weather, train, backtest, gate, export, deploy |
| `.github/workflows/deploy.yml` | Deploys the site on push and refreshes weather (four times a day) |
| `.github/workflows/flight-times.yml` | Weekly: refreshes the usual flight times |

## Getting the training data

BTS refuses connections from cloud servers (GitHub Actions included), so the monthly BTS files are
downloaded on a normal computer and attached to this repo's `bts-zips` release. That script then
starts the **Update model** workflow, which does everything else: weather history, training, the
out-of-time backtest, a quality gate, and redeploying the site.

```bash
# once: install the GitHub CLI and log in
gh auth login
gh repo clone alvinyu20/layover-risk && cd layover-risk

bash scripts/download_bts.sh                 # first run: Jul 2023 to the newest month BTS has
bash scripts/install_monthly_mac.sh          # optional: repeat automatically every month
```

Windows: `scripts\download_bts.ps1` and `scripts\install_monthly_windows.ps1` (run with
`powershell -ExecutionPolicy Bypass -File ...`).

The monthly job runs on the 20th (BTS publishes each month's data roughly two months later). If a
month is missed the site keeps working on the previous data; the next run catches up.

## Rebuilding the model

```bash
pip install -r pipeline/requirements.txt
gh release download training-data -D raw -p 'bts_*.parquet'
gh release download training-data -D wx -p 'wx_hourly.parquet'
cd pipeline
python build_dataset.py ../raw ../wx/wx_hourly.parquet ../out
python train.py ../out ../models --split 2025-09 --final
python export_web.py ../models ../out ../raw ../web
python airport_stats.py ../raw ../wx/wx_hourly.parquet ../out ../models ../web
python test_parity.py ../models ../out ../web          # needs Node
(cd ../web && python -m http.server 8765 &) ; node test_scenarios.mjs http://localhost:8765
python gate.py ../models/report.json /path/to/previous/meta.json
```

The `--split` month is the last data month minus 12 (the workflow computes it). Normally the
**Update model** workflow runs all of this and commits the results.

GitHub disables scheduled workflows in public repositories after 60 days without commits. If the
weather stops updating, run **Deploy site** once from the Actions tab.

## Data licences

`web/data/times/` is derived from [adsb.lol](https://www.adsb.lol/) data and is available under the
[Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
