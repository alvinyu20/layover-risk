# How Layover Risk works, and how accurate it is

## What the number means

The score is the probability that you will **not be on your planned onward flight** because:

- your inbound flight is cancelled or diverted, or
- it arrives too late for you to get from its gate to the onward flight's door before the door closes.

"Too late" accounts for the onward flight's own punctuality. When the onward flight is also late,
your connection gets easier; when it pushes back early, it gets harder.

The chance that the **onward flight itself is cancelled** is shown separately. That risk exists
whatever your layover, and it gets you rebooked rather than stranded mid-connection.

## Data

| Source | What it provides | Coverage |
| --- | --- | --- |
| [BTS Marketing Carrier On-Time Performance](https://www.transtats.bts.gov/) | Every domestic flight by the reporting US airlines: schedule, actual gate times, cancellations, diversions, tail numbers, marketing and operating carrier | Jul 2023 – Sep 2026, 24.9 million flights (AA, AS, B6, DL, F9, G4, UA, WN; HA until its 2026 merger into AS; NK until it stopped flying in May 2026) |
| [Iowa Environmental Mesonet ASOS archive](https://mesonet.agron.iastate.edu/request/download.phtml) | Hourly airport weather observations (METAR) | 255 US airports, the same period, about 99.7% of hours present |
| [aviationweather.gov](https://aviationweather.gov/data/api/) | Live METARs and TAF forecasts, worldwide | Refreshed hourly by the deploy workflow (the API doesn't allow browser requests, so the site serves an hourly snapshot) |
| [FAA NAS Status](https://nasstatus.faa.gov/) | Ground stops, ground delay programs, closures | Shown as alerts, hourly |
| [ACI EUROPE Airport Performance Network](https://www.aci-europe.org/) | Arrival and departure punctuality for 30 large European airports (2025 annual), monthly network averages for seasonality | Measured |
| Cirium On-Time Performance Review 2025, OAG Punctuality League | Punctuality for selected non-US airports and airlines | Measured where available; regional estimates otherwise, labelled as such |
| [UK CAA punctuality statistics](https://www.caa.co.uk/data-and-analysis/uk-aviation-market/flight-punctuality/) | Every scheduled flight at 25 UK airports, by airport, route, airline and direction, in delay bands, monthly | Latest 12 months; converted exactly to the training definitions (below) |
| [EUROCONTROL pre-departure delay, all causes](https://ansperformance.eu/data/) | Daily departures and total departure-delay minutes for ~330 European airports | Latest 12 months; mapped to late shares (validation below) |
| [Virtual Radar Server standing data](https://github.com/vradarserver/standing-data) | The usual route of each airline flight number worldwide (no times), crowd-maintained, CC0 | 834 airlines; refreshed on every deploy |

Data checks before modelling: every day of every month is present; monthly on-time rates (68–86%)
track known events (the July 2024 CrowdStrike outage, the November 2025 shutdown flight cuts, the
January 2026 storms at 4.8% cancelled); and about 12% of flights arrived 45+ minutes late or not
at all, in line with published industry analyses.

## What drives layover risk (research summary)

| Factor | Evidence and how it's handled |
| --- | --- |
| **Slack** (layover minus the time you need) | Dominates everything else. Modelled exactly, because your personal transfer time is integrated over (see below) |
| **Time of day** | Delays accumulate through the day as aircraft carry lateness from flight to flight; morning connections are safest. Learned from data (arrival hour, onward departure hour) |
| **Season and holidays** | Summer thunderstorms and winter storms dominate; holiday peaks add congestion. Learned (month, days to nearest holiday, recency-weighted) |
| **Connecting airport** | Capacity-constrained airports (SFO low clouds, the New York airports, ORD) run late more often; but where departures are also late, connections suffer less. Learned per airport and airline |
| **The specific flights** | The inbound's recent arrival record, the onward flight's departure record (including early pushbacks), the route and the origin airport. Trailing 3-month statistics |
| **Weather** | Thunderstorms, low cloud or visibility, snow, freezing precipitation and gusts at the hub and the inbound origin. Learned from hourly observations; live forecasts used within about 30 hours, blended toward "unknown" as lead time grows, with TEMPO/PROB groups as probability-weighted scenarios |
| **Getting off the plane** | 2–8 min from the front, 5–14 from the middle, 8–20 from the back; ×1.35 for wide-bodies |
| **Walking and terminal changes** | Airport-specific walk times for 50 US hubs. Terminal changes that need security re-screening add a TSA queue (PreCheck shorter) |
| **US entry** | All international arrivals clear CBP at the first US airport, collect checked bags, re-check them and re-screen, even when connecting onward internationally (the US has no sterile transit). Queue ranges per airport; Global Entry and visitor status change them. Flights from preclearance airports (Canada, Dublin, Shannon, Abu Dhabi and others) arrive as domestic |
| **Foreign hubs** | Schengen passport checks when crossing the Schengen boundary, transfer security where required (e.g., all transfers at LHR, CDG, IST, DXB, DOH), entry and bag recheck for international-to-domestic connections in countries that require it, US preclearance when connecting to the US, terminal changes. Curated for 125 hubs in `pipeline/intl_data.json` |
| **Boarding cutoff** | Doors close about 10 minutes before departure (6–15); 12–22 for international departures |
| **Separate tickets** | Checked bags must be collected and re-checked before the next airline's bag-drop deadline (45 min domestic, 60 international), and there's no rebooking protection |

## Method

### 1. Simulated connections from real flights

For each month, every inbound flight at an airport is paired with up to two real later departures
of the same airline network from that airport, 25–330 minutes later (not back to where it came
from, and not continuing on the same aircraft). That gives about 17 million connections, each with
known actual outcomes: how late the inbound arrived, whether it was cancelled or diverted, and when
the onward flight actually pushed back.

Each connection gets a "required transfer time" T, drawn uniformly from 5 to (layover + 60)
minutes. Its label is *miss* if the inbound didn't arrive, or if

    (inbound arrival delay) − (onward departure delay) > layover − T

So the model learns the whole risk curve as a function of T, and the browser can integrate it
over your own transfer-time distribution.

### 2. Features (all known before travel)

- **Identity:** connecting airport, origin airport, onward destination, airline network.
- **Calendar:** month, day of week, days to the nearest US holiday.
- **Times:** scheduled arrival hour, onward departure hour, layover, block times, distance.
- **Trailing 3-month statistics:** for the inbound flight number, its route, both airports, the
  airline, and the airline at the hub (share 15+ and 60+ minutes late, mean delay, cancellation
  rate, early-departure rate).
- **Weather:** hourly at the hub around arrival and at the origin around departure. Hidden on a
  random half of training rows, so the model also learns the "no forecast yet" case.

To handle international trips and foreign airlines, the inbound or onward leg's identity is also
hidden on a random 10% of rows. That costs little accuracy when a leg really is unknown (see
below).

### 3. Models

LightGBM gradient-boosted trees with monotonic constraints: risk can never go *up* when the
layover grows or *down* when you need more time.

- **Model A (full):** used whenever the connecting airport is in the US data.
- **Model B (portable):** uses only aggregate punctuality figures, times, block time and weather,
  so it works for any airport worldwide given published punctuality.
- **Model C:** the onward flight's cancellation probability.

Training uses the latest 12 months, weighted toward recent months (half-life 6 months).

### 4. In the browser

The site rebuilds the exact training features for your flights. It samples your transfer time
4,000 times from its components and averages the model over 20 quantiles of that distribution. It
also mixes in forecast weather scenarios. The JavaScript tree evaluator reproduces the Python
predictions to within 1×10⁻⁹ on 9,000 test cases (`pipeline/test_parity.py`).

## Accuracy

All results are **out of time**: the model is scored on months it never saw. "Realistic slice"
means transfer times of 15–90 minutes and layovers of 30–240 minutes, which is what people
actually book. Including impossible connections would flatter the numbers.

### Year-ahead backtest

Trained through Sep 2025, tested on Oct 2025 – Sep 2026 (561,926 realistic test connections).
This is pessimistic, because the live model is retrained monthly.

| Model | Log loss ↓ | Brier ↓ | AUC ↑ |
| --- | --- | --- | --- |
| **Full model (A)** | **0.358** | **0.1106** | **0.875** |
| Portable model (B, used abroad) | 0.364 | 0.1122 | 0.870 |
| Rule of thumb: layover slack only | 0.385 | 0.1185 | 0.862 |
| Airport × month × slack lookup table | 0.393 | 0.1227 | 0.848 |

With the inbound leg's identity hidden (as for a flight from abroad), log loss on all test
connections goes from 0.327 to 0.330; with the onward leg hidden, to 0.328.

### Calibration (year-ahead, realistic slice)

| Predicted | Connections | Average predicted | Actually missed |
| --- | --- | --- | --- |
| 1–2% | 42,118 | 1.6% | 1.6% |
| 2–5% | 129,206 | 3.3% | 3.7% |
| 5–10% | 98,209 | 7.2% | 7.6% |
| 10–15% | 52,383 | 12.3% | 12.7% |
| 15–20% | 33,490 | 17.3% | 17.8% |
| 20–30% | 42,432 | 24.6% | 24.7% |
| 30–40% | 28,090 | 34.7% | 34.6% |
| 40–50% | 22,177 | 44.9% | 43.6% |

It holds across airports (ORD 29.1% predicted vs 29.7% observed, ATL 25.8% vs 26.1%, DEN 27.4% vs
27.2%) and airlines.

### Does it beat the rule of thumb at the same slack?

Connections were grouped by slack, then split into fifths by the model's predicted risk:

| Slack | Safest fifth missed | Riskiest fifth missed | AUC within group |
| --- | --- | --- | --- |
| 0–15 min | 14.0% | 42.1% | 0.65 |
| 15–30 min | 6.9% | 27.8% | 0.66 |
| 30–45 min | 5.1% | 21.1% | 0.66 |
| 45–60 min | 3.9% | 16.1% | 0.66 |
| 60–90 min | 2.5% | 12.1% | 0.66 |

At the same cushion, the riskiest connections fail about four times as often as the safest. A
rule of thumb can't see that difference.

### Rolling-origin experiments (how the final design was chosen)

Each quarter from Oct 2025 to Sep 2026 was predicted by a model trained only on data that would
have been published three months before the quarter began. Results are on the realistic slice.

| Variant | Log loss | Brier | AUC | Calibration error | Kept? |
| --- | --- | --- | --- | --- | --- |
| Baseline (2M rows, all history) | 0.3604 | 0.1109 | 0.8724 | 0.0101 | |
| + recency weighting | 0.3603 | 0.1110 | 0.8723 | 0.0063 | yes |
| + nationwide "system stress" features | 0.3603 | 0.1110 | 0.8723 | 0.0066 | no gain |
| + isotonic recalibration | 0.3616 | 0.1113 | 0.8709 | 0.0037 | no: hurts both scoring rules |
| + 5M rows, bigger trees | 0.3592 | 0.1107 | 0.8734 | 0.0084 | no: same as smaller trees |
| + 5M rows | 0.3592 | 0.1106 | 0.8733 | 0.0082 | yes |
| + latest 12 months only | **0.3586** | **0.1106** | **0.8738** | 0.0073 | **yes (final)** |

Older data (2023–24) slightly *hurt*, because airline operations drift. So the 39-month download
is plenty: 12 months to train, 12 held out, 3 months of warm-up for trailing statistics, plus
slack.

### Behaviour checks (run before every deploy)

`pipeline/test_scenarios.mjs` must pass:

- Risk falls as the layover grows.
- Risk rises with harder transfers, with separate tickets plus bags, and with thunderstorms.
- A typical 1-hour domestic connection lands in a low-to-moderate range.
- A 35-minute evening O'Hare connection is high.
- A Frankfurt → Chicago → Seattle trip with US entry is plausible, and Global Entry with no
  checked bags lowers it.
- A Frankfurt connection uses the portable model.

## International punctuality

The portable model (B) needs four numbers for a foreign connection: how often the hub's arrivals
and departures run more than 15 minutes late, how often the origin's departures do, and the
airline's record. In the US training data a "late arrival" is one more than 15 minutes late or
cancelled, out of all scheduled arrivals; a late departure is one leaving more than 15 minutes late,
out of departures operated.

- **UK (measured).** The UK CAA files give each airport's flights in delay bands plus cancellations,
  so the training definitions are reproduced exactly, month by month, for 24 UK airports
  (`pipeline/fetch_intl.py`).
- **Europe (published level, own seasonality).** For the 24 hubs with a published ACI EUROPE 2025
  level we keep that level and replace the old Europe-wide monthly multiplier with each airport's
  own month-to-month pattern from EUROCONTROL data. Within an airport, EUROCONTROL's average
  departure delay and the measured late share move together almost perfectly (median monthly
  correlation 0.98 across UK airports).
- **Europe (estimated).** 56 more European airports get estimates from EUROCONTROL's average
  all-cause departure delay through a logit-linear mapping:

| Mapping | Fitted on | Tested on | Error | Regional average instead |
| --- | --- | --- | --- | --- |
| Late departures | 120 UK airport-months (r = 0.97) | 23 continental hubs vs ACI 2025, out of sample | 2.5 points mean absolute, bias −0.6 | 5.9 points |
| Late arrivals | 23 continental hubs | Leave one airport out | 2.1 points | 3.2 points |

  A UK-fitted arrival mapping was rejected: it ran 5.3 points high on the continent (UK arrivals
  really are later), worse than the regional average.
- **Elsewhere**: Cirium/OAG figures where published, otherwise a regional estimate, labelled as
  such on the site. 125 hubs have hand-written transfer rules; any other airport gets typical
  times and its region's punctuality.

## Looking up a flight number

Two free sources, neither reliable alone for a future date:

- the last month of US on-time data (route and times, US airlines only, about 3 months old);
- community flight-tracking routes (route only, worldwide, refreshed on every deploy).

Measured on real flights (June schedule plus mid-September route data, against what flew in
September; 150,000 flight-days, US airlines):

| Lookup status | Share of flights | Right route, starting airport unknown | Right route, starting airport known |
| --- | --- | --- | --- |
| Both sources agree | 28–32% | 75% | 98% |
| One source only | 11–36% | 55% | 89% |
| Several candidates (asks you to pick) | 3–59% | true route offered 63% | true route offered 79% |

So the site asks for the starting airport first; each later flight starts where the previous one
lands. Even on the right route, three-month-old times were within 10 minutes only 56% of the time
(74% for one-month-old), so schedule times are shown as "check your booking" until confirmed or
edited, and results note unconfirmed times. Southwest and Allegiant renumber flights at every
schedule change, so their numbers rarely match. "Paste from your booking" avoids lookups
altogether; the parser is tested on eight confirmation formats (`pipeline/test_booking.mjs`).

## Known limitations

- **Transfer times are modelled, not measured.** No public data records how long passengers take
  to change planes. The component ranges come from airline minimum-connection standards, airport
  layouts and CBP queue data. The *flight* side of the model is fully data-driven.
- **Airline holds** for connecting passengers are only partly visible: they appear as onward
  departure delays in the data.
- **Cancellation spikes** (storms, outages, government shutdowns) can't be foreseen weeks ahead.
  The onward-cancellation model is only moderately discriminating (AUC about 0.71). The first
  version also under-predicted its riskiest band (6.5% predicted vs 11.9% actual) because early
  stopping on two calm months cut it to 19 trees. The quality gate caught that; with a fixed 150
  rounds of simpler trees the band is calibrated (6.7% vs 6.8%). Live weather and FAA alerts help
  within a day or two.
- **Outside the US**, flight-level history isn't available, so the portable model hasn't been
  tested on real foreign connections yet (Brazil's flight-level data would allow it). Foreign
  airports use airport-level punctuality: measured monthly for 24 UK airports, published levels
  for about 30 more, EUROCONTROL-based estimates for 56 European airports, regional estimates
  elsewhere. The confidence label says so.
- **Flight-number lookup** for future dates relies on months-old schedules and crowd-sourced
  routes; see "Looking up a flight number" for how often it's right.
- **Different-airport connections** (e.g., LGA to JFK) aren't supported.

## Keeping it current

BTS refuses connections from cloud servers, so a scheduled job on a home computer
(`scripts/download_bts.sh --latest`, installed by `scripts/install_monthly_mac.sh`) uploads each
new month. That starts the **Update model** workflow: weather history, rebuild, retrain, backtest,
parity and behaviour checks, then a quality gate. The gate blocks deploying a model that doesn't
beat the baselines, is miscalibrated, or is clearly worse than the deployed one. Live weather and
FAA status refresh hourly regardless. The same workflow refreshes the UK CAA and EUROCONTROL data
(falling back to the last good copy if a source changes), and every deploy refreshes the
flight-number routes.
