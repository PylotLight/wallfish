# Roadmap

Phases with exit criteria. Phase 0 is done and deployed; later phases are
deliberately gated on the previous one feeling right in daily use.

## Phase 0 — Feel test ✅ (done 2026-12-12)

Portal server (server-authoritative state machine), glass UI, Electron
shell on latest beta, real LIFX lights, cluster deployment, headless
screenshots. Details in [research-log.md](research-log.md).

Exit criteria met: art↔controls loop works from laptop, phone and Electron;
both real lights toggle from the UI; state matches `lifx status`.

## Phase 1 — Daily-driver polish (next)

Make the test stack something you'd actually leave on a screen for a week.

- ✅ Persist settings server-side (idle, art interval/source, UI prefs,
  feeds, apps, chat/TV/update config); night *schedule* still to do.
- Push updates (SSE/WebSocket) replacing 1.5–2s polling.
- Art source: real local folder sync + enable the Immich proxy
  (dedicated API key) so it's *your* photos, curated.
- Weather depth: hourly forecast strip; news: per-feed caps already
  interleaved — add source management in Settings instead of JSON edits.
- Calendar page: ICS/CalDAV feed (today + up next), glanceable.
- Camera tile: real WebRTC (go2rtc) front-door feed.
- First-run/setup flow: broker, feeds, art source — no JSON wrangling.

**Exit:** a browser tab on the kitchen counter runs a full week unattended;
restarting the server restores settings and art.

## Phase 2 — Electron on a real device

- Armbian minimal + Cage on the Radxa Zero 3W (or an x86 mini-PC first if
  the Radxa is delayed — the stack is portable).
- Settle GPU flags (`WALL_DISABLE_GPU`, ANGLE/GL), `wlopm` blank/unblank,
  touch HID, autostart + watchdog + weekly restart timer.
- Measure: PSS memory, thermals in free air, cold-boot to art time.

**Exit:** 7-day unattended run; walk-up→art and tap→controls feel instant;
panel blanks/unblanks reliably from portal mode changes.

## Phase 3 — Real automation breadth

- ESPHome mmWave presence sensor at the panel (replaces simulation buttons).
- 2–3 real switched devices beyond LIFX via the MQTT registry
  (Shelly/Tasmota/Zigbee2MQTT).
- Rules that earn their keep: away→lights off (exists for LIFX Living
  Room), night dim schedule, sunset scene. Node-RED only if/when rules
  outgrow the JSON rule list.
- Energy glance: per-device watt estimates → real plug metering later.

**Exit:** nobody touches simulation controls; presence drives everything.

## Phase 4 — Physical build

- Buy the panel (route A/B checks in [hardware](hardware.md)), enclosure
  with ventilation, recessed power, mounting at reachable height.
- Night behaviour: auto backlight curve from an ambient-light sensor or
  schedule; DDC or relay blanking as fallback.
- Cable/thermal soak test, then wall-mount.

**Exit:** installed, invisible-at-rest, art you'd photograph for guests.

## Phase 5 — Hardening & packaging

- Auth token for portal, MQTT credentials, TLS if exposed beyond LAN.
- Config backup/restore; structured logs; health endpoint for monitoring.
- Update path: git pull + service restart (appliance) documented;
  electron-builder packaging only if multiple panels appear.
- Decide topology per panel: central server (cluster) vs embedded
  standalone (same device) — support both, default central.

## Phase 6 — Satellites & ambience (optional, later)

- E-ink art/status node (Seeed E1004 class) in a hallway: zero-power face,
  15-min status refreshes via the same portal/MQTT.
- Generative art mode (WebGL/Canvas shaders) for the LCD panel.
- Voice satellite (ESPHome wake-word) feeding the same MQTT topics.
- Second small touch panel (bedroom) reusing the central portal.

## Risks / watch-outs

| Risk | Mitigation |
|---|---|
| Electron GPU accel flaky on Mali-G52/Panfrost | Software-render fallback flag; X11 route as backup; measure on device in phase 2 before buying panel |
| Renderer memory creep over weeks | Weekly restart timer (phase 2); art images capped/resized server-side |
| Panel (route A) quality variance | Seller checks in hardware.md; bench tests in phase 4; route B local fallback |
| Scope creep into a HA clone | ADR 0001: plain protocols + registry; Node-RED only for logic that outgrows rules |
| Beta Electron regressions | Pinned exact version; stable 45.x is a one-line fallback |
