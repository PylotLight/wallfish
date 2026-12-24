#!/usr/bin/env bash
# Build the WallFish native Blood panel-shell tarball for one arch:
#   dist/wallfish-shell-v<VERSION>-linux-<arch>.tar.gz (+ .sha256)
#
# Drop-in compatible with the existing ~/.local/share/wallfish launcher and
# v0.2.x Electron self-updater: the native Blood binary is installed as
# `wallfish-electron` (symlinked from `wallfish-panel`) with a minimal
# resources/app/{package.json,main.js} metadata shim so older Electron shells
# validate, stage, flip `releases/current`, and exit(75) straight into Blood.
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION="${WALL_VERSION:-0.3.0}"
ARCH="${ARCH:-$(uname -m)}"
case "$ARCH" in
  x86_64) ARCH=x64 ;;
  aarch64|arm64) ARCH=arm64 ;;
esac
OUT="${OUT:-dist}"
mkdir -p "$OUT"

BIN="${PANEL_BIN:-}"
if [ -z "$BIN" ]; then
  if [ -x "$OUT/bin-${ARCH}/wallfish-panel" ]; then
    BIN="$OUT/bin-${ARCH}/wallfish-panel"
  elif [ -x "native/panel/wallfish-panel" ]; then
    BIN="native/panel/wallfish-panel"
  else
    BLOOD="${BLOOD:-blood}"
    (cd native/panel && "$BLOOD" build --release -o wallfish-panel)
    BIN="native/panel/wallfish-panel"
  fi
fi
[ -x "$BIN" ] || { echo "panel binary not found: $BIN" >&2; exit 1; }

PKG="wallfish-shell-v${VERSION}-linux-${ARCH}"
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT

mkdir -p "$STAGE/$PKG/resources/app"
install -m 0755 "$BIN" "$STAGE/$PKG/wallfish-electron"
ln -sf wallfish-electron "$STAGE/$PKG/wallfish-panel"
# Minimal metadata shim so legacy Electron v0.2.x self-updater accepts v0.3.x
cat > "$STAGE/$PKG/resources/app/package.json" <<EOF
{"name":"wallfish-panel","version":"${VERSION}","main":"main.js","runtime":"blood-0.0.21"}
EOF
printf '// Native Blood 0.0.21 binary is wallfish-electron; shim for legacy Electron updater.\n' \
  > "$STAGE/$PKG/resources/app/main.js"
install -m 0755 packaging/shell-install.sh "$STAGE/$PKG/install.sh"

tar -czf "$OUT/$PKG.tar.gz" -C "$STAGE" "$PKG"
(cd "$OUT" && sha256sum "$PKG.tar.gz" > "$PKG.tar.gz.sha256")
echo "panel package: $OUT/$PKG.tar.gz ($(du -h "$OUT/$PKG.tar.gz" | cut -f1))"
cat "$OUT/$PKG.tar.gz.sha256"
