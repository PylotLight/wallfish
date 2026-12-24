#!/usr/bin/env bash
# Build the WallFish native Blood portal server tarball for one arch:
#   dist/wall-portal-v<VERSION>-linux-<arch>.tar.gz (+ .sha256)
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

BIN="${SERVER_BIN:-}"
if [ -z "$BIN" ]; then
  if [ -x "$OUT/bin-${ARCH}/wallfish-server" ]; then
    BIN="$OUT/bin-${ARCH}/wallfish-server"
  elif [ -x "native/server/wallfish-server" ]; then
    BIN="native/server/wallfish-server"
  else
    BLOOD="${BLOOD:-blood}"
    (cd native/server && "$BLOOD" build --release -o wallfish-server)
    BIN="native/server/wallfish-server"
  fi
fi
[ -x "$BIN" ] || { echo "server binary not found: $BIN" >&2; exit 1; }

PKG="wall-portal-v${VERSION}-linux-${ARCH}"
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT

mkdir -p "$STAGE/$PKG/portal"
install -m 0755 "$BIN" "$STAGE/$PKG/wall-portal"
cp packaging/wall-portal.service packaging/wall-portal.env.example packaging/install.sh "$STAGE/$PKG/"
cp INSTALL.md LICENSE "$STAGE/$PKG/"
cp portal/portal.json "$STAGE/$PKG/portal/portal.json"
printf '{"name":"wall-portal-server","version":"%s","runtime":"blood-0.0.21"}\n' "$VERSION" \
  > "$STAGE/$PKG/portal/package.json"
chmod +x "$STAGE/$PKG/install.sh"

tar -czf "$OUT/$PKG.tar.gz" -C "$STAGE" "$PKG"
(cd "$OUT" && sha256sum "$PKG.tar.gz" > "$PKG.tar.gz.sha256")
echo "server package: $OUT/$PKG.tar.gz ($(du -h "$OUT/$PKG.tar.gz" | cut -f1))"
cat "$OUT/$PKG.tar.gz.sha256"
