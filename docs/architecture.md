# Architecture & tech stack

## Shape of the system

```mermaid
flowchart LR
    subgraph Panel["Panel device (target: Radxa Zero 3W)"]
        OS["Armbian minimal + Cage (Wayland)"]
        EL["Electron shell<br/>fullscreen · lockdown · blank/unblank hooks"]
        OS --> EL
    end
    subgraph Server["Portal server (cluster k8s today; embedded on-panel optional)"]
        PS["portal/server.ts (Bun)<br/>state machine · registry · rules"]
        WEB["Glass web UI<br/>portal/ static files"]
        PS --- WEB
    end
    EL -- "loads + polls /api/state (1.5–2s)" --> WEB
    PS -- "MQTT pub/sub" --> MQ["Mosquitto broker"]
    PS -- "LIFX LAN UDP 56700 (unicast)" --> LIFX["LIFX bulbs"]
    MQ -- "MQTT" --> DEV["Future devices<br/>ESPHome · Tasmota · Shelly · Zigbee2MQTT"]
    PS -- "HTTPS fetch + cache" --> EXT["Open-Meteo weather · RSS news · optional Immich"]
    WEB -.->|same UI in any browser| BROWSER["Browser test client"]
```

The panel is a **thin client** by default: it renders what the server says
and reports touch back. The server is small enough (Bun/TypeScript, one file)
to also run *embedded on the panel* itself (`WALL_EMBEDDED_SERVER=1` in the
Electron shell) — same code, different topology. Decide per deployment:
central = many panels, one brain, mains-powered server always on;
embedded = standalone panel, works with only the LAN broker reachable.
**Default: central** (ADR 0006) — one always-on portal server on the
NAS/cluster, thin Electron clients on panels; embedded is the fallback
for standalone panels / offline resilience.

## Tech stack

| Layer | Choice | Why / notes |
|---|---|---|
| Panel OS (target) | Armbian minimal (Bookworm) on Radxa Zero 3W | Mainline-ish kernel, long update runway; Radxa OS Debian is the fallback. See [hardware](hardware.md). |
| Compositor | Cage (wlroots/Wayland) | Single-app kiosk compositor, no desktop. X11+Openbox is the fallback route. |
| Panel shell | Electron **46.0.0-beta.3** (pinned) | Fullscreen/lockdown/power hooks; preload bridge for touch. Beta because that's the current release line; stable 45.x is the fallback pin. |
| UI | TypeScript (`portal/app.ts`) + CSS, glass design system | Transpiled at serve-time by `Bun.Transpiler` (no build artifact to go stale); container-query units scale type to the panel. Same code in browser and Electron. Toolchain: `bun check` / `bun fmt` / `bun lint --no-script …` (canary). |
| Portal server | Bun + TypeScript, zero dependencies (`portal/server.ts`) | `Bun.serve` HTTP, hand-rolled MQTT + LIFX clients over native sockets, fetch-based weather/news, art server. Runs via `bun run`, JIT-compiled binary, or canary AOT binary (ADR 0005). |
| Broker | Mosquitto | The automation backbone every device speaks. |
| Device adapters | LIFX LAN (in-server), MQTT-generic (registry) | New device types = new registry entry or a small adapter function. Optional complex logic later: Node-RED on the same broker (logic only, not UI). |
| External data | Open-Meteo (no key), RSS feeds, optional Immich proxy | All fetched server-side and cached; panel never calls the internet directly. |
| Test deployment | k3s namespace `kiosk-test`, LoadBalancer services | `deploy/apply.sh`; dormant HA PVC retained from iteration 1. |

## State machine (server-authoritative — ADR 0003)

```
        presence                    touch
 off ─────────────► art ──────────────────────► dashboard
  ▲                    ▲                             │
  │                    └────── idle timeout ─────────┘
  │                        (presence or not)
  └──── no presence for idle_seconds after entering art
```

- `touch` also implies presence (someone is physically at the panel).
- Manual night override (`/api/night`) pins `off` until touch/presence.
- Clients never compute transitions; they render server `mode` and send
  events (`POST /api/touch|presence|light|lifx|scene|idle|night`).
- This fixed a real bug: client-side timers + a presence-gated idle rule
  could stick the panel on the dashboard forever.

## Protocols & topics

- **HTTP/JSON** (portal): `GET /api/state` (full snapshot: mode, presence,
  devices, sensors, weather, news, events, settings, tv_on, update),
  `GET /api/artlist|notes|chat/telegram|chat/discord`,
  `POST /api/*` for touch (intent overlay|controls), settings, notes,
  chat sends, update check/apply. Polling today; SSE/WebSocket push is planned.
- **MQTT** (broker `mosquitto:1883`):
  - Server publishes retained state under `wallportal/*` (mode, presence,
    last_touch_epoch, idle_seconds, activity) and per-device state topics.
  - Device commands consumed from each device's `command_topic` in
    `portal.json` (LIFX adapter listens there; generic devices act on it
    directly). Presence input: `kiosk/presence/set` (`PRESENT`/`AWAY`).
  - ⚠️ Legacy naming debt: device topics use the `kiosk/sim/*` prefix from
    the simulator era. Renaming to `wallportal/*` is a planned migration
    (do it together with the first real MQTT device rollout).
- **LIFX LAN** (UDP 56700): unicast to configured IP+serial (mirrors the
  user's `lifx` CLI — see ADR 0004). Poll 20s; boot-time unicast scan of
  `lifx.scan_cidr` re-discovers serial→IP.

## Voice pipeline (v1: push-to-talk, NAS-hosted AI)

```
mic (panel/browser) ──audio──► portal /api/voice/transcribe
                                     │  (forwards to Whisper base URL, OpenAI-compatible)
                                     ▼
                              transcript ──► deterministic intent parser
                                     │        (lights on/off/dim, all-off, time, weather — instant, no model)
                                     ▼ no match
                              Ollama decision model (settings.voice.ollama_*)
                                     │  constrained JSON intent, validated server-side
                                     ▼
                              actuation via existing device paths (LIFX/MQTT)
                                     │
              reply text ◄───────────┘
                    │
                    ▼
        Kokoro/Piper TTS (settings.voice.tts_*; default: the cluster's
        kokoros-tts OpenAI-compatible service) ──► panel speaker
```

- The cluster already has a Kokoro TTS deployment (`default/kokoros-tts`,
  ghcr `lucasjinreal/kokoros:main`, OpenAI `/v1/audio/speech`) — currently
  **scaled to 0**; enable with
  `kubectl scale deploy/kokoros-tts -n default --replicas=1`.
  Verified end-to-end through the portal (163 KB WAV for a short reply).
- Whisper and the decision model are **not yet deployed** by us: any
  OpenAI-compatible faster-whisper server works for STT; a small Ollama
  model (llama3.2:3b class) suffices for intent parsing. Until then the
  deterministic parser + browser `speechSynthesis` fallback carry the demo.
- Wake word is settings-only in v1 (nothing listens continuously — privacy
  by design). The grown-up version is an ESP32 satellite (Wyoming protocol)
  or openWakeWord on the panel; both are phase-2.5 work.
- Image generation is parked: needs a NAS GPU ≥8 GB VRAM running ComfyUI
  (SDXL ≈ 8 s warm at 1024² on a 3090-class card; Flux fp8 ≈ 80 s on
  12 GB). Current hardware (Radxa, Surface Book, cluster node) has no
  usable GPU for it — see roadmap phase 6.

## Panel control (display power/brightness)

Policy central, execution local — the portal server does **not** need to
run on the panel device for display control:

- Server computes `mode` and `display_brightness_pct` (100 normally,
  `settings.tv.dim_pct` when TV autodim is enabled and the TV probe sees
  the TV) and publishes them in `/api/state`.
- The Electron shell polls state and executes device-local commands:
  mode `off` → `blankCommand`, leaving off → `unblankCommand`,
  brightness change → `dimCommand` template (DDC) if configured.
  Touch wakes instantly via the preload IPC bridge (unblank in the main
  process, no server round-trip).
- Without a `dimCommand`, the renderer applies a CSS `brightness()` filter
  as the dim fallback (the shell sets `window.__hwDim` to avoid double-dim
  when hardware dimming is active).
- Browser-only clients can CSS-dim/black-out but cannot DPMS-blank the
  physical panel — that's the one display capability that needs the shell.

Per-environment command examples are in `electron/README.md`.

## Configuration

| File | Contents |
|---|---|
| `portal/portal.json` | Device/sensor/scene registry, MQTT topics, rules, LIFX scan/poll, weather location, news feeds, art interval, optional Immich |
| `electron/config.json` (local, gitignored) | Portal URL, kiosk on/off, blank/unblank shell commands, poll interval |
| Env | `MQTT_HOST/PORT`, `ART_DIR`, `PORT`, `IMMICH_API_KEY` (secret, optional), Electron `WALL_*` flags |

Settings changed in the UI (idle timeout, art interval) persist server-side
to `PORTAL_STATE_FILE` (default `portal-state.json` next to the server);
mat/weather/news toggles persist client-side in localStorage. In the
cluster test deployment the state file lives on an ephemeral volume, so
it survives pod restarts but not namespace deletion.

## Security posture

LAN-trust model for a home appliance: no auth on portal/MQTT yet, secrets
only via env/secret manifests, Electron shell is hardened (sandbox on,
node integration off, navigation locked to portal origin). Before any
non-LAN exposure: add portal auth token, MQTT credentials/TLS, and put the
cluster deployment behind the existing reverse-proxy/auth (Caddy/Pangolin)
rather than the raw LoadBalancer ports.

## Known limitations (honest list)

- Polling instead of push; up to ~2s mode-change latency in the worst case.
- Single-file server: fine at this scale, will split (state/api/adapters) when LIFX-style adapters multiply.
- Demo content remains: thermostat tile + living-temp sensor are MQTT-fed
  pattern examples; camera tile is a placeholder (real: WebRTC/go2rtc).
- No auth, no TLS. (UI settings persistence exists — see Configuration.)
- TV auto-dim is a **parked stub**: an off-by-default TCP probe
  (`settings.tv`) dims the stage when a configured TV IP answers. Proper
  detection (SSDP/UPnP, router ARP/DHCP leases, CEC) needs the TV's
  make/model confirmed first — deliberately not guessed at.
