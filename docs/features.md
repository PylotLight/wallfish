# Features

Status key: ✅ implemented & tested · 🧪 implemented, demo data · 🔜 planned
(roadmap phase) · 💭 backlog idea · ❌ dropped.

## Modes & navigation

- ✅ Server-authoritative modes: off / art / dashboard (ADR 0003)
- ✅ Art tap model: first tap shows overlay (quick lights + dock), second tap → controls; overlay auto-hides
- ✅ Touch → controls; idle → art; leave → off; night override
- ✅ Glass dock navigation: Art / Controls / Status / Settings (hash routes)
- ✅ Panel-only mode in Electron or with `?kiosk=1` (harness chrome hidden)

## Art & overlays

- ✅ Art slideshow: local files + picsum samples (cluster) / generated SVGs,
  8s crossfade, optional passe-partout mat
- ✅ Glass clock + date overlay; presence chip
- ✅ Weather overlay: current temp/condition + daily H/L (Open-Meteo, cached)
- ✅ News headline ticker (RSS, interleaved feeds, cached) — **off by default**, tiny muted text when enabled in Settings
- 🔜 Immich art proxy (code exists, disabled — needs `IMMICH_API_KEY` + base URL)
- 💭 Generative art (canvas/WebGL shaders) as an art source
- 💭 Art-source management in Settings (folder sync, album picks)

## Controls

- ✅ LIFX: power toggle, brightness slider, 2200/2700/4000K chips, live state
  poll (power/brightness/kelvin/label), boot-time unicast rediscovery
- ✅ Generic MQTT switch/lock/climate tiles from the registry
- 🧪 Thermostat demo tile (MQTT-fed pattern), living-temp sensor tile
- ✅ Scenes (momentary MQTT commands)
- 🧪 Camera tile placeholder → 🔜 real WebRTC feed (phase 1)
- 💭 Colour picker for LIFX (hue/sat) once a colour scene is wanted
- 💭 Long-press actions / favourites row

## Status & settings

- ✅ Status page: mode, presence, MQTT connectivity, uptime, per-device
  state, sensors, recent events
- ✅ Settings page: idle timeout, mat, night, presence simulation (test)
- ✅ Persisted settings: idle timeout + art interval server-side
  (`PORTAL_STATE_FILE`, survives restarts), mat/weather/news toggles client-side (localStorage)
- 🔜 Calendar page (ICS/CalDAV), hourly forecast strip
- 💭 Now-playing / media glance card
- 💭 Energy/cost card (device watt estimates → plug metering)

## Automation

- ✅ MQTT device registry (`portal.json`): state/command topics per device
- ✅ Topic rules engine (e.g. presence AWAY → Living Room light off)
- ✅ Presence input topic (`kiosk/presence/set`) + touch-implies-presence
- 🔜 Real mmWave presence sensor (ESPHome) — phase 3
- 💭 Sunset/sun-position triggers; schedules (night curve)
- 💭 Node-RED for complex flows (same broker, logic only) — only if rules outgrow JSON

## Electron shell

- ✅ Fullscreen kiosk, navigation lockdown, menu/context-menu removal
- ✅ Mode polling → blank/unblank shell commands (wlopm/xset via config)
- ✅ Load-failure watchdog + resume reload; touch IPC bridge to main
- ✅ Embedded portal-server mode (`WALL_EMBEDDED_SERVER=1`)
- ✅ Headless screenshot test (`WALL_SHOT_PREFIX=...`)
- 🔜 On-device validation: Cage/Wayland, GPU flags, PSS/thermals (phase 2)

## Mini-apps (gateable in Settings)

- ✅ Notes: server-persisted notes with shared on-screen keyboard (also used by all text inputs)
- ✅ Japanese study: daily kanji flip-cards (date-seeded, count configurable), daily kana set, hiragana/katakana chart with romaji, got-it/learning marks (localStorage)
- ✅ Maps: Google Maps embed search + category chips (no sign-in in embed)
- ✅ AI search: Perplexity/ChatGPT/Claude/Maps popup windows (Electron persistent-login window; sites refuse iframes)
- ✅ Chat: Telegram (getUpdates + send) and Discord (bot read/send or webhook send-only) via portal server endpoints; credentials stored server-side only, redacted in state
- 🔜 Calendar page (ICS/CalDAV) — phase 1

## Updates & install

- ✅ In-app update check/apply: manifest URL → version compare → SHA256-verified bundle download → portal files replaced → restart required (popup banner + Settings → Updates)
- ✅ `scripts/make-bundle.sh` → versioned tarball + `manifest.json` for new-device installs (`INSTALL.md`)
- 🧪 TV detection: off-by-default TCP probe stub + auto-dim when enabled (parked — needs TV make/model/IP investigation, see architecture)

## Deployment & test harness

- ✅ k3s test stack (`deploy/apply.sh`, namespace `kiosk-test`)
- ✅ Browser harness: hardware profiles (Radxa/24″/43″/Frame/e-ink),
  power-cost estimator, walk-away sequence, event log
- 🔜 Systemd appliance install (phase 2/5), config backup, health endpoint

## Dropped

- ❌ Home Assistant integration — user doesn't use it; custom portal instead (ADR 0001)
- ❌ TouchKio/Electron-on-X11 as the kiosk path — superseded by our own shell + Cage plan (ADR 0002)
