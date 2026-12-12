#!/usr/bin/env bash
# Install a monthly macOS job (launchd) that runs `download_bts.sh --latest` on the 20th at 10:07.
# If the Mac is asleep then, macOS runs it when it wakes; if it's shut down, it waits until next month.
# Remove with:  bash scripts/install_monthly_mac.sh --uninstall
set -euo pipefail
LABEL=com.alvinyu20.layover-risk.bts
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
if [[ "${1:-}" == "--uninstall" ]]; then
  launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true; rm -f "$PLIST"; echo "Removed."; exit 0
fi
SCRIPT="$(cd "$(dirname "$0")" && pwd)/download_bts.sh"
LOG="$HOME/Library/Logs/layover-risk-bts.log"
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$SCRIPT</string><string>--latest</string></array>
  <key>StartCalendarInterval</key><dict><key>Day</key><integer>20</integer><key>Hour</key><integer>10</integer><key>Minute</key><integer>7</integer></dict>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
PL
launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Installed. Runs monthly on the 20th; log: $LOG"
echo "Test it now with:  launchctl kickstart gui/$(id -u)/$LABEL"
