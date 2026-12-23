# Deployment shapes

## Data and presence

The k3s deployment stores settings, artwork favourites and notes as atomic
JSON files on the `wall-portal-state` PVC mounted at `/state`. It uses the
cluster's default storage class (`local-path` on the current cluster): this
is node-local storage, **not a backup**, and deleting the PVC may delete its
data. Back up `/state` independently before node loss or removal. Artwork
downloads in `/art` remain ephemeral. The unrelated `ha-config` PVC is not
used or modified.

Presence automation defaults off. The portal starts in art mode, manual
night/off still works and a touch wakes it. To use a real presence sensor
later, set `WALL_PRESENCE_ENABLED=1` on the portal and configure its MQTT
presence topic. With that enabled, no presence causes the panel to sleep.

SQLite is a sensible future option for bounded history and querying, but
settings and notes do not currently need a database. Migrating them to
SQLite should include backups and a tested migration from these JSON files.

The **TV calendar** app reads ShowFlow from the portal server. The LAN
k3s deployment points `SHOWFLOW_URL` at the internal ShowFlow service.
For another install, set `SHOWFLOW_URL` to the base URL reachable from
that portal host. The app reads scheduled episodes and recent grabs;
calendar dates use the portal’s configured location timezone. The public
demo does not connect to ShowFlow.

Short version: **run the portal once (NAS/cluster), make the panel a kiosk
client, and let the device do only the things that physically need the
device** — turning its monitor on/off and dimming it. Everything else
(state, art, LIFX, WF-RAC aircon, MQTT, weather/news, notes, voice) runs on the portal.

| Shape | Portal runs on | Update effort | Works offline | Best for |
| --- | --- | --- | --- | --- |
| **Thin client** (recommended) | NAS / k3s | one deploy on the NAS; panels pick it up on reload | no (cached art later) | wall panels with a NAS |
| **Standalone** | the panel itself | in-app update on each panel (versioned releases) | yes | no NAS, isolated LAN, demo unit |
| **Browser tab** | NAS | none | no | phone/laptop testing |

A panel is not a second server. Running the portal on the panel duplicates
state, doubles the LIFX/MQTT configuration, and is the reason device updates
were painful.

## What runs where

| Piece | Host | Why |
| --- | --- | --- |
| Mode/presence/idle state machine | portal | one truth for every panel |
| Art proxy/cache, online sources, AI | portal | bandwidth + always-on box |
| LIFX discovery + commands (UDP 56700) | portal | unicast from the portal's LAN interface |
| WF-RAC aircon status/control (HTTP :51443) | portal | direct LAN HTTP from the portal host (ADR 0007) |
| MQTT broker connection | portal | one client, one subscription set |
| Weather/news, notes, chat, voice proxy | portal | shared across panels |
| Kiosk window, watchdog, fullscreen | panel | display-side only |
| Blank / unblank / dim (DPMS, wlopm, DDC/CI) | panel | only the device can do it |

**LIFX:** the bulbs are driven by whichever portal serves the page. Page from
`192.168.1.10:8099` → the NAS sends the UDP commands; page from
`localhost:8099` → the panel's own portal does. "Lights found but controls do
nothing" is almost always the *portal host* being unable to reach the bulb
(different VLAN/guest Wi-Fi), not the touchscreen. The server now waits for
the bulb's acknowledgement and returns `ok:false` with the bulb IP instead of
silently pretending the toggle worked.

**MQTT:** the broker host is resolved by the portal host. On a panel,
`127.0.0.1` is the panel, not the NAS. Set `MQTT_HOST=192.168.1.10` (or
Settings → System → MQTT broker). `getaddrinfo ENOTFOUND` means the hostname
doesn't resolve (`mosquitto` is only a Kubernetes service name); 
`ECONNREFUSED` means the name resolved but nothing listens on that port.

## Thin client (default)

1. On the NAS: deploy the portal (`./deploy/apply.sh`) and confirm
   `http://192.168.1.10:8099/api/state`.
2. On the panel: run the Electron shell pointed at it. No portal install, no
   `portal.json`, no MQTT config on the device.

```bash
# panel shell (source checkout), X11 example
PORTAL_URL=http://192.168.1.10:8099 \
WALL_KIOSK=1 \
WALL_BLANK_CMD='xset dpms force off' \
WALL_UNBLANK_CMD='xset dpms force on' \
WALL_DIM_CMD='ddcutil --display 1 setvcp 10 {value}' \
bun run --cwd electron start
```

Useful display commands by session type:

| Session | Blank / unblank | Dim |
| --- | --- | --- |
| X11 | `xset dpms force off` / `xset dpms force on` | `ddcutil setvcp 10 {value}` |
| Wayland + Cage + `wlopm` | `wlopm --off '*'` / `wlopm --on '*'` | compositor-specific |
| Signage panel that ignores DPMS | smart plug on the monitor PSU (auto-on at power) | `ddcutil setvcp 10 {value}` |

The shell polls `/api/state` and runs these on the `off` transition; it also
applies `display_brightness_pct` when the TV-dim rule fires. A plain Chromium
kiosk (`chromium --kiosk --app=http://…`) renders fine but cannot blank the
monitor by itself, so keep the shell (or a two-line agent) for the panel.

**Browser vs Electron shell, again:** the web UI is identical in both — the
portal does all state/control logic either way. What a browser tab *can't*
do is anything host-level: no DPMS/HDMI-CEC/DDC commands (page JS is
sandboxed by design), no real kiosk lockdown (fullscreen is escapable,
browser UI/notifications/updates intrude), no watchdog reload. Brave in
particular has flaky pointer behaviour around fullscreen that can lose
`pointerup` events (the panel's gesture handler now tolerates that, but it's
one more reason). So: **browser for testing/phones, Electron thin-client
shell on the wall device** — it's still not a server, just the display
agent. Shell updates are rare (only when kiosk plumbing changes).

## Standalone

`sudo ./install.sh` creates a versioned layout:

```
/opt/wall-portal/
  releases/vX.Y.Z/{wall-portal,portal/}
  releases/current -> vX.Y.Z
  portal -> releases/current/portal
  portal.json                 # your registry, never overwritten
/etc/wall-portal/env          # MQTT_HOST etc.
/var/lib/wall-portal/         # settings, notes, art
```

The in-app updater downloads the matching `linux-<arch>` tarball from the
release manifest, verifies its SHA256, stages a sibling release, flips
`releases/current`, and exits; `Restart=always` brings the service back into
the new release. The old release stays for rollback. Older flat installs
(no `releases/`) need one `install.sh` run to migrate.

## Update model by shape

| Where | How |
| --- | --- |
| k3s / NAS | In-app update via PVC-staged releases (`/state/releases/current`) after a one-time deployment of the self-update-capable manifest (`git pull && ./deploy/apply.sh`); `apply.sh` still handles manifest/image changes. See `INSTALL.md`. |
| Standalone binary | Settings → Updates → **Update now** (versioned self-update above). |
| Source checkout / dev | Settings → Updates copies `portal/` files and asks for a restart. |
| Panel | Nothing. New UI/features arrive when the NAS is updated; only the shell itself changes rarely. |

This is the point of the thin client: the thing you iterate on (the web UI
and portal) has exactly one update target, not one per screen.
