#!/bin/sh
# Install (or refresh) the user LaunchAgent for the always-on tracker.
# Requires JOBHUNTER_DATA_DIR (absolute, outside the code clone). Never logs or
# prints token values.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PACKAGE_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)
LABEL=com.jobhunter.tracker
TEMPLATE="$SCRIPT_DIR/jobhunter-tracker.plist.template"

DATA_DIR=${JOBHUNTER_DATA_DIR:-}
if [ -z "$DATA_DIR" ]; then
  echo "JOBHUNTER_DATA_DIR is required (absolute path outside the code clone)." >&2
  exit 1
fi
case "$DATA_DIR" in
  /*) ;;
  *)
    echo "JOBHUNTER_DATA_DIR must be an absolute path." >&2
    exit 1
    ;;
esac

BUN=${BUN_PATH:-$(command -v bun || true)}
if [ -z "$BUN" ]; then
  echo "bun was not found on PATH; set BUN_PATH to the absolute bun binary." >&2
  exit 1
fi

LOG_DIR="$DATA_DIR/logs"
mkdir -p "$LOG_DIR"

# Create the agent token file once (values are never printed).
"$BUN" "$PACKAGE_DIR/server/launchd/bootstrap-tokens.js"

PLIST_DIR="$HOME/Library/LaunchAgents"
PLIST="$PLIST_DIR/$LABEL.plist"
mkdir -p "$PLIST_DIR"

escape_sed() {
  printf '%s' "$1" | sed -e 's/[&|]/\\&/g'
}

sed \
  -e "s|__BUN_PATH__|$(escape_sed "$BUN")|g" \
  -e "s|__PACKAGE_DIR__|$(escape_sed "$PACKAGE_DIR")|g" \
  -e "s|__DATA_DIR__|$(escape_sed "$DATA_DIR")|g" \
  -e "s|__LOG_DIR__|$(escape_sed "$LOG_DIR")|g" \
  "$TEMPLATE" > "$PLIST"

chmod 644 "$PLIST"

UID_VALUE=$(id -u)
# Replace an older copy so a refresh is idempotent.
launchctl bootout "gui/$UID_VALUE" "$PLIST" 2>/dev/null || true
if ! launchctl bootstrap "gui/$UID_VALUE" "$PLIST" 2>/dev/null; then
  launchctl load -w "$PLIST"
fi
launchctl kickstart -k "gui/$UID_VALUE/$LABEL" 2>/dev/null || true

echo "Installed $LABEL."
echo "Plist: $PLIST"
echo "Logs:  $LOG_DIR"
