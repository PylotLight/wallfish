#!/usr/bin/env bash
# Build the distributable install bundle from the current git HEAD:
#   dist/wall-portal-v<VERSION>.tar.gz  +  dist/manifest.json (for in-app updates)
# Also refreshes ./wall-portal-rig.tar.gz (the filename the Surface Book setup expects).
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=$(grep -m1 '"version"' portal/package.json | sed -E 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/')
OUT="dist/wall-portal-v${VERSION}.tar.gz"
mkdir -p dist
git archive HEAD -o "$OUT"
SHA=$(sha256sum "$OUT" | cut -d' ' -f1)
cat > dist/manifest.json <<EOF
{
  "version": "${VERSION}",
  "tarball_url": "wall-portal-v${VERSION}.tar.gz",
  "sha256": "${SHA}",
  "notes": "Wall Portal v${VERSION} — see INSTALL.md"
}
EOF
cp "$OUT" wall-portal-rig.tar.gz
echo "bundle: $OUT ($(du -h "$OUT" | cut -f1), sha256 $SHA)"
echo "manifest: dist/manifest.json"
echo "rig copy: wall-portal-rig.tar.gz"
