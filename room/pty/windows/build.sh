#!/bin/sh
# Builds vroom-windows (main.swift) into room/pty, where its LaunchAgent runs
# it (launchd/io.devhost.vroom.windows.plist).
set -e
cd "$(dirname "$0")"
swiftc -O -parse-as-library -o ../vroom-windows main.swift 2>/dev/null || swiftc -O -o ../vroom-windows main.swift
# Signed with a certificate of its own ("VROOM Code Signing", a self-signed
# identity in the login keychain; see the README), so macOS keeps its Screen
# Recording and Accessibility permissions across rebuilds. Signed ad hoc,
# each rebuild would be a new program to macOS and lose them.
if security find-identity -p codesigning | grep -q "VROOM Code Signing"; then
  codesign --force --sign "VROOM Code Signing" --identifier io.devhost.vroom.windows ../vroom-windows
else
  echo "no VROOM Code Signing identity: signing ad hoc (permissions reset on every rebuild)" >&2
  codesign --force --sign - --identifier io.devhost.vroom.windows ../vroom-windows
fi
