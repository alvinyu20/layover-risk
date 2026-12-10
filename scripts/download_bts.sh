#!/usr/bin/env bash
# Download BTS on-time performance files from your own computer and attach them to the repo's
# `bts-zips` release, where the "Fetch training data" workflow picks them up.
# BTS refuses connections from cloud servers (including GitHub Actions), so this one step runs locally.
#
# Needs: curl and the GitHub CLI (`gh auth login` once).   Usage:  bash scripts/download_bts.sh [2023-07] [2026-09]
set -euo pipefail
START=${1:-2023-07}; END=${2:-2026-09}
REPO=alvinyu20/layover-risk
DIR=${TMPDIR:-/tmp}/bts_zips; mkdir -p "$DIR"
y=${START%-*}; m=$((10#${START#*-})); ey=${END%-*}; em=$((10#${END#*-}))
gh release view bts-zips -R $REPO >/dev/null 2>&1 || gh release create bts-zips -R $REPO --title "BTS source files" --notes "Raw BTS monthly on-time zips, uploaded from a local machine."
while (( y < ey || (y == ey && m <= em) )); do
  f="On_Time_Marketing_Carrier_On_Time_Performance_Beginning_January_2018_${y}_${m}.zip"
  if [[ ! -s "$DIR/$f" ]]; then
    echo "Downloading $y-$m ..."
    curl -fL --retry 5 --retry-delay 10 -o "$DIR/$f.part" "https://transtats.bts.gov/PREZIP/$f" && mv "$DIR/$f.part" "$DIR/$f"
  fi
  echo "Uploading $f"
  gh release upload bts-zips -R $REPO "$DIR/$f" --clobber
  m=$((m + 1)); if (( m == 13 )); then m=1; y=$((y + 1)); fi
done
echo "Done. Now run the 'Fetch training data' workflow with source = bts-zips."
