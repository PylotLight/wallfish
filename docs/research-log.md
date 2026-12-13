# Digital art + home automation wall panel — SBC/display ideas

> Historical research log (2026-12-12). Paths like `kiosk-test/sim/` refer to the
> pre-repo layout; the current layout is described in `../README.md`. Live
> identifiers kept for continuity: k8s namespace `kiosk-test`, MQTT topics `kiosk/sim/*`.

_Saved 2026-12-12. Source: user-supplied research notes (pasted-context-1.txt) +
prior research in this chat. AUD prices as quoted in the source notes; verify before buying._

## SBC candidate

### Radxa Zero 3W, 4 GB (preferred in source notes)
- Buy direct from official Radxa/Allnet China storefront on AliExpress — most reliable source
  for the specific headerless SKU.
- SKUs:
  - `RS107-D4E0H0W15` — 4 GB, no eMMC, no GPIO ("4GB No eMMC No GPIO")
  - `RS107-D4E32H0W15` — 4 GB, 32 GB onboard eMMC, no GPIO ("4GB 32GB eMMC No GPIO")
- Price: roughly AU$65–95 shipped. Amazon AU / Desertcart mostly stock overpriced 1 GB
  variants (AU$116–164) — avoid.
- **Spend the extra ~AU$15 for the 32 GB eMMC variant**: much faster than microSD and
  avoids card corruption under years of 24/7 browser caching.
- Docs: https://docs.radxa.com/en/zero/zero3 · product https://www.radxa.com/products/zeros/zero3w/
- Cables to not forget:
  - Flat micro-HDMI → HDMI cable (thin enough to bend flat behind the panel)
  - USB-C OTG splitter/hub: Zero 3W has one USB 2.0 OTG port (power) + one USB 3.0 HOST
    port for the touchscreen's USB cable.

### Software on SBC (from source notes)
- Armbian/Debian-class OS + X11 desktop (minimal XFCE/LightDM or Openbox).
- **TouchKio** (https://github.com/leukipp/touchkio): Electron kiosk app packaged as .deb
  for Debian ARM64/x64. Fullscreen HA dashboard, remembers login, touch wake-up, remote
  control via MQTT (display power/brightness, page/URL switching, screenshot, volume,
  reboot), and publishes MQTT sensors (activity, system stats). This is the piece that
  makes idle-art ↔ dashboard switching automatable.
- X11 DPMS does display sleep/wake (`xset s off`, `xset dpms 0 0 0` in Openbox autostart so
  the OS doesn't fight TouchKio's timer).
- Passwordless sudo for the kiosk user so TouchKio can run `ddcutil`/brightness commands.
- Packages used in source notes: `xserver-xorg x11-xserver-utils lightdm openbox ddcutil`.

## Display candidates — 32" class

Commercial open-frame touch monitors locally in AU (Elo 3243L, ViewSonic TD3207) quoted at
AU$1,800–2,100+ and ~58 mm thick — bulky/expensive. Two custom routes instead:

### Option A: AliExpress 32" ultra-thin open-frame PCAP touch monitor (~AU$450–600 shipped)
- Search: "32 inch open frame capacitive touch monitor IPS HDMI VESA thin"
  (sellers e.g. TouchWo, GreenTouch, Prechen; GreenTouch also on Amazon AU, pricier).
- Edge-to-edge ~3 mm tempered glass, ~35–42 mm total chassis, rear VESA 100×100/200×100,
  10-point USB HID capacitive touch.
- **Mandatory pre-purchase checks with seller:**
  1. True IPS panel — ask for the LCD panel part number.
  2. Rear/side-facing HDMI & DC ports (not straight out the back).
  3. DDC/CI over HDMI. If absent, plan a ~AU$10 USB relay on the 12 V DC barrel line to
     cut backlight at night.

### Option B: Local ultra-thin 32" IPS monitor + 32" USB IR touch frame (~AU$400–480 total)
- Ultra-thin consumer 32" 1080p IPS VESA monitor in Melbourne (~AU$220–280) + 32" 10-point
  USB IR touch bezel (~AU$140–170 on AliExpress), mounted over the front with VHB tape.
- Consumer monitors often <15–20 mm at the edges, working DDC/CI brightness/standby, and
  local AU warranty. IR frame adds depth/parallax — the known tradeoff vs PCAP.

## Context from earlier research (this chat)
- 43" commercial PCAP (Elo 4304L class) is ~US$2,210–2,271, FHD only (~51 ppi), 50 W typical.
- Frame TVs (Samsung Frame 43"+, Hisense CanvasTV, TCL NXTFRAME) are the best matte 4K art
  hardware but have **no touch**; touch means an IR overlay retrofit.
- Efficiency matters (added requirement): schedule/presence-off is the biggest lever
  (LCD standby <0.5 W); power scales with panel area and brightness.
- Colour e-ink (Spectra 6: InkPoster 31.5" US$1,699 / 40.5" US$4,200; Seeed reTerminal
  E1004 13.3" US$279.90 ESP32/ESPHome) runs at ~0 W holding an image and up to ~1 year per
  charge (InkPoster claim), but refreshes in 10–30 s, flashes on update, has no touchscreen
  on colour models, and needs ambient light — art/status satellite, not a control surface.
- Software for art↔dashboard switching is solved: HA WallPanel (idle screensaver from
  Immich/HA media + `screensaver_entity` driven by presence automations), Immich Kiosk as
  a Fully Kiosk screensaver URL, TouchKio MQTT for the Linux kiosk client.

## Software-only test (this cluster, kiosk-test namespace)
Goal: validate feel/logic before buying SBC/panel. A container cannot validate DPMS/DDC,
Electron-on-Radxa performance, or physical touch — those need the real hardware. What it
can validate: idle→art→tap→dashboard loop, presence automations, MQTT command surface,
dashboard layout at simulated sizes, and relative power budgeting.

Deployed 2026-12-12 (see ../kiosk-test/):
- `homeassistant` — real HA container, seeded test config (helpers, MQTT switch/sensors,
  kiosk dashboard, presence/idle automations; tries to fetch WallPanel JS at boot).
- `mosquitto` — MQTT broker (1883 + websockets 9001) standing in for the TouchKio broker.
- `kiosk-sim` — browser simulator of the Radxa+TouchKio client: art slideshow ↔ replica
  dashboard tiles, idle timer, simulated presence, night/off, hardware-profile power
  estimates. Publishes TouchKio-style MQTT topics so HA automations react for real.
- Access via LoadBalancer services on the LAN node IP (192.168.1.10): ports printed by
  `kiosk-test/apply.sh`. Teardown: `kubectl delete namespace kiosk-test`.
- Deliberately NOT wired to the real Immich in the `immich` namespace yet — test uses
  generated/downloaded sample art. Point Immich Kiosk at the real Immich later with a
  dedicated, revocable API key / shared album.

### Deployment status (2026-12-12, verified)
- Namespace `kiosk-test` on the luxai/k3s cluster; all 3 pods Running, 0 restarts.
- LAN entry points (LoadBalancer on node IP): simulator `http://192.168.1.10:8099`,
  Home Assistant `http://192.168.1.10:8123`, MQTT `mqtt://192.168.1.10:1883` (anonymous).
- Verified end-to-end: simulator POSTs (presence/touch/light) → retained MQTT topics
  `kiosk/sim/*` + `touchkio/kiosk-test/*` readable on the broker; sample art downloads
  (6 picsum photos + 6 generated SVGs); HA boots with no config errors (WallPanel JS
  v4.69.1 fetched by init container into /config/www/).
- **User first-run steps in HA:** create the admin account, then Settings → Devices &
  services → MQTT → broker `mosquitto` :1883 (current HA only allows broker setup via UI;
  YAML defines just the entities). Lovelace resources are likewise UI-defined on current
  HA — add `/local/wallpanel.js` (type: module) via Settings → Dashboards → Resources if
  you want WallPanel's in-HA screensaver; the simulator does not depend on it.
- Redeploy/update: `./kiosk-test/apply.sh` (recreates ConfigMaps from `kiosk-test/sim/`
  and `kiosk-test/ha-seed/`, restarts workloads so seed init re-copies config).
  Teardown: `kubectl delete namespace kiosk-test` (PVC is Delete-reclaim — test HA data goes).
- Gotchas found: dashboard keys in lovelace YAML need a hyphen (`kiosk-test`) and
  `mode: yaml` on the dashboard entry (top-level mode was removed); eclipse-mosquitto
  entrypoint rejects `-c` args (default CMD already points at the mounted config).

## Update 2026-12-12 (later): no HA — custom portal + OS options

User does not use Home Assistant and doesn't want it in the stack. HA deployment/services
were removed from `kiosk-test` (seed files lived in `archive/ha-seed/` until the
public-repo cleanup removed them — git history retains them; the `ha-config` PVC
is intentionally retained dormant, unmounted).

### Idle bug found & fixed
Old simulator: mode transitions lived in the browser tab's JS timer and required
`presence == true` to go dashboard→art, so with presence off (or the tab backgrounded/
throttled) the dashboard stuck forever. Server state confirmed live: mode=dashboard,
presence=false. Fix in portal v2: **the server owns the state machine** —
`off --presence--> art --touch--> dashboard --idle(presence or not)--> art
--no presence for idle_seconds after entering art--> off`. Verified with no client JS:
touch→dashboard, +7s at idle=5 → art; MQTT AWAY → rule fired → off after idle.

### Custom portal (current test stack, same URL http://192.168.1.10:8099)
- `sim/server.py` (Python stdlib only): server-side state machine (1s ticker), persistent
  MQTT client (publish + subscribe, reconnect), device registry + sensors + scenes +
  simple topic rules from `sim/portal.json`, generated/local art, optional Immich art
  proxy (disabled by default; enable via `portal.json` immich.base_url + `IMMICH_API_KEY`
  env/secret), Open-Meteo weather (no key) for the art overlay.
- Devices publish/subscribe plain MQTT topics (e.g. `kiosk/sim/living_light/state|set`),
  so real hardware later = ESPHome in MQTT mode (note ESPHome docs: if you drop the native
  API you must remove `api:` or set `reboot_timeout: 0s`), Tasmota, Shelly, Zigbee2MQTT.
  Optional complex logic later: Node-RED as a *logic* tool on the same broker (not as the UI).
- Frontend tiles are generated from the registry — adding a device = adding a JSON entry.

### OS options for the Radxa Zero 3W (researched 2026-12-12)
Radxa support matrix: Zero 3W has Radxa OS Debian 12 (RK kernel 6.1; official Bookworm
KDE image fully tested, older Bullseye/XFCE 5.10 image), Armbian (Standard tier for the
AIC8800D80 variant; mainline-ish 6.6 kernel, Bookworm/Ubuntu userlands), DietPi,
Android 11, community Yocto 5.0/6.0, OpenWRT.
- **Recommended first build: Armbian (Bookworm, minimal) + Cage + Chromium --kiosk.**
  Mainline kernel = longest update runway and modern Chromium/GPU (Mali-G52/Panfrost);
  Cage is a single-app Wayland compositor (~1MB, no desktop) — leanest custom stack:
  `cage -- chromium --kiosk <portal-url>`. Brightness/sleep via DDC (`ddcutil`) or a USB
  relay on DC power; the portal server tells the client state, the OS just displays it.
- Radxa OS Debian 12 desktop image: best first-boot certainty (vendor tested), but carries
  a full KDE/XFCE desktop you then strip/disable; kernel 6.1 vendor tree.
- X11 + Openbox + plain Chromium: proven route, more moving parts than Cage; TouchKio
  (Electron) is heavier than plain Chromium and HA-oriented — with a custom portal URL it
  would work, but plain Chromium kiosk is leaner on 4 GB.
- Android 11 (official Radxa image): fine for a locked WebView app, but dead OS updates
  and less control over the display pipeline. DietPi: excellent headless base, you build
  the same Cage/Chromium layer yourself (more DIY, least bloat).
- Cog (WPE WebKit) / Yocto / Buildroot: the fully-custom productised route (read-only
  image, A/B updates) — best efficiency/control at fleet scale, but Chromium-in-Yocto
  build effort is measured in many hours; defer until the portal UX is proven.
- NixOS + Cage + Chromium exists (declarative, e.g. cage-kiosk examples, kiosk-os is x86):
  attractive reproducibility, but Zero 3W ARM device-tree/GPU support is DIY territory.
- OpenWrt: router OS, no sensible browser/GPU kiosk stack — skip for the panel (fine as
  a sensor/mesh node elsewhere).

## Update 2026-12-12 (later): Electron shell + glass portal decided

User preference: **Electron over plain Chromium**, minimal OS + Electron webview,
rest built custom (modern glass UI, art + weather/news overlay, extra controls/menus).

Built and tested 2026-12-12:
- **Glass portal UI v3** (`kiosk-test/sim/`): art mode with big glass clock/date,
  weather card (Open-Meteo current + H/L), rotating news headlines (RSS, interleaved
  BBC/Guardian from `portal.json`), glass bottom dock; dashboard pages
  Controls / Status / Settings (hash routes); off mode with dim clock.
  Icons are inline SVGs (no emoji-font dependency — minimal Linux lacks emoji fonts).
  In Electron or with `?kiosk=1`, test-harness chrome hides (panel-only mode).
  Screenshots: `kiosk-test/electron/shots/shot-art.png`, `shot-dash.png`
  (captured from Electron under Xvfb).
- **Electron shell** (`kiosk-test/electron/`, Electron 38.8.6 via bun):
  frameless fullscreen kiosk BrowserWindow, navigation locked to portal origin,
  preload touch bridge (`window.kioskAPI.touch()` → main), reload watchdog,
  polls portal `/api/state` and runs configured blank/unblank commands on mode
  transitions (`wlopm --off/on '*'` for Cage/wlroots, `xset dpms` for X11),
  optional embedded python portal server (`WALL_EMBEDDED_SERVER=1`) so one
  device can be the whole appliance. Deliberately no `powerSaveBlocker`
  (Wayland maps it to a display idle inhibitor — fights portal off state).
  Measured here (x86/Xvfb/software GL): 6 procs, ~501 MB summed RSS @6s
  (shared pages double-counted; measure PSS on Radxa). Weekly restart advised.
- Electron ≥38.2 defaults to Wayland; Cage is the target compositor, with
  `WALL_DISABLE_GPU=1` software fallback and X11/Openbox as fallback route.
  Full Armbian+Cage runbook: `kiosk-test/electron/README.md`.
- Cluster portal v3 deployed at http://192.168.1.10:8099 (news=14 headlines,
  weather incl. daily H/L verified live).

## Update 2026-12-12 (later): Electron beta + real LIFX lights connected

- **Electron bumped to latest beta `46.0.0-beta.3`** (npm `beta` dist-tag, 2026-12-10;
  Chromium 160, Node 26). Pinned exact in `kiosk-test/electron/package.json`.
  Screenshot capture re-verified under Xvfb on beta46 (`shots/beta46-art.png`,
  `beta46-dash.png`). RSS figure above was measured on 38.8.6 — re-measure on device.
- **LIFX connected for real.** User's `lifx` CLI is a Bun/TypeScript tool
  (`~/.bun/install/global/node_modules/lifx-cli/src/{cli,client,packet}.ts`,
  config `~/.config/lifx-cli/config.json`). Discovery via unicast scan from the
  cluster pod works (broadcast does not cross pod networking):
  - Living Room + Bedroom — two LIFX bulbs (serials/IPs in the local
    gitignored `portal/portal.local.json`, not in the public tree)
- Portal server now implements the same LIFX LAN protocol in stdlib Python
  (UDP 56700, unicast IP+serial, GetColor 101→LightState 107,
  SetLightPower 117 / SetColor 102 with ack_required expecting type 45),
  because the portal container has no Bun runtime. The CLI remains the
  discovery/config tool of record; portal `portal.json` duplicates its
  IP/serial registry and re-discovers via `lifx.scan_cidr` unicast scan at boot.
- Behaviour: 20s poll of both lights (power/brightness/kelvin/label),
  tiles show true state, tap toggles power, brightness slider + 2200/2700/4000K
  chips set colour (which turns the light on). MQTT command topics
  (`kiosk/sim/living_room/set` etc.) also drive the lights; the away rule now
  targets Living Room. Verified: portal state == `lifx status all --json`
  (both off, 59%/2700K and 60%/1500K), and a SetPower OFF to the already-off
  Living Room returned ack=True with no visible flash. Demo fan/lock/kitchen
  devices were removed; thermostat + living-temp sensor remain demo/MQTT-fed.

## Later update — community panels + voice stack (2026-12-12)

Source: r/homeassistant wall-dashboard threads (27″ touchscreen build,
24/7 Mac-mini TV with 7 rotating views, auto-generated room dashboards)
and local-voice write-ups (Wyoming/Whisper/Piper/Ollama pipelines).

Recurring must-haves we adopted into the backlog (docs/features.md):
person cards, room/floor drill-downs, appliance progress cards, bin-day
countdowns, month/week calendar, go2rtc camera pages, media/Jellyfin
pages, energy/solar/EV views, security page with doorbell popups,
good-night/leaving-home scenes, rotating info views on idle, and the
room-photo overlay trick.

Voice consensus: wake-word on the satellite → faster-whisper (or
speech-to-phrase for closed commands) → *deterministic intent engine
first* (fast, reliable) → small Ollama model only for open-ended chat →
Piper/Kokoro TTS. Wyoming is the HA-centric TCP protocol; our portal uses
the equivalent HTTP APIs instead (faster-whisper-server, Ollama
`/api/chat`, Kokoro-FastAPI `/v1/audio/speech`).

Local discovery: the cluster already runs a Kokoro deployment
(`default/kokoros-tts`, ghcr.io/lucasjinreal/kokoros:main, OpenAI mode,
limits 2 CPU/4 GiB) **scaled to 0**. Scaled to 1 for a probe it served
`/v1/audio/speech` (model `kokoro`, voice `af_heart`, WAV 24 kHz) through
the portal voice endpoint; scaled back to 0 afterwards. No Whisper/Ollama
services exist on the cluster yet — those are NAS-side installs to come
(settings voice.* URLs default empty / Kokoro svc URL).

Image generation reality check: ComfyUI on a ≥8 GB VRAM NVIDIA card does
SDXL ~8 s warm (3090 measured), Flux fp8 ~80 s warm on 12 GB. None of our
current hardware (Radxa, Surface Book 1, cluster node — no GPU visible)
qualifies; parked behind a NAS GPU future purchase.
