# Surface Book 1 as the Wall Portal test rig

A Surface Book 1 (13.5" 3000×2000, 267 ppi, 10-point touch, detachable
clipboard, Intel HD 520 iGPU, optional NVIDIA dGPU in the keyboard base)
is a near-ideal *interim* test device for the panel: real touchscreen
ergonomics, a 3:2 art-friendly display, tent/presentation mode for a
tabletop panel feel, and a keyboard base for development. It is **not**
the target appliance OS/hardware (that's Radxa + Cage) — it's the fastest
way to validate touch, scaling and Electron behaviour before buying the
32″ panel.

## Recommended distro: Fedora Workstation 45 + pinned linux-surface kernel

Ubuntu was the first recommendation; replaced at the user's request
(no Ubuntu). The choice is driven by SB1 kernel regressions, not distro
taste:

- **All linux-surface package repos currently serve kernel 7.3.6-1**
  (verified against pkg.surfacelinux.com for both Fedora and Debian).
- **7.3.6-1-surface hard-freezes SB1 Performance Base units** during
  nouveau dGPU probe (issue #2434, Dec 2026; boots reliably with
  `modprobe.blacklist=nouveau,nvidiafb`). 7.3.4 and 7.2.x are fine.
- **IPTS touch broke on 7.0.x** for SB1's EDS v1 hardware (issue #2150;
  6.x works). Whether 7.3.x touch is fully fixed on SB1 is unverified —
  so we pin **7.3.4-1** and test touch explicitly.
- Fedora wins on tooling for this: official surface repo with per-release
  RPMs, a `kernel-surface-default-watchdog` that keeps the surface kernel
  default, `dnf versionlock` to hold the pin, GNOME fractional scaling
  (essential at 267 ppi), and no Snap/Ubuntu baggage.

**Runners-up, honestly assessed:**

| Distro | Surface kernel path | Verdict |
|---|---|---|
| **Fedora 45** | Official repo (`pkg.surfacelinux.com/fedora`); 7.3.4-1 RPMs published per-release on GitHub (`fedora-45-7.3.4-1`) | **Recommended.** Pin + versionlock + watchdog. |
| Debian 13 | Same repo (`/debian`), `linux-surface` metapackage = 7.3.6-1 today | Closest to the final Armbian/Debian appliance; pin by installing older .debs from GitHub releases + `apt-mark hold`. Good second choice. |
| NixOS | nixos-hardware `microsoft/surface/common` (+ `surface-pro-intel` used for SB1 in reports); kernel `longterm` tracks LTS | Declarative LTS pin elegantly avoids 7.x regressions; touch+pen proven on SB1 (Jun 2026 write-up). Costs: first kernel build ~hours, Secure Boot via lanzaboote is extra work. Great *appliance-OS* candidate later. |
| Arch / EndeavourOS | Official Arch repo + AUR `libwacom-surface`, `linux-firmware-marvell` | Works (KDE installs documented) but rolling kernel = first to hit regressions. Skip for this rig. |

## What works / what doesn't (SB1 + linux-surface)

| Hardware | Status |
|---|---|
| Touchscreen (IPTS) | ✅ via `iptsd` daemon (+ kernel driver) on known-good kernels. Multitouch/gestures need a Wayland session. Calibration: iptsd wiki. |
| Surface Pen | ✅/🟡 via `libwacom-surface` (better in GNOME). |
| Keyboard / touchpad / backlight / hotkeys | ✅ |
| Wi-Fi (Marvell mwifiex) | ✅ on surface kernels |
| Audio, SD reader, USB, MiniDP | ✅ generally |
| Detachable clipboard | 🟡 Physical detach works if the EC allows it; **Linux cannot control or query the EC on SB1** (no SAM). Red light = EC blocked it (low tablet battery, or a Windows-set dGPU software lock). Fixes: charge, two-button reset into UEFI (power + vol-up), or detach once in Windows. No detach-status events for the compositor; `surface-dtx-daemon` is Surface Book **2** only. |
| NVIDIA dGPU in base | 🟡 Off by firmware default; needs ACPI/script power-on dances + legacy drivers. **We don't need it** — the Intel iGPU drives the panel. Blacklist nouveau (below) and leave the dGPU alone; this also makes hot-detach safer. |
| Suspend | 🟡 No working S0ix on SB1; lid-close drains ~5%/h. Workaround is suspend-then-hibernate. Irrelevant for an always-on panel test; disable lid-suspend in GNOME for the rig. |
| Cameras | 🔴 WIP (needs libcamera build). Irrelevant here. |
| Secure Boot | ✅ with `surface-secureboot` MOK enrolment (Fedora supports it out of the box) |

## Install path (Fedora 45, dual-boot first)

Dual-boot while validating: keep Windows for EC-lock resets, firmware
updates and an easy rollback. Shrink Windows by ≥50 GB (Disk Management);
disable BitLocker/drive encryption **before** touching Secure Boot if enabled.

> **Shortcut:** `scripts/surface-book-setup.sh` (in the repo tarball) automates
> steps 2–6 below (repo, pinned 7.3.4 RPMs, versionlock/watchdog, nouveau
> blacklist, iptsd/libwacom, cage/deps, Bun canary, repo extraction).
> Secure Boot enrolment stays a separate manual step (`--secureboot` flag).

```bash
# 1. Boot Fedora Workstation 45 USB (UEFI boot menu: Vol-Down + Power),
#    keyboard base attached. Install (dual-boot), then set display scaling 200%.

# 2. linux-surface repo (dnf5 syntax)
sudo dnf config-manager addrepo \
  --from-repofile=https://pkg.surfacelinux.com/fedora/linux-surface.repo
sudo dnf check-update || true
dnf list kernel-surface --showduplicates   # see what versions the repo carries

# 3. Install the PINNED 7.3.4-1 kernel from the GitHub release RPMs
#    (the repo's current version is 7.3.6-1 — see issue #2434; do not take it yet)
REL=https://github.com/linux-surface/linux-surface/releases/download/fedora-45-7.3.4-1
sudo dnf install --allowerasing \
  $REL/kernel-surface-core-7.3.4-1.surface.fc45.x86_64.rpm \
  $REL/kernel-surface-modules-core-7.3.4-1.surface.fc45.x86_64.rpm \
  $REL/kernel-surface-modules-7.3.4-1.surface.fc45.x86_64.rpm \
  $REL/kernel-surface-modules-extra-7.3.4-1.surface.fc45.x86_64.rpm \
  $REL/kernel-surface-default-watchdog-7.3.4-1.surface.fc45.x86_64.rpm
sudo dnf install iptsd libwacom-surface

# 4. Hold the pin, and make the surface kernel the default boot
sudo dnf versionlock add kernel-surface kernel-surface-core \
  kernel-surface-modules kernel-surface-modules-core kernel-surface-modules-extra
sudo systemctl enable --now linux-surface-default-watchdog.path
sudo linux-surface-default-watchdog.py

# 5. No-dGPU safety belt (prevents the 7.3.6-style nouveau freeze class)
sudo grubby --update-kernel=ALL --args="modprobe.blacklist=nouveau,nvidiafb"

# 6. Secure Boot enrolment (separate step, prints instructions)
sudo dnf install surface-secureboot        # reboot → MokManager → Enroll, password `surface` (QWERTY!)

# 7. Reboot; verify
uname -r   # must contain "surface" and "7.3.4"
systemctl status iptsd
```

Verify the hardware before touching the portal: touch and pinch/scroll in
GNOME (Wayland session), pen strokes, Wi-Fi, audio, `lspci` (dGPU inert is
expected/fine). If touch is dead on 7.3.4, fall back to the newest 6.x
surface RPMs from the same GitHub releases page (`fedora-45-6.x` tags if
published, else `fedora-44-*` 6.x/7.2.x sets) — and say so in an update to
[hardware.md](hardware.md).

## Loading the Wall Portal test rig

```bash
sudo dnf install cage seatd git curl \
  nss atk at-spi2-atk cups-libs libdrm mesa-libgbm libxkbcommon alsa-lib
# (verify Electron's library deps afterwards: ldd electron/dist/electron | grep "not found")
curl -fsSL https://bun.sh/install | bash -s "canary"     # isolated if you prefer BUN_INSTALL=...

# copy the repo from the cluster node (exclude the big dirs)
rsync -a --exclude node_modules --exclude .tools --exclude .git \
  light@192.168.1.10:/Data/home/light/.config/openchamber/chats/2026-12-09/session-b796a51a-89c6-4101-9d74-3b7a8509d016/ \
  ~/wall-portal/
cd ~/wall-portal/electron && bun install
```

Smoke test first (safest order):

1. **Windowed under GNOME**: `PORTAL_URL=http://192.168.1.10:8099 bun run start:windowed`
   — touch tiles, LIFX toggles (these switch your *real* lights), art mode.
2. **Fullscreen kiosk**: `bun run start` (Electron kiosk in GNOME).
3. **Real Cage path**: tty1 autologin `kiosk` user + the `~/.profile` cage
   snippet in [`electron/README.md`](../electron/README.md), with
   `blankCommand: "wlopm --off '*'"` in `electron/config.json`.
   On a 267 ppi panel, try Electron `--force-device-scale-factor=2`
   (= 1500×1000 CSS px) vs 1× — this is your touch-target laboratory for
   the eventual 32″ 1080p panel (69 ppi): if tiles feel right at 2× on
   the Surface, they'll be *large* at 69 ppi; check the reverse too.
4. **Detach experiments** (bonus, do them last and spaced out): detach
   button with dGPU blacklisted and tablet charged; expect possible
   EC-blocked red light on first tries (Windows/two-button reset clears
   it). Try tent/presentation flip for a tabletop-panel feel. Clipboard-only
   battery is 18 Wh — expect ~2–3 h of Electron slideshow, docked is mains.

Measure on-device: Electron PSS (`smem` or `/proc/<pid>/smaps_rollup`),
`systemd-cgtop`, thermals/fan, cold boot to art. Note them in
[hardware.md](hardware.md) — they directly de-risk the Radxa phase (x86
Surface ≠ ARM Radxa GPU, but Electron/Cage/touch behaviour transfers).

## Rollback

- Boot the stock Fedora kernel from GRUB (the surface kernel installs alongside).
- Or UEFI boot menu → Windows Boot Manager.
- Uninstall: `sudo dnf versionlock clear`,
  `sudo dnf remove kernel-surface* iptsd libwacom-surface surface-secureboot`,
  delete `/etc/yum.repos.d/linux-surface.repo`, then
  `sudo dnf install kernel-core kernel-modules` if the stock kernel was erased.

## References

- linux-surface wiki: Installation & Setup, Surface Book page, Supported Devices/Features matrix
- [electron/README.md](../electron/README.md) — shell, Cage autostart, blanking commands
- Issues: #2150 (IPTS touch regression on 7.0.x), #2434 (nouveau freeze on 7.3.6), #1023 (SB1 detach/EC), #93 (SB1 EC/dGPU power)
- Fedora 45 7.3.4 RPMs: https://github.com/linux-surface/linux-surface/releases/tag/fedora-45-7.3.4-1
