# Wall portal — minimal Electron shell

The Electron app is only a shell. Everything user-visible (art, weather/news
overlay, controls, status, settings) is the portal web UI in `../portal/`, and
all automation state lives in the portal server. The same page works in a
plain browser — in Electron it just runs fullscreen/locked-down and can
blank the physical display.

```
Cage (Wayland) ── Electron (fullscreen BrowserWindow)
                    │  loads portal UI, polls /api/state every ~2s
                    ├─ mode=off  → run blankCommand   (e.g. wlopm --off '*')
                    └─ mode!=off → run unblankCommand (e.g. wlopm --on '*')
                    ▼
              Portal web UI (glass) ──► portal server ──► MQTT ──► devices
```

Deliberately not used: Electron `powerSaveBlocker`. On Wayland it maps to a
display idle inhibitor and would fight the portal's own off state. Display
power is done with `wlopm` (wlroots/Cage) or `xset` (X11) from config;
disable OS suspend at the OS level instead (`HandleLidSwitch=ignore` etc.).

## Run on a laptop / x86 VM first

```bash
cd electron
bun install            # or: npm install
cp config.example.json config.json   # edit portalUrl
PORTAL_URL=http://192.168.1.10:8099 bun run start:windowed   # dev, windowed
PORTAL_URL=http://192.168.1.10:8099 bun run start            # fullscreen kiosk
```

Headless screenshot test (builds the TS shell, then captures art / overlay /
control sheet / notifications / dashboard / status / settings / apps pages):

```bash
bun run shot   # = bun run build && WALL_SHOT_PREFIX=./shots/shot … electron dist-electron/main.js
```

The shell is TypeScript (`main.ts`/`preload.ts`) compiled with
`bun build --external electron` into `dist-electron/` (CJS) — the
`--external electron` flag is load-bearing: bundling the electron npm shim
breaks the sandboxed preload.

Measured during development (x86, Xvfb, software rendering): 6 Electron
processes totalling ~501 MB summed RSS at ~6s (shared pages double-counted —
measure PSS on the real device). Viable on a 4 GB Radxa for this page, but
plan a weekly Electron restart (timer below) to bound renderer growth.

## Config (config.json or env)

| Key / env | Default | Meaning |
|---|---|---|
| `portalUrl` / `PORTAL_URL` | `http://127.0.0.1:8099` | Portal server base URL |
| `kiosk` / `WALL_KIOSK=0` | on | Fullscreen kiosk window + shortcut swallow |
| `blankCommand` / `WALL_BLANK_CMD` | empty → auto-detect | Run when portal mode becomes `off` |
| `unblankCommand` / `WALL_UNBLANK_CMD` | empty → auto-detect | Run when mode leaves `off` (and on touch) |
| `pollMs` / `WALL_POLL_MS` | 2000 | Mode poll interval |
| `dimCommand` / `WALL_DIM_CMD` | empty → auto-detect | Hardware brightness template, `{value}` = 5–100 (e.g. `ddcutil setvcp 10 {value}`); when unset the shell auto-detects `brightnessctl`/`ddcutil`, else the renderer CSS-dims |
| `backlightDevice` / `WALL_BACKLIGHT_DEVICE` | first `/sys/class/backlight` entry | Backlight device for auto brightnessctl (e.g. `intel_backlight`) |
| `WALL_ADBLOCK=0` | on | Disable the built-in ad/tracker domain blocklist (all shell web sessions) |

**Display control is split**: the *server* decides policy (mode off → blank;
TV-on → `display_brightness_pct` from settings), the *shell* executes it
locally. The server never needs to run on the panel for this — it only
publishes state; Electron polls it and runs the local commands. Touch
wakes instantly via the preload IPC bridge (unblank without a server
round-trip). With no explicit commands configured the shell auto-detects:
Hyprland (`hyprctl dispatch dpms`) → wlroots/Cage (`wlopm`) → X11
(`xset dpms`) for power, and `brightnessctl` (internal backlight) →
`ddcutil setvcp 10` (external monitor) → CSS filter for brightness. The
detected methods + last applied results are reported to the portal
(`display_hw` in `/api/state`) and shown in Settings/Remote. Explicit
commands always win. **Sleep device** suspends the whole device
(`systemctl suspend`, else `loginctl`) — reported to the portal first
because suspend freezes the process; wake is hardware-dependent.
Per-environment equivalents:

| Environment | Blank | Unblank | Dim |
|---|---|---|---|
| Hyprland (Omarchy) | `hyprctl dispatch dpms off` | `hyprctl dispatch dpms on` | `brightnessctl -d <device> s {value}%` (internal panel) |
| Cage/wlroots | `wlopm --off '*'` | `wlopm --on '*'` | `brightnessctl` (DSI/internal) or `ddcutil setvcp 10 {value}` (HDMI, needs DDC/CI + i2c perms) |
| X11 | `xset dpms force off` | `xset dpms force on` | same ddcutil |
| GNOME/Wayland | `gdbus call --session --dest org.gnome.ScreenSaver --object-path /org/gnome/ScreenSaver --method org.gnome.ScreenSaver.SetActive true` | `… SetActive false` | CSS fallback (Mutter has no wlopm/DDC path without ddcutil) |
| Browser-only | — (page can only go black via off-mode CSS) | — | CSS filter |
| `WALL_EMBEDDED_SERVER=1` | off | Also spawn the Bun portal server on this device |
| `WALL_SERVER_TS` | `../portal/server.ts` | Path when embedded (source mode) |
| `WALL_SERVER_BIN` | unset | Compiled portal binary path (takes precedence over TS source) |
| `WALL_DISABLE_GPU=1` | off | Software rendering fallback if GPU init fails |
| `WALL_OZONE=wayland` | unset | Force Wayland (Electron ≥38.2 defaults to Wayland) |

## Embedded server mode (standalone panel)

```bash
WALL_EMBEDDED_SERVER=1 PORTAL_URL=http://127.0.0.1:8099 MQTT_HOST=192.168.1.10 \
  bun run start
```

Electron spawns `bun run ../portal/server.ts` (zero dependencies), or the
compiled binary at `WALL_SERVER_BIN` if set, and waits for `/api/state`
before loading the UI. On the appliance keep the layout
`wall-portal/{electron,portal}/`. The panel then works with the LAN
broker only; the cluster portal at :8099 is the same UI for browser testing.

Compiled server builds (from `portal/`, see `portal/package.json`):
`bun compile server.ts --trim --outfile wall-portal` needs **Bun canary**
(AOT machine code, ~45 MB, measured ready ~53 ms / ~34 MB RSS on x86);
`bun build --compile --bytecode server.ts` works on stable Bun (JIT
runtime embedded, ~84–107 MB). AOT cannot cross-compile — build the ARM
binary on the ARM device (or an ARM CI runner); the JIT build *can*
cross-compile (`--target=bun-linux-arm64`).

## Minimal OS recipe — Radxa Zero 3W (Armbian + Cage)

1. Flash the **Armbian minimal Bookworm** image for Radxa Zero 3W
   (armbian.com/radxa-zero-3), first-boot expand rootfs, create user `kiosk`.
2. System packages (names vary by Debian release — verify with `ldd`):
   ```bash
   sudo apt update
   sudo apt install cage seatd curl git libnss3 libdrm2 libgbm1 \
   # plus Bun canary on the device: curl -fsSL https://bun.sh/install | bash -s "canary"
     libxkbcommon0 libpango-1.0-0 libcairo2 libasound2t64 libatk1.0-0t64 \
     libatk-bridge2.0-0t64 libcups2t64 wlopm
   ldd node_modules/electron/dist/electron | grep "not found"   # fix stragglers
   ```
3. Copy `{electron,portal}` to `/opt/wall-portal/`, install deps
   **on the device** (so the arm64 Electron binary is fetched), write
   `electron/config.json`:
   ```json
   { "portalUrl": "http://127.0.0.1:8099", "kiosk": true,
     "blankCommand": "wlopm --off '*'", "unblankCommand": "wlopm --on '*'" }
   ```
4. Autologin `kiosk` on tty1 (`armbian-config` → System → Autologin), then
   in `~/.profile` (only on tty1, once):
   ```bash
   if [ "$(tty)" = "/dev/tty1" ] && [ -z "$WAYLAND_DISPLAY" ]; then
     export XDG_SESSION_TYPE=wayland
     exec cage -- /opt/wall-portal/electron/node_modules/.bin/electron \
       --no-sandbox /opt/wall-portal/electron
   fi
   ```
   (Cage grabs the seat via logind/seatd; `--no-sandbox` only if the
   sandbox fails in this environment — prefer keeping it on.)
5. GPU: try hardware acceleration first (Electron ≥38.2 is Wayland-native).
   Black screen / GPU-process crash loop → relaunch with
   `WALL_DISABLE_GPU=1`. If Wayland misbehaves entirely, fall back to the
   X11 route (Openbox + `xset dpms force off/on`) — same Electron app.
6. Watchdog: a weekly restart timer bounds renderer memory growth:
   ```ini
   # /etc/systemd/system/wall-portal-weekly.timer
   [Unit] Description=Weekly wall-portal electron restart
   [Timer] OnCalendar=Mon 04:00 Persistent=true
   [Install] WantedBy=timers.target
   ```
   plus a matching `.service` running `systemctl restart`-equivalent
   (`pkill -f electron` from the timer's ExecStart works from the profile-launched setup).

## Security posture

`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`,
navigation locked to the portal origin, window-open denied, context menu
disabled, no application menu. Shell commands come only from the local
config file. This is a LAN appliance, not a public kiosk — still don't
expose the portal/MQTT ports beyond the LAN.
