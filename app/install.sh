#!/bin/sh
# Builds VROOM.app and installs it in ~/Applications, then opens it.
# The plain app (Electrobun's dev build), not the release build: that one is
# a self-extracting installer, which showed a "VROOM Setup" dialog every time
# it was copied over the installed app.
set -e
cd "$(dirname "$0")"
bunx electrobun build --env=dev
src=build/dev-macos-arm64/VROOM-dev.app
dst="$HOME/Applications/VROOM.app"
/usr/libexec/PlistBuddy -c "Set :CFBundleName VROOM" -c "Set :CFBundleDisplayName VROOM" "$src/Contents/Info.plist" 2>/dev/null \
  || /usr/libexec/PlistBuddy -c "Set :CFBundleName VROOM" "$src/Contents/Info.plist"
# Re-signed after the rename (the Info.plist is part of the signature), with
# the VROOM identity when it is in the keychain.
identity=-
security find-identity -p codesigning | grep -q "VROOM Code Signing" && identity="VROOM Code Signing"
codesign --force --deep --sign "$identity" "$src"
pkill -f "VROOM.app/Contents/MacOS" || true
rm -rf "$dst"
cp -R "$src" "$dst"
open "$dst"
