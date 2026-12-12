#!/usr/bin/env bash
# Download BTS on-time performance files on THIS computer and attach them to the repo's `bts-zips`
# release, then start the "Update model" workflow. BTS refuses connections from cloud servers
# (including GitHub Actions), so this one step has to run on a normal internet connection.
#
# Needs: curl and the GitHub CLI, logged in once with `gh auth login`.
#
#   bash scripts/download_bts.sh                    # everything from 2023-07 to the newest month BTS has
#   bash scripts/download_bts.sh 2022-01 2026-09    # a specific range
#   bash scripts/download_bts.sh --latest           # only months not uploaded yet (used by the monthly job)
#
# Safe to re-run: months already uploaded are skipped.
set -uo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
REPO=alvinyu20/layover-risk
DIR="${TMPDIR:-/tmp}/bts_zips"; mkdir -p "$DIR"
BASE="https://transtats.bts.gov/PREZIP"
MKT="On_Time_Marketing_Carrier_On_Time_Performance_Beginning_January_2018"
REP="On_Time_Reporting_Carrier_On_Time_Performance_1987_present"

START=2023-07; END=""
if [[ "${1:-}" == "--latest" ]]; then LATEST=1; else LATEST=0; START=${1:-2023-07}; END=${2:-}; fi

command -v gh >/dev/null || { echo "The GitHub CLI (gh) isn't installed. See https://cli.github.com"; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "Run 'gh auth login' first."; exit 1; }

gh release view bts-zips -R $REPO >/dev/null 2>&1 || \
  gh release create bts-zips -R $REPO --title "BTS source files" \
    --notes "Raw BTS monthly on-time zips, uploaded from a local machine by scripts/download_bts.sh." >/dev/null
UPLOADED=$(gh release view bts-zips -R $REPO --json assets --jq '.assets[].name')

have() { grep -qx -e "${MKT}_$1_$2.zip" -e "${REP}_$1_$2.zip" <<<"$UPLOADED"; }

if (( LATEST )); then
  # start after the newest uploaded month
  last=$(sed -nE 's/.*_([0-9]{4})_([0-9]{1,2})\.zip/\1 \2/p' <<<"$UPLOADED" | sort -n -k1,1 -k2,2 | tail -1)
  if [[ -n "$last" ]]; then
    y=${last% *}; m=${last#* }; m=$((m + 1)); if (( m == 13 )); then m=1; y=$((y + 1)); fi
    START=$(printf "%d-%02d" "$y" "$m")
  fi
fi
# newest month BTS could have: BTS publishes about two months after the month ends
if [[ -z "$END" ]]; then
  END=$(date -v-2m +%Y-%m 2>/dev/null || date -d "-2 month" +%Y-%m)
fi

y=$((10#${START%-*})); m=$((10#${START#*-})); ey=$((10#${END%-*})); em=$((10#${END#*-}))
new=0
while (( y < ey || (y == ey && m <= em) )); do
  if have "$y" "$m"; then
    echo "$y-$m: already uploaded"
  else
    got=""
    for prefix in "$MKT" "$REP"; do
      f="${prefix}_${y}_${m}.zip"
      if [[ -s "$DIR/$f" ]] || curl -sfL --retry 4 --retry-delay 15 --max-time 1800 -o "$DIR/$f.part" "$BASE/$f"; then
        [[ -s "$DIR/$f" ]] || mv "$DIR/$f.part" "$DIR/$f"
        got="$f"; break
      fi
      rm -f "$DIR/$f.part"
    done
    if [[ -z "$got" ]]; then
      echo "$y-$m: not available from BTS yet"
      (( LATEST )) && break
    else
      echo "$y-$m: downloaded $(du -h "$DIR/$got" | cut -f1), uploading"
      gh release upload bts-zips -R $REPO "$DIR/$got" --clobber && rm -f "$DIR/$got" && new=$((new + 1))
    fi
  fi
  m=$((m + 1)); if (( m == 13 )); then m=1; y=$((y + 1)); fi
done

if (( new > 0 )); then
  echo "Uploaded $new new month(s). Starting the Update model workflow."
  gh workflow run update-model.yml -R $REPO
  echo "Follow it at https://github.com/$REPO/actions"
else
  echo "Nothing new to upload."
fi
