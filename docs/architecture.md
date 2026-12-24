# Architecture & tech stack (v0.3.0 — Native Blood 0.0.21)

## Shape of the system

```mermaid
flowchart LR
    subgraph Panel["Panel device (Radxa ZERO 3W arm64 · Surface Book 1 x64)"]
        OS["Blood OS (Buildroot 6.18.70 + Cage)<br/>or Surface Book Linux (Hyprland / Cage)"]
        APP["wallfish-panel (~217 KB Blood 0.0.21)<br/>Wayland-EGL · GLES 3.1 · Dual-Kawase glass · wl_touch"]
        OS --> APP
    end
    subgraph Server["Portal server (central on NAS or embedded on Radxa)"]
        PS["wallfish-server (~153 KB Blood 0.0.21)<br/>state machine · LIFX · WF-RAC · MQTT · weather/news/art · onboarding"]
        WEB["Built-in Remote Console (/) &amp; Onboarding (/onboard)"]
        PS --- WEB
    end
    APP -- "HTTP + SSE /api/events + /art/proxy" --> PS
    PS -- "MQTT 3.1.1" --> MQ["Mosquitto broker"]
    PS -- "LIFX LAN UDP 56700" --> LIFX["LIFX bulbs"]
    PS -- "WF-RAC HTTP :51443" --> AC["Mitsubishi Heavy AC"]
    PS -- "HTTPS (OpenSSL 3)" --> EXT["Open-Meteo · RSS news · Online art (cached)"]
    WEB -.->|phone / laptop browser| BROWSER["Remote Console"]
```

WallFish runs in two topologies using the **same two native Blood `0.0.21` binaries**:
- **Central server + thin native panel (Surface Book / multi-panel):** `wallfish-server` runs on the NAS; `wallfish-panel` points at `PORTAL_URL=http://192.168.1.10:8099`.
- **Standalone appliance (Radxa ZERO 3W Blood OS):** Both `wallfish-server` (`S80wallfish-server`) and `wallfish-panel` (`S90kiosk` under Cage) run locally on the board with persistent `/data` storage and A/B rootfs partitions.

## Tech stack

| Layer | Choice | Notes |
|---|---|---|
| Panel OS (SBC) | Buildroot Linux `6.18.70` + Mesa `26.2.8` Panfrost + Cage | A/B GPT layout (`boot` FAT32, `rootfs_a`, `rootfs_b`, `data`), zero baked-in credentials, USB-C `g_cdc` + `:8099/onboard`. |
| Panel app | **`wallfish-panel`** (`native/panel/`, Blood `0.0.21`, ~217 KB) | Direct Wayland-EGL + EGL 1.5 + OpenGL ES 3.1 (Mali-G52 verified) + FreeType + `stb_image` + `wl_touch`/`wl_pointer`. Cached 1/4-res Dual-Kawase blur + tight bounding-quad frosted-glass overlays + damage-driven rendering. |
| Portal server | **`wallfish-server`** (`native/server/`, Blood `0.0.21`, ~153 KB) | Zero Bun/Node/Electron deps. OpenSSL 3 HTTPS, LIFX UDP 56700, WF-RAC `:51443`, MQTT 3.1.1, Open-Meteo 5-day forecast, RSS news, disk-cached `/art/proxy`, SSE `/api/events`, voice intents, Remote Console, and onboarding. |
| Updates | `wallfish-os-update` (A/B) + `wallfish-app-update` + `exit(75)` launcher | Never overwrites running rootfs. `wallfish-shell-vX.Y.Z-linux-{x64,arm64}.tar.gz` is drop-in compatible with the Surface Book `~/.local/share/wallfish` launcher (seamless upgrade from legacy Electron `v0.2.x`). |

## State machine (server-authoritative — ADR 0003)

```
        presence                    touch
 off ─────────────► art ──────────────────────► dashboard
  ▲                    ▲                             │
  │                    └────── idle timeout ─────────┘
  └──── no presence for idle_seconds after entering art
```

- `touch` implies presence and wakes `off` → `art` immediately (and unblanks display power locally).
- Manual night override (`POST /api/night`) pins `off` until touch or presence.
- State persists to `PORTAL_STATE_FILE` (`/data/config/portal-state.json` on Blood OS).

## Frosted-glass rendering architecture (1080p on Mali-G52)

- Full-resolution artwork is uploaded once on transition (`stb_image` → GL texture with crossfade).
- A **1/4-resolution (`480×270`) 3-pass Dual-Kawase blur** runs **once per artwork change** into `blur_tex`.
- Each visible glass card/sheet (clock, dock, Controls, Forecast, System, Onboarding) renders as a **tight bounding quad** sampling `blur_tex` at screen UV with SDF rounded corners, tint, top highlight, and shadow — avoiding full-screen multi-SDF overdraw.
- When idle with no active animations, the panel sleeps on `poll()` (damage-driven rendering).
