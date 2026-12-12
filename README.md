# Wall Portal

A minimal, customisable wall panel that is **digital art when idle** and a
**home-automation control surface on touch** — no Home Assistant, no cloud
accounts. One small portal server owns the state machine; a minimal Electron
shell (or any browser) renders a modern glass UI; devices talk plain MQTT
and LIFX LAN protocol.

Current status: working prototype. The portal runs on the home k3s cluster
and already controls two real LIFX lights; the Electron shell (latest beta)
renders the same UI fullscreen and was screenshot-verified headless.

## Layout

```
portal/      Portal server (Bun/TypeScript, zero deps) + glass web UI
             server.ts · portal.json (device/topic registry) · index/app/style
electron/    Minimal Electron kiosk shell (fullscreen, lockdown, display-power hooks)
deploy/      Kubernetes test deployment (namespace kiosk-test) + apply.sh
art/         Local artwork files (served by the portal; user content, not tracked)
docs/        architecture · design · hardware · roadmap · features · decisions
archive/     Retired experiments (first Home Assistant iteration — not deployed)
```

## Run the test stack

Cluster (k3s, namespace `kiosk-test`): Mosquitto + portal server.

```bash
./deploy/apply.sh
# → Custom portal: http://192.168.1.10:8099
#   Portal state JSON: http://192.168.1.10:8099/api/state
#   MQTT: mqtt://192.168.1.10:1883 (anonymous, LAN test only)
./deploy/apply.sh   # re-run any time to ship portal/ changes
kubectl delete namespace kiosk-test   # teardown
```

Local portal only (needs a reachable Mosquitto; LIFX works LAN-wide):

```bash
ART_DIR=$PWD/art PORT=18081 MQTT_HOST=192.168.1.10 bun run portal/server.ts
# → http://127.0.0.1:18081   (append ?kiosk=1 for panel-only view)
```

Electron shell (laptop/VM first, appliance later):

```bash
cd electron && bun install
PORTAL_URL=http://192.168.1.10:8099 bun run start:windowed   # dev
PORTAL_URL=http://192.168.1.10:8099 bun run start            # fullscreen kiosk
```

See [`electron/README.md`](electron/README.md) for the full shell docs,
headless screenshot test, embedded-server mode, and the Armbian + Cage
minimal-OS recipe for the Radxa Zero 3W.

## Docs

- [Architecture & tech stack](docs/architecture.md) — components, protocols, modes, deployment shapes
- [Design](docs/design.md) — glass UI principles, modes/pages, interaction rules
- [Hardware & products](docs/hardware.md) — SBC/display shortlists, power, enclosure, buying checks
- [Surface Book 1 test rig](docs/surface-book-test-rig.md) — interim touch/Electron test device: distro choice, install path, quirks
- [Roadmap](docs/roadmap.md) — phases with exit criteria
- [Features](docs/features.md) — catalogue: implemented, demo, planned, backlog
- [Decisions](docs/decisions/) — ADRs for the load-bearing choices
- [Research log](docs/research-log.md) — dated raw research the above was distilled from

## Principles

- **Server owns the truth.** Mode (off/art/dashboard), presence, idle timing
  and device state live on the portal server; clients only render and send
  touch/presence events. (A client-side timer bug taught us this — ADR 0003.)
- **Art first, controls on tap.** Idle the panel shows art with subtle
  clock/weather/news; any touch brings controls; walk away and it sleeps.
- **Cheap to run.** Presence-based blanking is the biggest lever; the
  portal server is a few tens of MB; e-ink satellites are an option later.
- **Plain protocols, no platform lock-in.** HTTP/JSON, MQTT, LIFX LAN.
  Devices join by declaring topics in `portal/portal.json`.
