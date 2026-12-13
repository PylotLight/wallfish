#!/usr/bin/env bash
# Install (or upgrade) the Wall Portal server appliance from a release tarball.
# Run from the extracted package dir:  sudo ./install.sh
# Installs to /opt/wall-portal, state/art to /var/lib/wall-portal, and a
# systemd unit. Existing portal.json (device registry) and /var/lib state are
# preserved on upgrade — only the binary + web assets are replaced.
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
PREFIX="${PREFIX:-/opt/wall-portal}"
STATE_DIR="${STATE_DIR:-/var/lib/wall-portal}"

if [ "$(id -u)" -ne 0 ]; then
  echo "install.sh needs root (sudo ./install.sh)" >&2
  exit 1
fi
[ -x "$SRC/wall-portal" ] || { echo "wall-portal binary missing in $SRC" >&2; exit 1; }
command -v systemctl >/dev/null || { echo "systemd not found — see INSTALL.md for manual run" >&2; exit 1; }

id -u wallportal >/dev/null 2>&1 || \
  useradd --system --home-dir "$STATE_DIR" --shell /usr/sbin/nologin wallportal

mkdir -p "$PREFIX/portal" "$STATE_DIR/art"
install -m 0755 "$SRC/wall-portal" "$PREFIX/wall-portal"

# Web assets + example config. portal.json is only seeded on first install.
for f in app.ts index.html style.css imports.d.ts package.json; do
  install -m 0644 "$SRC/portal/$f" "$PREFIX/portal/$f"
done
if [ ! -f "$PREFIX/portal/portal.json" ]; then
  install -m 0644 "$SRC/portal/portal.json" "$PREFIX/portal/portal.json"
  echo "seeded $PREFIX/portal/portal.json — edit it with your devices, then restart"
else
  echo "kept existing $PREFIX/portal/portal.json (device registry preserved)"
fi
cp -n "$SRC/LICENSE" "$PREFIX/" 2>/dev/null || true

chown -R wallportal:wallportal "$STATE_DIR"
install -m 0644 "$SRC/wall-portal.service" /etc/systemd/system/wall-portal.service

systemctl daemon-reload
systemctl enable --now wall-portal
HOST_IP=$(hostname -I 2>/dev/null | awk '{print $1}')
echo
echo "Wall Portal is up:  http://${HOST_IP:-<this-host>}:8099   (state: /api/state)"
echo "Logs/editor:        journalctl -u wall-portal -f"
echo "Next: add your lights/devices in $PREFIX/portal/portal.json, put photos in $STATE_DIR/art,"
echo "      and point an Electron shell or browser at the URL above (see INSTALL.md)."
