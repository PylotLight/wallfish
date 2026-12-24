#!/usr/bin/env bash
# Deploy or upgrade the native Blood WallFish panel app onto the Surface Book 1
# (or any Linux x86_64 Wayland desktop: Hyprland/Omarchy, Cage, GNOME Wayland).
#
# Usage:
#   bash scripts/surface-book-deploy.sh <user@host> [portal_url]
# Example:
#   bash scripts/surface-book-deploy.sh lochy@surfacebook.local http://192.168.1.10:8099
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION="${WALL_VERSION:-0.3.0}"
HOST="${1:-}"
PORTAL_URL="${2:-http://192.168.1.10:8099}"
TARBALL="dist/wallfish-shell-v${VERSION}-linux-x64.tar.gz"

if [ ! -f "$TARBALL" ]; then
  echo "Building $TARBALL..."
  ARCH=x64 WALL_VERSION="$VERSION" ./scripts/package-panel.sh
fi

if [ -z "$HOST" ]; then
  echo "Tarball ready: $TARBALL ($(du -h "$TARBALL" | cut -f1))"
  echo "Deploy over SSH:"
  echo "  bash scripts/surface-book-deploy.sh <user@surfacebook> $PORTAL_URL"
  echo "Or install directly on the Surface Book from GitHub Releases:"
  echo "  curl -fsSL https://github.com/PylotLight/wallfish/releases/latest/download/wallfish-shell-v${VERSION}-linux-x64.tar.gz | tar -xz"
  echo "  cd wallfish-shell-v${VERSION}-linux-x64 && bash install.sh $PORTAL_URL"
  exit 0
fi

echo "Copying $TARBALL -> $HOST:/tmp/ ..."
scp "$TARBALL" "${HOST}:/tmp/"
ssh "$HOST" "set -e
  rm -rf /tmp/wallfish-shell-v${VERSION}-linux-x64
  tar -xzf /tmp/wallfish-shell-v${VERSION}-linux-x64.tar.gz -C /tmp
  bash /tmp/wallfish-shell-v${VERSION}-linux-x64/install.sh '${PORTAL_URL}'
  rm -rf /tmp/wallfish-shell-v${VERSION}-linux-x64 /tmp/wallfish-shell-v${VERSION}-linux-x64.tar.gz
  echo 'Installed native Blood WallFish panel v${VERSION}. Relaunch ~/.local/share/wallfish/wallfish.'"
