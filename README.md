<p align="center">
  <img src="docs/assets/logo.svg" width="112" alt="WallFish logo">
</p>

<h1 align="center">WallFish</h1>

<p align="center">
  <strong>Art when idle. Controls on tap.</strong><br>
  A minimal, customisable wall panel that displays digital art at rest and becomes a
  home-automation control surface the moment you touch it — no Home Assistant, no cloud accounts.
</p>

<p align="center">
  <a href="https://github.com/PylotLight/wallfish/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/PylotLight/wallfish/ci.yml?style=for-the-badge" alt="CI status"></a>
  <a href="https://github.com/PylotLight/wallfish/releases"><img src="https://img.shields.io/github/v/release/PylotLight/wallfish?style=for-the-badge" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue?style=for-the-badge" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/Pure%20Bun%20%2B%20TypeScript-zero%20deps%20(server)-000000?style=for-the-badge" alt="Pure Bun + TypeScript, zero server dependencies">
</p>

<p align="center">
  <img src="docs/assets/art.jpg" width="100%" alt="Wall Portal at rest: artwork with just a clock, date and weather">
</p>

<p align="center"><strong>🖥️ Live example:</strong> <a href="https://wallfish.myrtlelight.qzz.io">wallfish.myrtlelight.qzz.io</a> — a sandboxed demo instance (virtual lights, login required)</p>

## ✨ At a glance

- **Art first.** Resting state is artwork with a whisper of clock / weather / news — anything that looks like a computer screen has failed.
- **One tap to controls.** First tap shows the glass overlay (quick lights/aircon + panel buttons), second tap opens the main panel. Swipe up for the panel (Controls/Apps/Status/Settings tabs), swipe down for notifications, sideways to browse artwork, two-finger swipe left for Settings (right for Apps).
- **Server owns the truth.** One small portal server owns mode (off / art / dashboard), presence and idle timing; panels are thin Electron shells. API is plain HTTP/JSON + MQTT.
- **Real devices, plain protocols.** LIFX lights over the LAN protocol (power, brightness, colour temperature), anything else via MQTT topics declared in a JSON registry. No platform lock-in.
- **Cheap to run.** Presence → art, walk away → asleep. The server is a ~55 MB Bun binary; presence-based blanking is the biggest power lever on a big panel.
- **Self-hosted voice (optional).** Push-to-talk: Whisper STT → deterministic commands / your Ollama model → Kokoro/Piper TTS, all on your own hardware.

<table>
  <tr>
    <td width="50%"><img src="docs/assets/art-favourite.jpg" alt="Art overlay with quick lights and the favourite button"><br><sub><b>Tap once</b> — quick lights, dock, and ♥ favourite this piece (or double-tap the art).</sub></td>
    <td width="50%"><img src="docs/assets/controls.jpg" alt="Controls dashboard with LIFX tiles"><br><sub><b>Tap again</b> — live tiles from the device registry: LIFX power / brightness / temperature, climate, scenes.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/assets/notifications.jpg" alt="Notifications sheet"><br><sub><b>Swipe down</b> — tabbed Alerts / Events / News / Status, without leaving the artwork.</sub></td>
    <td width="50%"><img src="docs/assets/art.jpg" alt="Art mode close-up"><br><sub><b>Swipe sideways</b> — browse the slideshow. Sideways, up and down gestures all fire on pointer-up, so drags are never misread as taps.</sub></td>
  </tr>
</table>

## 🚀 Features

- ✅ **Modes & gestures** — server-authoritative `off / art / dashboard`; tap → overlay → main panel (tabbed Controls/Apps/Status/Settings over the art); swipe up = panel, swipe down = notifications, sideways = prev/next artwork, two-finger swipe left/right = Settings/Apps (neighbours preloaded)
- ✅ **Favourites** — double-tap a piece (or the overlay ♥) to favourite it; persisted server-side, tiny ♥ chip while browsing, and a *Favourites only* art source in Settings
- ✅ **Artwork** — your photos, Immich, and online sources (Wikimedia, Wallhaven, Openverse, Picsum, WallpaperAccess, Wallpapers.com; Unsplash/Pexels/Pixabay with your API key) — proxied by the server into a persisted reserve of thousands of unseen pieces (topped up in the background), seen-history so pieces don't repeat (favourites exempt), optional passe-partout mat
- ✅ **Remote console** (`?remote=1` in a phone/laptop browser) — display, devices, artwork and portal + panel-app updates without touching the wall panel; optional password login
- ✅ **Devices** — LIFX LAN protocol implemented in the portal (discovery, poll, power/brightness/temperature); generic MQTT switch/lock/climate tiles and scenes from `portal.json`
- ✅ **News** — RSS ticker + notification tab; defaults to the Tech pack (Hacker News + Wccftech), fully editable feeds
- ✅ **Mini-apps** (each gateable in Settings) — Notes with on-screen keyboard, Japanese kana/kanji study, Maps, AI search popup, Telegram/Discord chat, push-to-talk voice
- ✅ **Updates** — in-app check/apply from a release manifest (SHA256-verified, registry preserved): standalone binaries stage a new versioned release and restart into it; source installs copy files; Kubernetes installs stage verified releases on the state PVC and restart into them (after a one-time apply of the self-update-capable manifest). Plus versioned install bundles
- ✅ **Electron kiosk shell** — fullscreen lockdown, display blanking on sleep, embedded-server fallback mode for standalone panels

## ⚡ Quick start

### Option 1 — Linux appliance (recommended)

Prebuilt server binary + systemd service, x64 or arm64:

```bash
# from https://github.com/PylotLight/wallfish/releases — pick your arch:
tar -xzf wall-portal-v<X.Y.Z>-linux-x64.tar.gz
cd wall-portal-v<X.Y.Z>-linux-x64
sudo ./install.sh      # /opt/wall-portal + systemd unit; state in /var/lib/wall-portal
# → http://<this-host>:8099
```

Then edit `/opt/wall-portal/portal.json` with your devices (your lights' IPs/serials), drop photos in `/var/lib/wall-portal/art`, and open the URL in a browser or point the Electron shell at it. If the MQTT broker lives on another box, set `MQTT_HOST` in `/etc/wall-portal/env` (or Settings → System) — `localhost` on the panel is not the NAS. Details: [`INSTALL.md`](INSTALL.md) and [`docs/deployment.md`](docs/deployment.md).

> A wall panel normally runs **only** the Electron shell pointed at this URL — the portal, registry and broker config live once on the NAS. Updates then have a single target.

### Option 2 — Run from source (Bun canary)

```bash
git clone https://github.com/PylotLight/wallfish.git && cd wallfish
cp portal/portal.json portal/portal.local.json   # your real device registry (gitignored)
ART_DIR=$PWD/art PORT=18081 MQTT_HOST=192.168.1.10 \
  WALL_PORTAL_CONFIG=$PWD/portal/portal.local.json \
  bun run portal/server.ts
# → http://127.0.0.1:18081   (?kiosk=1 for the panel-only view)

cd electron && bun install
PORTAL_URL=http://192.168.1.10:8099 bun run start:windowed   # dev
PORTAL_URL=http://192.168.1.10:8099 bun run start            # fullscreen kiosk
```

### Option 3 — k3s test stack

```bash
./deploy/apply.sh   # Mosquitto + portal in namespace kiosk-test (re-run to ship portal/ changes)
# → http://192.168.1.10:8099        kubectl delete namespace kiosk-test   # teardown
```

> The cluster MQTT is anonymous LAN-only — fine for a trusted home LAN test, not exposed to untrusted networks.

## 🧭 How it works

```
 presence/touch ──► ┌──────────────────┐ ──links──►  LIFX bulbs (LAN protocol)
                    │  Portal server   │ ──MQTT───►  broker (devices, sensors, scenes)
   Electron shell ◄─┤  (Bun/TS, owns   │
   or any browser   │   mode + state)  │ ──HTTP───►  weather · RSS news · online art (cached)
                    └──────────────────┘ ──HTTPS──►  your Whisper / Kokoro / Ollama (optional)
```

One server is authoritative for mode, presence and idle timing (ADR 0003); clients render state and send touch/presence events, so every panel stays in sync. A central server on your NAS/cluster is the primary shape; embedded mode on the panel is the standalone fallback (ADR 0006).

| Path | What |
|---|---|
| `portal/` | Server (`server.ts`) + glass web UI (`app.ts` transpiled at serve-time, `index.html`, `style.css`) + `portal.json` device registry (example values) |
| `electron/` | Kiosk shell: fullscreen lockdown, display-power hooks, screenshot tour |
| `packaging/` | systemd unit + `install.sh` (versioned releases, broker env file) for the Linux appliance package |
| `scripts/` | `make-bundle.sh` (source bundle + update manifest), `package-linux.sh` (binary appliance tarball) |
| `deploy/` | k3s test stack (`apply.sh` prefers your gitignored `portal/portal.local.json`) |
| `docs/` | Architecture, design, hardware, roadmap, features, ADRs, research log |

## ⚙️ Configuration

- **Devices:** declare them in `portal.json` (copy it to `portal.local.json` and point `WALL_PORTAL_CONFIG` at it — your copy is gitignored). LIFX entries need `serial` + `ip`; MQTT devices need state/command topics.
- **Everything else** (idle timeouts, art source/interval, feeds, weather location, mini-app gates, voice/TTS endpoints, update manifest URL) lives in **Settings** on the panel and persists server-side.
- **Environment:** `PORT`, `MQTT_HOST`/`MQTT_PORT`, `ART_DIR`, `PORTAL_STATE_FILE`, `WALL_PORTAL_CONFIG`, `PORTAL_NOTES_FILE` — see [`INSTALL.md`](INSTALL.md) and [`electron/README.md`](electron/README.md).

## 🛠️ Development

Pure Bun + TypeScript everywhere — no Python, no JavaScript sources, zero server dependencies.

```bash
bun install                       # root toolchain (typecheck/fmt)
bun run typecheck                 # bun check portal electron   (canary)
bun run fmt:check                 # bun fmt --check
bun lint --no-script --rule '@typescript-eslint/no-explicit-any: off' --rule 'no-empty: off' portal/*.ts electron/*.ts
bun run --cwd electron shot       # headless screenshot tour (art → gestures → pages)
./scripts/package-linux.sh        # build the appliance tarball into dist/
./scripts/make-bundle.sh          # build the source bundle + in-app update manifest
```

Tagged releases (`vX.Y.Z`) are built by GitHub Actions: CI typechecks/formats/lints on every push, and a tag produces the source bundle, both Linux appliance tarballs, and an `manifest.json` you can point Settings → Updates at (or serve statically anywhere).

The remote's **Panel preview** runs the current build in a sandbox with sample
art and simulated devices. Preview controls never change the live panel; other
remote controls remain live. To preview an unreleased checkout, start a separate
development server in demo mode and open its `?remote=1` page. The preview shows
the build serving that page, not changes on another machine. It does not test
real device integrations or panel hardware rendering.

## 📚 Docs

- [Architecture](docs/architecture.md) · [Design](docs/design.md) · [Features](docs/features.md) · [Roadmap](docs/roadmap.md)
- [Hardware & products](docs/hardware.md) · [Surface Book test rig](docs/surface-book-test-rig.md) · [Deployment shapes](docs/deployment.md)
- [Decisions (ADRs)](docs/decisions/) · [Research log](docs/research-log.md) · [Native panel migration](docs/native-panel-migration.md) · [Pure Blood appliance](docs/blood-appliance.md) · [Install](INSTALL.md)

## 📌 Status

Working prototype, currently `v0.2.26`: the portal runs on a home k3s cluster driving two real LIFX lights, and the Electron shell is the test-rig display on a Surface Book 1. Calendar/camera/media integrations and the final Radxa + panel hardware pick are roadmap phases — see [`docs/roadmap.md`](docs/roadmap.md).

## 🤝 Contributing

Issues and PRs welcome. Small, obvious rules: keep the server zero-dependency and pure TypeScript, keep the art screen minimal at rest, and run the typecheck/fmt/lint trio above before pushing.

## 📄 License

MIT — see [LICENSE](LICENSE).
