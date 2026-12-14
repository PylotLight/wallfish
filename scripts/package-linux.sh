#!/usr/bin/env bash
# Build the Linux appliance package:
#   dist/wall-portal-v<VERSION>-linux-<arch>.tar.gz (+ .sha256)
#
# Layout inside the tarball:
#   wall-portal            AOT server binary (Bun compile, needs canary)
#   portal/                web assets the binary transpiles/serves from disk
#                          (app.ts must sit next to the working directory,
#                          so the unit's WorkingDirectory is the install root)
#   wall-portal.service    systemd unit (packaging/)
#   wall-portal.env.example  MQTT/other env overrides template
#   install.sh             sudo installer (versioned releases, preserves registry + state)
#   INSTALL.md, LICENSE
#
# Native arch by default. AOT cannot cross-compile: for arm64 run this on an
# ARM64 host/runner (CI does, via ubuntu-24.04-arm). Override with
# ARCH=x64|arm64, BUN=/path/to/bun, or OUT=dist.
set -euo pipefail
cd "$(dirname "$0")/.."

BUN="${BUN:-}"
if [ -z "$BUN" ]; then
  if [ -x .tools/bun-canary/bin/bun ]; then BUN=.tools/bun-canary/bin/bun; else BUN=bun; fi
fi
VERSION=$(grep -m1 '"version"' portal/package.json | sed -E 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/')
OUT="${OUT:-dist}"
mkdir -p "$OUT"

case "${ARCH:-}" in
  x64|arm64) ;;
  "") case "$(uname -m)" in
        x86_64) ARCH=x64 ;;
        aarch64|arm64) ARCH=arm64 ;;
        *) echo "unknown arch $(uname -m) (set ARCH=x64|arm64)" >&2; exit 1 ;;
      esac ;;
  *) echo "ARCH must be x64 or arm64" >&2; exit 1 ;;
esac

PKG="wall-portal-v${VERSION}-linux-${ARCH}"
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/$PKG/portal"
cp -r packaging/wall-portal.service packaging/wall-portal.env.example packaging/install.sh "$STAGE/$PKG/"
cp INSTALL.md LICENSE "$STAGE/$PKG/"
for f in app.ts index.html style.css imports.d.ts portal.json package.json wfrac.ts weather.ts; do
  cp "portal/$f" "$STAGE/$PKG/portal/"
done
chmod +x "$STAGE/$PKG/install.sh"

echo "compiling AOT binary ($ARCH) with $BUN ..."
"$BUN" compile portal/server.ts --trim --outfile "$STAGE/$PKG/wall-portal"
chmod +x "$STAGE/$PKG/wall-portal"

tar -czf "$OUT/$PKG.tar.gz" -C "$STAGE" "$PKG"
(cd "$OUT" && sha256sum "$PKG.tar.gz" > "$PKG.tar.gz.sha256")
echo "package: $OUT/$PKG.tar.gz ($(du -h "$OUT/$PKG.tar.gz" | cut -f1))"
cat "$OUT/$PKG.tar.gz.sha256"
