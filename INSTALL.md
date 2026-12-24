# Installing WallFish (v0.3.0 — Native Blood 0.0.21)

Two supported shapes: **thin client** (`wallfish-panel` on the screen pointing at a central `wallfish-server` on your NAS) and **standalone appliance** (both binaries on the Radxa ZERO 3W Blood OS image).

## 1. Linux Panel App (Surface Book 1 / x64 or ARM64 Wayland desktop)

### Upgrade in place from Electron v0.2.x (Surface Book)

If the Surface Book already runs `~/.local/share/wallfish/wallfish` (`v0.2.26`), trigger **Check Panel Update → Apply** from the existing portal (or `?remote=1`) once `v0.3.0` is published on GitHub Releases. The native Blood tarball (`~220 KB`) is drop-in compatible with the existing launcher (`exit 75`).

### Direct install or SSH deploy

```bash
# From GitHub Releases (pick linux-x64 for Surface Book or linux-arm64 for SBC):
curl -fsSL https://github.com/PylotLight/wallfish/releases/latest/download/wallfish-shell-v0.3.0-linux-x64.tar.gz | tar -xz
bash wallfish-shell-v0.3.0-linux-x64/install.sh http://192.168.1.10:8099
"$HOME/.local/share/wallfish/wallfish"
```

Or push directly from your dev machine:

```bash
bash scripts/surface-book-deploy.sh <user@surfacebook> http://192.168.1.10:8099
```

Runtime dependencies on desktop Linux: standard Wayland + EGL + OpenGL ES 3 + FreeType + OpenSSL 3 + DejaVu fonts (already present on Fedora Workstation, Omarchy/Hyprland, and Ubuntu/Debian desktops). No Electron, Chromium, Bun, or Node.js.

- Portal URL is saved in `~/.config/wallfish/portal-url` (or `PORTAL_URL` env).
- Optional display hooks (`WALL_BLANK_CMD`, `WALL_UNBLANK_CMD`, `WALL_DIM_CMD`) live in `~/.config/wallfish/display.env`.
- Manual rollback: `ln -sfnT v<old> ~/.local/share/wallfish/releases/current`.

## 2. Linux Portal Server Appliance (x64 or ARM64 systemd)

```bash
curl -fsSL https://github.com/PylotLight/wallfish/releases/latest/download/wall-portal-v0.3.0-linux-x64.tar.gz | tar -xz
cd wall-portal-v0.3.0-linux-x64
sudo ./install.sh
# -> http://<this-host>:8099 (Remote Console) and /onboard
```

Installs the native Blood server under `/opt/wall-portal/releases/v<ver>/`, preserves your device registry at `/opt/wall-portal/portal.json`, keeps state/cache in `/var/lib/wall-portal`, and reads optional overrides (`MQTT_HOST`, `PORT`, `WALL_UPDATE_URL`) from `/etc/wall-portal/env`.

## 3. Radxa ZERO 3W Blood OS Image (microSD A/B Appliance)

Flash the verified Buildroot `sdcard.img` (`boot` 64M FAT32 + `rootfs_a` 700M + `rootfs_b` 700M + `data` auto-grow) following [`docs/radxa-flashing.md`](docs/radxa-flashing.md):

- **Zero credentials in the image or Git.** On first boot, connect USB-C and open `http://10.77.0.2:8099/onboard` to save Wi-Fi & SSH keys to `/data`, **or** drop `wpa_supplicant.conf` / `authorized_keys` into `/boot/provision/` on the FAT32 `WALLFISHBT` partition before inserting the SD card (auto-imported & deleted on boot).
- **App updates (atomic, with 6s auto-rollback):** `wallfish-app-update <wallfish-panel> <version> [sha256]`
- **OS updates (writes inactive A/B slot only):** `wallfish-os-update <rootfs.ext4> <Image> <dtb> [sha256] --reboot`

## 4. Building from Source

```bash
# Needs Blood v0.0.21 + clang, lld, libwayland-dev, libegl-dev, libgles2-mesa-dev, libfreetype-dev, libssl-dev
(cd native/server && blood build --release -o wallfish-server)
(cd native/panel  && blood build --release -o wallfish-panel)
```
