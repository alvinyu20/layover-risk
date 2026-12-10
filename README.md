# Layover Risk

**Live site:** https://alvinyu20.github.io/layover-risk/

Enter your flights and get the probability that you'll miss each connection, with the reasons
behind the number:

- **Measured, not guessed.** The core model is trained on roughly three years of US Bureau of
  Transportation Statistics (BTS) on-time records: every domestic flight by the major US airlines.
  From those it simulates millions of real connections (each inbound flight paired with real later
  departures of the same airline) and learns how often each one would have failed.
- **Personal.** Your transfer time (seat position, gate change, customs, transfer security, bag
  recheck, PreCheck or Global Entry, separate tickets) is modelled as a distribution, and the risk is
  integrated over it.
- **Live weather.** Airport forecasts (TAF) for the next ~30 hours feed the same weather features the
  model learned from historical observations.
- **International.** Foreign hubs and international legs use a portable version of the model driven by
  published airport and airline punctuality, plus a curated table of transfer procedures (Schengen
  passport control, transfer security, US preclearance, entry and bag-recheck rules). Every score shows
  its confidence level.

See [docs/METHODOLOGY.md](docs/METHODOLOGY.md) for the research behind each factor and the
out-of-sample accuracy results.

## Repository layout

| Path | What it is |
| --- | --- |
| `pipeline/fetch_bts.py` | Downloads monthly BTS on-time files and slims them to parquet |
| `pipeline/fetch_weather_hist.py` | Downloads hourly airport weather history (Iowa Environmental Mesonet) |
| `pipeline/build_dataset.py` | Builds simulated connections with trailing-history and weather features |
| `pipeline/train.py` | Trains the models and runs the out-of-time backtest (`models/report.json`) |
| `pipeline/export_web.py` | Exports models and lookup tables as JSON for the site |
| `pipeline/test_parity.py` | Checks the browser model gives the same predictions as LightGBM |
| `pipeline/fetch_live.py` | Hourly METAR/TAF + FAA airport status for the site |
| `pipeline/intl_data.json` | Curated international punctuality and transfer-procedure data |
| `web/` | The static site (no build step) |
| `.github/workflows/fetch-data.yml` | Manual: fetch training data into the `training-data` release |
| `.github/workflows/deploy.yml` | Deploys the site on push and refreshes weather hourly |

## Getting the training data

BTS refuses connections from cloud servers, so the monthly BTS files are downloaded once from a
normal computer and attached to this repo's `bts-zips` release:

```bash
bash scripts/download_bts.sh 2023-07 2026-09        # macOS / Linux
# or on Windows:  powershell -ExecutionPolicy Bypass -File scripts\download_bts.ps1
```

Then run **Fetch training data** from the Actions tab. It converts the files and downloads the
matching historical airport weather into the `training-data` release.

## Rebuilding the model

```bash
pip install -r pipeline/requirements.txt
gh release download training-data -D raw -p 'bts_*.parquet'
gh release download training-data -D wx -p 'wx_hourly.parquet'
cd pipeline
python build_dataset.py ../raw ../wx/wx_hourly.parquet ../out
python train.py ../out ../models --split 2025-09 --final
python export_web.py ../models ../out ../raw ../web
python test_parity.py ../models ../out ../web
```

GitHub disables scheduled workflows in public repositories after 60 days without commits. If the
weather stops updating, run **Deploy site** once from the Actions tab.
