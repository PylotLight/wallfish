#!/usr/bin/env bash
# Build the WallFish panel-shell tarball for one arch:
#   dist/wallfish-shell-v<VERSION>-linux-<arch>.tar.gz (+ .sha256)
#
# Layout inside the tarball (Electron dist tree + app under resources/app):
#   wallfish-shell-v<VERSION>-linux-<arch>/
#     wallfish-electron        Electron binary (renamed from dist/electron)
#     resources/app/{main.js,preload.js,package.json}
#     resources/default_app.asar, *.pak, locales/, ... (Electron runtime)
#     install.sh               first-install / rollback helper
#
# The Electron runtime comes from, in order:
#   1. $ELECTRON_DIST_DIR if set
#   2. electron/node_modules/electron/dist when it matches $ARCH
#   3. a checksum-verified zip from the pinned Electron GitHub release
#
# Env: ARCH=x64|arm64 (default host arch), WALL_SHELL_VERSION override.
set -euo pipefail
cd "$(dirname "$0")/.."

BUN="${BUN:-$(command -v bun || echo .tools/bun-canary/bin/bun)}"
ARCH="${ARCH:-$(uname -m)}"
case "$ARCH" in
  x86_64) ARCH=x64 ;;
  aarch64 | arm64) ARCH=arm64 ;;
esac
case "$ARCH" in
  x64 | arm64) ;;
  *)
    echo "unsupported ARCH: $ARCH" >&2
    exit 1
    ;;
esac

VERSION="${WALL_SHELL_VERSION:-$(grep -m1 '"version"' electron/package.json | sed -E 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/')}"
PKG="wallfish-shell-v${VERSION}-linux-${ARCH}"
OUT="${OUT:-dist}"
mkdir -p "$OUT"

# --- build the app bundle (main + preload, electron external) ---
(cd electron && "$BUN" run build >/dev/null)

# --- locate the Electron runtime for $ARCH ---
EVER=$("$BUN" -e 'console.log(require("./electron/package.json").devDependencies.electron)')
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT

RT=""
HOST_ARCH=$(uname -m)
case "$HOST_ARCH" in x86_64) HOST_ARCH=x64 ;; aarch64 | arm64) HOST_ARCH=arm64 ;; esac
if [ -n "${ELECTRON_DIST_DIR:-}" ]; then
  RT="$ELECTRON_DIST_DIR"
elif [ "$ARCH" = "$HOST_ARCH" ] && [ -x electron/node_modules/electron/dist/electron ]; then
  RT="electron/node_modules/electron/dist"
else
  ZIP="electron-v${EVER}-linux-${ARCH}.zip"
  URL="https://github.com/electron/electron/releases/download/v${EVER}"
  curl -fsSL "$URL/$ZIP" -o "$STAGE/$ZIP"
  curl -fsSL "$URL/SHASUMS256.txt" -o "$STAGE/SHASUMS256.txt"
  (cd "$STAGE" && awk -v zip="$ZIP" '$2 == zip || $2 == "*" zip' SHASUMS256.txt | sha256sum -c -)
  RT="$STAGE/runtime"
  unzip -qo "$STAGE/$ZIP" -d "$RT"
fi
[ -x "$RT/electron" ] || { echo "Electron runtime not found at $RT" >&2; exit 1; }

# --- stage ---
mkdir -p "$STAGE/$PKG/resources/app"
cp -rp "$RT/." "$STAGE/$PKG/"
mv "$STAGE/$PKG/electron" "$STAGE/$PKG/wallfish-electron"
cp electron/dist-electron/main.js electron/dist-electron/preload.js "$STAGE/$PKG/resources/app/"
cp electron/package.json "$STAGE/$PKG/resources/app/package.json"
# app.getVersion() reads resources/app/package.json — stamp the build version
# (matters when WALL_SHELL_VERSION overrides for a staged next release).
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Invalid shell version" >&2; exit 1; }
sed -i -e "s/\"version\": \"[^\"]*\"/\"version\": \"$VERSION\"/" \
  -e 's|"main": "dist-electron/main.js"|"main": "main.js"|' "$STAGE/$PKG/resources/app/package.json"
cp packaging/shell-install.sh "$STAGE/$PKG/install.sh"
chmod +x "$STAGE/$PKG/wallfish-electron" "$STAGE/$PKG/install.sh"

tar -czf "$OUT/$PKG.tar.gz" -C "$STAGE" "$PKG"
(cd "$OUT" && sha256sum "$PKG.tar.gz" > "$PKG.tar.gz.sha256")
echo "package: $OUT/$PKG.tar.gz ($(du -h "$OUT/$PKG.tar.gz" | cut -f1))"
cat "$OUT/$PKG.tar.gz.sha256"
