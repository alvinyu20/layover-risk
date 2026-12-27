# CLAUDE.md: Layover Risk Scorer

Agent entry point. Last reviewed 2026-12-22. Lines marked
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
- `.github/workflows/deploy.yml` ("Deploy site"): on pushes to main that touch the site, four times a day (just after each round of TAFs; GitHub may start it hours late),
  manual, and when called by Update model. Runs `pipeline/fetch_live.py web` (METAR/TAF +
  FAA status into `web/data/live/`, not committed) and refreshes `web/data/callsigns/` from a
  shallow clone of vradarserver/standing-data, then publishes `web/`. Skips if
  `web/model/A.json` is missing.
- `.github/workflows/flight-times.yml` ("Flight times"): Tuesdays and manual. Rebuilds `web/data/times/`
  from the last 7 days of adsb.lol archives (~25 GB, one day at a time) and commits it; the next
  scheduled deploy publishes it.
- `.github/workflows/update-model.yml` ("Update model"): manual only (`window`=39 months,
  `force`=false). See "Monthly update" below.

- `.github/workflows/health.yml` ("Health check"): daily. `pipeline/health.py --issue` keeps one GitHub issue, assigned to Alvin, open while
  flight data, flight times, live weather, the track record or a workflow run is stale or failed. Test it with `pretend=weather`.
  It lets missing BTS data slide until the 25th.

- **Publishing without Actions** (agreed with Alvin, 2026-12-23, while his Actions is off): `scripts/publish_branch.sh [commit]` puts the committed `web/` at the top of
  the `gh-pages` branch with an empty `.nojekyll`. That file is there because Pages otherwise runs a Jekyll build, which needs Actions; the site is finished
  HTML/CSS/JS, so it needs no build. Pages must be set to "Deploy from a branch", `gh-pages`, `/ (root)`. Never point Pages at `main`: the site is in `web/`, so the
  home page would be a 404. No live weather or FAA alerts this way.
  Switched on by Alvin and confirmed live 2026-12-23. Two publishes close together can finish in the wrong order and leave the older one live: publish once, wait for
  its deployment to succeed (`gh api repos/alvinyu20/layover-risk/deployments`), and if an older one finished later, run the script again. When Actions is back: merge the waiting branch into `main` first, or the next deploy puts the old
  site back; then set Pages' source to "GitHub Actions".

## Architecture / key files
Pipeline (Python 3.13, `pipeline/requirements.txt` pins versions), in run order:
1. `fetch_bts.py`: BTS zips -> slim monthly `raw/bts_YYYY_MM.parquet` (`--zips` converts local zips).
2. `fetch_weather_hist.py`: IEM hourly METAR -> `wx/wx_hourly.parquet` (incremental via `--existing`).
3. `build_dataset.py`: simulated connections (`out/pairs_*.parquet`) and onward-cancellation rows (`out/canc_*.parquet`).
4. `train.py`: models A (full, US), B (portable, international), C (onward cancellation);
   out-of-time backtest -> `models/report.json`; `--final` refits on the latest 12 months.
5. `export_web.py`: writes `web/model/{A,B,C}.json`, `web/data/{airports,carriers,routes,meta,intl}.json`,
   `web/data/flights/<carrier>.json` (schedule lookup; AA AS B6 DL F9 G4 UA WN). `intl.json` is a copy of `pipeline/intl_data.json`.
   Also merges `pipeline/intl_measured.json` into `web/data/intl.json` (key `measured`) and adds
   ~2,900 world airports (metadata + `region`) so any route from `callsigns/` can be scored.
   Run `export_callsign_routes.py` first (it reads `web/data/callsigns/`).
6. `airport_stats.py`: `web/data/airport_stats.json` (417 airports, 12 boards; Europe boards rank
   measured figures only).
   Ends by running `grades.py` (also run by `refresh_intl.py`): `web/data/grades.json`, the airport letter grades.
   Transfer = `conn` curve in the US, published minimum connection time elsewhere; comfort = AirHelp survey letters.
   Source is the hand-kept `airport_grades.json`; it must never hold AirHelp's raw scores. Rules in METHODOLOGY "Airport grades".
   Before all this, `track_record.py ../raw ../web` grades new months: replays the site from git as it stood before each month
   (`score_record.mjs` runs that copy's own `engine.js`) and appends to `web/data/track_record.json`. Never edit or regrade old months.
   Shown on `record.html` + `js/record.js` and as a line on each US result. Needs full git history.
7. Checks: `test_parity.py` (writes cases, runs `test_parity.mjs` against `web/js/gbm.js`; fails if
   any |JS - Python| > 1e-6), `test_scenarios.mjs` (behaviour checks via `web/js/engine.js`),
   `gate.py` (quality gate).
International data (before export): `fetch_intl.py <workdir>` (UK CAA monthly CSVs measured exactly
in the training definitions; EUROCONTROL `All_Pre-Departure_Delay.xlsx` mapped to late shares, fits
validated in METHODOLOGY) -> `intl_measured.json` (committed); `export_callsign_routes.py
<standing-data checkout> ../web <date>` -> `web/data/callsigns/<IATA>.json` (worldwide usual route
per flight number, no times). `fetch_intl.py` also measures Brazilian airports from ANAC (`--only-anac` for
just that; if ANAC is down the committed figures are kept); `refresh_intl.py ../web` then updates the
site's international data without raw/models.
Flight times: `export_flight_times.py fetch <work>` (compiles `adsb_events.cpp`, needs zlib) then
`build <work> --web ../web` -> `web/data/times/<IATA>.json` (`{number: {"LHR-SEA": [dep, arr, weekdays,
days seen, 1 if "probably"]}}`, local minutes, estimated). `taxi_out.json` = BTS median taxi-out. `test_lookup.mjs` checks it.
`test_booking.mjs` tests `web/js/booking.js` (paste parser); `test_trips.mjs` tests `web/js/trips.js` (saved trips and links); `test_arrive.mjs` tests `web/js/arrive.js` (arrival odds).
Other: `common.py` (time zones, holidays, aggregates), `experiments.py` (rolling-origin experiments
-> `docs/rolling_experiments.json`), `build_map.mjs` (one-off: `web/data/world.json`),
`intl_data.json` (hand-curated: 125 international hubs, carriers, Schengen, US CBP/preclearance rules,
`country_region`).

Site (`web/`, plain ES modules): `index.html`+`js/app.js` (check a connection: two views, `body[data-view=form|result]`, with the result at
`#result` so Back returns to the form; finished flights fold into tickets (`fold`/`settle`); `timeline()` draws the layover to scale; charts,
backup flights and weather sit under "More detail"; `js/share.js` draws the share picture on a canvas): start airport, flight cards, `engine.findFlight` lookup (tracked last week > US schedule > usual route) with status match/check/pick/none, paste via `js/booking.js`), `airports.html`+
`js/airports.js` (the region buttons filter everything: `show(region)` builds map, tiles, top 10s and charts from `airport_stats.json`;
estimated on-time figures are never ranked; region kept in the URL hash), `airport.html`+`js/airport.js`. `js/engine.js` rebuilds the training features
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
Which checks to run: any page change -> look at it on desktop AND on an iPhone, always both (Alvin asked for this).
`.github/workflows/pages-check.yml` ("Pages check") does it on every branch push that touches the pages, but not on main: it runs
`test_pages.py` in desktop Chrome and in Safari on Apple's iPhone simulator (free, public repo). Always push to a branch first, then main.
**Go easy on Actions** (Alvin, 2026-12-22): GitHub turned Actions off for his account that day, reason unknown, after 27 runs in two days. Run `test_pages.py chrome`
locally until it passes, then push the branch once so the iPhone check runs once per change, not per attempt.
Its screenshots are attached to the run; a cloud session may not be able to download them, so read the log. Real finger taps
aren't covered: the simulator stalls touches there, so buttons are pressed from inside the page. Change to `findFlight` -> `test_lookup.mjs`. Change to `engine.js`, `transfer.js` or `gbm.js` -> run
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
   (split = last month minus 12), plus `fetch_intl.py` (failure is a warning; the committed
   `intl_measured.json` is kept) and `export_callsign_routes.py` before export; gate vs the previous
   `meta.json`; commit `web/model`, `web/data/*.json`, `web/data/flights`, `web/data/callsigns`,
   `pipeline/intl_measured.json`, `docs/backtest_report.json` as "layover-risk bot"; call Deploy site.
4. GitHub pauses scheduled workflows after 60 days without commits; monthly bot commits keep the
   scheduled weather refresh alive. If it stops, run Deploy site manually.

## Conventions
- Python features (`build_dataset.py`) and JS features (`engine.js`) must stay identical. Any feature
  change touches both, then retrain, export and parity-test.
- Models are monotonic: risk never rises with a longer layover or falls with a longer required transfer.
- Model outputs in `web/model` and `web/data` are generated; normally only the Update model
  workflow commits them. Don't hand-edit (except `intl_data.json` source, then re-export).
- Maps run edge to edge behind the headline: `WorldMap({fill: true})` takes its height from CSS, `view(box, animate, inset)` keeps the route clear
  of text, `placeLabels()` keeps labels off the route lines. Charts are grey with one coloured bar (magenta worst, blue best).
- Clock times go through `clockTime()` (the device's own 12 h or 24 h). Section headings have no icons; board titles do.
- The header is static HTML in all five pages (change all five; `how.html` is "How it works", linked from the footers). Tapping an airport code grows it into the airport page's headline
  through cross-page view transitions; `airport.html` writes the code before any data loads so that works.
- Visual style (verified in `style.css`/`ui.js`): paper grey, ink, one sign yellow (`--sign`);
  blue = better than average, magenta = worse; Barlow Condensed + Atkinson Hyperlegible; icons and
  charts over sentences. The palette was chosen colour-blind-safe (from chats).
- Phones: nothing may scroll sideways at 320-430 px, and anything tappable is at least 44 px on touch screens (the `(pointer: coarse)` block at the end of `style.css`;
  links inside sentences are exempt). In the airport lists the whole row is the link; near misses on a map open the closest dot within 22 px (`map.js`).
- Accessibility (WCAG 2.2 AA, audited and fixed 2026-12-23; axe finds no violations): text at least 4.5:1, also over the map (`--mute`), and edges of fields and choices 3:1
  (`--field`). Every chart takes a `name` and describes itself in `aria-label`. Map dots aren't in the Tab order: a map is one described picture (`describe()`), so every
  airport on it must be reachable elsewhere. After a change of view focus goes to `focusView()`; buttons that vanish when pressed hand focus on. `fail(field, msg)` ties an
  error to its field. `sr()` adds words for screen readers; don't use `aria-label` on something with visible text. `test_pages.py` `named()` guards the basics.
- Accuracy claims on the site must match `docs/METHODOLOGY.md` / `docs/backtest_report.json`.

## Current status (2026-12-22)
- Model: retrained 2026-12-20 on BTS data through Oct 2026 (eb8be91, first fully automatic monthly run).
  Year-ahead backtest, realistic slice: log loss 0.359, Brier 0.1108, AUC 0.872 vs slack-only
  0.386/0.1189/0.860.
- Flight form fills in route and both times from flights tracked last week, worldwide. Checked against real
  schedules a week ahead: departure within 15 min 79-80%, arrival 66-70%. Falls with lead time (METHODOLOGY).
  Always marked "check your booking" until confirmed.
- Brazil: 42 airports measured from ANAC. Model B tested on 454k real Brazilian connections: log loss 0.305
  vs 0.316 for a Brazil-fitted slack rule; overstates low risks (7.2% predicted, 4.2% actual), understates
  high ones. Model left unchanged on purpose: one country isn't enough to recalibrate every hub.
- International punctuality: 24 UK airports (UK CAA), 42 Brazilian (ANAC), 24 ACI hubs with their own
  EUROCONTROL seasonality, 56 more European airports estimated from EUROCONTROL.
- Airport grades (2026-12-21): 199 transfer (177 US, 22 foreign hubs), 204 comfort. AirHelp's terms neither allow nor forbid
  reuse; Alvin chose to go ahead with letters only, credited (from chats).
- First screen (2026-12-23, approved by Alvin; replaced the "New here?" line of 2026-12-22): headline, one line on who it's for and what you get, then for new
  visitors only (`welcome()` in `app.js`, `body.first`: the first hour, until the example is used or a trip is checked; localStorage `layover-risk-welcome`)
  "Check my layover" (goes to the form), "See an example", and the example's own odds pinned to the map (`exampleOdds()`, `placeOdds()`). The example has three
  labels (`addTips()`, class `.guide`; `.tip` is the map tooltip) and ends on "Now try yours". On phones the Check button is only pinned once the form has something in it
  or the visitor isn't new.
- Easier navigation (2026-12-23, ideas picked by Alvin): `js/trips.js` turns a trip into short text, used for the form kept in the tab (sessionStorage
  `layover-risk-draft`, so Back and reload keep the trip and its result), three recent trips (localStorage `layover-risk-trips`, dropped the day after they
  end, never the example) and links (`#trip=…`, after the # so it isn't sent to the server; never includes the "You" choices). `engine.laterOnDay()` finds
  the airline's later flights and `score(conn, {quick: true})` their odds; tapping one swaps it in (`swapFlight`). `jumpBar()` in `ui.js` builds the section bar
  from `data-jump`. Menu has words on phones. Not picked: starred airports.
- First-timer fixes (2026-12-24, list approved by Alvin): an untouched flight card shows only number and date (`shorten()`, `.is-short`); `showError(msg, field)` moves the message
  next to its field; "Check my layover" is the one name for the main action; phones show four top 10 lists (`FIRST`) and a "Show all" button; airlines in `DEFUNCT` aren't listed;
  `how.html` explains the score in plain words and must agree with METHODOLOGY; link previews are the `og:` tags in each page plus `web/icons/preview.png`, drawn from the
  real first screen by `scripts/make_preview.py` (no `og:url`: it would drop `?code=` and `#trip=` from shared links). Not picked: removing live weather from the site's description.
- Less clutter (2026-12-24, list approved by Alvin): anything said twice was cut. Gone: the "Time you need vs risk" chart, "About this estimate" notes, later flights that would miss the
  next one (an alert says so if none is left), the Airports page's fact tiles and "US" tags (one line under the heading instead), the comfort chart where it only counted grades
  (they're on a curve), the airport page's 1 h connection and source tiles. The track record's month table waits for a second month. Estimates must still be labelled as such:
  airports with no monthly chart carry a "Source:" line. Kept by choice: the weather box when there's no forecast, the comfort grade on the result, the "Busiest" list.
- **The result leads with arriving, not missing** (2026-12-25, Alvin picked this and the ticket question; it replaced "x% would miss"): the big number is `outcome().planned` in
  `js/arrive.js` = on the planned flight and it isn't cancelled. `ladder()` shows what happens otherwise: later that day, overnight wait (a range, because free seats aren't
  known), or a new ticket when `tickets` is "separate". The miss score and cancellation odds sit under "What could go wrong". The model, the track record and the odds on later
  flights still speak of missing. "Booked on: one ticket / separate tickets" is always visible between two flights. The overnight range is untested against real outcomes, and only given when `laterOnDay().complete`
  (US schedule): tracked flights miss too many abroad (LH FRA-MUC: 2 of about 17) to say that no flight is left.
  Also suggested, not picked yet: comparing options with a price box.
- No API keys and nothing paid. Alvin ruled out paid lookups on 2026-12-21 (from chats).

- UI refresh (2026-12-22, ideas picked by Alvin): tickets, folding form, timeline, full-width maps, reveal, page transitions, share card,
  home-screen icon. Not picked: dark mode, touchable charts.

## Known issues / gotchas
- 2026-12-22: "Actions has been disabled for this user" (HTTP 422). Only GitHub Support can lift it. Until then nothing deploys or refreshes,
  and the health check can't warn anyone, because it runs on Actions too.
- Cloud sessions can't load Google Fonts, so text looks wider in local screenshots; install `@fontsource/barlow-condensed` and
  `@fontsource/atkinson-hyperlegible` from npm as system fonts first.
- Flight times come from volunteer receivers: mainland China is missing (that end stays blank), South America
  is patchy. Callsigns with letters are matched only when unambiguous (`resolve_letters`),
  so much European short-haul isn't found; nor are codeshare numbers.
  Southwest and Allegiant renumber at every schedule change.
- adsb.lol starts a new repository each year (`globe_history_2027`); the script tries this year's and last year's.
- ANAC VRA quirks: all times are Brasilia time (UTC-3) even for foreign airports; ~5% of flights, mostly
  foreign airlines, have no planned time; the file for a month appears about the 28th of the next.
- Australia BITRE isn't ingested: `www.bitre.gov.au` is allowed, but connections from the session fail or
  time out (2026-12-21). It would need a download from Alvin's Mac.
- Transfer rules are source-checked for 9 of 125 hubs: TPE SIN NRT HND HKG ICN PEK PKX MNL (2026-12-26; `rules` = date and pages, `weak` = no official page). They're the hubs
  Alvin uses most (from chats). Of the rest, 57 (added 2026-12-18) came from general knowledge and the others have no source recorded.
  Per-hub fields for domestic/international connections: `exit`, `transit`, `split` (explained in `_about`). Beijing domestic to international still looks too quick (METHODOLOGY).
- Phone layout is checked in Safari on the iPhone simulator, not on a physical iPhone.
- Outside the US the Airports page has no cancellation, taxi or weather lists; Asia, Middle East & Africa and Oceania have no
  on-time lists either. Weather could be added: IEM has foreign METARs, but the host is blocked in cloud sessions.
- Non-US airports without measured data use regional estimates. Different-airport connections
  (e.g. LGA-JFK) aren't supported.
- Transfer times are modelled, not measured; airline holds only partly visible; cancellation
  model AUC ~0.71.
- `fetch_live.py` run locally writes `web/data/live/` which is not in `.gitignore`; don't commit it.
- `test_scenarios.mjs` needs `web/` served over HTTP (it fetches like the browser).
- Carrier quirks in `engine.js`: `CARRIER_ALIAS` maps HA to AS; `DEFUNCT` flags NK (stopped May 2026).

## Next steps (prioritized)
0. Watch the track record: October 2026 came out too gloomy (said 9.7%, happened 7.1%). If November and December (graded about Jan 20 and
   Feb 20, 2027) agree, look at how strongly the model leans on the last three months. Don't retune on one month.
1. Alvin to check the flight form on his iPhone; fix what he reports.
2. Find published connection times for the ungraded hubs (NRT, IST, ZRH, BKK first); an official source for Beijing's transfer rules.
3. Australia BITRE, only if the files can be downloaded on his Mac (monthly route averages; can't test the model).
4. A second country with flight-level data would show whether model B's low-risk overstatement is general;
   recalibrate only then.
5. Future scope: the price-tracking side of the original idea (from chats; no design yet).

## Read only when needed
- `docs/METHODOLOGY.md` (~13 KB): research behind each factor, data sources, features, accuracy
  tables, rolling experiments, behaviour checks, limitations. Read before changing the model or
  transfer ranges.
- `docs/backtest_report.json`, `docs/rolling_experiments.json`: raw metrics (large; grep, don't read whole).
- `README.md`: human overview and quick start.
- `pipeline/intl_data.json` (~18 KB): read the `_about` key first.
