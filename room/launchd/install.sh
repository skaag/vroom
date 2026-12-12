#!/bin/sh
# Render the LaunchAgents for this checkout into ~/Library/LaunchAgents.
# The plists in this directory are templates: __VROOM_ROOT__ is this
# repository and __HOME__ is your home directory.
#
#   room/launchd/install.sh           render only (safe to run any time)
#   room/launchd/install.sh --load    also (re)load them: restarts the room's
#                                    services, so open terminals reconnect
#
# Run it again after moving the checkout, rebuilding vroom-windows, or
# changing a port.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
AGENTS="$HOME/Library/LaunchAgents"

mkdir -p "$AGENTS" "$HOME/Library/Logs"
for template in "$HERE"/*.plist; do
  name=$(basename "$template")
  sed -e "s|__VROOM_ROOT__|$ROOT|g" -e "s|__HOME__|$HOME|g" "$template" > "$AGENTS/$name"
  echo "wrote $AGENTS/$name"
done

if [ "${1:-}" = "--load" ]; then
  UID_N=$(id -u)
  for label in io.devhost.vroom.page io.devhost.vroom.bridge io.devhost.vroom.windows io.devhost.vroom.app; do
    launchctl bootout "gui/$UID_N/$label" 2>/dev/null || true
    launchctl bootstrap "gui/$UID_N" "$AGENTS/$label.plist"
    echo "loaded $label"
  done
fi
