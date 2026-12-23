# Pure Blood appliance — design review and challenge plan

Recorded 2026-12-23 from the recovery-session review (pasted notes).
Decision: [ADR 0008](decisions/0008-blood-appliance-language.md).
Companions: research-log.md → "Blood scoping" (v0.0.19 fit on this board),
[native-panel-migration.md](native-panel-migration.md) (panel UI renderer
candidates, 2026-12-21), [hardware.md](hardware.md) (bench results, panel
shortlist).

## Intent

A Blood-powered embedded Linux appliance, with Linux responsible for
hardware drivers and the kernel and **all application code — panel UI,
hardware orchestration, services, eventually the backend — written in
Blood**. The goal is a purpose-built commercial-feeling appliance that
boots straight into its own interface. The working Electron
implementation stays available throughout development.

## Direction

| Layer           | Current                     | Long-term target                              |
| --------------- | --------------------------- | --------------------------------------------- |
| OS              | Debian 11 (stock b6)        | Minimal Buildroot Linux                       |
| Kernel          | Rockchip 5.10               | Validated newer kernel                        |
| Display         | Cage / Wayland planned      | Cage / Wayland                               |
| Application     | Electron + TypeScript       | Native Blood UI                               |
| Hardware control| Electron shell              | Blood service                                 |
| Central server  | Bun / TypeScript            | Retain initially                              |
| Updates         | Application deployment      | Independent app updates and OS rollback       |

## Three significant challenges

- **Touch support.** Blood's [current Wayland implementation](https://github.com/anomalyco/blood/blob/v0.0.19/pkg/ui/linux/wayland_linux.c#L505-L524) registers keyboard and pointer input but lacks native multitouch handling. Wallfish already uses two-finger gestures.
- **GPU acceleration.** Blood's `ui` renderer requires Vulkan (wgpu-native). The stock image is GLES-only on the Mali-G52 2EE. We must prove hardware-accelerated rendering on this board.
- **Maturity.** Blood v0.0.19 is pre-alpha with no backwards-compatibility guarantees; its security libraries are unaudited.

## Approach (staged)

1. **Blood on stock Debian** — build a small native client communicating with the existing portal. No flashing required.
2. **Graphics experiment** — test Vulkan, Wayland and touchscreen support from microSD.
3. **Native application** — implement art mode, gestures, controls and display management.
4. **Benchmark against Electron** — measure memory, power consumption, boot time, responsiveness and seven-day stability.
5. **Custom OS** — package the proven application into a minimal, recoverable Linux image.
6. **Full Blood stack** — reconsider migrating the central server once Blood matures.

## Difficulty ranking

| #  | Challenge                                   | Difficulty | Risk     |
| -- | ------------------------------------------- | ---------- | -------- |
| 1  | GPU acceleration on Mali-G52                | 10/10      | Critical |
| 2  | Native multitouch and gesture recognition   | 9/10       | Critical |
| 3  | Custom embedded Linux distribution          | 9/10       | High     |
| 4  | Blood compiler and ecosystem maturity       | 9/10       | High     |
| 5  | Native graphics and glass UI                | 9/10       | High     |
| 6  | Hardware-accelerated multimedia             | 9/10       | High     |
| 7  | Bulletproof OTA updates and rollback        | 8/10       | Critical |
| 8  | Display power management and instant wake   | 8/10       | High     |
| 9  | Replacing browser functionality             | 8/10       | High     |
| 10 | Wi-Fi and Bluetooth reliability             | 8/10       | High     |
| 11 | Secure networking and authentication        | 8/10       | Critical |
| 12 | Offline operation and synchronisation       | 7/10       | Medium   |
| 13 | Audio, microphones and voice assistants    | 7/10       | Medium   |
| 14 | Backend and device integrations             | 6/10       | Medium   |
| 15 | Memory, thermal and power optimisation     | 6/10       | Medium   |

The hardest part overall is establishing how far we can push Blood while
retaining reliable hardware support.

## The hardest problems and their resolutions

### 01 — GPU acceleration on Mali-G52 (10/10, critical)

**The biggest technical uncertainty.** Blood's current Linux renderer
explicitly requests Vulkan through wgpu-native; the stock Debian
installation provides GLES without Vulkan.

| Approach                              | Effort         | Recommendation      |
| ------------------------------------- | -------------- | ------------------- |
| Mesa Panfrost + PanVK                 | Medium–high    | Try first           |
| Implement a Blood GLES rendering backend | Very high    | Serious alternative |
| CPU software rendering                | Low initially  | Development fallback |

Resolution:

- Test a modern Linux graphics stack from microSD (the 6.18 "current"
  image is the candidate — research-log OS landscape).
- Verify the physical GPU with `vulkaninfo`.
- Run Blood's smallest native graphical application.
- Confirm it is using hardware acceleration.
- Benchmark sustained 1080p rendering.
- Test suspend, display blanking and GPU recovery.

If Vulkan proves unreliable, seriously consider contributing an OpenGL ES
backend to Blood itself — that would benefit considerably more embedded
Linux hardware.

**Bench verdict (2026-12-24):** Tested live on the Radxa ZERO 3W (Linux
`6.18.70`, Mesa `26.2.8`, Blood `v0.0.19`, `wgpu-native v29`). PanVK on
Mali-G52 (Bifrost v7) exposes Vulkan `1.0.354` behind
`PAN_I_WANT_A_BROKEN_VULKAN_DRIVER=1` and is rejected by `wgpu-native`
(`vulkan found no adapters`, even with `MESA_VK_VERSION_OVERRIDE`);
`wgpu-native`'s GLES path also fails on Mali-G52 (`VERTEX_STORAGE` unsupported
on Panfrost GLES 3.1; no `wl_surface` support). **Direct `wayland-egl` +
`EGL 1.5` + `OpenGL ES 3.1` (Panfrost) from a Blood `0.0.19` binary inside
Cage succeeded at ~62–63 FPS (`1280x720`, `Mali-G52 r1 MC1`)** — full record in
[research-log.md](research-log.md). Target **Wayland-EGL + OpenGL ES 3.1** for
the native Blood app framework on RK3566.

### 02 — Native multitouch and gesture recognition (9/10, critical)

A concrete gap in Blood's current implementation: the [Linux Wayland
backend](https://github.com/anomalyco/blood/blob/v0.0.19/pkg/ui/linux/wayland_linux.c#L505-L524) registers pointer and keyboard capabilities;
native Wayland touch handling is missing there. Wallfish needs
single-finger interaction, two-finger taps, multi-finger swipes,
dragging, long presses, touch cancellation, wake on touch and on-screen
keyboard interaction.

Resolution — extend Blood's Linux platform integration to support
`wl_touch`, then implement the gesture recogniser in Blood:

```
USB Touchscreen
       │
Linux HID / evdev
       │
    libinput
       │
 Cage / Wayland
       │
    wl_touch
       │
 Blood input events
       │
 Blood gesture engine
       │
  Wallfish UI
```

Upstream the missing platform functionality to Blood where practical.
**Prioritise proving two independent touch contacts before investing
heavily in the UI.**

### 03 — Custom embedded Linux distribution (9/10, high)

| Approach                                     | Feasibility                    |
| -------------------------------------------- | ------------------------------ |
| Blood applications on existing Debian        | Immediately testable           |
| Blood applications and services on minimal Linux | **Ideal product target**  |
| Blood-based Linux userspace and init system  | Ambitious but achievable in stages |
| Entire kernel and hardware drivers in Blood  | Multi-year research project    |

Preferred architecture:

```
┌──────────────────────────────────────┐
│          Wallfish Native UI          │ Blood
├──────────────────────────────────────┤
│  Gestures · Art · Controls · Voice   │ Blood
├──────────────────────────────────────┤
│  State · Cache · Network · Settings  │ Blood
├──────────────────────────────────────┤
│  Hardware services · Diagnostics     │ Blood
├──────────────────────────────────────┤
│  Wayland · Mesa · Audio · Networking │
├──────────────────────────────────────┤
│         Minimal Linux kernel         │
├──────────────────────────────────────┤
│        Rockchip RK3566 hardware      │
└──────────────────────────────────────┘
```

Resolution — Buildroot-generated minimal image containing:

- Validated Rockchip-compatible kernel
- Required firmware and drivers
- glibc (**not** musl — Blood does not currently support musl)
- Mesa graphics stack
- Cage and Wayland
- Audio support
- Recovery access
- Blood application binaries
- Application supervision

No conventional desktop environment is necessary. The FAQ's Yocto repo
(aidenpearce1918) is docs+CI only — no meta-layer to reuse; Buildroot is
the cheaper path (research-log OS landscape).

### 04 — Blood compiler and ecosystem maturity (9/10, high)

Blood's [v0.0.19 release](https://github.com/anomalyco/blood/releases/tag/v0.0.19)
is its first public pre-alpha. Potential problems: breaking language
changes, compiler regressions, ownership-checker gaps, missing ARM64
functionality, incomplete standard libraries, limited debugging tooling,
changes to the native UI framework. The Cortex-A55 needs explicit
testing because Blood's documented default ARM64 CPU targets are newer.

Resolution:

- Pin an exact compiler release.
- Test `BLOOD_CPU=generic` (the linux-arm64 "generic" archive — already
  confirmed to fit this board, research-log).
- Maintain reproducible Linux ARM64 builds; keep a known-working compiler
  archive.
- Isolate platform-specific functionality.
- Run application tests against new compiler releases before upgrading.
- Contribute fixes upstream where practical.

Treat Blood development as part of the project itself.

### 05 — Native graphics and glass UI (9/10, high)

The current interface benefits enormously from Chromium's rendering. A
native implementation must reproduce background blur, frosted glass,
transparency, shadows, smooth scrolling, font rendering, image
transitions, responsive layouts and gesture-driven animations — making
those effects affordable on the Mali-G52. Blood already includes useful
primitives (glass, frost, gradients, shadows, motion).

Resolution — a reusable Wallfish component library in Blood:

```
wallfish-ui/
├── theme
├── typography
├── glass
├── animations
├── gestures
├── navigation
├── keyboard
├── components
└── accessibility
```

Use cached or downsampled background blur, texture reuse, image
preloading and event-driven rendering. A static art display should
perform almost no continuous rendering work. The effect/caching work is
shared with the panel migration review (Sol review: decouple sheet blur
from the edge effect; compare a cached/downsampled blurred artwork copy
against live blur).

### 06 — Hardware-accelerated multimedia (9/10, high)

The RK3566 has dedicated video hardware, but accessing it reliably from
a new language is challenging. Eventual needs: video art, live security
cameras, smooth transitions, audio playback, voice interactions.

Resolution — initially use existing native multimedia libraries through
Blood-compatible bindings:

| Function          | Candidate                        |
| ----------------- | -------------------------------- |
| Video decoding    | Rockchip MPP                     |
| Multimedia pipeline | GStreamer                      |
| Image processing  | Blood libraries or native codecs |
| Audio             | ALSA / PipeWire                  |
| Camera streams    | NAS-side go2rtc                  |
| Speech processing | NAS-side Whisper                 |

Potential conflict: the best GPU driver configuration may differ from the
best hardware video decoder configuration. **Both need testing together
on the same OS image.** (The vendor 6.1 image keeps the VPU; the 6.18
panvk path is the Vulkan candidate — the tension is real.)

### 07 — Bulletproof OTA updates and rollback (8/10, critical)

The December flashing experience makes this particularly important:
**we should never need to overwrite a running root filesystem again.**
Design the production appliance around A/B system partitions:

```
32 GB eMMC
┌─────────────────────────┐
│ Bootloader / recovery   │
├─────────────────────────┤
│ System A                │ Active
├─────────────────────────┤
│ System B                │ Update target
├─────────────────────────┤
│ Persistent settings     │
├─────────────────────────┤
│ Art / media cache       │
└─────────────────────────┘
```

An OS update would:

1. Download a signed image.
2. Verify authenticity and integrity.
3. Write the inactive system partition.
4. Boot the new system provisionally.
5. Validate graphics, networking and application startup.
6. Commit the successful boot.
7. Automatically roll back following failed boot attempts.

Use established components such as RAUC and U-Boot boot counting where
supported. Application updates get their own rollback mechanism,
independent of OS updates.

### 08 — Display power management and instant wake (8/10, high)

Deceptively difficult: the selected JEESTON display reportedly lacks
both DDC/CI and HDMI-CEC, so the panel cannot be commanded over HDMI
(seller-confirmed 2026-12-21). The board side is constrained too:
`dw-hdmi` rejects DDC/CI multi-byte transfers, the I2C5 reroute overlay
is pending, and stock Cage lacks `zwlr_output_power_manager_v1` (open
PR).

Resolution — treat **signal loss as the control channel**:

- Blank via DPMS/output-off → HDMI signal lost → the panel claims black
  with auto-wake on signal return (seller follow-up 2026-12-22;
  seller-grade evidence, bench-verify).
- AC path: smart plug (or wall switch) cuts and restores power → claimed
  auto-on with no power button. Gives scheduling and a last-resort reset.
- Bench criteria already locked in hardware.md: 120 s output-off →
  backlight fully dark, ≤1 W, wake ≤5 s, 10/10 cycles; or AC-loss auto-on
  ×5 with settings retained. The Dell P2424HT (known-good DDC/CI) stays
  the reference monitor for display-control self-tests.
- For the Blood appliance: a display-power service owns the
  signal-loss/DPMS sequence and the smart-plug API; touch wake rides on
  the `wl_touch` work from challenge 02. "Instant wake" is a panel
  behaviour to measure, not a protocol to implement.

### 09 — Replacing browser functionality (8/10, high)

Maps/AI flows and several mini-apps depend on browser sessions and
popups. Resolution: keep the browser remote and the browser mini-apps
available during migration (the parity list in
[native-panel-migration.md](native-panel-migration.md)); decide system
browser vs. an isolated on-demand web view before retiring Electron; no
cookie-migration assumptions.

### 10 — Wi-Fi and Bluetooth reliability (8/10, high)

Wi-Fi 6 (AIC8800D80) is confirmed working on the vendor 6.1 image
(~80 Mbit/s on Myrtle 5G, bench results). Bluetooth `hci0` fails
firmware init on stock 5.10 — retest on the newer image;
keep-power-in-suspend is already in DT. Wi-Fi config and SSH keys are
part of every flash backup (flashing checklist).

### 11 — Secure networking and authentication (8/10, critical)

Terminate TLS in front of the portal (Blood's TLS/crypto unaudited);
scope auth by capability (the remote password currently gates only parts
of the API — Sol review); bake SSH keys and netplan config into every
image; change default credentials on first login.

### 12 — Offline operation and synchronisation (7/10, medium)

Central server primary with embedded fallback ([ADR 0006](decisions/0006-central-server-primary.md))
— the offline fallback is still unimplemented. Cached art/state during
disconnects and last-good/next-image handling are already in the
migration parity list; reconnect/resume recovery ships with the
appliance shell.

### 13 — Audio, microphones and voice assistants (7/10, medium)

NAS-side go2rtc (cameras) and Whisper (speech) keep heavy media off the
board; on-device audio via ALSA bindings; scope push-to-talk/transcription
and the OSK explicitly before promising voice.

### 14 — Backend and device integrations (6/10, medium)

The Bun/TypeScript portal and adapters (MQTT, LIFX, WF-RAC, weather,
news) remain the service contract initially; Blood's `http`/`grpc`/
`jsonrpc` + `bsqlite` cover the appliance client side. Revisit migrating
the central server only once Blood matures (approach step 6).

### 15 — Memory, thermal and power optimisation (6/10, medium)

4 GB RAM and 4×A55@1.8 GHz sustained 76 °C with no throttling on the
bench — headroom exists. Event-driven rendering (a static art display
does almost no continuous GPU work); measure total process-tree PSS,
idle CPU and watts at the migration doc's gates (≥30% lower panel PSS,
no idle-power or input regression).

## Relationship to the panel migration review

[native-panel-migration.md](native-panel-migration.md) (2026-12-21)
evaluated Slint, Qt Quick, Tauri 2, WPE WebKit and Rune as **panel UI
renderer** replacements, with Electron as the fallback until a candidate
passes the hardware and rollback gates. Blood was not in that matrix —
it arrived a day later (v0.0.19, 2026-12-22) and is recorded here as the
**appliance platform** candidate: if approach steps 1–4 pass, `blood ui`
enters that milestone structure as the native candidate. Rune (same
author, anomalyco) stays the gated experiment it was recorded as; the
shared risk — Vulkan-first rendering on Mali-G52/PanVK — is exactly
challenge 01 above.
