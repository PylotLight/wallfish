#!/usr/bin/env bash
# Install (or upgrade) the Wall Portal server appliance from a release tarball.
# Run from the extracted package dir:  sudo ./install.sh
#
# Layout (versioned so the in-app updater can stage a new release without
# overwriting the running binary):
#   /opt/wall-portal/releases/vX.Y.Z/{wall-portal,portal/}
#   /opt/wall-portal/releases/current -> vX.Y.Z          (updater flips this)
#   /opt/wall-portal/portal           -> releases/current/portal
#   /opt/wall-portal/portal.json                         (your device registry)
#   /var/lib/wall-portal/                                (state + art, preserved)
#
# Upgrade: registry + /var/lib state are preserved; only a new release dir is
# added and `current` is switched. Old releases are kept for rollback.
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
PREFIX="${PREFIX:-/opt/wall-portal}"
STATE_DIR="${STATE_DIR:-/var/lib/wall-portal}"
CONF_DIR="${CONF_DIR:-/etc/wall-portal}"
UNIT_DIR="${UNIT_DIR:-/etc/systemd/system}"

if [ "$(id -u)" -ne 0 ]; then
  echo "install.sh needs root (sudo ./install.sh)" >&2
  exit 1
fi
[ -x "$SRC/wall-portal" ] || { echo "wall-portal binary missing in $SRC" >&2; exit 1; }
command -v systemctl >/dev/null || { echo "systemd not found — see INSTALL.md for manual run" >&2; exit 1; }

VERSION=$(grep -m1 '"version"' "$SRC/portal/package.json" \
  | sed -E 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/')
[ -n "$VERSION" ] || { echo "could not read version from portal/package.json" >&2; exit 1; }

id -u wallportal >/dev/null 2>&1 || \
  useradd --system --home-dir "$STATE_DIR" --shell /usr/sbin/nologin wallportal

mkdir -p "$PREFIX/releases" "$STATE_DIR/art"

# Preserve the registry from both layouts before touching anything.
if [ ! -f "$PREFIX/portal.json" ]; then
  if [ -f "$PREFIX/portal/portal.json" ] && [ ! -L "$PREFIX/portal" ]; then
    cp -p "$PREFIX/portal/portal.json" "$PREFIX/portal.json"
    echo "migrated registry: $PREFIX/portal/portal.json -> $PREFIX/portal.json"
  else
    install -m 0644 "$SRC/portal/portal.json" "$PREFIX/portal.json"
    echo "seeded $PREFIX/portal.json — edit it with your devices, then restart"
  fi
else
  echo "kept existing $PREFIX/portal.json (device registry preserved)"
fi

# New release directory (replacing an interrupted install of the same version).
RELEASE="$PREFIX/releases/v$VERSION"
rm -rf "$RELEASE"
mkdir -p "$RELEASE/portal"
install -m 0755 "$SRC/wall-portal" "$RELEASE/wall-portal"
for f in app.ts index.html style.css imports.d.ts package.json portal.json; do
  install -m 0644 "$SRC/portal/$f" "$RELEASE/portal/$f"
done

# Point releases/current at the new version atomically.
ln -sfn "v$VERSION" "$PREFIX/releases/.current.$$"
mv -Tf "$PREFIX/releases/.current.$$" "$PREFIX/releases/current"

# Top-level portal/ is a symlink into the release (web assets), so updating
# `current` also updates what the server serves. Remove the old real dir.
if [ -d "$PREFIX/portal" ] && [ ! -L "$PREFIX/portal" ]; then
  rm -rf "$PREFIX/portal"
fi
ln -sfn "releases/current/portal" "$PREFIX/portal"

# Old flat-layout binary is superseded by releases/current.
rm -f "$PREFIX/wall-portal"

cp -n "$SRC/LICENSE" "$PREFIX/" 2>/dev/null || true

# Broker/other overrides live here, not in the unit.
mkdir -p "$CONF_DIR"
if [ ! -f "$CONF_DIR/env" ]; then
  install -m 0644 "$SRC/wall-portal.env.example" "$CONF_DIR/env.example" 2>/dev/null || true
  cat > "$CONF_DIR/env" <<'EOF'
# Wall Portal environment. The MQTT broker must be reachable FROM THIS HOST.
# Example: point at the NAS/cluster broker instead of localhost.
#MQTT_HOST=192.168.1.10
#MQTT_PORT=1883
EOF
  chmod 0644 "$CONF_DIR/env"
  echo "created $CONF_DIR/env — set MQTT_HOST here (or in Settings → System)"
fi

chown -R wallportal:wallportal "$STATE_DIR"
# Only the releases/ directory needs to be writable by the service user: the
# updater creates a sibling release and flips `current`. Existing release
# files stay root-owned/read-only, so the running version can't be modified
# in place.
chown wallportal:wallportal "$PREFIX/releases"
chmod 0755 "$PREFIX"

mkdir -p "$UNIT_DIR"
sed "s#/opt/wall-portal#$PREFIX#g" "$SRC/wall-portal.service" \
  > "$UNIT_DIR/wall-portal.service"
chmod 0644 "$UNIT_DIR/wall-portal.service"
systemctl daemon-reload
systemctl enable wall-portal >/dev/null
systemctl restart wall-portal

HOST_IP=$(hostname -I 2>/dev/null | awk '{print $1}')
echo
echo "Wall Portal v$VERSION is up:  http://${HOST_IP:-<this-host>}:8099"
echo "Registry:  $PREFIX/portal.json   (edit devices here)"
echo "Env:       $CONF_DIR/env         (MQTT broker etc.)"
echo "Logs:      journalctl -u wall-portal -f"
echo "State/art: $STATE_DIR"
echo
echo "Point an Electron shell or a browser kiosk at the URL above (INSTALL.md)."
echo "The in-app updater stages the next release under $PREFIX/releases and restarts."
