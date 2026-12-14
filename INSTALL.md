# Installing WallFish on a new device

Two supported shapes: **thin client** (Electron shell on the device, portal
server centrally on the cluster) and **standalone** (Electron + embedded
portal server on the same device). Pick after the first smoke test.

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

## Updating

- **In-app:** Settings → Updates → set the manifest URL (a release publish
  provides one: `https://github.com/PylotLight/wallfish/releases/latest/download/manifest.json`,
  or serve `dist/manifest.json` + tarball from any static host), *Check now*,
  then *Update now* from the popup banner or the Settings button. The apply
  step verifies SHA256, then:
  - **standalone binary:** downloads the matching `linux-<arch>` tarball,
    stages `/opt/wall-portal/releases/v<new>`, flips `releases/current`, and
    the service restarts into it (old release kept for rollback).
  - **source checkout:** copies `portal/` files over the running tree and asks
    for a restart (your `portal.json` registry is preserved).
  - **Kubernetes:** refuses and tells you to update on the server — the pod's
    ConfigMap is read-only (`git pull && ./deploy/apply.sh`).
- **Legacy flat binary installs** (before the `releases/` layout) need one
  `sudo ./install.sh` from the new tarball; self-update works after that.
- **Full bundle (including Electron shell):** copy a new tarball over,
  restart the shell/service. Electron shell updates cannot hot-swap
  themselves — hence the restart.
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
- `art/` — your photos (never in the bundle)
- `electron/config.json` — local shell config (gitignored, not in bundles)
