# Installing WallFish on a new device

Two supported shapes: **thin client** (Electron shell on the device, portal
server centrally on the cluster) and **standalone** (portal server on the
same device).

## Linux panel app (recommended for a wall device)

Choose `wallfish-shell-…-linux-x64.tar.gz` for an Intel/AMD PC (including a
Surface Book), or `wallfish-shell-…-linux-arm64.tar.gz` for a 64-bit ARM SBC,
from [GitHub Releases](https://github.com/PylotLight/wallfish/releases).
Download its matching `.sha256` file alongside it. For example:

```bash
sha256sum -c wallfish-shell-v0.2.9-linux-x64.tar.gz.sha256
tar -xzf wallfish-shell-v0.2.9-linux-x64.tar.gz
bash wallfish-shell-v0.2.9-linux-x64/install.sh http://192.168.1.10:8099
"$HOME/.local/share/wallfish/wallfish"
```

Install as your graphical login user. Electron is bundled; the device
needs its normal desktop runtime libraries (GTK, NSS, ALSA and graphics
libraries), but no Bun, Node, portal server, or broker configuration. The
installer writes an XDG autostart entry for desktops that honour it. For
bare Hyprland, add `exec-once = ~/.local/share/wallfish/wallfish` if your
session does not already launch XDG autostart entries. For Cage, make
`cage -- "$HOME/.local/share/wallfish/wallfish"` the session command.

Choose the OS by hardware support: Fedora with a working touchscreen
kernel is a good x64 test rig; keep Omarchy if its existing Hyprland
session already works for you. For a dedicated ARM panel, start with a
board-supported 64-bit Armbian/Debian image and Cage once touch, graphics
and monitor wake work on that board. The tarball layout is the same.

The app checks GitHub Releases automatically and offers **Restart panel
app** once an update has been verified and staged. You can also restart
from **Settings → System → Updates** after dismissing the prompt, or tap
**Check panel app update** there any time to check on demand (it reports
up-to-date / available / failed inline). That screen also shows both
versions clearly: the panel app running on this screen and the portal
server version. A shell feed mirror can be set locally with
`WALL_UPDATE_URL`; the web Settings field changes the portal feed only,
and **Check portal update** / **Update portal now** there act on the
portal, not this screen's shell. Your portal URL stays
in `~/.config/wallfish/portal-url`; optional local display command exports
(`WALL_BLANK_CMD`, `WALL_UNBLANK_CMD`, `WALL_DIM_CMD`) go in
`~/.config/wallfish/display.env`. For a manual rollback, quit the app and
run `ln -sfnT v<old-version> ~/.local/share/wallfish/releases/current` with
an installed version, then relaunch. Set `WALL_NO_UPDATE=1` for that launch
if you want to stay on the older version for testing.

## Option 0 — Linux appliance package (server binary + systemd)

From a [GitHub Release](https://github.com/PylotLight/wallfish/releases)
(`wall-portal-v<X.Y.Z>-linux-x64.tar.gz` or `-linux-arm64.tar.gz`), or build
one locally with `./scripts/package-linux.sh`:

```bash
tar -xzf wall-portal-v*.tar.gz && cd wall-portal-v*
sudo ./install.sh
# → http://<this-host>:8099, service: wall-portal (journalctl -u wall-portal)
```

Installs the AOT server binary under `/opt/wall-portal/releases/` (with a
`current` symlink), your registry at `/opt/wall-portal/portal.json`, state +
art in `/var/lib/wall-portal`, broker/env overrides in `/etc/wall-portal/env`,
and the systemd unit. Upgrades add a new release dir and switch `current` —
your `portal.json` registry and `/var/lib/wall-portal` state are preserved.
Point an Electron shell (below) or any browser at the URL to use it as a panel.

If the MQTT broker is not on this box, set it before starting:
`MQTT_HOST=192.168.1.10` in `/etc/wall-portal/env` (or Settings → System).
`mosquitto` only resolves inside Kubernetes; `ENOTFOUND` on a standalone box
means the hostname is wrong, `ECONNREFUSED` means the port is closed.

## Get the bundle

Either copy a prebuilt bundle, or build one from this repo:

```bash
./scripts/make-bundle.sh          # writes dist/wall-portal-v<VERSION>.tar.gz + dist/manifest.json
scp dist/wall-portal-v*.tar.gz user@new-device:~/     # or copy onto a USB stick
```

Bundle layout after untarring: `portal/` (server+UI), `electron/` (shell),
`deploy/`, `docs/`, `scripts/`, `art/` (your photos go here).

## First run (any Linux with Wayland/X11)

```bash
tar -xzf wall-portal-v*.tar.gz -C ~/wall-portal  --strip-components=0  # or unzip wherever
# prerequisites: Bun (canary for AOT builds), Electron runtime libs (see electron/README.md)
curl -fsSL https://bun.sh/install | bash -s "canary"
cd ~/wall-portal/electron && bun install

# Option A (default) — thin client against the NAS/cluster portal:
PORTAL_URL=http://192.168.1.10:8099 bun run start:windowed

# Option B — standalone (embedded server on this device):
WALL_EMBEDDED_SERVER=1 MQTT_HOST=192.168.1.10 bun run start:windowed
```

Thin client is the recommended shape: the panel has no portal, registry or
broker configuration of its own, and a portal update on the NAS reaches every
screen at once. Only display blanking/dimming stays on the device. See
[`docs/deployment.md`](docs/deployment.md) for the trade-offs and display
commands.

## Appliance install (Surface Book rig / Radxa)

Follow the OS-specific path first —
[`docs/surface-book-test-rig.md`](docs/surface-book-test-rig.md) for the
Surface Book, [`electron/README.md`](electron/README.md) for
Armbian+Cage on Radxa — then autostart Electron via tty1 autologin +
Cage as documented there. The portal server in embedded mode stays a
folder (`portal/`) next to `electron/`; no Python anywhere.

## Remote control (phone / laptop, no touching the panel)

Open `http://<portal-host>:8099/?remote=1` in any browser on your LAN —
bookmark it on your phone. It's a dedicated console (display mode,
lights/aircon toggles, artwork interval/source + reserve size, and portal
+ panel-app updates); everything applies to the wall panel live because
the portal server is authoritative. **Full settings** hands over to the
normal settings UI in that same browser tab.

- **Optional login:** Settings → System → *Remote console password*
  (or `WALL_REMOTE_PASSWORD` in the service environment) makes
  `?remote=1` ask for a password and gates its privileged actions
  (panel-app update check/restart, art top-up) behind an HttpOnly cookie.
  Unset = LAN-trusted, same as the panel itself. The wall panel/kiosk is
  unaffected either way — don't expose the portal beyond your LAN.
- **Panel-app updates from the phone:** the console asks the portal, the
  wall screen's shell checks/downloads in the background and reports back;
  *Restart panel app* here applies it when ready. Works even while nobody
  is standing at the panel.
- **Real display control:** the panel app (Electron shell) auto-detects
  local tools — Hyprland `hyprctl dispatch dpms` (Surface Book/Omarchy),
  Cage/wlroots `wlopm`, X11 `xset` for power; `brightnessctl` for internal
  backlights (laptop/DSI) or `ddcutil` (VCP 10) for HDMI monitors — with
  CSS dimming as fallback. So the remote console's **Off** really blanks
  the screen, **Artwork** wakes it (touch also wakes), and **Brightness**
  (remote Display card or Settings → Display) sets panel brightness;
  TV-on auto-dim still overrides while the TV is on. What's driving your
  screen is shown in Settings → Display / the remote Display card
  (`display_hw`). If it says CSS-only, install `brightnessctl` (Book) or
  `ddcutil` (+ i2c group) on the panel device; explicit
  `WALL_BLANK_CMD`/`WALL_UNBLANK_CMD`/`WALL_DIM_CMD` still override.
  **Radxa caveat (verified Dec 2026):** the Zero 3W's RK3566 HDMI driver
  rejects DDC/CI transfers, so `ddcutil` brightness/power there should be
  assumed unavailable until demonstrated on your unit (the shell reports
  `brightness_applied=false` and CSS-dims instead of pretending); and
  stock Cage lacks the protocol `wlopm` needs — blanking on Cage relies
  on the monitor's no-signal standby after output-off (the shell
  auto-falls back to `wlr-randr` output-off when `wlopm` fails), with a
  smart plug on the monitor's
  AC as the dependable fallback. A promising fix to test is a DT overlay
  rerouting HDMI DDC to RK3566 I2C5 (upstream Powkiddy X55 precedent) —
  prove it with a borrowed DDC monitor first. See `docs/hardware.md`.
  **Sleep device** (Display card / Settings → Display) goes further:
  full `systemctl suspend` of the device (result reported to the portal
  first); wake depends on the hardware (Book: power button/lid/keyboard;
  SBC: power button/RTC — screen-only wake like touch-on-dpms-off does not
  apply once suspended). The panel shell also blocks known ad/tracker
  hosts in all its web content (Maps, AI popups) by default
  (`WALL_ADBLOCK=0` disables).
- **Wake-on-LAN/WLAN:** the remote console's *Wake device* sends a magic
  packet (broadcast + unicast to the panel's IP) using the panel-reported
  MAC (or `panel_mac` in Settings → Display). Ethernet WoL needs the usual
  NIC/firmware enablement. For **Wi-Fi** (Radxa Zero 3W) it's WoWLAN:
  enable before sleeping with `iw phy0 wowlan enable magic-packet
  disconnect` (or NetworkManager `wifi.wake-on-wlan: magic` on the
  connection); support is driver/DT-dependent — brcmfmac (AP6212 batches)
  is the plausible path, AIC8800 (newer Wi-Fi 6 batches) is unproven.
  Bench-test suspend→wake on the actual unit; if WoWLAN doesn't earn its
  keep, prefer DPMS-off-when-away (device awake, ~1–2 W) over suspend.
- **Artwork reserve:** the portal keeps a persisted reserve
  (`portal-art-reservoir.json` beside settings) of up to 3,000 unseen
  online pieces, topped up in the background from randomised provider
  batches. *Fetch fresh pieces now* in the remote console (or Settings →
  Art pool info) shows the live count.

## Updating

- **Portal in-app:** Settings → System → Updates defaults to GitHub
  Releases. Use **Use GitHub releases** to reset a custom URL. Select *Check now*,
  then *Update now* from the popup banner or the Settings button. The apply
  step verifies SHA256, then:
  - **standalone binary:** downloads the matching `linux-<arch>` tarball,
    stages `/opt/wall-portal/releases/v<new>`, flips `releases/current`, and
    the service restarts into it (old release kept for rollback).
  - **source checkout:** copies `portal/` files over the running tree and asks
    for a restart (your `portal.json` registry is preserved).
  - **Kubernetes:** after a one-time deployment of the self-update-capable
    manifest (`git pull && ./deploy/apply.sh`), verified source releases are
    staged on the state PVC and the portal container restarts into the new
    release. The device registry remains in the deployment ConfigMap. The
    selected release persists across pod restarts and subsequent ConfigMap
    deployments; the ConfigMap only seeds a new state volume. Previous
    release directories remain on the PVC for manual recovery; there is no
    automatic rollback if the new release fails to start. If a remote
    password is configured, sign in to the remote console before applying an
    update. Without a password, update controls are LAN-trusted.
- **Legacy flat binary installs** (before the `releases/` layout) need one
  `sudo ./install.sh` from the new tarball; self-update works after that.
- **Cluster test stack:** `./deploy/apply.sh` from the repo root, or
  `kubectl rollout restart deploy/kiosk-sim -n kiosk-test` after a
  ConfigMap update.

## Data & config to preserve across updates

- `portal/portal.json` — device registry (tracked copy has placeholder
  IPs/serials; your real one is `portal.local.json`, gitignored). On a
  systemd install it lives at `/opt/wall-portal/portal.json`; in-app updates
  and `install.sh` upgrades both preserve it.
- Server state file (`portal-state.json` / `/state` volume) — settings
- `portal-notes.json` — notes mini-app data
- `portal-art-history.json` — seen-artwork history (prevents repeats)
- `portal-art-reservoir.json` — unseen online artwork reserve
- `art/` — your photos (never in the bundle)
- `electron/config.json` — local shell config (gitignored, not in bundles)
