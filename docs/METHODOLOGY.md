# How Layover Risk works, and how accurate it is

## What the number means

The headline is the chance you **arrive as planned**: you're on your planned onward flight and it operates. It's
(1 − chance of missing it) × (1 − chance it's cancelled), treating the two as independent. The onward flight can still run late;
that isn't counted. What happens otherwise is under "If it doesn't go to plan" below.

The main ingredient is the **miss score**, the probability that you will not be on your planned onward flight because:

- your inbound flight is cancelled or diverted, or
- it arrives too late for you to get from its gate to the onward flight's door before the door closes.

"Too late" accounts for the onward flight's own punctuality. When the onward flight is also late,
your connection gets easier; when it pushes back early, it gets harder.

The chance that the **onward flight itself is cancelled** has its own model (C) and is listed next to the miss score.

Everything under "Accuracy" and "Track record" is about the miss score.

### If it doesn't go to plan

`web/js/arrive.js` works through the same airline's later flights that day (see "Later flights"), each with its own miss and
cancellation odds. Whoever would miss a later flight is assumed to have missed every earlier one too.

- **Overnight wait, low end:** every later flight has a free seat, so only those too late for the last one wait, plus those whose
  later flight is cancelled as well.
- **Overnight wait, high end:** no later flight has a seat, so everyone who isn't on the planned flight waits.
- **Later that day, at most:** the difference between the two.

Seats aren't published for free, so the site shows the range and doesn't guess a point in it. It leaves out other airlines, other
routes and flights just after midnight, which make the real outcome better, and flights missing from our data can do the same. The range is only given for routes in the US
schedule. Elsewhere the list comes from tracked flights and is often partial (two of Lufthansa's Frankfurt–Munich flights in the December 2026
data), so the site gives one figure for "later that day, or overnight" and makes no claim about which. Before a further connection, "later" means a later flight that still makes the next one. On separate
tickets nobody has to rebook you, so a miss counts as buying a new ticket. **These ranges haven't been tested against real outcomes.**

## Data

| Source | What it provides | Coverage |
| --- | --- | --- |
| [BTS Marketing Carrier On-Time Performance](https://www.transtats.bts.gov/) | Every domestic flight by the reporting US airlines: schedule, actual gate times, cancellations, diversions, tail numbers, marketing and operating carrier | Aug 2023 – Oct 2026 (AA, AS, B6, DL, F9, G4, UA, WN; HA until its 2026 merger into AS; NK until it stopped flying in May 2026) |
| [Iowa Environmental Mesonet ASOS archive](https://mesonet.agron.iastate.edu/request/download.phtml) | Hourly airport weather observations (METAR) | 255 US airports, the same period, about 99.7% of hours present |
| [aviationweather.gov](https://aviationweather.gov/data/api/) | Live METARs and TAF forecasts, worldwide | Refreshed by the deploy workflow four times a day, just after each round of forecasts, though GitHub can delay it by hours (FAA alerts are hidden once the snapshot is 12 hours old, and for landings more than 12 hours away; the API doesn't allow browser requests, so the site serves a snapshot) |
| [FAA NAS Status](https://nasstatus.faa.gov/) | Ground stops, ground delay programs, closures | Shown as alerts, same refresh |
| [ACI EUROPE Airport Performance Network](https://www.aci-europe.org/) | Arrival and departure punctuality for 30 large European airports (2025 annual), monthly network averages for seasonality | Measured |
| Cirium On-Time Performance Review 2025, OAG Punctuality League | Punctuality for selected non-US airports and airlines | Measured where available; regional estimates otherwise, labelled as such |
| [UK CAA punctuality statistics](https://www.caa.co.uk/data-and-analysis/uk-aviation-market/flight-punctuality/) | Every scheduled flight at 25 UK airports, by airport, route, airline and direction, in delay bands, monthly | Latest 12 months; converted exactly to the training definitions (below) |
| [EUROCONTROL pre-departure delay, all causes](https://ansperformance.eu/data/) | Daily departures and total departure-delay minutes for ~330 European airports | Latest 12 months; mapped to late shares (validation below) |
| [Virtual Radar Server standing data](https://github.com/vradarserver/standing-data) | The usual route of each airline flight number worldwide (no times), crowd-maintained, CC0 | 841 airlines; refreshed on every deploy |
| [ANAC Voo Regular Ativo](https://sistemas.anac.gov.br/dadosabertos/) (Brazil) | Every scheduled flight to, from and within Brazil with planned and actual times | Latest 12 months; measured exactly in the training definitions for 42 airports |
| [adsb.lol globe history](https://github.com/adsblol) | Every aircraft position heard by volunteer receivers worldwide, one archive a day, [ODbL](https://opendatacommons.org/licenses/odbl/1-0/) | Last 7 days, refreshed weekly; gives usual flight times |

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

Trained through Oct 2025, tested on Nov 2025 – Oct 2026 (562,542 realistic test connections).
This is pessimistic, because the live model is retrained monthly.

| Model | Log loss ↓ | Brier ↓ | AUC ↑ |
| --- | --- | --- | --- |
| **Full model (A)** | **0.359** | **0.1108** | **0.872** |
| Portable model (B, used abroad) | 0.364 | 0.1123 | 0.868 |
| Rule of thumb: layover slack only | 0.386 | 0.1189 | 0.860 |
| Airport × month × slack lookup table | 0.394 | 0.1231 | 0.846 |

With the inbound leg's identity hidden (as for a flight from abroad), log loss on all test
connections goes from 0.328 to 0.331; with the onward leg hidden, to 0.329.

### Calibration (year-ahead, realistic slice)

| Predicted | Connections | Average predicted | Actually missed |
| --- | --- | --- | --- |
| 1–2% | 40,282 | 1.6% | 1.8% |
| 2–5% | 124,453 | 3.3% | 3.6% |
| 5–10% | 99,515 | 7.2% | 7.4% |
| 10–15% | 54,523 | 12.3% | 12.5% |
| 15–20% | 35,184 | 17.3% | 17.3% |
| 20–30% | 43,846 | 24.5% | 24.3% |
| 30–40% | 28,510 | 34.7% | 33.4% |
| 40–50% | 22,176 | 44.8% | 43.1% |

It holds across airports (ORD 29.3% predicted vs 29.2% observed, ATL 25.8% vs 26.0%, DEN 28.0% vs
27.3%) and airlines.

### Does it beat the rule of thumb at the same slack?

Connections were grouped by slack, then split into fifths by the model's predicted risk:

| Slack | Safest fifth missed | Riskiest fifth missed | AUC within group |
| --- | --- | --- | --- |
| 0–15 min | 13.9% | 40.8% | 0.64 |
| 15–30 min | 7.5% | 28.6% | 0.65 |
| 30–45 min | 4.9% | 21.1% | 0.66 |
| 45–60 min | 4.0% | 15.9% | 0.65 |
| 60–90 min | 2.5% | 12.1% | 0.66 |

At the same cushion, the riskiest connections fail about four times as often as the safest. A
rule of thumb can't see that difference.

### The portable model on real foreign connections (Brazil)

Brazil publishes every flight, so model B could be tested outside the US for the first time: 454,391
realistic connections simulated at Brazilian airports, Dec 2025 – Oct 2026, the same way as the US ones.
The model never saw a Brazilian flight. It was given only what the site would have known beforehand:
the airport's figure for the same month a year earlier.

| Predictor | Log loss ↓ | Brier ↓ | AUC ↑ |
| --- | --- | --- | --- |
| **Model B, airports measured by ANAC** | **0.305** | **0.0899** | **0.915** |
| Model B, the regional estimates used before | 0.307 | 0.0903 | 0.915 |
| Slack-only rule fitted on Brazil's own data | 0.316 | 0.0924 | 0.915 |

On average it is right (24.3% predicted, 24.8% missed), and it beats a rule that had the advantage of
Brazilian data. But the errors have a shape: **it overstates low risks and understates high ones.**

| Predicted | Connections | Average predicted | Actually missed |
| --- | --- | --- | --- |
| 2–5% | 105,347 | 3.5% | 2.5% |
| 5–10% | 98,416 | 7.2% | 4.2% |
| 10–15% | 48,955 | 12.3% | 8.2% |
| 15–20% | 29,505 | 17.3% | 13.8% |
| 20–30% | 34,921 | 24.5% | 22.9% |
| 30–40% | 21,862 | 34.7% | 37.9% |
| 40–50% | 16,252 | 44.8% | 54.0% |

So Brazilian connections with a reasonable layover are somewhat safer than the site says. The model is
unchanged: one country doesn't show that the same correction holds in Europe or Asia. Limits of the
test: ANAC has no tail numbers, so some pairs continue on the same aircraft, and about 5% of flights
(mostly foreign airlines) have no planned time and are left out.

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
- **Brazil (measured).** ANAC's flight records reproduce the training definitions exactly, month by month,
  for 42 airports. The old estimates were too kind to São Paulo: at GRU 23.7% of arrivals were late or
  cancelled (estimate: 18%) and 29.3% of departures were late (estimate: 20%).
- **Elsewhere**: Cirium/OAG figures where published, otherwise a regional estimate, labelled as
  such on the site. 125 hubs have hand-written transfer rules; any other airport gets typical
  times and its region's punctuality.

### Asian hubs checked against published rules (26 December 2026)

Taipei, Singapore, Narita, Haneda, Hong Kong, Incheon, Beijing (Capital and Daxing) and Manila were compared with what airports and
airlines publish. The pages used are listed per hub in `pipeline/intl_data.json` (`rules`). A published minimum connection time should
sit inside or near our 10–90% range of transfer times; where it was clearly outside, or a published step was missing, the rule changed.

| Hub | Change | Published minimum | Our 10–90% range, before → after |
| --- | --- | --- | --- |
| Singapore | Security at the gate is now counted | 60 min (JAL) | 30–58 → 45–77 |
| Incheon, to/from Busan or Daegu | No border check or bag pick-up at Incheon on these transit-only flights (the airport names Daegu; Busan is inferred) | 70 min (Asiana) | 78–122 → 38–71 to domestic, with bags |
| Narita, domestic to international | Passport control on departure added | 60 min (JAL, Terminal 2) | 42–72 → 58–93 |
| Haneda, domestic to international | Passport control on departure added | none found | 42–69 → 57–90 |
| Beijing Capital, domestic to international | Passport control on departure added | 120 min (Travel China Guide) | 42–72 → 59–95, still short of the published figure |
| Beijing Daxing, domestic to international | Passport control on departure added | 60 min (Travel China Guide) | 42–66 → 59–87 |
| Manila on Philippine Airlines, domestic to international | Passport control and the change from Terminal 2 to 1 added | 120 min (Philippine Airlines) | 42–72 → 96–133 |
| Manila on Philippine Airlines, international to domestic | Change from Terminal 1 to 2 added | 120 min (Philippine Airlines) | 87–138 → 122–167 with bags |

Unchanged: Taipei (60 min) and Hong Kong (60), and international-to-international connections at Incheon, Narita, Haneda, Beijing and Manila.
Departure passport queues use 0.7 × the arrival queue, as for Schengen exits; no source gives minutes for them. Manila's shuttle time
(15–60 min) is our estimate, set against Philippine Airlines' totals. The two Beijing rows rest on a travel guide, not the airport or an airline, and sources
disagree on whether passengers between two international flights there meet a border check, so that part was left alone.

## Later flights

The result lists the same airline's later flights that day, each with its own odds of being missed. They come from flights tracked last week on that weekday, or
from the last US schedule where none were tracked. Each is scored like the trip itself, except that a gate area you gave for your own flight isn't
assumed for another one. The list can miss flights: tracking has gaps, other airlines and codeshares aren't included, and schedules change.

## Track record

Each month's odds are graded on flights the model never saw (`pipeline/track_record.py`, shown on `record.html`):

1. Take the whole site from git as it stood before the month began. For October to December 2026 the site hadn't been running long
   enough, so those months use the newest version trained only on earlier months, and are graded afterwards. From January 2027 the odds
   are fixed before the first flight leaves.
2. Draw 20,000 real US connections from that month (same airline, 30-240 min layover, drawn as in training) and ask that version for its
   odds, with no weather forecast.
3. Replay them with the flights' actual times. Required transfer time isn't observed, so the outcome is the share of the site's own 20
   equally likely transfer times that would have missed. This tests delays and cancellations, not the transfer-time model.

Months are never regraded. US flights only.

**October 2026** (version trained through September): said 9.7%, happened 7.1%. Every band came out lower than said, by about a fifth to
two fifths. The month's late share (19.6%) was close to October 2025's (19.8%), and the site's inputs matched the training pipeline's on
4,000 connections (9.37% both ways), so this is the model being too gloomy, not a fault in the site. A likely cause is that its
three-month statistics came from a poor July and August; that hasn't been tested. The year-ahead backtest shows no such bias for October
(26.8% predicted, 26.2% observed). One month isn't enough to retune on.

## Airport grades

Two letters per airport, never blended. They don't feed the risk number.

**Transfer.** The two groups are graded on different things, so a US letter and a foreign letter aren't comparable.
- *US airports (177):* the share of simulated 1 h domestic connections missed, on a curve: best 20% A, next 30% B,
  next 30% C, next 15% D, last 5% F. It doesn't cover arrivals from abroad, which add customs and bag re-check.
- *Other hubs (22):* the published minimum time for an international-to-international connection. A up to 45 min,
  B up to 60, C up to 75, D up to 90, then F. This is the shortest connection an airline will sell, not a comfortable one.

Each time is linked on the airport's page. They come from different kinds of source: mostly the hub airline or Japan
Airlines, but Keflavik, Dubai, Abu Dhabi, Paris and London rest on press or schedule-data reports. Minimums differ by
airline, terminal and route. Where sources disagree the page says so: Doha is 60 min (Japan Airlines) or 45 (Skift);
Singapore is 60 (Japan Airlines), with a 90 min default for airlines that file no figure of their own (schedule data
quoted by Travelvient). Hubs without a checked figure, such as Tokyo Narita, Istanbul, Zurich and Bangkok, stay ungraded.
Our own transfer-time model isn't used: it puts 124 of 125 foreign hubs within 51-59 min, too close to rank.

**Comfort.** The average of the Experience and the Facilities & Comfort scores in the
[AirHelp Score 2026](https://www.airhelp.com/en-int/airhelp-score/) passenger survey, on the same curve over its 279 airports
(204 are on this site). AirHelp's headline score isn't used because most of it is punctuality. Only our letters are
published. The survey averages roughly 50 ratings per airport, so neighbouring letters are close: in a simulation with
that much sampling noise (assuming ratings spread by 1.8 points), 63% of airports kept their letter and 99% stayed within one.

On the Airports page, on-time lists rank only measured or published figures at large airports (US from 20,000 departures a year,
UK and Brazil from 30,000 measured arrivals, ACI EUROPE and Cirium hubs). Regions with fewer than six such airports get no on-time list.

Sources and check dates: `pipeline/airport_grades.json`. The letters are worked out by `pipeline/grades.py`.

## Looking up a flight number

No free source publishes airlines' future schedules, so the site combines three, best first:

- **flights tracked last week** (adsb.lol): route and estimated times, worldwide, refreshed weekly;
- the last month of US on-time data: route and scheduled times, US airlines only, 2–3 months old;
- community routes (Virtual Radar Server): route only, worldwide.

**From tracked flights to usual times.** `pipeline/adsb_events.cpp` finds each airline flight's takeoff
and landing. Departure is the 25th percentile of the week's takeoffs minus the airport's usual taxi-out;
arrival is the median landing plus 12 minutes; both to the nearest 5 minutes. Settings were chosen on
US flights and checked on international flights to and from Brazil, whose real schedules ANAC publishes.
Flights of 13–19 October 2026 predicted the schedule of the following week:

| Following week | Right route, start airport known | Found | Both times filled | Departure within 15 / 30 min | Arrival within 15 / 30 min |
| --- | --- | --- | --- | --- | --- |
| International, Brazil (1,415 flights) | 98% | 84% | 65% | 79% / 90% | 70% / 87% |
| US domestic (20,000 flights) | 99% | 96% | 94% | 80% / 89% | 66% / 85% |

A three-month-old US schedule managed 56% within 15 minutes on the same US flights, so tracked times are
used first. They are estimates, never shown as the schedule, and stay marked "check your booking" until
confirmed or edited; results say when a time is unconfirmed.

**Trips further ahead are less certain.** Tracked times describe last week, and airlines re-time flights.
In ANAC's own schedules for international flights (Nov 2024 – Oct 2026):

| Months ahead | Same number still flies the route | Departure within 15 min | Within 30 min |
| --- | --- | --- | --- |
| 1 | 82% | 86% | 89% |
| 3 | 69% | 71% | 77% |
| 6 | 61% | 49% | 59% |

**Callsigns with letters.** Many flights use one that hides the number (BA 48 flies as BAW48Q, EK 230 as
UAE93Q). They're matched only when the usual routes leave a single possible answer (`resolve_letters`).
Tested by hiding numbers already known, for airlines that mix both kinds: 96–97% right when one number is
left on the route, 99.7% or better if its return flight was also heard, and 87% when the airline flies the
route once each way, which the form labels "probably". Matches by digits (BAW48Q) can't be tested this way.

**What's missing.** Receivers are volunteers', so coverage is thin in mainland China and parts of South
America and Africa; there one end is left blank. Flights with letters in the callsign that
can't be matched (many European short-haul ones) and codeshare numbers aren't found; use the operating
airline's number.
"Paste from your booking" avoids lookups altogether; the parser is tested on eight confirmation formats
(`pipeline/test_booking.mjs`).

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
- **Outside the US**, the portable model has been tested on real connections only in Brazil (above).
  Foreign airports use airport-level punctuality: measured monthly for 24 UK and 42 Brazilian airports,
  published levels for about 30 more, EUROCONTROL-based estimates for 56 European airports, regional
  estimates elsewhere. The confidence label says so.
- **Transfer rules** have been checked against published ones for nine hubs only (TPE, SIN, NRT, HND, HKG, ICN, PEK, PKX, MNL; `rules` in
  `intl_data.json`). The other 116 have no source recorded, and 57 of them (added 18 December 2026) were written from general knowledge.
- **Flight-number lookup** fills in estimates, less reliable the further ahead the trip is; see "Looking up
  a flight number".
- **Different-airport connections** (e.g., LGA to JFK) aren't supported.

## Keeping it current

BTS refuses connections from cloud servers, so a scheduled job on a home computer
(`scripts/download_bts.sh --latest`, installed by `scripts/install_monthly_mac.sh`) uploads each
new month. That starts the **Update model** workflow: weather history, rebuild, retrain, backtest,
parity and behaviour checks, then a quality gate. The gate blocks deploying a model that doesn't
beat the baselines, is miscalibrated, or is clearly worse than the deployed one. Live weather and
FAA status refresh several times a day regardless. The same workflow refreshes the UK CAA, EUROCONTROL and ANAC data
(falling back to the last good copy if a source changes), and every deploy refreshes the
flight-number routes. The **Flight times** workflow rebuilds the usual flight times every Tuesday.
