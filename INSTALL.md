# Installing Wall Portal on a new device

Two supported shapes: **thin client** (Electron shell on the device, portal
server centrally on the cluster) and **standalone** (Electron + embedded
portal server on the same device). Pick after the first smoke test.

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

- **In-app:** Settings → Updates → set the manifest URL (e.g. served from
  the cluster or any static host), *Check now*, then *Update now* from the
  popup banner. The apply step verifies the bundle SHA256, copies updated
  portal files, and flags that a restart is needed to run them.
- **Full bundle (including Electron shell):** copy a new tarball over,
  restart the shell/service. Electron shell updates cannot hot-swap
  themselves — hence the restart.
- **Cluster test stack:** `./deploy/apply.sh` from the repo root, or
  `kubectl rollout restart deploy/kiosk-sim -n kiosk-test` after a
  ConfigMap update.

## Data & config to preserve across updates

- `portal/portal.json` — device registry (apply preserves via server-side
  settings file; bundle updates overwrite it — diff before replacing)
- Server state file (`portal-state.json` / `/state` volume) — settings
- `portal-notes.json` — notes mini-app data
- `art/` — your photos (never in the bundle)
- `electron/config.json` — local shell config (gitignored, not in bundles)
