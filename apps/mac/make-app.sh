#!/bin/bash
# make-app.sh — build + assemble + install the Mac app bundle (no Xcode, no CI).
# Produces build/Audibola.app and installs it to ~/Applications/Audibola.app,
# then launches it. The keystore/keys never touch the repo.
set -euo pipefail
cd "$(dirname "$0")"

swift build -c release

APP=build/Audibola.app
rm -rf build
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp .build/release/Audibola "$APP/Contents/MacOS/Audibola"
cp Support/Info.plist "$APP/Contents/Info.plist"
printf 'APPL????' > "$APP/Contents/PkgInfo"

# Icon: Audibola artwork (headphones + bola); falls back to the phone icon.
ICON_SRC=Support/icon-1024.png
[ -f "$ICON_SRC" ] || ICON_SRC=../mobile/assets/icon.png
if [ -f "$ICON_SRC" ]; then
  ICONSET=$(mktemp -d)/AppIcon.iconset
  mkdir -p "$ICONSET"
  for s in 16 32 128 256 512; do
    sips -z $s $s       "$ICON_SRC" --out "$ICONSET/icon_${s}x${s}.png"   >/dev/null
    sips -z $((s*2)) $((s*2)) "$ICON_SRC" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
  done
  iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"
  rm -rf "$(dirname "$ICONSET")"
fi

# Ad-hoc sign: stable bundle id so keychain ACLs key on com.audibola.mac.
codesign --force -s - "$APP" >/dev/null 2>&1

mkdir -p "$HOME/Applications"
rm -rf "$HOME/Applications/Audibola.app"
cp -R "$APP" "$HOME/Applications/"
echo "installed → $HOME/Applications/Audibola.app"
open "$HOME/Applications/Audibola.app"
