<p align="center">
  <img src="docs/assets/logo.svg" width="112" alt="WallFish logo">
</p>

<h1 align="center">WallFish</h1>

<p align="center">
  <strong>Art when idle. Frosted-glass controls on tap. Pure native Blood.</strong><br>
  A minimal, customisable wall panel written in <strong>Blood 0.0.21</strong> (Wayland-EGL + OpenGL ES 3.1) — zero Electron, zero Chromium, zero Bun, zero Home Assistant.
</p>

<p align="center">
  <a href="https://github.com/PylotLight/wallfish/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/PylotLight/wallfish/ci.yml?style=for-the-badge" alt="CI status"></a>
  <a href="https://github.com/PylotLight/wallfish/releases"><img src="https://img.shields.io/github/v/release/PylotLight/wallfish?style=for-the-badge" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg?style=for-the-badge" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/Blood%200.0.21-Native%20ARM64%20%2B%20x64-b3261e?style=for-the-badge" alt="Blood 0.0.21 Native">
</p>

<p align="center">
  <img src="docs/assets/art.jpg" width="100%" alt="WallFish at rest: artwork with frosted glass clock, date and weather">
</p>

## Architecture (v0.3.0 — Pure Native Blood)

WallFish consists of two tiny native **Blood 0.0.21** binaries (~153 KB server, ~217 KB panel app) replacing the earlier Bun/TypeScript server and Electron shell completely:

| Binary | Path | Size | Role |
|---|---|---:|---|
| **`wallfish-panel`** | [`native/panel/`](native/panel/) | ~217 KB | Hardware-accelerated **Wayland-EGL + OpenGL ES 3.1** frosted-glass kiosk app (`arm64` Radxa ZERO 3W / Cage and `x64` Surface Book 1 / Hyprland or Cage). Full-bleed 1080p/HiDPI artwork, cached 1/4-res Dual-Kawase blur, tight bounding-quad glass overlays, FreeType typography, `wl_touch` + `wl_pointer` gestures, hardware DPMS/brightness, and `exit(75)` self-updater. |
| **`wallfish-server`** | [`native/server/`](native/server/) | ~153 KB | Native HTTP + SSE portal server (`:8099`): ADR 0003 `off/art/dashboard` state machine, **LIFX LAN UDP 56700**, **WF-RAC AC `:51443`**, **MQTT 3.1.1**, **Open-Meteo 5-day weather**, **RSS news**, **disk-cached `/art/proxy`**, deterministic voice intents, built-in **Remote Web Console** (`/`), and **first-boot Wi-Fi/SSH onboarding** (`/onboard`). |

## Gestures & Frosted-Glass Overlays

All controls, forecasts, and system settings render as **frosted-glass sheets directly over the live artwork** (cached 1/4-res Dual-Kawase blur computed once per artwork change + damage-driven rendering):

- **At rest (`art`):** Full-bleed artwork + floating frosted-glass clock/date/weather card + subtle news ticker pill.
- **Single tap:** Quick frosted-glass dock over artwork (LIFX/AC toggles, prev/next artwork, favourite `♥`, Controls/Forecast/System, Night).
- **Double-tap artwork:** Favourite current piece (`♥`).
- **Swipe left / right:** Next / previous artwork with smooth crossfade.
- **Swipe up:** Full frosted-glass Controls / Forecast & News / System & Updates sheet over artwork.
- **Swipe down:** Forecast & News glass sheet (or dismiss active sheet).

## Quick Start

### 1. Upgrade existing Surface Book 1 (from Electron v0.2.x → Blood v0.3.0)

If your Surface Book already runs the packaged `~/.local/share/wallfish` shell, simply click **Check Panel Update → Apply** in the portal (or Remote Console `?remote=1`) once `v0.3.0` is published — the native Blood tarball is drop-in compatible with the existing launcher (`exit 75`).

Or deploy directly over SSH:

```bash
bash scripts/surface-book-deploy.sh <user@surfacebook> http://192.168.1.10:8099
```

Or install on the Surface Book from GitHub Releases:

```bash
curl -fsSL https://github.com/PylotLight/wallfish/releases/latest/download/wallfish-shell-v0.3.0-linux-x64.tar.gz | tar -xz
cd wallfish-shell-v0.3.0-linux-x64 && bash install.sh http://192.168.1.10:8099
```

### 2. Radxa ZERO 3W Blood OS Appliance (`arm64`)

Built via Buildroot Linux `6.18.70` + Mesa `26.2.8` Panfrost + Cage with A/B partitions (`boot` FAT32, `rootfs_a`, `rootfs_b`, `data`), zero baked-in credentials, and first-boot Wi-Fi/SSH onboarding (`http://10.77.0.2:8099/onboard` over USB-C or `/boot/provision/` drop-in):

- OS updates: `wallfish-os-update <rootfs.ext4> <Image> <dtb> <sha256> --reboot` (writes only to inactive A/B slot)
- App updates: `wallfish-app-update <wallfish-panel> <version> <sha256>` (atomic `/data/app/current` flip + 6s health check + auto-rollback)

### 3. Build from Source (Linux x64 or arm64)

```bash
# Dependencies: clang, lld, libwayland-dev, libegl-dev, libgles2-mesa-dev, libfreetype-dev, libssl-dev, Blood v0.0.21
(cd native/server && blood build --release -o wallfish-server)
(cd native/panel  && blood build --release -o wallfish-panel)

# Run server + panel locally
WALL_PORTAL_CONFIG=portal/portal.local.json ./native/server/wallfish-server &
PORTAL_URL=http://127.0.0.1:8099 ./native/panel/wallfish-panel
```

## Repository Layout

| Path | Contents |
|---|---|
| `native/panel/` | Native Blood `0.0.21` Wayland-EGL / GLES 3.1 frosted-glass panel app |
| `native/server/` | Native Blood `0.0.21` portal, LIFX/WF-RAC/MQTT, art/weather/news & onboarding server |
| `portal/` | Example device registry (`portal.json`) and version metadata |
| `packaging/` | Linux `install.sh`, `shell-install.sh`, systemd unit |
| `scripts/` | `package-panel.sh`, `package-server.sh`, `surface-book-deploy.sh`, `surface-book-setup.sh` |
| `docs/` | Architecture, hardware, flashing checklist, ADRs, research log |

## Docs

- [Architecture](docs/architecture.md) · [Pure Blood appliance](docs/blood-appliance.md) · [Radxa flashing & recovery](docs/radxa-flashing.md)
- [Hardware](docs/hardware.md) · [Surface Book test rig](docs/surface-book-test-rig.md) · [Research log](docs/research-log.md)
- [Decisions (ADRs)](docs/decisions/) · [Install](INSTALL.md)
