# Blood NAS OS — scoping for a fresh start instead of OMV

Status: **scoping only (2026-12-26). The NAS was not touched** — it is in a
bad state; everything below is local-repo + web research. Phase 0 (read-only
disk/k3s inventory) is blocked until the NAS is healthy enough to inspect.

Question: instead of reinstalling OpenMediaVault, start fresh with a full
custom Linux NAS distro whose control plane is written in Blood — mega
lightweight/fast, for disk + k3s management.

## 1. Yes — the embedded one already started here

Two halves already exist, neither is a NAS yet:

| Piece | Where | What it proves |
|---|---|---|
| **Blood OS (panel appliance)** | `~/repos/Personal/bloodos/` (own repo; `buildroot/` is gitignored inside it) | Buildroot 2026.11, kernel 6.18.70, glibc (Blood needs glibc, not musl), Mesa/Panfrost + Cage, **BusyBox init** (`BR2_INIT_BUSYBOX`), A/B GPT (`boot` FAT32 + `rootfs_a/b` 700M + `data`), `wallfish-os-update` (inactive slot only) + `wallfish-app-update` (atomic flip + 6s rollback), zero baked-in creds + `/onboard`, **96 MB RAM used after boot** on the Radxa ZERO 3W. Defconfig: `bloodos_radxa_zero3w_defconfig` (98 lines). |
| **Blood services** | this repo `native/server/` (~153 KB) + `native/panel/` (~217 KB) | The pattern that matters: `main.blood` is a ~20-line orchestrator over a **C host FFI** (`extern service ServerHost` → `wf_srv_start/tick/stop`). Blood owns state/API; C does the hard system work. Already running in production on k3s (`deploy/k8s/base.yaml`: Blood server + Mosquitto, 1 Gi PVC). |

Gaps vs a NAS: ARM64/RK3566 only (no x86_64 defconfig, no SATA/NVMe-tuned
kernel config), BusyBox init (k3s/containerd/Samba expect systemd),
no storage stack at all (no ZFS/btrfs/mdadm/mergerfs/SnapRAID, no Samba/NFS,
no smartd, no Avahi), no installer for a separate OS disk.

## 2. What is already out there (2026 landscape)

| Candidate | Base | Weight | Storage | k8s | Verdict for us |
|---|---|---|---|---|---|
| **OpenMediaVault 8** | Debian 13, SaltStack config mgmt, PHP/Workbench UI | Light; ~1 GB RAM class | mdadm/LVM/ext4 default; ZFS, mergerfs, SnapRAID via **third-party omv-extras** | None (Docker via Compose plugin) | Mature and free, but mutable Debian + Salt drift + plugin fragility is exactly what a fresh start wants to avoid. Good reference for feature checklist, bad foundation to extend. |
| **TrueNAS SCALE** | Debian + OpenZFS, k3s-based apps | Heavy; ZFS ARC pressure on small RAM | ZFS-only (same-size vdevs) | k3s underneath apps | Best integrity story, worst fit for "mega efficient" on modest hardware. |
| **CasaOS → ZimaOS** | CasaOS last stable Dec 2024 (stalled); ZimaOS is IceWhale's full OS on their own Buildroot fork | Light | Shallow RAID handling; Docker-first | Docker, not k8s | Nice UI, shallow storage/VM. Interesting precedent: a NAS OS *can* be Buildroot-based (ZimaOS ships containerd from a Buildroot fork). |
| **Umbrel / HexOS** | Debian (Umbrel, standalone A/B) / TrueNAS-based (HexOS) | Light–medium | Not disk/RAID managers | No | App-store polish, not NAS storage management. |
| **Cockpit (+ modules)** | Any systemd distro; on-demand web UI | Very light when idle | LVM/RAID basics; no ZFS/SnapRAID UI | No | Not an OS — but the right lesson: management UI should cost ~nothing at idle and die between visits. |
| **Talos Linux** | Immutable, API-only (no shell/SSH), upstream k8s + etcd | 999 MB disk (smallest measured), but **2 GB RAM floor** | None (no ZFS/Samba/host storage) | Built-in, all of it | Excellent k8s node OS, wrong shape for a NAS: no host storage services at all, slowest to pod-serving (~108 s) in 2026 benchmarks. |
| **Flatcar** | Immutable systemd, A/B `/usr`, sysextensions | 2.0 GB disk, **1 GB RAM floor** (k3s sysext) | Host's own problem | k3s as a downloadable sysext (37 s to pod) | The "buy the OS, build extensions" option: A/B updates + systemd-sysext already solved upstream. Auto-update reboots must be tamed (locksmith/FleetLock). |
| **Fedora CoreOS / Leap Micro / Kairos** | Immutable + Ignition/Combustion, k3s installed on top | 3.6 GB / 4.6 GB / 2.8 GB; Leap fastest to pod (~29 s) | Host's own problem | k3s via installer or baked-in (Kairos, ~1 minor lag) | All viable k3s hosts; none do NAS storage. Zincati/`transactional-update` auto-reboot defaults are single-node hazards. |

The Oct 2026 ComputingForGeeks benchmark (6 minimal k8s OSes, identical
workloads) is the number to internalise: **every node idled at
1,050–1,123 MB RAM — Kubernetes itself is most of that; the OS underneath
barely registers.** A Blood OS does not shrink k3s. It shrinks everything
*around* k3s (vs OMV's ~1 GB before any workload, vs TrueNAS's several GB),
and it makes the NAS core survive independently of the cluster.

## 3. Proposed shape: Blood control plane, boring daemons, pluggable storage

Design rule borrowed from Wallfish (ADR 0008 + `blood-appliance.md`): Blood
owns state, API and orchestration; kernel/C daemons do data moving; a thin
C host layer bridges them. And the NAS core must **not live inside k3s** —
if the cluster dies, shares stay up.

```
┌──────────────────────────────────────────────────────────────┐
│ blood-nasd  (Blood, unprivileged)                            │
│  HTTP API /api/v1/{disks,pools,shares,users,k3s,system}      │
│  SSE /api/events · job queue · bsqlite inventory · web UI    │
├──────────────────────────────────────────────────────────────┤
│ blood-hostd (C host, root, unix-socket, argv allowlist)     │
│  lsblk/smartctl -j · zpool/mdadm/btrfs/mergerfs/snapraid ·   │
│  smbcontrol/testparm · exportfs · k3s binary swaps           │
├──────────────────────────────────────────────────────────────┤
│ Daemons it merely configures: samba, kernel NFS, avahi/     │
│ ws-discovery, smartd, sshd          ·  k3s + containerd     │
├──────────────────────────────────────────────────────────────┤
│ Kernel LTS · systemd · A/B rootfs · /data (OS+inventory)     │
│ separate from data disks / pool                              │
└──────────────────────────────────────────────────────────────┘
```

Key decisions baked into that sketch:

- **Privilege separation.** `blood-nasd` never runs as root and never builds
  shell strings. A small root helper accepts argv-array requests over a
  unix socket (allowlisted verbs only). This replaces OMV's root
  webserver-drives-Salt model and is the main security upgrade.
- **Jobs, not requests, for slow ops.** Pool create/scrub/replace, SnapRAID
  sync, k3s upgrade = queued jobs with SSE progress + cancellable state —
  same pattern as `wallfish-os-update` and the portal state machine.
- **Storage behind one interface, backends pluggable.** Blood talks to a
  `StorageHost` FFI with ops like `disks.list`, `pool.create/resize/scrub`,
  `share.publish`. v1 implements the backend the actual disks justify:
  - *OpenZFS* — checksums, snapshots, scrub/replication; needs same-size
    vdevs, ARC tuning (`arc_max`), and an out-of-tree kernel module.
  - *mergerfs + SnapRAID* — mixed drive sizes, spin-down-friendly, cheap
    1–2-drive parity; parity is point-in-time (files changed since last
    sync are unprotected), no per-file checksums on read.
  - *btrfs RAID1/10* — mainline, subvolumes/snapshots, mixed sizes OK in
    RAID1; avoid RAID5/6.
  - *mdadm + LVM + ext4/xfs* — boring default.
  Do not pick until Phase 0 inventory (drive sizes/counts) is known.
- **k3s on its own disk partition, managed not embedded.** OS SSD/NVMe
  holds OS + `kine` SQLite state + containerd images + local-path PVs.
  Data pool exports over NFS for RWX/media PVs. Blood pins a k3s version
  (vendored binary + sha256, like the wallfish app updater), renders
  `config.yaml`, reads `kubectl get … -o json` for UI, and drives
  scale/restart/upgrade jobs. No pod exec, no shell in v1. systemd
  `MemoryMax`/`CPUQuota` caps keep a runaway cluster from starving Samba.
  Existing `deploy/k8s/base.yaml` (wallfish + mosquitto) is the first
  workload to onboard.
- **Shares are generated config.** Users/groups, POSIX ACLs; Blood renders
  Samba fragments + NFS exports + `testparm` validation, then reloads.
  SFTP via OpenSSH internal-sftp only. WS-Discovery/Avahi for LAN browsing.
- **Updates reuse the two proven Wallfish mechanisms**, separately:
  OS = A/B inactive-slot write + readback sha256 + boot-count rollback;
  `blood-nasd` app = atomic symlink flip + health-check rollback;
  k3s = pinned binary swap + previous retained.
- **TLS honestly.** Blood's TLS/crypto is pre-alpha and unaudited
  (own ADR 0008 caveat, still true at 0.0.22). Terminate TLS in the C host
  (OpenSSL, as `wallfish-server` already does) or in front of it; LAN-only
  default, session tokens scoped by capability.

### Efficiency budget (targets, not promises)

| State | RAM | Notes |
|---|---|---|
| OS + sshd + smartd + avahi + samba idle + blood-nasd | ~250–400 MB | vs OMV ~1 GB before workloads; bloodos panel image idles at 96 MB total |
| + k3s idle (1 test pod) | ~1.0–1.2 GB total | Benchmark floor for *every* k8s OS; budgets below this are fiction |
| Disk | 2×700 MB rootfs (Buildroot path) | Debian path: 3–5 GB — the price of free security updates |
| Boot to shares / to first pod | <10 s / ~30–40 s | Flatcar/Leap-class numbers; Talos-class 108 s is what we avoid by using k3s+SQLite |
| Power | spin-down data disks when idle | Requires k3s/containerd/journal kept off the spinning pool; ZFS scrubs scheduled awake |

## 4. The one real fork: how the OS itself is built

| Base | Wins | Costs | When |
|---|---|---|---|
| **A. Debian 13 minimal + Blood services (phase 1)** | apt security updates, ZFS/Samba/k3s support for free, fastest to a working NAS on a VM | Mutable rootfs, 3–5 GB, drift | **Start here.** Prove `blood-nasd` + storage backend against loop-file disks in a VM; OMV disk untouched as rollback. |
| **B. Buildroot x86_64 (reuse bloodos machinery)** | 700 MB A/B image, reproducible, matches the Radxa appliance | You become the distro: packaging/patching ZFS, Samba, NFS utils, smartmontools, k3s, containerd in Buildroot is a permanent treadmill (your own ranking: custom embedded Linux = 9/10 difficulty) | Phase 2, only after the Blood API is stable on A |
| **C. Flatcar + Blood/k3s sysextensions** | Upstream A/B OTA, systemd, k3s sysext already exists (1 GB RAM floor) | Sysext packaging discipline; Flatcar update-engine defaults; no ZFS in base | Timeboxed spike if B's packaging bill looks too large |

Recommendation: **A → decision gate → B or C.** Fresh control plane
immediately; fresh OS image only once the control plane has earned it.
That is the same staged discipline that worked for the panel
(Blood on Debian first, Buildroot step 5 — ADR 0008).

## 5. Phases

0. **Inventory (blocked — NAS not touched):** read-only `lsblk -J`,
   `smartctl --scan -j`, `zpool/mdadm/btrfs` status, `kubectl get nodes,pods`,
   drive sizes/counts, OS-disk vs data-disk split. Output decides §3 backend.
1. **Blood NAS core on Debian/VM:** `blood-nasd` + `blood-hostd` FFI for
   disks, one storage backend, shares (Samba+NFS), users, SMART events,
   web UI + onboarding (reuse wallfish `/onboard` flow, zero baked creds).
2. **k3s module:** pinned install/upgrade/rollback, node/pod/deploy UI from
   `kubectl -o json`, onboard `deploy/k8s/base.yaml`, resource caps.
3. **OS image:** x86_64 defconfig (Buildroot) or sysext set (Flatcar),
   A/B + `bloodos-update`, USB installer writing a *separate* OS disk,
   ESP `/provision/` drop-in like the Radxa image. Never overwrite the
   running rootfs (flashing checklist applies verbatim).
4. **Hardening:** authz scopes, TLS, config backup/export of the inventory
   DB, scrub/SMART alert schedules, 7-day unattended soak.
5. **Cutover:** migrate shares/users/workloads workload-by-workload;
   old OMV disk kept intact until the new NAS survives a week.

## 6. Risks, stated plainly

- **Blood is pre-alpha** (0.0.22 current; breaking changes before 1.0,
  pinned compiler archive required — ADR 0008). Expect the C host layer
  to be ~70% of the code, as in Wallfish (`main.blood` is 20 lines).
  Budget for FFI, not for magic.
- **Buildroot NAS packaging is forever.** Every Samba/ZFS/kernel CVE is
  your release process. Debian (phase 1) or Flatcar (option C) exists
  precisely to defer that bill until it is worth paying.
- **k3s eats the efficiency win.** If the goal is *minimum idle watts*,
  the honest alternative is containerd + Blood orchestration for single
  apps (~100s of MB) with k3s optional. Say so before building, not after.
- **Spin-down vs ZFS/k3s writes conflict.** Solved by disk separation
  (above), but scrub/parity-sync windows must be scheduled awake.
- **Data safety is not a Blood feature.** Parity/scrub correctness comes
  from ZFS/SnapRAID/mdadm underneath; Blood only schedules and reports.
  No backend ships until it passes loop-file + spare-disk failure tests.

## 7. Open decisions (block Phase 1 design, not this scoping)

1. Target hardware: existing NAS box (CPU/RAM/drive bays) vs new mini-PC —
   needs Phase-0 inventory once the NAS is touchable again.
2. Storage backend prior: ZFS (uniform disks/integrity) vs
   mergerfs+SnapRAID (mixed disks/spin-down)?
3. Base: Debian-first (recommended) vs straight to Buildroot x86_64?

Sources: local `bloodos` defconfig/genimage + `docs/blood-appliance.md`,
`docs/research-log.md` (2026-12-24 Blood OS entries); ComputingForGeeks
Oct 2026 minimal-k8s-OS benchmark; Umbrel/ZimaOS/CasaOS comparisons;
OMV 8 plugin docs; k3s resource-profiling docs.

## 8. Appendix (2026-12-26): the other "Blood OS" projects

Not to be confused with our Radxa Linux-plus-Blood-apps image. Five
independent projects appeared 2026-12-23…25 — within 72 h of Blood
0.0.19 (2026-12-22) — all x86_64, all single-author, 0–3 stars. Verified
against READMEs/trees/API on 2026-12-26 (.blood bytes counted from trees):

| Project | Linux? | Scale | Networking | Storage | Isolation | HW |
|---|---|---|---|---|---|---|
| **theoparis/blood-os** (dev branch) | No — microkernel bring-up; loads 2 static musl `ET_EXEC` tasks at fixed addrs, PIT preempts between them | 25 files, 10 `.blood` (20 KB), 4 commits; needs **forked compiler** (`theoparis/blood` staging) + Zig | None | None | CR3/task, but RWX segments, shared kernel stack, no `mmap`/`brk`/page-fault handling | QEMU serial only |
| **jrcichra/blood-os** | No — own BIOS bootloader (no GRUB/UEFI), ring-3 programs | 329 `.blood` (5.5 MB), 78 commits in 3 days; **explicitly AI-orchestrated** (Claude Opus + Qwen agents) | Own TCP/IP + TLS 1.2 client; browser `get https://…` works in QEMU user-net; JS subset off by default | FS persists to a **16 MiB** disk image; refuses non-empty disks | Handle generations, shell grants, `NEVER_WRITE` kernel files | QEMU only, stated "not on real hardware"; 128 MiB RAM, 1 CPU, ~4 MiB/program |
| **rezk2ll/blood-os** | No — boot sector to browser, release zip + web demo | 148 `.blood` (~1 MB), 178 commits | Own stack (`net/stack+wire`), HTTPS via Blood `tls` (TLS 1.3 only, unaudited) | `vein` FS survives power-cut mid-write; IDE disk in QEMU | **Single address space** — "Blood checks bounds and ownership, that is all the isolation there is" | QEMU legacy BIOS, IDE+e1000+AC97; CPU-rendered 60 fps @1280×800 (30–45 @FHD/4 windows) |
| **Ajinkgupta/bloodos** | No — own kernel (~130 KB claimed), BIOS+UEFI/Limine | 78 `.blood` (279 KB), 7 commits, v0.2.0 | `netd` service (only holder of `net.raw`): DHCP/ARP/IPv4/TCP, `net serve 8080`; **IPv4-only, no UDP/fragments, 24 conns** | Dual-slot checksummed files, random-power-cut crash-tested — but **≤96 files × 128 KiB ≈ 12 MiB**, VirtIO-legacy only | Best of the five: kernel-held capability masks, quotas, per-connection allowlists checked by kernel; init restarts `netd` | QEMU; 1 CPU, 32 procs, no kernel heap, no IOMMU |
| **zaneenders/blood-os** | **Yes** — Wayland compositor + PAM greeter + Rex terminal + Blood Shell on an existing Linux (glibc≥2.36, GBM/EGL/libinput), integrates via host `nmcli`/`bluetoothctl`/`busctl` | 333 `.blood` (2.4 MB), 10 commits | Tailnet/WireGuard helper; host networking | Host Linux filesystems (not its problem) | Host Linux user/PAM model | Real Linux desktops (native VT/DRM + nested modes) |

Also seen 2026-12-26: `prudhvi-mallavarapu/blood-tv-os` (created today,
137 KB — media-appliance shell, watch only); `trifon-getsov/blood-os`
and `qwertystars/bloodos` are empty.

**Common threads that matter for a NAS:**

- **Every bare-metal project hacks around a missing upstream target.**
  Blood has no supported freestanding/`none` target (anomalyco/blood#3502
  still open, filed by theoparis): they fork the compiler, emit LLVM IR
  and strip the hosted runtime (`bloodc.py` rewrites TLS/red-zone/SSE),
  link Blood as a Linux static lib against a C shim allocator, or emit
  asm from a host tool. Every Blood release breaks them by design.
- **Storage is toy-scale everywhere** (12–16 MiB images): no AHCI/NVMe
  real-hardware drivers, no RAID/parity, no SMART, no hotplug, no
  snapshots. NAS duty is exactly those things.
- **No SMB/NFS anywhere**, and nobody should write SMB2/3 from scratch
  for a home NAS when Samba exists. TCP stacks are IPv4, TLS-1.3-client,
  unaudited — same caveat as hosted Blood, minus the OS around them.
- **k3s cannot run on any of them**: Go binaries need the full Linux
  ABI (`mmap`/`brk`, dynamic loading, cgroups, namespaces) that even
  theoparis's loader lists as open work. The §3 requirement alone
  eliminates the bare-metal route.
- **None target ARM** — so no Raspberry Pi 5 path through these kernels.
  The Pi-class path is hosted Blood on Linux ARM64, which is what our
  Radxa image already proves (Cortex-A55; Pi 5's A76 is strictly easier).

**What is worth stealing (Linux route, §3):** Ajinkgupta's `netd`
capability pattern — one privileged service, kernel/host-checked
per-request allowlists — validates the `blood-hostd` argv-allowlist
design; its dual-slot power-cut-tested file saves are the same idea as
our A/B updates. zaneenders independently validates "Blood app drives
host Linux tools (`nmcli`, PAM, DRM/KMS)" as the pragmatic shape.
Everything else: watch theoparis#3502, revisit bare-metal in years, not
sprints. **Verdict unchanged: no NAS on a bare-metal Blood kernel;
Blood-on-Linux control plane (§3) stands.**
