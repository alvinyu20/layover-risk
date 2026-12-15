# CLAUDE.md: Layover Risk Scorer

Agent entry point. Last reviewed 2026-12-15 (repo at commit 5748c4a, 2026-12-12). Lines marked
"(from chats)" come from Alvin's past conversations, not from the code.

## Purpose and scope
A static site that gives the probability of missing each connection in a flight itinerary, with
the reasons, transfer time, backup flights, onward-cancellation risk, live weather and FAA alerts,
plus airport pages (world map, top-10 boards, per-airport stats). US connections use a LightGBM
model trained on BTS on-time data; international hubs use a portable model plus curated transfer
rules. Personal project by Alvin.
- The scorer is the first part of a broader idea: a Google-Flights-like site with airline prices
  and "is this price historically good" signals. Price tracking is future scope, not started
  (from chats).
- Alvin flies internationally often and wants international connections handled well (from chats).

## Hosting and deploy
- Live: https://alvinyu20.github.io/layover-risk/ (GitHub Pages from a Pages artifact of `web/`;
  no build step). Repo: github.com/alvinyu20/layover-risk (public).
- `.github/workflows/deploy.yml` ("Deploy site"): on push to main, hourly (cron `17 * * * *`),
  manual, and when called by Update model. Runs `pipeline/fetch_live.py web` (METAR/TAF +
  FAA status into `web/data/live/`, not committed), then publishes `web/`. Skips if
  `web/model/A.json` is missing.
- `.github/workflows/update-model.yml` ("Update model"): manual only (`window`=39 months,
  `force`=false). See "Monthly update" below.

## Architecture / key files
Pipeline (Python 3.13, `pipeline/requirements.txt` pins versions), in run order:
1. `fetch_bts.py`: BTS zips -> slim monthly `raw/bts_YYYY_MM.parquet` (`--zips` converts local zips).
2. `fetch_weather_hist.py`: IEM hourly METAR -> `wx/wx_hourly.parquet` (incremental via `--existing`).
3. `build_dataset.py`: simulated connections (`out/pairs_*.parquet`) and onward-cancellation rows (`out/canc_*.parquet`).
4. `train.py`: models A (full, US), B (portable, international), C (onward cancellation);
   out-of-time backtest -> `models/report.json`; `--final` refits on the latest 12 months.
5. `export_web.py`: writes `web/model/{A,B,C}.json`, `web/data/{airports,carriers,routes,meta,intl}.json`,
   `web/data/flights/<carrier>.json` (schedule lookup; AA AS B6 DL F9 G4 UA WN). `intl.json` is a copy of `pipeline/intl_data.json`.
6. `airport_stats.py`: `web/data/airport_stats.json` (257 airports, 12 boards).
7. Checks: `test_parity.py` (writes cases, runs `test_parity.mjs` against `web/js/gbm.js`; fails if
   any |JS - Python| > 1e-6), `test_scenarios.mjs` (behaviour checks via `web/js/engine.js`),
   `gate.py` (quality gate).
Other: `common.py` (time zones, holidays, aggregates), `experiments.py` (rolling-origin experiments
-> `docs/rolling_experiments.json`), `build_map.mjs` (one-off: `web/data/world.json`),
`intl_data.json` (hand-curated: 68 international hubs, carriers, Schengen, US CBP/preclearance rules).

Site (`web/`, plain ES modules): `index.html`+`js/app.js` (check a connection), `airports.html`+
`js/airports.js`, `airport.html`+`js/airport.js`. `js/engine.js` rebuilds the training features
exactly as `build_dataset.py` does and scores; `js/gbm.js` is the LightGBM tree evaluator;
`js/transfer.js` the transfer-time model (ranges sourced in METHODOLOGY); `js/map.js`/`geo.js`
Equal Earth map; `js/charts.js`, `js/ui.js` (icons, colours, formatting); `style.css`.

## Commands
```bash
pip install -r pipeline/requirements.txt          # Node 22 also needed for the .mjs checks
gh release download training-data -D raw -p 'bts_*.parquet'
gh release download training-data -D wx  -p 'wx_hourly.parquet'
cd pipeline
python build_dataset.py ../raw ../wx/wx_hourly.parquet ../out          # --frac 0.5 --k 2 are the defaults
python train.py ../out ../models --split 2025-09 --final               # split = last month minus 12
python export_web.py ../models ../out ../raw ../web
python airport_stats.py ../raw ../wx/wx_hourly.parquet ../out ../models ../web
python test_parity.py ../models ../out ../web
(cd ../web && python -m http.server 8765 &) ; node test_scenarios.mjs http://localhost:8765
python gate.py ../models/report.json <previous web/data/meta.json>
```
Which checks to run: JS-only UI change -> `node --check` the file and view the page via
`python -m http.server` in `web/`. Change to `engine.js`, `transfer.js` or `gbm.js` -> run
`test_scenarios.mjs` (needs only the committed `web/`); `gbm.js` also `test_parity.py` (needs
`models/` and `out/` from a rebuild). Feature or model change -> full chain above.
Full rebuild is heavy (the workflow allows 340 min); prefer letting Update model do it.

## Monthly update (data flow)
BTS refuses connections from cloud servers, so downloads run on Alvin's computer.
1. `scripts/download_bts.sh --latest` (Windows: `download_bts.ps1 -Latest`) downloads new months
   (marketing-carrier file, reporting-carrier fallback), uploads them to the `bts-zips` release,
   then runs `gh workflow run update-model.yml`. Needs `gh auth login`.
2. Scheduled by `scripts/install_monthly_mac.sh` (launchd, the 20th at 10:07, log
   `~/Library/Logs/layover-risk-bts.log`) or `install_monthly_windows.ps1`. Installed on his Mac (from chats).
3. Update model: fetch `bts-zips` + `training-data` releases; convert new months, keep the last
   `window`; incremental weather; save parquet back to `training-data`; then steps 3-7 above
   (split = last month minus 12); gate vs the previous `meta.json`; commit `web/model`,
   `web/data/*.json`, `web/data/flights`, `docs/backtest_report.json` as "layover-risk bot"; call Deploy site.
4. GitHub pauses scheduled workflows after 60 days without commits; monthly bot commits keep the
   hourly weather refresh alive. If it stops, run Deploy site manually.

## Conventions
- Python features (`build_dataset.py`) and JS features (`engine.js`) must stay identical. Any feature
  change touches both, then retrain, export and parity-test.
- Models are monotonic: risk never rises with a longer layover or falls with a longer required transfer.
- Model outputs in `web/model` and `web/data` are generated; normally only the Update model
  workflow commits them. Don't hand-edit (except `intl_data.json` source, then re-export).
- Visual style (verified in `style.css`/`ui.js`): paper grey, ink, one sign yellow (`--sign`);
  blue = better than average, magenta = worse; Barlow Condensed + Atkinson Hyperlegible; icons and
  charts over sentences. The palette was chosen colour-blind-safe (from chats).
- Accuracy claims on the site must match `docs/METHODOLOGY.md` / `docs/backtest_report.json`.

## Current status (2026-12-15)
- Live and working: flight-number-first home page, Airports map and boards, per-airport pages.
- Model trained on BTS Jul 2023 - Sep 2026 (`meta.json` data_months 2023_07..2026_09, generated
  2026-12-12). Year-ahead backtest: log loss 0.358, Brier 0.1106, AUC 0.875 vs slack-only 0.385/0.1185/0.862.
- Update model has run once end to end (bot commit f1b8089, 2026-12-12). Next scheduled local run:
  2026-12-20, should pick up Oct 2026 if BTS has published it.
- No API keys are used: live data comes from keyless aviationweather.gov and FAA NAS status endpoints.

## Known issues / gotchas
- Flight-number lookup covers US airlines' domestic flights only; international legs need route
  and times typed from the booking. Schedules can be up to ~3 months old.
- Non-US airports rely on published punctuality (measured for ~30 European airports, regional
  estimates elsewhere). Different-airport connections (e.g. LGA-JFK) aren't supported.
- Transfer times are modelled, not measured; airline holds only partly visible; cancellation
  model AUC ~0.71.
- `fetch_live.py` run locally writes `web/data/live/` which is not in `.gitignore`; don't commit it.
- `test_scenarios.mjs` needs `web/` served over HTTP (it fetches like the browser).
- Carrier quirks in `engine.js`: `CARRIER_ALIAS` maps HA to AS; `DEFUNCT` flags NK (stopped May 2026).

## Next steps (prioritized)
1. Confirm the 2026-12-20 local run uploads Oct 2026 and the Update model gate passes (approved ongoing process).
2. Better international data. On 2026-12-13 Claude proposed (suggestion, awaiting Alvin's answer;
   do not start without his go-ahead) (from chats):
   a. free foreign punctuality data (UK CAA monthly, Brazil ANAC VRA flight-level, Eurocontrol,
      Australia BITRE) and growing from 68 to ~120 hubs (slow part: hand-written transfer notes per airport);
   b. international flight-number lookup through a paid API (AeroDataBox or FlightAware AeroAPI)
      behind a Cloudflare Worker so the key isn't in the public repo; needs Alvin to get a key;
   c. a trained foreign-hub model needs paid flight history; suggested skipping.
   Suggested order: a, then b if he gets a key.
3. Future scope: the price-tracking side of the original idea (from chats; no design yet).

## Read only when needed
- `docs/METHODOLOGY.md` (~13 KB): research behind each factor, data sources, features, accuracy
  tables, rolling experiments, behaviour checks, limitations. Read before changing the model or
  transfer ranges.
- `docs/backtest_report.json`, `docs/rolling_experiments.json`: raw metrics (large; grep, don't read whole).
- `README.md`: human overview and quick start.
- `pipeline/intl_data.json` (~18 KB): read the `_about` key first.
