# Features

Status key: ✅ implemented & tested · 🧪 implemented, demo data · 🔜 planned
(roadmap phase) · 💭 backlog idea · ❌ dropped.

## Modes & navigation

- ✅ Server-authoritative modes: off / art / dashboard (ADR 0003)
- ✅ Art tap model: tap toggles the overlay (quick lights + aircon toggles + panel buttons) on/off; Controls open deliberately via swipe-up, a two-finger tap, or the overlay dock — never by escalating a plain tap; overlay auto-hides
- ✅ **Main panel (no separate dashboard/settings mode):** one slide-in glass panel over the art with Controls / Apps / Status / Settings tabs; mini-apps open inside it with a ‹ Apps back button. The panel is local UI — server mode (off/art/dashboard) still owns blanking, and a server-side switch to dashboard reveals the panel once. Hashes remain as deep links only (`#/settings`, `#/app-maps`…)
- ✅ **Gestures:** single finger on the art screen — swipe up = main panel, swipe down = Notifications (readable dark-glass sheet over any art), sideways = browse art (from anywhere, edges included — no single-finger edge panels, which used to hijack art swipes into Settings), tap = overlay toggle, double-tap = ♥ favourite, swipe up = Controls panel, **two-finger tap** = Controls panel, two-finger swipe left = Settings, right = Apps (both fingers must travel together). Panel open: pull down anywhere closes it (unless a panel page is scrolled); notifications open: swipe up closes. Pointers are tracked per-pointerId (a second finger can't orphan the first into a phantom tap; untracked pointerups are ignored, never synthesised into taps)
- ✅ **Art browsing & favourites:** sideways swipe on art = next/previous piece (left/right, wraps, neighbours preloaded, no panel in the way); **double-tap the artwork** (from rest, overlay hidden) ♥-favourites the current piece — server-persisted by art URL (`settings.art_favourites`), tiny ♥ chip bottom-right while a favourite is on screen + toast feedback, same toggle on the overlay ♥ button; Settings → Art source → **Favourites only** cycles just ♥ pieces. With the overlay already open a tap on art still opens the panel (use the ♥ button there).
- ✅ Touch → panel; idle → art; leave → off; night override
- ✅ Corner glance at rest (bottom-left): lights-on count + per-aircon indoor temp/mode chips on dark glass; tap opens Controls. No presence labels on the panel
- ✅ Panel-only mode in Electron or with `?kiosk=1` (harness chrome hidden)
- ✅ Remote console at `?remote=1` (phone/laptop): display mode, device toggles, artwork controls and portal + panel-app updates without touching the panel — optional password login (Settings → System or `WALL_REMOTE_PASSWORD`, HttpOnly cookie) gates the console's privileged actions; panel-app update check/restart is bridged through the portal
- ✅ Panel preview (remote console): runs the build serving the page in a sandboxed iframe with sample art + simulated devices; preview writes (device/mode/settings/favourites) are fail-closed and stay local to the preview, while the real (read-only) art list/images pass through — the live remote controls beside it remain live. It previews that build only (not another machine) and doesn't test real integrations or panel hardware rendering
- ✅ Real display control from the panel app: auto-detected `hyprctl` dpms (Hyprland/Omarchy) / `wlopm` (Cage, with auto-fallback to `wlr-randr` output-off when the protocol is absent) / `xset` power and `brightnessctl` (internal backlight) / `ddcutil` (HDMI, incl. detected-I2C-bus retry for rerouted DDC on e.g. RK3566 I2C5) brightness with CSS fallback; Off really blanks the screen, touch/remote wakes it, manual brightness setting + TV auto-dim, detected method + applied results reported (`display_hw`) to Settings/Remote
- ✅ Whole-device sleep: **Sleep device** (Settings → Display, or remote console) suspends via `systemctl`/`loginctl` in the shell (result reported before suspend freezes the panel); wake is hardware-dependent (power/touch/keyboard). Distinct from display Off (DPMS)
- ✅ Edge blur frame: softened/darkened strips over the artwork edges (toggle + strength in Display settings) so clock/weather/status chips along the edges stay readable; plus glass themes (**Glass/Night/Dawn/Mono**), corner status-chips toggle, existing accent colours and passe-partout mat — all server settings, applied live and settable from the remote console
- ✅ Panel-app adblock: built-in curated ad/tracker domain blocklist enforced in the shell's web sessions (portal page, Maps webview, AI popups; `WALL_ADBLOCK=0` disables) — no extra dependency; the maintained Ghostery engine (`@ghostery/adblocker-electron`) is the upgrade path if filter-rule support is ever needed. Shell heartbeat (version re-reported every minute) shows “panel seen … ago” in the remote console
- ✅ Routines: named action sequences (lights/AC/scenes/panel mode/brightness/theme + suspend-last) run from Controls tiles, the remote console, or a daily HH:MM schedule (Settings → Routines editor; Evening preset seeds living-off/bedroom-on/sleep on first run); server-side execution with last-run summary in state
- ✅ Wake-on-LAN/WLAN: remote *Wake device* sends a magic packet (broadcast + unicast to the panel IP) using the shell-reported MAC (or manual `panel_mac`); Wi-Fi WoWLAN is driver/DT-dependent (brcmfmac plausible, AIC8800 unproven — see INSTALL/hardware bench notes)
- ✅ Performance: deterministic preload queue (advance consumes already-cached pieces instead of a fresh random fetch), reduced backdrop-blur radii/saturation, CSS dimming scoped to the artwork, poll render guards, capped artlist payloads (random reserve slice, favourites always included), immutable proxy caching + writable cluster art cache, and adaptive Low-FX mode (auto-detected software GPU → cheap glass/gradient edges; `fx_quality` setting overrides; GPU renderer reported in `display_hw`)
- ✅ Smooth transitions: panel opens with opacity-only fade on the glass (rise motion on the header, no per-frame backdrop re-blur) and a symmetric fade-out on close; art overlay animates (opacity/translate/scale) both ways; tab switches intentionally stay instant (measured: fading them costs more dropped frames than it buys); Low-FX shortens animations and `prefers-reduced-motion` collapses them

## Art & overlays

- ✅ Art slideshow: local files + online/Immich photos only (no generated/placeholder art — an empty pool leaves the dark backdrop), crossfade, optional passe-partout mat. Seen pieces are recorded server-side (`portal-art-history.json` beside settings); advance picks a random unseen piece from a persisted server-side reserve (`portal-art-reservoir.json`, target 3,000 unseen) that a background loop keeps topped up with randomised online batches (random Picsum pages / Wikimedia offset / Wallhaven seed), so online sources effectively never repeat — swipe-back walks the session play stack, Settings → Art has **Reset seen history**, and history auto-resets only when a finite pool (local/Immich/favourites) is exhausted
- ✅ Online art sources (Settings → Online art): Picsum list pages, Wikimedia Commons,
  Wallhaven and Openverse searches — proxied + disk-cached server-side, interleaved
  by provider, configurable queries + Nature-pack preset, art-source filter incl. `online`
- ✅ Glass clock + date overlay
- ✅ Weather overlay: current temp/condition + daily H/L (Open-Meteo, cached)
- ✅ News headline ticker (RSS, interleaved feeds, cached) — **off by default**, tiny muted text when enabled in Settings.
  Defaults are the **Tech pack (Hacker News + Wccftech)**; World pack (BBC + Guardian) is a one-tap preset in Settings → Feeds, feeds fully editable
- 🔜 Immich art proxy (code exists, disabled — needs `IMMICH_API_KEY` + base URL)
- 💭 Generative art (canvas/WebGL shaders) as an art source
- 💭 Art-source management in Settings (folder sync, album picks)

## Controls

- ✅ LIFX: power toggle, brightness slider, 2200/2700/4000K chips, live state; commands wait for the bulb's acknowledgement, so an unreachable/VLAN-isolated bulb reports “no response” instead of silently showing the wrong state
  poll (power/brightness/kelvin/label), boot-time unicast rediscovery
- ✅ Per-device power timers (non-climate tiles): preset delays (5/10/20/30/60 min; server accepts 1 min–24 h) schedule a light/switch to turn on/off; persisted server-side (`settings.device_timers`, survives restarts), cancellable from the tile, cleared by a manual power toggle; execution is acknowledgement-verified where supported (LIFX)
- ✅ Mitsubishi WF-RAC aircons (`type: "wfrac"` in the registry, protocol core vendored from `wfrac-cli` — see ADR 0007): live indoor/outdoor temps, power, mode (`auto|cool|heat|dry|fan`), setpoint, and fan chips; writes are verified by read-back and write-lock refusals surface as toasts. Poll interval via `wfrac.poll_seconds` (default 30)
- ✅ Generic MQTT switch/lock/climate tiles from the registry
- 🧪 Thermostat demo tile (MQTT-fed pattern), living-temp sensor tile
- ✅ Scenes (momentary MQTT commands)
- 🧪 Camera tile placeholder → 🔜 real WebRTC feed (phase 1)
- 💭 Colour picker for LIFX (hue/sat) once a colour scene is wanted
- 💭 Long-press actions / favourites row (artwork ♥ favourites done — see Art)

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

- ✅ MQTT device registry (`portal.json`): state/command topics per device. Broker host/port editable in **Settings → System** (reconnects live; `MQTT_HOST`/`MQTT_PORT` env overrides on restart). State exposes the resolved host + last error (`ENOTFOUND` = bad hostname, `ECONNREFUSED` = port closed) in Settings and Notifications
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

- ✅ Notes: server-persisted notes with shared on-screen keyboard (also used by all text inputs) — OSK is touch-only (never opens for mouse/physical keyboard; real keypress dismisses it), minimisable to its header bar, draggable by the header, closes on outside tap, and can be disabled entirely in Settings → Display (`osk_enabled`). The update banner lifts above the OSK so it never covers it, and Settings → Updates has its own **Update now** button (not just the banner)
- ✅ Japanese study: daily kanji flip-cards (date-seeded, count configurable), daily kana set, hiragana/katakana chart with romaji, got-it/learning marks (localStorage)
- ✅ Maps: in the Electron panel app, an embedded `<webview>` loads the full signed-in consumer Google Maps (persistent-login partition shared with the AI popups; sign in once in the map — saved places/lists/account persist; the Electron token is stripped from the guest/request User-Agent so Google sign-in accepts it, and the guest is fenced to Google hosts with external links opening in a popup). In a plain browser it's the anonymous iframe embed plus **Open full Maps** (new tab); the page fills the panel height and **Expand map** covers the whole stage + tries native fullscreen (Esc/Close collapses)
- ✅ AI search: Perplexity/ChatGPT/Claude/Maps popup windows (Electron persistent-login window; sites refuse iframes)
- ✅ Chat: Telegram (getUpdates + send) and Discord (bot read/send or webhook send-only) via portal server endpoints; credentials stored server-side only, redacted in state
- ✅ Voice: push-to-talk (mic → Whisper → deterministic intent → optional Ollama decision model → Kokoro/Piper speech). Wake-word is settings-only for now; ESP32/Wyoming satellite is the future path
- 🔜 Calendar page (ICS/CalDAV) — phase 1

## Community-inspired backlog (from r/homeassistant / YouTube panel tours)

Patterns that recur across the best wall panels, mapped to our stack:

- 🔜 **Rooms/floors view** — devices already carry a `room` field; group Controls by room with per-room drill-down and floor-wide All On/Off.
- 🔜 **Rotating art-mode views** — cycle Art → weather/calendar → news → cameras every N minutes (the Mac-mini TV-dashboard pattern), returning to art on touch.
- 🔜 **Calendar month/week** with on-screen event add (Skylight-style), Google/ICS sources.
- 🔜 **Cameras page** — go2rtc WebRTC grid, tap-to-fullscreen, swipe between cams (tile placeholder exists).
- 🔜 **Media now-playing** — Jellyfin (already on our cluster) latest/now-playing + playback control; Sonos/Music Assistant pattern.
- 🔜 **Bin day countdown** — AU council recurrence widget; trivial config, beloved in practice.
- 🔜 **Energy & appliances** — generic sensor/progress/history cards (washer running, solar, EV, vacuum) once such devices exist on MQTT.
- 💭 **Person cards + live map** — household locations (OwnTracks/MQTT) with battery; privacy opt-in per person.
- 💭 **Security page** — open-sensor list, alarm arm/disarm, doorbell fullscreen popup, Frigate clips. Needs hardware first.
- 💭 **Good Night / Leaving Home** scenes with undo; **All Off** in the art overlay.
- 💭 **Room-photo dashboards** — real photo of the room with live-state hotspots blended over it (CSS mix-blend trick from the community).
- 💭 **Traffic / transit widgets** via the Maps/app iframe pattern.
- 💭 **Shopping & to-do lists** — notes app upgrade to shared checklists.

## Updates & install

- ✅ In-app update check/apply: manifest URL → version compare → SHA256-verified download → restart (banner *inside* the stage so it shows in fullscreen + Settings → Updates button). Settings → System shows the panel-app and portal versions side by side, with separate **Check panel app update** (shell, on-demand with inline result) and **Check portal update** actions — the two update independently. **Standalone binary:** downloads the per-arch linux tarball, stages `releases/v<new>`, flips `releases/current`, service restarts into it (old release kept). **Source:** copies portal files (registry preserved). **Kubernetes:** after a one-time deployment of the self-update-capable manifest (`git pull && ./deploy/apply.sh`), verified source releases are staged on the state PVC (`/state/releases/current`) and the portal container restarts into the new release — registry stays in the deployment ConfigMap, previous releases remain on the PVC for manual recovery, and there is no automatic rollback if the new release fails to start (see `INSTALL.md`). Legacy flat binary installs migrate with one `install.sh`. UI files are served from disk, so asset updates take effect without rebuilding the binary. Deployment shapes: [`docs/deployment.md`](deployment.md)
- ✅ `scripts/make-bundle.sh` → versioned tarball + `manifest.json` for new-device installs (`INSTALL.md`)
- 📄 Native panel migration proposal: [native-panel-migration.md](native-panel-migration.md) — renderer evaluation (Slint/Qt Quick/Tauri/WPE/Rune), what moves/stays, and milestones with go/no-go hardware checks on the Radxa; Electron remains the working fallback until a candidate passes them
- 🧪 TV detection: off-by-default TCP probe stub + auto-dim when enabled (parked — needs TV make/model/IP investigation, see architecture)

## Deployment & test harness

- ✅ k3s test stack (`deploy/apply.sh`, namespace `kiosk-test`)
- ✅ Public demo instance (`deploy/demo/`, namespace `wallfish-demo`, behind SSO at wallfish.myrtlelight.qzz.io): `WALL_DEMO=1` makes LIFX devices virtual (seeded, no network) and allowlists POSTs to harmless interactions — settings/notes/voice/chat/update writes get 403. UI shows a DEMO chip; demo has its own broker/registry and cannot reach real devices
- ✅ Browser harness: hardware profiles (Radxa/24″/43″/Frame/e-ink),
  power-cost estimator, walk-away sequence, event log
- 🔜 Systemd appliance install (phase 2/5), config backup, health endpoint

## Dropped

- ❌ Home Assistant integration — user doesn't use it; custom portal instead (ADR 0001)
- ❌ TouchKio/Electron-on-X11 as the kiosk path — superseded by our own shell + Cage plan (ADR 0002)
