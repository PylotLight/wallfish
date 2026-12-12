#!/usr/bin/env bash
# Surface Book 1 test-rig bootstrap — Fedora Workstation 45 + pinned linux-surface kernel.
# Run on the Surface Book AFTER installing Fedora and connecting to Wi-Fi:
#   bash surface-book-setup.sh            # kernel pin, iptsd, deps, bun canary
#   bash surface-book-setup.sh --secureboot   # additionally install the MOK enrolment package (do this separately, last)
# Manual steps this intentionally does NOT do: rebooting, MokManager enrolment.
set -euo pipefail

SUDO=sudo
REL="https://github.com/linux-surface/linux-surface/releases/download/fedora-45-7.3.4-1"
PKGS_RPM=(
  "kernel-surface-core-7.3.4-1.surface.fc45.x86_64.rpm"
  "kernel-surface-modules-core-7.3.4-1.surface.fc45.x86_64.rpm"
  "kernel-surface-modules-7.3.4-1.surface.fc45.x86_64.rpm"
  "kernel-surface-modules-extra-7.3.4-1.surface.fc45.x86_64.rpm"
  "kernel-surface-default-watchdog-7.3.4-1.surface.fc45.x86_64.rpm"
  "kernel-surface-devel-7.3.4-1.surface.fc45.x86_64.rpm"
)

echo "== Sanity checks =="
if [ -r /etc/os-release ]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  echo "distro: ${PRETTY_NAME:-unknown}"
  case "${VERSION_ID:-}" in
    45) ;;
    *) echo "WARNING: this script targets Fedora 45 (VERSION_ID=${VERSION_ID:-?}). The pinned RPMs are fc45 builds." ;;
  esac
fi
uname -r

echo "== linux-surface repo (dnf5) =="
if [ ! -f /etc/yum.repos.d/linux-surface.repo ]; then
  $SUDO dnf config-manager addrepo --from-repofile=https://pkg.surfacelinux.com/fedora/linux-surface.repo
fi

echo "== Pinned kernel-surface 7.3.4-1 (repo currently serves 7.3.6-1: SB1 nouveau freeze, issue #2434) =="
if uname -r | grep -q "7.3.4.*surface"; then
  echo "already running 7.3.4-surface, skipping kernel install"
else
  urls=()
  for p in "${PKGS_RPM[@]}"; do urls+=("$REL/$p"); done
  $SUDO dnf install --allowerasing -y "${urls[@]}"
fi

echo "== Touch/pen userspace + microcode =="
$SUDO dnf install -y iptsd libwacom-surface intel-microcode

echo "== Hold the kernel pin + make it the boot default =="
$SUDO dnf versionlock add kernel-surface kernel-surface-core \
  kernel-surface-modules kernel-surface-modules-core kernel-surface-modules-extra || \
  echo "versionlock unavailable/failed; adding exclude=kernel-surface* to /etc/dnf/dnf.conf instead"
grep -q '^exclude=.*kernel-surface' /etc/dnf/dnf.conf 2>/dev/null || \
  echo 'exclude=kernel-surface*' | $SUDO tee -a /etc/dnf/dnf.conf >/dev/null
$SUDO systemctl enable --now linux-surface-default-watchdog.path || true
$SUDO linux-surface-default-watchdog.py || true

echo "== Blacklist nouveau (dGPU stays inert; Intel iGPU drives the panel) =="
$SUDO grubby --update-kernel=ALL --args="modprobe.blacklist=nouveau,nvidiafb"

echo "== Test-rig packages: Cage + Electron runtime deps =="
$SUDO dnf install -y cage seatd git curl \
  nss atk at-spi2-atk cups-libs libdrm mesa-libgbm libxkbcommon alsa-lib \
  libXcomposite libXdamage libXfixes libXrandr libxshmfence gtk3

echo "== Bun canary (isolated install into ~/.bun if missing) =="
if ! command -v bun >/dev/null 2>&1; then
  curl -fsSL https://bun.sh/install | bash -s "canary"
  export BUN_INSTALL="$HOME/.bun"
  export PATH="$BUN_INSTALL/bin:$PATH"
fi
bun --version || true

echo "== Wall Portal repo bundle =="
if [ -f "$HOME/wall-portal-rig.tar.gz" ]; then
  mkdir -p "$HOME/wall-portal"
  tar -xzf "$HOME/wall-portal-rig.tar.gz" -C "$HOME/wall-portal"
  echo "extracted to ~/wall-portal"
elif [ -f "./wall-portal-rig.tar.gz" ]; then
  mkdir -p "$HOME/wall-portal"
  tar -xzf "./wall-portal-rig.tar.gz" -C "$HOME/wall-portal"
  echo "extracted to ~/wall-portal"
else
  echo "no wall-portal-rig.tar.gz found — copy it over with:"
  echo "  scp light@192.168.1.10:/Data/home/light/.config/openchamber/chats/2026-12-09/session-b796a51a-89c6-4101-9d74-3b7a8509d016/wall-portal-rig.tar.gz ~/ "
fi

if [ "${1:-}" = "--secureboot" ]; then
  echo "== Secure Boot MOK enrolment package (separate step) =="
  $SUDO dnf install -y surface-secureboot
  echo "Reboot now: in MokManager choose Enroll, confirm, password 'surface' (QWERTY layout)."
fi

cat <<'EOF'

== Done. Next, manually: ==
1. Reboot (kernel switch + nouveau blacklist take effect). Verify: uname -r contains surface+7.3.4
2. Check touch/pen/Wi-Fi in GNOME (200% scaling for the 267ppi panel). Board is now a sane desktop.
3. Smoke test the portal windowed:
     cd ~/wall-portal/electron && bun install
     PORTAL_URL=http://192.168.1.10:8099 bun run start:windowed
4. Then fullscreen / Cage kiosk per electron/README.md.
EOF
