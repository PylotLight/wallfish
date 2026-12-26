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
  Optional complex logic later: Node-RED as a _logic_ tool on the same broker (not as the UI).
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
speech-to-phrase for closed commands) → _deterministic intent engine
first_ (fast, reliable) → small Ollama model only for open-ended chat →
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

## Update 2026-12-13 — locking down the 32″ display (+ Omarchy/SB1 findings)

User-supplied candidates (stored here): ADM LISS-WM-32-PC
(shop.admtech.com.au/ADM-LISS-WM-32-PC), Amazon AU `B0H8SWJRF5` (JEESTON
32″ FHD IPS monitor), `B08NV7WKCZ` (GreenTouch 32″ open-frame), plus the
on-site Amazon chat transcript. Distilled shortlist lives in
[hardware.md](hardware.md); raw findings:

**Verified from primary listings/manufacturer pages:**

- **ADM-LISS-WM-32-PC** — AU$772.63, made-to-order (8-wk lead): 32″
  1920×1080, 350 cd/m², PCAP 10-pt, toughened glass, wall-mount, HDMI AD
  board. Panel substrate, viewing angles, power draw, VESA and touch
  controller are _not_ in the listing (series datasheet PDF text is
  font-subsetted; snippet shows 850×… carton dims, 8/11.5 kg). AU support
  (ADM Systems, Dingley VIC) is the differentiator — questions before money.
- **JEESTON `B0H8SWJRF5`** — AU$788 Amazon AU, "32-inch FHD IPS
  Touchscreen Monitor" (HDMI/VGA/USB class). Jestone (jestone.cn, Shenzhen)
  is a real touch OEM; their own 32″ pages are mostly Android tablets
  (IPS FHD confirmed there), the dumb-monitor SKU is Amazon-only docs.
  Touch response appears as both 5 ms and 30 ms across listing artifacts —
  GtG noise, ignore for a kiosk. **No CEC mention anywhere** (see chat
  fact-check below).
- **GreenTouch `B08NV7WKCZ`** = GT-TM-3202C-CTW-HD: open-frame LCD
  (substrate unstated; 1200:1 contrast rules out cheap TN), FHD, PCAP G+G
  10-pt over USB (driverless/immediate on Windows 11 in the ecran.net
  test), HDMI+VGA+DVI, 748×450×66 mm, 8 kg, 3 mm toughened glass IK08,
  front-seal IP65-ish. Cons from the test: glossy reflections, price
  (€1,021 FR / US$913 Amazon US; Alibaba same-class metal 32″ ≈ US$381+) —
  AU Amazon price not captured (Amazon AU returns 503 to fetchers).
- **Beetronics 32TS7M** (new find, beetronics.com) — US$919: native FHD
  **IPS-LCD**, 350 nit (min 1 nit), 1200:1, 178°, PCAP 10-pt **USB
  HID-compliant with Linux explicitly supported**, HDMI/DP/USB-C/VGA,
  VESA 100 + flush strips, 745×440×46 mm, IP65 front/IK08, 35 W on /
  0.4 W standby, auto-on, external dimmer + IR-remote accessories,
  24/7 MTBF 50k, 2-yr warranty. The spec-sheet adult in the room — pending
  only AU landed cost.
- **iiyama TF3215MC-B2** — official spec is **VA** (500 cd/m², 460 with
  touch, 3000:1, 30-pt PCAP, open frame 739×434×61 mm, 10 kg; £642 ex VAT
  UK). Several retailers wrongly copy "IPS". Good dark-room contrast,
  weaker glancing angles than IPS.
- **Faytech 32″ capacitive** (FT32TMBCAPOB et al.) — US$1,633+, variants to
  1000 cd/m², optically-bonded and **anti-reflective etched cover-glass**
  options (the art-relevant feature money buys here).
- **ALOGIC Clarity 6K Touch** — real product (chat was right): 6016×3384
  IPS 216 ppi 10-pt, USB-C PD. ~AU$2.6k, desk monitor, touch marketed for
  Win/macOS; 6K on RK3566/Cage is scaling pain for zero art benefit at
  wall distance.
- **Pisichen 27″** (`B0G5PP1PMV`, ~AU$370) — 27″ QHD IPS 100 Hz 10-pt:
  109 ppi fallback; sibling 4K model reviews warn the mount is a circular
  inset, not standard VESA — verify before wall plans.

**Amazon-chat fact-check (the pasted transcript):** the site assistant
contradicts itself repeatedly and must not be treated as a source —
"30 ms vs 5 ms" touch response (both quoted); the Generic Android
`B0G2LNQ134` is "LCD not IPS" then "confirmed IPS" (listing title _does_
say IPS, 300 cd/m², RK3576, WiFi 6 + Ethernet, HDMI-in — call it
IPS-claimed); "2 ms touch response" marketing; prices drift ($889 vs
$929 OzBargain). Worst: "control power via HDMI-CEC" for the JEESTON —
asserted confidently, then on direct questioning admitted the product
page never mentions CEC. CEC is a TV feature; signage PCAP monitors
generally lack it. Realistic power paths: PSU smart-plug + auto-on,
DDC/CI (`ddcutil`), IR. The chat's one solid point, which the user made:
touch latency is irrelevant for a kiosk; panel quality + verified
Linux HID + a controllable power path are the whole game.

**Android all-in-ones** (Generic `B0G2LNQ134`, JEESTON Android 32″
~AU$919): rejected for this build — duplicate compute whose OS stands
between the portal and display power policy (distilled rationale in
hardware.md).

**Omarchy on Surface Book 1 — concrete, tested recipe found:** a detailed
gist record ("Omarchy on Surface Book 1", MisterJimson) documents a
working SB1 (i7-6600U/16 GB/Performance Base) on Omarchy 4.0.4 +
**linux-surface 6.19.8-arch1-3** + iptsd 3.1.0: touch, Wi-Fi (Marvell),
keyboard/touchpad and both batteries working. Recipe: stock Omarchy
install (LUKS, Limine on 4.0.4), then linux-surface's Arch
`setup-surface.sh` (adds signed repo `pkg.surfacelinux.com/arch`, key
fingerprint `87DEFA4A…C421453`, installs kernel+headers+iptsd+Marvell
firmware, `limine-mkinitcpio linux-surface`), keep the Omarchy kernel as
fallback. **Pinning is the trap:** the Arch repo today serves only
linux-surface **7.3.6-1** (the SB1 freeze kernel, #2434) + iptsd 3.1.1;
the proven 6.19.8-3 Arch packages survive as GitHub release assets
(`arch-6.19.8-3`, also SourceForge mirror) — install those file URLs
directly and `IgnorePkg` them, exactly mirroring the Fedora 7.3.4 pin
strategy. We do **not** need the gist's dGPU half (nvidia-580xx DKMS +
PCIe pm flags + `surface-dgpu-enable` service via MSHW0041 `dgpu_power`):
blacklist nouveau and run Intel-only, as in the Fedora plan. Omarchy
4.6.1 is current (Dec 2026; stock kernel 7.3.6-17, systemd-boot +
Secure Boot signing — gist was Limine/4.0.4, so boot-entry commands
differ; verify on device). The `mrjamesmyers/omarchy-surface` repo
(touch-doctor/OSK/rotation helpers) explicitly does **not** cover IPTS
models like SB1 — useful concepts, not the SB1 path. Upstream filing
candidates if the attempt reproduces them: omarchy opt-in-surface
install support (#7857 PR / #12136), iptsd #229 (udev hidraw probing
stalling enumeration/locking the lock screen — also relevant to our
_final_ USB-HID panel touch), and linux-surface #2434/#2150 updates with
logs. Full attempt plan added to surface-book-test-rig.md.

**Correction (2026-12-13, later): AU-only purchasing.** The Beetronics
32TS7M is excluded despite the best verified spec sheet — no Australian
purchase path (US store only), and the constraint is AU stock/warranty/
returns only. That same ships-from-within-AU check now gates the Amazon
AU listings too (JEESTON `B0H8SWJRF5`, GreenTouch `B08NV7WKCZ`): confirm
the unit ships domestically before paying. ADM (AU company, made-to-order
in AU) is unaffected. Shortlist tiers updated in hardware.md.

## Update 2026-12-14 — lock-down pass: user-supplied pair verified live

User supplied two links and asked to lock the option set ("can't find
anything better on ebay/amazon"). Identified + verified against live pages
and screenshots (ship-to Melbourne / Heathmont 3135):

- **AliExpress `1005012640253374` is the compute, not a display:** "In Stock
  RADXA ZERO 3W … 4GB RAM 32GB EMMC … with Pin Solder", seller _Smart Board
  Store (Trader)_, 5.0★/7, 96 sold, 23 available. Selected variant "4GB
  32GB" (pins soldered) = **AU$197.39 + AU$18.16 ship = AU$215.55**,
  delivery Dec 21–Jan 5, 90-day free returns. The same listing carries a
  **"4GB 32GB NOPINSolder"** variant (matches hardware.md's no-GPIO SKU).
  Channel comparison: official-class AliExpress listings quote the same
  4GB/32GB board at ~US$49.66 (≈AU$76–80) and the Radxa/Allnet storefront
  from US$37.64 — the user's link is a ~2.5× reseller markup bought for
  in-stock immediacy. Keep as fallback; buy official, NOPIN.
- **Amazon AU `B0H8SWJRF5` = JEESTON 32″ FHD IPS touch, Touch Monitor
  variant, AU$788:** 4.9★/46; sold+shipped by _Jestone Electornics &
  Computer_ [sic] (the Shenzhen OEM's own Amazon store); change-of-mind
  returns; "usually dispatched within 4 to 5 days"; free delivery Dec 31–
  Jan 7 / fastest Dec 24–29 — the fastest-date spread means ships-from-AU
  is still unproven. Bullets now confirm **VESA standard mounting holes**,
  portrait+landscape, slim wall-flush body, PCAP 10-pt, HDMI in. Still
  silent on: panel part no., touch IC / Linux HID, DDC/CI vs IR vs auto-on,
  standby watts, glossy vs matte, port orientation. Sister "Android 14"
  variant (AU$919) stays rejected per the all-in-one rationale.
- **GreenTouch `B08NV7WKCZ` re-priced on Amazon AU: AU$1,328** (4.3★/95;
  featured offers VIVO-AU / ULTRARM / GreenTouch, one "beyond seller's
  shipping coverage" for the fetched locale). Kills GreenTouch on the AU
  storefront; its reviewed-hardware route stays the AliExpress ~US$381
  listing. Tier 2→3 on AU availability.
- **eBay AU scan (user's claim, checked):** no IPS+PCAP+AU-stock unit under
  ~AU$800. Elo 3243L AU listings: AU$5,850 (Ozcostcom) or US-shipped (US$500
  BO + ~US$637 freight); 32″ IR touch overlay frames exist (Option B
  retrofit); remainder unbranded/4K-no-touch. Claim holds. eBay blocks
  plain HTTP fetchers (403/empty shells) — snippets + search only.
- **Lock-down proposal (pending user confirm + seller answers):** Radxa Zero
  3W 4GB/32GB NOPIN from the official storefront (~AU$76–100 landed) +
  JEESTON 32″ touch AU$788 = ~AU$900–1,050 bundle. Fallback order and the
  ready-to-send six-question seller message live in hardware.md.
- **Board sources the user asked to review ("Radxa/Allnet store?"):**
  ALLNET China (`shop.allnetchina.cn`, the storefront Radxa's launch notes
  name; collection `zero-1` "3W Price From $32.90"; ladder 1GB US$15 →
  8GB/64GB US$65) + Radxa product page for the SKU + AliExpress
  `1005007614734251` (only listing with the explicit "3W no GPIO" bundle +
  "4GB 32GB" RAM option) + `1005011763879522` (~US$49.66). Allnet 429'd
  fetchers at check time — variant prices to be confirmed by click-through.
  Amazon AU 1GB `B0CZD4HS2H` = AU$121.43 stays the avoid-reference.
  **User sizing call (2026-12-14): 4 GB is enough** — one webview + image/
  app handling, nothing intensive; matches the measured ~501 MB summed-RSS
  Electron figure above. 8 GB buys nothing here.
- **Hold-pass alternatives, researched:** ADM shop page re-read (same spec
  gaps + lead-time calendar: last 2026 ship Dec 18, resumes Jan 4; human
  phone 1300 236 467, Dingley VIC, ISO 9001, 1-yr warranty; datasheet PDF
  font-subsetted). **GreenTouch mfr 2C-series spec page** finally answers
  several checklist items — touch chips EETI/ILITEK/WEIDA over USB with
  **Windows/Android/Linux** stated, **VESA 100/75** or bracket, IP65/IK08
  front, external 12 V DC, 1-yr warranty, glass customizable **AG/AF/AR**,
  brightness configurable 300–1000 cd/m² — but the spec's **85/85/85/85
  (CR≥10) viewing angle is TN-class**, weakening the across-the-room art
  case vs a 178° IPS claim, and open-frame means a DIY enclosure. Alibaba
  quotes GT-TM-3202C-CTW-HD at **US$326/set, 1-yr warranty**. Pisichen
  `B0G5PP1PMV` live: **AU$369, 4.1★/46**, merchant _lanhaiyouxuan_, free
  delivery Thu 17 Dec (domestic-stock signal), glossy (review: "quite
  glossy, so reflections can be noticeable"), 27″ QHD IPS 100 Hz 10-pt over
  USB-C/HDMI/DP; a VESA spec row exists but its value + the sibling
  circular-mount warning still need a click-through.
- **Lock decision (2026-12-14, ask surface):** user chose **lock + order
  JEESTON now** — 4.9★/46 + change-of-mind returns are the trust; the
  six-question message and an optional ADM phone hedge (1300 236 467) run
  in parallel; board = verified ALLNET/AliExpress no-GPIO links with the
  in-stock Smart Board Store reseller as fallback. hardware.md's
  locked-pair section updated to match.
- **Board bought (2026-12-14):** Smart Board Store reseller link
  (`1005012640253374`), order `8216648747072799` (Afterpay), **4GB 32GB
  NOPINSolder** variant — the documented no-pin SKU shape — **AU$177.40
  total** (192.69 + 18.16 ship − 24.40 coupons + 20.95 GST − 30.00 payment
  discount), estimated delivery **Jan 5 2027**, 90-day returns. Board-only
  order: cables (flat micro-HDMI, USB-C OTG splitter) still outstanding.
  The in-stock fallback became the purchase — immediacy over the ~AU$100
  saving vs official links. Display lock-in targeted within days (Jestone's
  six answers + ships-from pending).

**2026-12-21: JEESTON seller answers the DDC/CEC question — no.**
Amazon-chat reply (to: DDC/CI MCCS or HDMI-CEC standby/wake? VCP 0x10
brightness / 0xD6 power? can a computer change brightness, standby and
wake over HDMI?): "our technical team has tested it, and unfortunately,
it seems that we are unable to support this feature at the moment. If
this feature is essential for your needs, you may cancel the order."
Recorded as: DDC/CEC **absent per seller** (CEC was already assumed
absent; DDC was TBC). Caveats: seller chat on this listing has been
boilerplate before (Ethernet in the connectivity list, retracted CEC
claim), and the answer does not address the behaviour that actually
matters for our primary blanking path — what the monitor does when
HDMI signal simply disappears (`wlr-randr --off` → no-signal standby
vs "No signal" OSD loop). Definitive test on arrival is a PC-side
`ddcutil detect`/`getvcp 10` bench (5 min), which also settles whether
the RK3566 I2C5 DDC-reroute would have anything to talk to.
Decision recorded in hardware.md: conditional keep — the unit stays
only if Linux USB-HID touch works **and** no-signal standby passes
(≲1 W, dark, wake ≤5 s, 10/10) or smart-plug auto-on-after-AC-loss
passes ×5; brightness is CSS-dimming (shipped) with IR/controller-
board-swap as optional later hacks. If both power paths fail (or
touch is not HID): return in window, fall back to Dell P2424HT
(AU$534.60, documented DDC/CI + Linux touch, 23.8″) and prove the
I2C5 overlay against its real DDC implementation.

**2026-12-22: JEESTON seller follow-up claims both power paths work.**
Asked separately (signal-loss behaviour + AC restore): "If the HDMI
cable is unplugged or the HDMI signal is lost, the screen will go
black. When the HDMI signal is restored, the screen will automatically
wake up without needing to press the power button" and "If the AC
power is disconnected and then reconnected, the screen will
automatically turn on." Order confirmed not yet shipped at that point
(cancellation still offered). Recorded as claimed-but-unverified:
"goes black" states no watts/time-to-black, the same chat previously
retracted a CEC claim, and touch chip/HID-on-Linux, panel part no.,
VESA/weight, IR and included cables went unanswered. No cancellation
on this basis; arrival bench (dark-room + power meter, wake timing,
AC auto-on ×5, `evtest` ABS_MT_*) remains the decision point.

**2026-12-22: 27″ 1080p touchscreen search (AU).** iiyama ProLite
T2752MSC-B1/T2755MSC-B1 is the spec-perfect 27″ FHD IPS touch
(bonded PCAP 10-pt USB HID, manufacturer-stated Windows/Linux Plug &
Play, VESA 100×100, ~21 W typ / 1.5 W standby, DDC/CI listed on
T2755MSC-B1 sheets; €363–430 / £283–375 EU-UK street) but no AU
distributor/stock found — marketplace imports only, fails AU-only
rule. AU-stocked alternatives: ViewSonic TD2760 (27″ FHD **VA**,
250 nit, 10-pt PCAP, selected-Linux support stated, RS-232 serial,
AU$999–1,190) and Elo 2703LM Gen 2 (FHD PCAP, sleep 1.0 W documented,
~AU$1,709 listings — medical money). Acer UT272 (FHD) was import-only
in AU; its AU-stocked UT272U sibling is QHD (2560×1440, AU$707–749,
sleep 0.6 W) — downscaled on the Radxa's 1080p60 cap, Linux touch not
manufacturer-stated. Dell/Lenovo/HP/Philips/ASUS FHD touch stops at
23.8″ in AU listings. Distilled into hardware.md; shortlist unchanged.

**2026-12-23: Radxa Zero 3W board arrived** (display still in transit).
Bench sequence before the panel lands: Armbian minimal from microSD
→ identify board/Wi-Fi variant (`/proc/device-tree/model`, `lsmod`
brcmfmac vs AIC8800, WoWLAN) → borrowed-known-good-DDC-monitor tests
(`ddcutil detect` expected stock fail, Cage `output_power` check,
`wlr-randr` off/on, `cec-ctl`) → Cage/Electron smoke test. Power via
USB-C 1 OTG port only, 5V ≥2A (Radxa docs); eMMC flashing deferred
until the SD bench boots.

## Bench day — Zero 3W hardware, OS landscape, blood scoping (2026-12-23)

First board on the bench (bought 2026-12-14, arrived early; USB-C OTG +
adb, then SSH key auth). Verified: **4 GB / 32 GB eMMC no-GPIO SKU**
(`RS107-D4E32H0W15` shape — DT model "Radxa ZERO 3", silkscreen v1.12),
Radxa Debian 11 image, kernel 5.10.160-26-rk356x vendor BSP (Jan 2024).

### Hardware test results

- **Wi-Fi — AIC8800D80 confirmed** (the "much less certain" branch of
  the module-revision note): `aic8800_fdrv` v6.4.3.0 (DKMS) +
  `aic8800_bsp`, on SDIO mmc2 (`fe2c0000.dwmmc`; DT `non-removable` +
  `mmc-pwrseq` + `keep-power-in-suspend` + `sdio-pwrseq` — the hardware
  hooks for suspend-wake exist). Wi-Fi 6 HE 1x1 40 MHz: PHY up to
  206.5 Mbit/s (MCS8); measured ~80 Mbit/s on home 5 GHz ch48
  (-63 dBm); ping gw 3.4 ms avg, 0% loss. `iw phy0 wowlan show`:
  WoWLAN disabled (default). Suspend→magic-packet wake: untested.
- **Bluetooth:** hci0 (UART) + bluetoothd active, but the controller
  stays DOWN — `hciconfig hci0 up` times out (110), BD addr zeroed,
  `bt_default` rfkill soft-blocked. AIC BT firmware init missing on this
  image. Re-test on the Armbian 6.1 image (ships the WiFi/BT module).
- **CPU/thermals:** 4×A55, 1.8 GHz max / 408 MHz min (governors
  ondemand/schedutil/performance); crypto ext asimd/aes/sha2/crc32.
  25 s full sha256 load (4 workers, ~70 GB hashed): 46.7→76.3 °C soc /
  65.6 °C gpu, **zero throttling** (cooling states 0), freq held.
- **Storage:** 32 GB eMMC (SDS6S2, 09/2023, `fe310000.sdhci`):
  171 MB/s read / 119 MB/s write (dd O_DIRECT); root fs 3.6 G used /
  24 G free. microSD slot: old SanDisk 16 GB SU16G, whole-disk FAT32
  (Windows "System Volume Information") — 23.6 MB/s read / 5.1 write;
  rescue duty only. Slot does UHS-I SDR104 (DT `sd-uhs-sdr104` present;
  cf. DietPi #8083) — **no 32 GB card cap**; the "32 G" on this board is
  the onboard eMMC of the purchased SKU, not an SD limit.
- **GPU/VPU:** Mali-G52 2EE on the vendor stack (rockchip-drm +
  bifrost_kbase + libmali-bifrost-g52-x11-gbm 1.9 + Mesa 20.3):
  **GLES-only, no Vulkan** → blocks a native-GPU UI rewrite (blood `ui`
  needs wgpu/vulkan → panfrost+panvk, Mesa 23+, kernel 6.x). VPU:
  /dev/video-dec0 + enc0 + rkvdec/rkvenc devfreqs present; VPU is
  vendor-only on RK3566 (no mainline encoder/HEVC-dec) — argues for the
  6.1 vendor kernel.
- **Display/CEC/I2C:** /dev/cec0 + dw_hdmi_cec + dw_hdmi_i2s_audio
  loaded — board-side CEC runtime-present (schematic claim confirmed);
  card0-HDMI-A-1 disconnected (no monitor yet). I2C: bus-0 (0x20/0x40
  = PMIC/codec bound), bus-3 (0x22 bound), bus-6 (0x30 responding,
  unclaimed); **no i2c-5** — the DDC-reroute overlay is pending, per
  the display-control notes. Audio = HDMI I2S playback only (no mic).
  RTC ✓, watchdog ✓, gpiochip0–5 ✓ (header unsoldered on this SKU),
  no spidev nodes (overlay off), no PCI.
- **Perf context:** idle 39.4 °C; 3.7 GiB RAM (213 MiB used at idle);
  zram 1.8 G swap.

### OS research (Dec 2026)

- **Radxa official** (radxa-build/radxa-zero3): latest rsdk-b1 = Debian
  12 Bookworm **KDE desktop only** (CLI/Xfce dropped or broken); Mesa 22
  → no Vulkan. Not our fit.
- **Armbian**: Zero 3W/3E supported; candidate =
  `Armbian_26.8.1_Radxa-zero3_trixie_vendor_6.1.115_minimal` (Trixie +
  vendor 6.1 — keeps VPU, avoids the mainline USB-C/USB3 quirks reported
  on this board; Armbian builds the AIC8800 WiFi/BT DKMS).
- **NixOS**: ritiek/nixos-radxa-zero-3 (same BSP 6.1 tree) — declarative
  option. DietPi: supported (SDR104 overlay). OpenWrt/ROCKNIX: niche.
- **AIC8800 is out-of-tree on every kernel** (mainline merge patch in
  flight on LKML Nov 2026; ronnyf driver covers 6.0–7.3; MiSTer
  Buildroot 6.18 ships an aic8800 package) — Wi-Fi/BT is a module
  regardless of distro choice.
- **Verdict:** (1) bench on Debian 11 as-is (everything works today);
  (2) flash Armbian Trixie vendor 6.1 minimal to the new SD card —
  bench-from-SD per the original plan, eMMC untouched as fallback;
  verify aic8800 WiFi+BT, `vulkaninfo` (panvk on G52), CEC and VPU
  there; (3) product path = build our own minimal image (Buildroot for
  iteration speed, Yocto for reproducibility/OTA): vendor-6.1 kernel +
  aic8800 + mesa-panvk + cage/wlroots + dropbear + blood services —
  "the blood embedded OS". The FAQ's Yocto repo (aidenpearce1918) is
  docs+CI only — no meta-layer to reuse. Lens: only HW limits are real
  (kernel/drivers); userland is cheap to rebuild.

### Blood scoping (v0.0.19, first public pre-alpha, released 2026-12-22)

- github.com/anomalyco/blood (MIT, 4.5k★): self-hosting compiler,
  native+WASM, ownership without GC, structured concurrency, `@derive`
  codegen, property tests + model checking. Bundled: `ui` (native GPU
  windows), `tui`/`vt`, `sql`+`bsqlite` (SQLite written in Blood),
  `http`/`grpc`/`jsonrpc`, `otel`/`metrics`, toml/yaml/csv/proto,
  compress, image/audio.
- **Fit on this board:** glibc 2.31 ≥ 2.27 ✓; linux-arm64 release
  archive ("generic") ✓; A55×4@1.8 GHz adequate; needs Clang 16+ (board
  has llvm-11 libs, no clang binary — bullseye clang too old →
  apt.llvm.org or cross-compile from the Mac).
- **Plan:** (1) cross-compile on the Mac → scp binaries; validate
  runtime perf (bgrep/bjq vs coreutils). (2) TUI apps + an
  http+bsqlite portal-API candidate run on this OS today. (3) The
  Electron replacement (`blood ui`) needs the 6.x/panvk image + Wayland
  stack + Clang 19+ — pairs with the OS move and the display work.
  (4) WASM builds (25–27% smaller than Rust) for browser-served portal
  UI. Caveats: pre-alpha, no back-compat before 1.0, TLS/crypto
  unaudited (terminate TLS in front).

### Purchases / access notes

- **SD card to buy:** SanDisk Extreme 64 GB microSDXC A2/V30/U3
  (SDSQXAH-064G, 170/80 MB/s) ~AU$33–52 (centrecom $45; SKU going EOL
  at some retailers — Samsung PRO Plus 64 GB A2/V30 as the equivalent
  fallback; MAX ENDURANCE only if 24/7-from-SD). Slot caps ~90 MB/s
  anyway; A2 random I/O + endurance matter more than seq speed.
  **Update (same day):** purchase deferred — "tiny image and data
  shouldn't even need SD". Armbian flashes straight to the 32 GB eMMC
  (the faster, more reliable disk; the card-corruption worry is what
  motivated the eMMC SKU choice in the first place). The old 16 GB card
  stays as rescue.
- Board access: `ssh radxa@<radxa-ip>` (ed25519 key installed); adb
  chain = uid 2000 + CAP 0xc0 only (mount/dmesg/ping EPERM — use SSH);
  `su - radxa` + `sudo -S`; adbd refuses root ("production build").
  Change the image's default credentials on first login.
- JEESTON alignment: the seller's 2026-12-21 "no DDC/CEC" answer doesn't
  change the board-side plan — the display-control self-tests run
  against a known-good monitor (Dell P2424HT has DDC/CI) regardless;
  the I2C5 DDC-reroute overlay stays queued against that monitor.

### eMMC recovery (2026-12-23)

An in-place Armbian 26.11.3 write left the board unreachable over USB
and Wi-Fi. Whether Armbian booted remained unknown. The ZERO 3W was
recovered over USB using Radxa's standalone RK356x SPL loader and the
[official Debian 11 XFCE b6 image](https://github.com/radxa-build/radxa-zero3/releases/tag/b6).
The raw image passed Radxa's SHA-512 check. Readback matched the first
32 MiB, then returned only `0xCC`. Full verification was unavailable.

After a normal power cycle without microSD, ADB confirmed Debian 11,
kernel `5.10.160-26-rk356x` and a 29 GiB root filesystem on
`/dev/mmcblk0p3`. Wi-Fi and SSH were not verified during recovery.
Use the [flashing and recovery checklist](radxa-flashing.md) for future installs.

### Pure Blood appliance review recorded (2026-12-23)

The recovery-session review of Blood as the appliance language — intent,
architecture direction, the six-step plan, and the 15-challenge difficulty
ranking with per-challenge resolutions — is recorded as
[blood-appliance.md](blood-appliance.md) with
[ADR 0008](decisions/0008-blood-appliance-language.md). The two critical
unknowns stay where the bench put them: Vulkan (panvk) on the Mali-G52
and two-contact `wl_touch`. Staged plan keeps Electron as the working
fallback; the Buildroot glibc image is the OS endgame (step 5, only after
the app is proven on Debian). `blood ui` joins the native-panel-migration
milestone structure as the native candidate.

### Blood OS Buildroot PoC on microSD — PanVK, Cage, Wi-Fi 6 (2026-12-24)

Completed the Buildroot `2026.11` Blood OS PoC (`bloodos_radxa_zero3w_defconfig`,
Linux `6.18.70`, Mesa `26.2.8`, U-Boot `2026.01`, glibc) and booted it live from
the 16 GB microSD (`SU16G`, `mmcblk1`) with eMMC (`mmcblk0`) untouched:

- **Boot & recovery:** Stock eMMC U-Boot (`radxa-zero3/u-boot.itb`) already ships
  `boot_targets=mmc1 mmc0` (microSD first). Flashing a valid GPT `sdcard.img`
  (`PARTUUID=67444444-4444-4444-4444-444444444444`, explicit
  `fdt /boot/rockchip/rk3566-radxa-zero-3w.dtb`, ext4 `^orphan_file,^metadata_csum_seed`,
  final `716M` image `sha256: 19e811d36e902eb369ce5a41a33c20496c69b485089a34675a4c235ba8a80cc9`)
  boots microSD automatically; popping the SD card out immediately recovers stock
  Debian `5.10.160-26-rk356x` on `/dev/mmcblk0p3` (verified).
- **Challenge 01 verdict (Mali-G52 PanVK):** `panfrost` (`fde60000.gpu`) and
  `rockchip-drm` (`fe040000.vop`, `fe0a0000.hdmi`) bind cleanly under `eudev`.
  Mesa `26.2.8` PanVK gates Bifrost v7 behind
  `PAN_I_WANT_A_BROKEN_VULKAN_DRIVER=1` and exposes **`Mali-G52 r1 MC1`** at
  **Vulkan `1.0.354`** (`conformanceVersion = 0.0.0.0`), **143 device extensions**,
  and **`VK_KHR_wayland_surface` rev 6** (after rebuilding `vulkan-loader` with
  Wayland WSI). Next gate: verify `wgpu-native` / `blood ui` accepts Vulkan
  `1.0.354` on PanVK v7 and renders frames inside Cage.
- **Wayland/Cage stack:** `eudev` + `seatd` (`-g video`) + `wayland` + `wlroots`
  + `cage` + `kmscube` + `wayland-info` verified live (`EGL 1.5` Panfrost,
  `OpenGL ES 3.1 Mesa 26.2.8`, `wl_compositor v6`, `wl_seat v9`,
  `zwp_linux_dmabuf_v1 v4`). Note: `WLR_RENDERER=vulkan` failed to match the DRM
  and Vulkan device on v7; Cage's default Panfrost GLES2 renderer works cleanly.
- **Wi-Fi 6 & SSH (mainline 6.18 hardware bug found):** Mainline
  `rk3566-radxa-zero-3w.dts` leaves the RF antenna switch (`GPIO3_D2` = gpio122,
  `GPIO3_D3` = gpio123) floating, dropping RSSI by ~30 dB to `-94`/`-99 dBm` and
  causing `DISASSOC_LOW_ACK` (`reason=34`). Driving `GPIO3_D2=1, GPIO3_D3=0`
  (onboard PCB antenna) + `aic8800_fdrv ps_on=0 dpsm=0 ant_div=0` +
  `regulatory.db` + flattening `aic8800-sdio.mk`'s double-nested firmware dir +
  `net.ifnames=0` restored **`-64 dBm`** Wi-Fi 6 on `Myrtle` (`192.168.1.77`,
  SSH verified from both Mac and NAS after cold reboot).
- **Diagnostics & footprint:** Added `g_cdc` USB-C OTG gadget (`usb0`
  `10.77.0.2/24` + `/dev/cu.usbmodem*` root serial console) and persistent
  `/boot/boot-diag.log`. Total RAM used after boot: **96 MB** / `3,733 MB`.

### Challenge 01 resolved + Blood fullscreen kiosk + DTS antenna patch (2026-12-24)

Ran Blood `v0.0.19` (`BLOOD_CPU=generic`) native ARM64 binaries directly on the
Radxa ZERO 3W under Buildroot Linux `6.18.70` / Mesa `26.2.8` / Cage:

- **`blood ui` (`wgpu-native v29`) verdict on Mali-G52:**
  - `wgpu-native`'s Vulkan backend rejects PanVK v7 (`vulkan found no adapters`,
    even with `MESA_VK_VERSION_OVERRIDE=1.1/1.2/1.3`).
  - Allowing `wgpu-native` GLES (`WGPUBackendType_Undefined` in
    `pkg/ui/linux/wgpu_linux.c`) binds Mali-G52 Panfrost GLES 3.1 headlessly,
    but hits two hard blockers: Panfrost GLES 3.1 lacks
    `DownlevelFlags(VERTEX_STORAGE)` needed by `pkg/ui`'s vertex-stage storage
    buffers, and `wgpu-hal` GLES rejects Wayland `wl_surface` (`gl not
    compatible with provided surface`).
- **Hardware-accelerated Blood on Mali-G52 proven via Wayland-EGL + GLES 3.1:**
  - Built a standalone `105 KB` Blood `0.0.19` fullscreen kiosk binary
    (`bloodos/kiosk/`, `main.blood` + `wayland_gles.c` via Blood `extern service`
    FFI) targeting `wayland-client` + `wayland-egl` + `EGL 1.5` + `GLES 3.0`.
  - Verified live inside Cage: **`Mali-G52 r1 MC1 (Panfrost)`**,
    `OpenGL ES 3.1 Mesa 26.2.8`, `1280x720`, **60 frames in 950–966 ms (~62–63 FPS)**.
  - Guidance for our Blood native app framework: target **`wayland-egl` +
    `EGL 1.5` + `OpenGL ES 3.1`** on RK3566/Mali-G52 rather than `wgpu-native`
    Vulkan 1.1.
- **Fullscreen kiosk auto-boot:** Added `S90kiosk` + swappable
  `/etc/wallfish-kiosk.conf` (`KIOSK_BIN=/usr/bin/wallfish-kiosk`). Waits cleanly
  with zero churn when headless and auto-launches fullscreen `cage -s` as soon as
  an HDMI/DRM display is connected.
- **Kernel DTS RF antenna fix:** Replaced the userspace sysfs workaround with
  `board/bloodos/patches/linux/0001-arm64-dts-rockchip-radxa-zero-3w-onboard-antenna.patch`
  (`&gpio3` `gpio-hog` for `wifi-ant-rf2-en` `RK_PD2` out-hi and
  `wifi-ant-rf1-en` `RK_PD3` out-lo). Verified in `/sys/kernel/debug/gpio` after
  cold reboot with `-57 dBm` Wi-Fi (`192.168.1.77`) and clean SSH.
- **Final image:** `sdcard.img` (`716M`,
  `sha256: 0354b79d75d4eea6c5225ee0c74a3af4baec548aef62da9fb469fdacb49da8b2`).

### Blood v0.0.21, 1080p frosted-glass benchmark, credential removal, A/B OS & native server (2026-12-24)

- **Blood toolchain upgraded `v0.0.19` → `v0.0.21`** (`#584b0f4c`, 1,179 commits
  ahead; hardened compiler, ownership checker, `bsqlite`, `pkg/http`). Checked
  `pkg/ui/linux/wgpu_linux.c` & `wayland_linux.c`: still Vulkan-only (`wgpu`) and
  no `wl_touch`, so our direct `wayland-egl` + `EGL 1.5` + `OpenGL ES 3.1` +
  `wl_touch` path remains right for RK3566/Mali-G52.
- **1080p frosted-glass overlay benchmark on real Mali-G52 r1 MC1 (Panfrost,
  Mesa `26.2.8`):**
  - Built updated `wallfish-kiosk` (`75 KB`, Blood `0.0.21`) with full-screen
    1080p artwork backdrop, cached 1/4-res (`480×270`) Dual-Kawase blur FBOs,
    3 SDF frosted-glass overlays, and `wl_seat`/`wl_touch` multitouch.
  - Measured live on the Radxa ZERO 3W:
    - `1280×720` cached blur (vsync): **90 frames in 1442 ms (62.4 FPS)**.
    - `1920×1080` full-screen single-pass composite with cached blur:
      **120 frames in 2708 ms (44.3 FPS, 22.6 ms/frame)** — shows Mali-G52 MC1
      1080p fill-rate ceiling when shading all 2.07M pixels through a multi-SDF
      uber-shader + headless compositor copy.
    - `1920×1080` re-rendering art + 3 Dual-Kawase passes every frame:
      **120 frames in 4600 ms (26.1 FPS, 38.3 ms/frame)**.
  - Architectural takeaway for 1080p60 frosted-glass overlays: cache the 1/4-res
    blurred backdrop once per artwork change, draw each glass sheet as a tight
    bounding quad (not a full-screen uber-shader), and render damage-driven
    (0 FPS when idle, 60 FPS during sheet transitions).
- **Credentials scrubbed from Git & OS images + first-boot onboarding:**
  - Deleted plaintext `wpa_supplicant.conf` and `authorized_keys` from
    `bloodos/buildroot` and squashed local buildroot commits atop upstream
    `2026.11` (`fdd5941e`) so zero credentials remain in Git history.
  - Added `S15data` (mounts `/boot` & `/data` by GPT `PARTUUID` after `S10udevd`,
    auto-grows `/data`, runs one-time `/boot/provision/` import+delete, migrates
    legacy creds on upgrade, persists SSH host keys in `/data/ssh/host_keys/`).
  - Updated `S45network` to read `/data/wifi/wpa_supplicant.conf` and enter
    onboarding mode (`/run/wallfish-onboarding`) if absent.
- **Safe A/B OS + atomic app updates:**
  - Switched `genimage.cfg` to 4 GPT partitions (`boot` 64M FAT32 `WALLFISHBT`,
    `rootfs_a` 700M, `rootfs_b` 700M, `data` 128M auto-grow) — FAT32 `/boot`
    also lets Mac/Windows drop offline `/boot/provision/` files directly.
  - Added `wallfish-os-update` (writes strictly to inactive A/B slot resolved via
    `/dev/disk/by-partuuid/`, verifies readback SHA256 + `e2fsck -fn`, stages
    kernel/DTB in `/boot/slot-{a,b}/`, atomically flips `/boot/extlinux/extlinux.conf`;
    verified safe refusal on single-partition SD).
  - Added `wallfish-app-update` (installs into `/data/app/releases/<ver>`,
    atomically flips `/data/app/current`, restarts `S90kiosk`, checks health for
    6s with automatic rollback; verified live on-board with `0.1.0-blood21`).
- **Native Blood `v0.0.21` portal + onboarding server (`bloodos/server/`, `102 KB`):**
  - Deployed `S80wallfish-server` on `:8099`, verified live (`GET /api/health`,
    `GET /api/state`, `GET /api/system`, `POST /api/touch`, `POST /api/night`,
    `POST /api/mode`, `GET /onboard`, state persisted to
    `/data/config/portal-state.json`). First foundation replacing the Bun/Electron
    shell/server stack.

### Full Electron & Bun replacement — WallFish v0.3.0 Native Blood (2026-12-24)

Replaced `electron/` and the Bun/TypeScript `portal/server.ts` completely with
two native **Blood `0.0.21`** binaries in `wallfish/native/`:

- **`native/server/` (`wallfish-server`, `153 KB` ARM64):**
  - Full `portal.json` / `portal.local.json` loader, ADR 0003 state machine,
    real **LIFX LAN UDP 56700**, **WF-RAC AC HTTP `:51443`** (full CRC16-CCITT +
    50-byte blob codec + thermistor tables), **MQTT 3.1.1**, **Open-Meteo 5-day
    weather**, **RSS news**, **disk-cached `/art/proxy`** (`/data/cache/art`),
    **SSE `/api/events`**, deterministic voice intents, built-in Remote Web
    Console (`/`), and first-boot Wi-Fi/SSH onboarding (`/onboard`).
  - Verified live on Radxa ZERO 3W (`192.168.1.77:8099`): live LIFX bulb poll
    (`living_room` 59%, `bedroom` 24%, both `reachable=true`), live Melbourne
    weather (`16.0°C partly cloudy`, 5-day forecast), `14` RSS headlines,
    disk-cached `1920×1080` JPEG via `/art/proxy`, and voice intent response.
- **`native/panel/` (`wallfish-panel`, `217 KB` ARM64):**
  - Hardware-accelerated Wayland-EGL + OpenGL ES 3.1 + FreeType typography +
    `stb_image` JPEG/PNG loader + `wl_touch` & `wl_pointer` gestures +
    cached 1/4-res Dual-Kawase blur + tight bounding-quad frosted-glass sheets
    (Rest/Art, Quick Overlay dock, Controls, Forecast & News, System & Updates,
    Onboarding) + hardware DPMS/brightness + `exit(75)` self-updater drop-in
    compatible with the existing Surface Book `~/.local/share/wallfish` launcher
    and `v0.2.x` Electron self-updater.
- **Packaging, CI & Release (`v0.3.0`):**
  - Removed `electron/`, Bun server sources, `bun.lock`, `package.json`,
    `tsconfig.json`; replaced with `scripts/package-panel.sh`,
    `scripts/package-server.sh`, `scripts/surface-book-deploy.sh`, and native
    Blood `0.0.21` GitHub Actions CI + Release workflows (`linux-x64` &
    `linux-arm64`).

### v0.3.1–v0.3.4: full cluster parity, single production namespace (2026-12-25/26)

Completed the native Blood replacement of the Bun cluster pod:

- **`v0.3.1`** — ported every remaining `portal/server.ts` feature into
  `native/server/`: Showflow tracking (calendar + grabs, 60s background
  refresh), device timers (2s expiry actuating LIFX/WF-RAC/MQTT), routines
  (`good_night`, `morning`, `all_lights_on/off`), notes, Telegram/Discord
  chat, remote-console password auth (`HttpOnly` cookie), Wake-on-LAN,
  multi-provider art reservoir (Wallhaven + Wikimedia + Picsum + local
  `ART_DIR` + `/api/art/top-up`), and demo mode (`WALL_DEMO=1`).
- **`v0.3.2`–`v0.3.4`** — MQTT contract fixes against the glowfish companion:
  unique MQTT client IDs, retained `wallportal/light/<id>` JSON (restoring
  the TS-portal contract dropped in the native rewrite), and LIFX command
  topic subscribe/dispatch with ON-OFF parity.
- **Deploy cleanup (`77c829c`)** — the `wallfish-demo` pod was never even
  routed (Caddy's `wallfish.myrtlelight.qzz.io` already proxied to the main
  portal behind VoidAuth), so `deploy/demo/` was deleted and both pods were
  consolidated into one production **`wallfish`** namespace on `pylot`:
  `wallfish-server` + `mosquitto` + a `wallfish-state` PVC (migrated
  `portal-state.json`), Caddy re-pointed at
  `wallfish-server.wallfish.svc.cluster.local:8080`, and the old `kiosk-test`
  / `wallfish-demo` namespaces removed. Live: native Blood `v0.3.1` at
  ~4 MiB RAM / 3m CPU, MQTT connected, LIFX bulbs reachable, Showflow
  (66 calendar items, 20 grabs), 52-piece art reservoir, Melbourne weather.

### New 128 GB card, final v0.3.4 image, and the /data partition growth (2026-12-26)

Flashed the rebuilt **v0.3.4** image (server `v0.3.2`–`v0.3.4` fixes: retained
`wallportal/light/<id>` topics, glowfish ON-OFF parity, unique MQTT client IDs)
onto the new **SanDisk SM128 128 GB** card, retiring the SU16G as the working
card (it stays as rescue): writes now run at **56–57 MB/s** with full
readback SHA-256 verification in ~30 s (the old card cloned at 2.4–6.6 MB/s).

- **Board hangs & a dropping card:** Blood OS froze once with the kernel alive
  but userspace dead (USB gadget still enumerated; serial/ARP/HTTP silent) —
  recovered with a USB-C power cycle (no remote trigger existed while hung).
  The new card also dropped off the bus once right after seating; a reseat +
  60 s stability check settled it. Suspect slot contact rather than the card.
- **`/data` auto-grow was broken:** `S15data` only ran `resize2fs` *inside*
  the fixed 128M partition, leaving ~117 GB unused. `S15data` now grows the
  GPT partition itself before mounting `/data`:
  - **genimage's GPT header carries a 16-byte `disk_uuid` at offset 56** —
    exactly like the Linux kernel's own `gpt_header`
    (`block/partitions/efi.h`) — shifting `partition_entry_lba`/`num`/`size`/
    `crc` to 72/80/84/88. **parted reads plain-spec offsets and rejects the
    table** ("Both the primary and backup GPT tables are corrupt"), while the
    kernel, busybox fdisk and u-boot all accept it.
  - So the grow is direct table surgery with `busybox crc32`: patch the data
    entry's `ending_lba` to `disk_sectors - 34`, update `last_usable_lba`,
    recompute the entry-array CRC and the **92-byte** header CRC, then
    `partx -u` (BLKRRPART) so the kernel re-reads before `/data` mounts; the
    existing `resize2fs` step then grows the filesystem. Idempotent, and
    card-size agnostic.
- **Two hard-won gotchas:** (1) the header CRC must cover *exactly* 92 bytes —
  hashing the full 512-byte sector let the zero padding poison it, and both
  u-boot and the kernel then rejected the table (the board fell through to
  eMMC Debian); (2) buildroot does **not** rebuild a package on a config
  change — `util-linux-rebuild` reused the stale configure (still
  `--disable-all-programs`); `util-linux-dirclean` was needed. Also `partx`
  needs its own `BR2_PACKAGE_UTIL_LINUX_PARTX=y`; `sfdisk`/`blockdev` ride
  along with `--enable-all-programs` (`BR2_PACKAGE_UTIL_LINUX_BINARIES`).
- **Verified on first boot:** `data` 3031040 → 249999326 (**117G**),
  `/data` df **110.4G** (105.7G free), boot/rootfs_a/rootfs_b untouched,
  v0.3.4 slot-a healthy, `partx`/`sfdisk`/`blockdev` on the board.
- Final image: `sdcard.img` 1,686,110,208 bytes,
  `sha256 59c94feb9aa66ea952efd4652cdd33e2bf53ba0a7139e537e742d2debbc67889`.
- Mac side: `en9` ("CDC Composite Gadget") now keeps a static
  `10.77.0.1/24` via `networksetup -setmanual`, so USB-C onboarding at
  `http://10.77.0.2:8099/onboard` works without re-configuring each boot.

### The board "doesn't boot properly" elsewhere: u-boot SD-detect + silent Debian (2026-12-26 eve)

- **Symptom:** docked anywhere but this Mac's port the board never associated
  Wi-Fi (UniFi Offline); connect/disconnect events tracked cable moves
  exactly. Two re-seats also landed it on eMMC Debian mid-session.
- **Diagnosis:** u-boot boots the SD's Blood OS *when the microSD is detected
  at power-on*; when the card isn't seen (marginal contact — docked elsewhere
  the board dangles by its USB-C cable, straining the receptacle and the SD
  slot) it falls back to eMMC stock Debian — which had **no Wi-Fi configured
  at all** (empty `interfaces.d`), so the board came up silent: no Wi-Fi, no
  portal, no panel. The kernel always saw the card (and the grown 117.8G
  `p4`) after boot — only u-boot-time detection is flaky. Three consecutive
  reboots on the Mac's port picked Blood OS 3/3.
- **Fix:** Debian now carries the same credentials —
  `/data/wifi/wpa_supplicant.conf` copied into the eMMC root plus an
  `allow-hotplug wlan0` / `dhcp` / `wpa-conf` stanza in
  `/etc/network/interfaces.d/wlan0` — so either OS answers at
  `192.168.1.77` and the fallback is at least reachable.
- **Still open:** seat/mount the board at the dock to remove cable strain
  (suspect for both the port dependence and the one-off card drop); re-test
  the NAS dock now that Debian is networked; optionally install
  `u-boot-tools` on a Debian landing to inspect `boot_targets`.
- Console note: the board has no physical UART wired — the "serial console"
  is the `g_cdc` gadget's CDC-ACM (`ttyGS0` ↔ `/dev/cu.usbmodem*` on the Mac,
  `/dev/ttyACM0` on a Linux host such as the NAS dock).
