# Surface Book 1 as the Wall Portal test rig

A Surface Book 1 (13.5" 3000×2000, 267 ppi, 10-point touch, detachable
clipboard, Intel HD 520 iGPU, optional NVIDIA dGPU in the keyboard base)
is a near-ideal *interim* test device for the panel: real touchscreen
ergonomics, a 3:2 art-friendly display, tent/presentation mode for a
tabletop panel feel, and a keyboard base for development. It is **not**
the target appliance OS/hardware (that's Radxa + Cage) — it's the fastest
way to validate touch, scaling and Electron behaviour before buying the
32″ panel.

## Recommended distro: Ubuntu 24.04 LTS + linux-surface packages

Why not the newest/Fedora/Arch first:

- **Kernel regression risk on exactly this model.** SB1 touch (IPTS,
  EDS v1 hardware) broke on kernel 7.0.x surface builds (issue #2150,
  6.x works fine), and kernel 7.3.6-1-surface hard-freezes SB1 Performance
  Base units during nouveau dGPU probe (issue #2434, Dec 2026; 7.3.4 and
  7.2.x boot fine). Rolling distros drag you onto these first.
- Ubuntu 24.04 LTS + the [linux-surface Debian repo](https://pkg.surfacelinux.com/debian)
  pins you to a 6.x-era surface kernel that is known-good for SB1 touch,
  with a clean rollback path (stock kernel stays installed alongside).
- GNOME gives fractional scaling (essential at 267 ppi) and a sane desktop
  for setup/debugging; Cage+Electron comes later from tty1.
- Fedora (dnf5 one-liner repo, below) is the acceptable alternative if you
  pin the surface kernel ≤7.3.4 and blacklist nouveau. Arch works
  (documented SB1 installs, KDE + suspend-then-hibernate workarounds) but
  is the most rolling-kernel exposure of the three.

## What works / what doesn't (SB1 + linux-surface)

| Hardware | Status |
|---|---|
| Touchscreen (IPTS) | ✅ via `iptsd` daemon (+ kernel driver). Multitouch/gestures need a Wayland session. Calibration: iptsd wiki. |
| Surface Pen | ✅/🟡 via `libwacom-surface` (better in GNOME). Skip `libwacom-surface` on Ubuntu 26.04 only (bug removes GNOME, issue #2076). |
| Keyboard / touchpad / backlight / hotkeys | ✅ |
| Wi-Fi (Marvell mwifiex) | ✅ on surface kernels (Arch needs `linux-firmware-marvell`) |
| Audio, SD reader, USB, MiniDP | ✅ generally |
| Detachable clipboard | 🟡 Physical detach works if the EC allows it; **Linux cannot control or query the EC on SB1** (no SAM). Red light = EC blocked it (low tablet battery, or a Windows-set dGPU software lock). Fixes: charge, two-button reset into UEFI (power + vol-up), or detach once in Windows. No detach-status events for the compositor. |
| NVIDIA dGPU in base | 🟡 Off by firmware default; needs ACPI/script power-on dances + legacy drivers. **We don't need it** — the Intel iGPU drives the panel. Blacklist nouveau (below) and leave the dGPU alone; this also makes hot-detach safer. |
| Suspend | 🟡 No working S0ix on SB1; lid-close drains ~5%/h. Workaround is suspend-then-hibernate. Irrelevant for an always-on panel test; disable lid-suspend in GNOME tweaks for the rig. |
| Cameras | 🔴 WIP (needs libcamera build). Irrelevant here. |
| Secure Boot | ✅ with `linux-surface-secureboot-mok` enrolment (Fedora/Ubuntu/Debian) |

## Install path (Ubuntu 24.04, dual-boot first)

Dual-boot while validating: keep Windows for EC-lock resets, firmware
updates and an easy rollback. Shrink Windows by ≥50 GB (Disk Management);
disable BitLocker/drive encryption **before** touching Secure Boot if enabled.

```bash
# 1. Boot Ubuntu 24.04 LTS amd64 USB (UEFI boot menu: Vol-Down + Power).
#    Keyboard base attached. Add `toram` to the bootloader line if you want
#    to unplug the USB stick after boot.
# 2. Install Ubuntu alongside Windows. First login: set scaling to 200%.

# 3. linux-surface kernel repo (official wiki steps)
wget -qO - https://raw.githubusercontent.com/linux-surface/linux-surface/master/pkg/keys/surface.asc \
  | gpg --dearmor | sudo dd of=/etc/apt/trusted.gpg.d/linux-surface.gpg
echo "deb [arch=amd64] https://pkg.surfacelinux.com/debian release main" \
  | sudo tee /etc/apt/sources.list.d/linux-surface.list
sudo apt update
sudo apt install linux-surface iptsd libwacom-surface intel-microcode

# 4. (Optional) Secure Boot enrolment — or just leave Secure Boot off for a test rig
sudo apt install linux-surface-secureboot-mok   # reboot → MokManager → Enroll, password `surface` (QWERTY layout!)

# 5. Tell GRUB about the new kernel and reboot into it
sudo update-grub
uname -r   # must contain "surface"
```

Then the no-dGPU safety belt (do not skip on Performance Base units):

```bash
# /etc/default/grub → GRUB_CMDLINE_LINUX_DEFAULT="... modprobe.blacklist=nouveau,nvidiafb"
sudo update-grub && sudo reboot
```

Verify the hardware before touching the portal: `systemctl status iptsd`,
touch in GNOME (pinch/scroll need Wayland), pen strokes, Wi-Fi after a
suspend cycle, `lspci` (dGPU should be inert/unbound — that's fine).

**Fedora alternative** (if you prefer it): install Fedora Workstation, then
`sudo dnf config-manager addrepo --from-repofile=https://pkg.surfacelinux.com/fedora/linux-surface.repo`,
`sudo dnf install --allowerasing kernel-surface iptsd libwacom-surface`,
secureboot via `surface-secureboot`, and enable
`linux-surface-default-watchdog.path`. Pin kernel-surface ≤7.3.4 initially
and apply the same nouveau blacklist.

## Loading the Wall Portal test rig

```bash
sudo apt install cage curl git   # + Electron runtime libs for your release; verify: ldd electron/dist/electron | grep "not found"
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

- Boot the stock Ubuntu kernel from GRUB (surface kernel installs alongside).
- Or UEFI boot menu → Windows Boot Manager.
- Uninstall: `sudo apt purge linux-surface* iptsd libwacom-surface`,
  remove the repo file, `sudo update-grub`.

## References

- linux-surface wiki: Installation & Setup, Surface Book page, Supported Devices/Features matrix
- [electron/README.md](../electron/README.md) — shell, Cage autostart, blanking commands
- Issues: #2150 (IPTS touch regression on 7.0.x), #2434 (nouveau freeze on 7.3.6), #1023 (SB1 detach/EC), #93 (SB1 EC/dGPU power)
