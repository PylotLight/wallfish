# Installing Wall Portal on a new device

Two supported shapes: **thin client** (Electron shell on the device, portal
server centrally on the cluster) and **standalone** (Electron + embedded
portal server on the same device). Pick after the first smoke test.

## Option 0 — Linux appliance package (server binary + systemd)

From a [GitHub Release](https://github.com/PylotLight/wall-portal/releases)
(`wall-portal-v<X.Y.Z>-linux-x64.tar.gz` or `-linux-arm64.tar.gz`), or build
one locally with `./scripts/package-linux.sh`:

```bash
tar -xzf wall-portal-v*.tar.gz && cd wall-portal-v*
sudo ./install.sh
# → http://<this-host>:8099, service: wall-portal (journalctl -u wall-portal)
```

Installs the AOT server binary to `/opt/wall-portal` (`portal/` web assets
beside it), state + art to `/var/lib/wall-portal`, and enables the systemd
unit. Upgrades replace binary/assets only — your `portal.json` registry and
`/var/lib/wall-portal` state are preserved. Point an Electron shell (below)
or any browser at the URL to use it as a panel.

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

# Option A — thin client against the cluster portal:
PORTAL_URL=http://192.168.1.10:8099 bun run start:windowed

# Option B — standalone (embedded server on this device, needs Mosquitto reachable):
WALL_EMBEDDED_SERVER=1 MQTT_HOST=192.168.1.10 bun run start:windowed
```

## Appliance install (Surface Book rig / Radxa)

Follow the OS-specific path first —
[`docs/surface-book-test-rig.md`](docs/surface-book-test-rig.md) for the
Surface Book, [`electron/README.md`](electron/README.md) for
Armbian+Cage on Radxa — then autostart Electron via tty1 autologin +
Cage as documented there. The portal server in embedded mode stays a
folder (`portal/`) next to `electron/`; no Python anywhere.

## Updating

- **In-app:** Settings → Updates → set the manifest URL (a release publish
  provides one: `https://github.com/PylotLight/wall-portal/releases/latest/download/manifest.json`,
  or serve `dist/manifest.json` + tarball from any static host), *Check now*,
  then *Update now* from the popup banner. The apply step verifies the bundle
  SHA256, copies updated portal files (your `portal.json` registry is
  preserved), and flags that a restart is needed to run them. This path is
  for source installs; binary installs update by re-running the new
  tarball's `install.sh` and restarting the service.
- **Full bundle (including Electron shell):** copy a new tarball over,
  restart the shell/service. Electron shell updates cannot hot-swap
  themselves — hence the restart.
- **Cluster test stack:** `./deploy/apply.sh` from the repo root, or
  `kubectl rollout restart deploy/kiosk-sim -n kiosk-test` after a
  ConfigMap update.

## Data & config to preserve across updates

- `portal/portal.json` — device registry (tracked copy has placeholder
  IPs/serials; your real one is `portal.local.json`, gitignored. In-app
  updates and `install.sh` upgrades both preserve the live registry)
- Server state file (`portal-state.json` / `/state` volume) — settings
- `portal-notes.json` — notes mini-app data
- `art/` — your photos (never in the bundle)
- `electron/config.json` — local shell config (gitignored, not in bundles)
