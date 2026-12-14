#!/usr/bin/env bash
# WallFish panel shell installer (ships inside the shell tarball as install.sh).
# Versioned layout, same pattern as the portal binary:
#   $PREFIX/releases/v<ver>/{wallfish-electron,resources/app/}
#   $PREFIX/releases/current -> v<ver>
#   $PREFIX/wallfish          launcher script (stable path across updates)
#   ~/.config/autostart/wallfish.desktop
# The in-app updater stages new releases and flips `current`; this script is
# only for first install / manual reinstall / rollback.
set -euo pipefail
if [[ $EUID == 0 ]]; then
  echo "Run this as your graphical login user, without sudo." >&2
  exit 1
fi
SRC="$(cd "$(dirname "$0")" && pwd)"
PREFIX="${WALLFISH_PREFIX:-$HOME/.local/share/wallfish}"
VER="$(sed -nE 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$SRC/resources/app/package.json")"
[[ "$VER" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Invalid shell version" >&2; exit 1; }
[ -x "$SRC/wallfish-electron" ] || { echo "wallfish-electron missing in $SRC (wrong arch tarball?)" >&2; exit 1; }
PORTAL="${1:-${PORTAL_URL:-}}"
CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}/wallfish"
if [[ -n "$PORTAL" ]]; then
  [[ "$PORTAL" =~ ^https?://[^[:space:]]+$ ]] || { echo "Pass an http(s) portal URL" >&2; exit 1; }
elif [[ ! -s "$CONFIG/portal-url" ]]; then
  echo "Usage: bash install.sh http://YOUR-PORTAL:8099" >&2
  exit 1
fi

DEST="$PREFIX/releases/v$VER"
mkdir -p "$PREFIX/releases"
STAGE="$(mktemp -d "$PREFIX/releases/.install-XXXXXXXX")"
trap 'rm -rf -- "$STAGE"' EXIT
if [[ ! -x "$DEST/wallfish-electron" ]]; then
  cp -R "$SRC" "$STAGE/release"
  mv -T "$STAGE/release" "$DEST"
fi

mkdir -p "$CONFIG"
if [[ -n "$PORTAL" ]]; then printf '%s\n' "$PORTAL" > "$CONFIG/portal-url"; fi

cat > "$STAGE/wallfish" <<'EOF'
#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
config=${XDG_CONFIG_HOME:-$HOME/.config}/wallfish
[ ! -r "$config/display.env" ] || . "$config/display.env"
if [ -z "${PORTAL_URL:-}" ]; then
  IFS= read -r PORTAL_URL < "$config/portal-url"
  export PORTAL_URL
fi
export WALLFISH_LAUNCHED=1
while :; do
  status=0
  "$root/releases/current/wallfish-electron" "$@" || status=$?
  [ "$status" -eq 75 ] || exit "$status"
done
EOF
chmod +x "$STAGE/wallfish"
mv -fT "$STAGE/wallfish" "$PREFIX/wallfish"
ln -s "v$VER" "$STAGE/current"
mv -fT "$STAGE/current" "$PREFIX/releases/current"

# Autostart for the graphical session (skip with WALLFISH_NO_AUTOSTART=1).
if [ "${WALLFISH_NO_AUTOSTART:-}" != "1" ]; then
  mkdir -p "${XDG_CONFIG_HOME:-$HOME/.config}/autostart"
  cat > "${XDG_CONFIG_HOME:-$HOME/.config}/autostart/wallfish.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=WallFish Panel
Comment=WallFish wall panel shell (thin client — portal runs centrally)
Exec="$PREFIX/wallfish"
X-GNOME-Autostart-enabled=true
EOF
fi

echo "WallFish shell v$VER installed:"
echo "  launcher: $PREFIX/wallfish"
echo "  current:  $PREFIX/releases/current -> v$VER"
echo "Portal URL: $CONFIG/portal-url"
echo "Run $PREFIX/wallfish from your graphical session."
