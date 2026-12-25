# Wallfish — Blood-first architecture and migration design

Status: proposed implementation handoff (2026-12-25). **Do not replace the usable v0.3.0 binaries in-place.** This is a design, not a claim that the rewrite, hardware acceptance, or deployment has happened.

## 1. Decision and evidence

Wallfish is further along than a conventional rewrite: the current release shape is already native, with no Electron or Bun runtime. The two entrypoints, however, are tiny Blood wrappers around large C applications. The next iteration should move application state, policy, protocol and UI composition to Blood while keeping proven kernel, graphics, font, codec and OS seams. It is not a new web shell, generic home-automation server, or custom kernel.

Reviewed source snapshots:

- Wallfish `main` [77c829c](https://github.com/PylotLight/wallfish/tree/77c829cb37b934f9dc499187177fd309b0b7fb7c): [server entry](https://github.com/PylotLight/wallfish/blob/77c829cb37b934f9dc499187177fd309b0b7fb7c/native/server/main.blood), [server core](https://github.com/PylotLight/wallfish/blob/77c829cb37b934f9dc499187177fd309b0b7fb7c/native/server/server_core.c), [panel host](https://github.com/PylotLight/wallfish/blob/77c829cb37b934f9dc499187177fd309b0b7fb7c/native/panel/panel_host.c), [renderer](https://github.com/PylotLight/wallfish/blob/77c829cb37b934f9dc499187177fd309b0b7fb7c/native/panel/panel_render.c). Compiler v0.0.21 in CI/release, both Linux targets; README binary sizes are reported, not remeasured.
- Historical public [retained-light contract commit](https://github.com/PylotLight/wallfish/commit/69b83ea9a3e5de43efaab9304386a15fd44b10d0) and [last pre-native portal/server.ts](https://github.com/PylotLight/wallfish/blob/93cb299f0298d5d6658707b5afd719f42503b21a/portal/server.ts) are parity references; [current ADR 0003](decisions/0003-server-authoritative-state-machine.md), [ADR 0006](decisions/0006-central-server-primary.md), and [appliance/hardware review](blood-appliance.md) constrain the design. Several historical docs describe Electron/Bun or planned work that the current tree has superseded; do not interpret every roadmap claim as shipped.
- Surffish [9f58c82](https://github.com/PylotLight/Surffish/tree/9f58c827391c423a2626b68e490d47b633cca274/poc/fishkit), [Fish Apps Guide](https://github.com/PylotLight/Surffish/blob/9f58c827391c423a2626b68e490d47b633cca274/poc/fishkit/FISH_APPS_GUIDE.md), [UI kit](https://github.com/PylotLight/Surffish/blob/9f58c827391c423a2626b68e490d47b633cca274/poc/fishkit/kit/ui/README.md), and [build runner](https://github.com/PylotLight/Surffish/blob/9f58c827391c423a2626b68e490d47b633cca274/poc/fishkit/lab.sh). Runner pins Blood 0.0.22, lock resolves ABI/ui at 0d07ddcf89721ce27cff19f8a346029fc0f28937. Surffish's macOS Metal path is not a drop-in replacement for Wallfish EGL. Its guide is useful architecture and component evidence; real-window checks remain separate from headless passes.
- Blood upstream [b0ff5c6](https://github.com/anomalyco/blood/tree/b0ff5c67d0ce809f6d786040f2c195583524096d), [FFI](https://github.com/anomalyco/blood/blob/b0ff5c67d0ce809f6d786040f2c195583524096d/docs/guide/ffi.md), [targets](https://github.com/anomalyco/blood/blob/b0ff5c67d0ce809f6d786040f2c195583524096d/docs/targets.md), [HTTP](https://github.com/anomalyco/blood/tree/b0ff5c67d0ce809f6d786040f2c195583524096d/pkg/http), [UI](https://github.com/anomalyco/blood/blob/b0ff5c67d0ce809f6d786040f2c195583524096d/docs/guide/ui.md). Inspect the exact installed release API before importing any upstream feature; main/dev documentation is not a release ABI guarantee.

**Non-goals:** no upstream renderer fork, no macOS AppKit on the wall panel, no new framework/kernel or replacement of Mosquitto, no direct LIFX device control from panel clients, no expansion into Home Assistant. Keep central server as default; standalone is one deliberately configured authoritative instance, not automatic split-brain failover. Defer media/voice/camera/UI extras until parity.

## 2. Current responsibilities and migration map

| Current source | Behavior | Proposed Blood owner | Native/external adapter retained |
|---|---|---|---|
| `native/server/main.blood`, `server_core.c` | HTTP accept/client threads, JSON config/state, mode/presence/idle, devices/scenes, SSE, API dispatch, remotes | typed `portal_core` reducer, `portal_server` router, clock/events, config/store | process signals/system service, transport shim until upstream HTTP proven |
| `lifx_mqtt_wfrac.c` | LIFX UDP 56700, WF-RAC HTTP 51443, MQTT 3.1.1 | pure packet codecs, ack/retry/reducer, typed adapter interfaces | sockets/poll/OpenSSL if pinned SDK cannot replace safely, Mosquitto |
| `features_ext.c` | notes, timers, login sessions, ShowFlow, chats, WoL, art top-up | feature packages, explicit capability policy, provider contracts, persistent stores | upstream service APIs (ShowFlow/Telegram/Discord etc.), network |
| duplicate `wf_http.c` | TLS/HTTP, chunking/redirects, JSON lookup, hash/URL encoding | one typed `portal_client` + codec; standard HTTP/TLS only after conformance | audited OpenSSL transport where needed |
| `native/panel/main.blood`, `panel_host.c` | Wayland, touch/pointer, requests, slideshow, gestures, device controls, brightness/blank, self-update | `panel_core` model/Msg/Effect, gesture and command reducers, cache/client, update state | Wayland/XDG/EGL listeners, display power, process/launcher |
| `panel_render.c`, `panel_types.h` | glass cards, font atlas, texture cache, hit boxes, painting | Blood layout, stable ids, theme, modal view tree, render-plan generation, hit testing | GLES3 shaders/FBO draw, FreeType/stb_image decode initially |
| deployment/scripts | native tarballs, systemd and k3s, panel launcher/shim | reproducible build/check tooling and manifest validation | systemd/Buildroot/kernel/k3s, shell launch compatibility |

The current UI views are art, quick overlay, controls, forecast/news, system/updates and onboarding. Retain full-bleed art, clock/date/weather, news ticker, swipe/tap/double-tap gestures, favourite/next/previous, AC and lights/scenes, display/night/updates. Preserve remote web console and first-boot onboarding as browser-accessible interfaces served by the native portal; not an Electron dependency. Historical mini-apps, schedules, cameras, notes/chat/voice features should each be tagged **current implemented / historical regression / planned** in a scenario test inventory before cutover.

## 3. Target package and effect architecture

Proposed workspace (names illustrative, implementation must validate manifest syntax with pinned compiler):

```
native/
  workspace.blood
  package.lock
  shared/
    portal_contract/        # JSON DTOs + endpoint/topic names + fixtures
    portal_client/          # route calls, SSE decode/reconnect, commands
    mqtt_codec/             # packet grammar, limits, retain policy, fixtures
    ui_model/               # portable semantic tokens/layout/messages if reusable
  server/
    core/                   # mode, device state, presence, schedules, reducer
    persistence/            # versioned JSON & import/rollback
    devices/                # LIFX, WF-RAC, MQTT session adapters
    providers/              # weather/news/art/ShowFlow/notes/chat/voice
    http/                   # routing/Auth/SSE remote console
    host/                   # Linux socket/service adapters only
    main.blood
  panel/
    core/                   # art/UI/gesture/hit-test reducers
    render/                 # presentation plan, theme, layout primitives
    host/                   # Wayland/EGL/GLES/FT/native display and event bridge
    main.blood
  tests/fixtures/           # synthetic captured wire messages, fake clocks/services
```

A central authoritative reducer accepts explicit messages (Touch, PresenceChanged, IdleDeadline, NightRequest, ModeRequest, DeviceCommand, DeviceAck, DeviceTimeout, ConfigUpdate, TimerExpired...). Use monotonic time for deadlines and wall time for persisted schedule semantics. The reducer returns bounded typed effects: persist, publish retained snapshot, enqueue device request, notify SSE, schedule refresh; the effect runner is the only network/disk owner. Transitions follow ADR 0003: off + presence/touch → art; art/idle/presence policies; art + controls touch → dashboard; dashboard idle → art independent of presence; art idle without presence → off. Specify touch/manual-off override precisely against current and historical tests (do not silently change). No blocking I/O under the state lock. Workers issue bounded timeouts and convey completion by generation/revision to avoid stale ACK overwriting newer state. Publish immutable snapshot after state commit, not after optimistic UI change.

Panel reducer consumes authoritative snapshots, connection age, gestures, monotonic time and local artwork-ready/animation events. The panel may display optimistic intent distinctly as pending but **does not** overwrite authoritative state or send raw hardware commands. Device effects are typed with desired absolute values, never ambiguous toggles. On outage continue last-good art, label stale status, disable unsafe writes, allow local wake/display; reconnect by snapshot revision and refresh, not replay. No automatic embedded controller unless explicit isolated mode selected.

### FishKit reuse ledger

| Reference | Reuse in Wallfish | Boundary |
|---|---|---|
| `fishkit_ui/tokens.blood` + component guide | Semantic color/typography/spacing/radius/status/banner and button/row contracts; shared visual language | Extract renderer-neutral subset only after same fixture passes both; do not import macOS host FFI |
| `GlassShellState`, adaptive wait and draw gates | Pattern for overlay state, dirty/revision redraw, animation deadlines and passive idle | Kiosk art sheets are not toolbar/sidebar/shelf; use panel-owned layout and GLES renderer |
| `step_host_with`, FakeShell contract tests | Adopt deterministic geometry/reducer tests, stable ids and visual handoff | If Blood scene backend unavailable use pure layout to render-plan test; actual panel geometry/hardware tests mandatory |
| `update_with_effect`, first-paint/deferred hydration, revision gating | Direct architecture pattern for both binaries | Network, art decode and file writes deferred; do not copy browser tab/session logic |
| `fishkit_core/settings.blood` | Versioning, validation and atomic-write pattern | Existing portal file/env/config contract and paths remain authoritative; do not share macOS settings or browser/SSH secrets |
| Surffish ARC handoff, FFI handles | Ownership, allow-list, borrowed-buffer and callback discipline | Wallfish uses C/Linux, not PageHost/QuickJS/WebKit/Swift |

Current renderer has a measured platform reason: [appliance review](blood-appliance.md) records Vulkan/wgpu failure on the Mali-G52 and direct Wayland-EGL/OpenGL ES 3.1 success at 1280x720. Keep its quarter-res cached Dual-Kawase blur, tight quads, texture reuse and damage-driven sleep. First spike only a synthetic single-card render plan through the existing C host. Compare identical art at 1080p on both boards. No Vulkan upgrade or third renderer required for the rewrite; revisit if upstream proves stable GLES/touch support. Blood owns gesture decisions including multiple independent contacts, cancel, swipe/double-tap thresholds and safe touch-to-wake; Wayland host delivers raw normalized timestamps/pointers and lifecycle. Avoid periodic fixed 16 ms wakes: use next animation/clock/news/slideshow deadline plus native event FD and completion wake; measure redraw while still vs idle. Use actual scale/resize input and expose keyboard/accessibility fallback as hardware allows.

## 4. Public client contract — release blocker, not a feature request

A static source audit found a concrete **v0.2 → native regression**. The historical public commit 69b83ea intentionally added, for external clients, retained self-describing per-LIFX JSON at:

```
MQTT 3.1.1: wallportal/light/<id>  (retained status, QoS-compatible)
{"id":"fixture-a","name":"Desk","type":"lifx","on":true,
 "brightness_pct":65,"kelvin":3300,"hue":0,"saturation_pct":0,
 "available":true,"command_topic":"fixture/desk/set","payload_on":"ON","payload_off":"OFF"}
POST /api/light {"id":"fixture-a","on":false}
POST /api/lifx  {"id":"fixture-a","action":"brightness","brightness_pct":40}
POST /api/lifx  {"id":"fixture-a","action":"temp","kelvin":4000}
GET /api/state; GET /api/events (SSE event=state, data={ver,mode,reason})
```

Use synthetic IDs only in fixtures. Preserve documented names/types: `available` in retained payload (current HTTP state uses `reachable`), raw ON/OFF configured payload strings, integer percentage/kelvin, stable identifiers, hue/saturation even when unavailable and `command_topic` optional/empty. Preserve legacy `brightness` alias, panel requests with both brightness/kelvin and historical explicit `power`/`brightness`/`temp`/`color` actions. The old color setter updates power on ACK; reproduce that contract deliberately rather than accidentally powering on from an omitted action. An old MQTT handler used optimistic state; require real device ACK/confirmed poll before declaring success. Current C server source does not emit any `wallportal/light/` retained topic; it subscribes state topics/presence but no configured LIFX command-topic dispatch, and poll-success updates only in-memory/SSE. Current `/api/lifx` defaults omitted fields to 80/2700 rather than current device state (historical route merges omitted fields). Current polling also never marks a failed poll unreachable. These gaps could prevent companion clients from discovering lights or make a slider overwrite the independent value. Do not assume a stale retained broker message proves success. This audit is source-only; actual running versions and broker state remain unverified.

**P0 compatibility slice before Blood extraction:** reinstate retained snapshots on initial connection, reconnect, registry change, confirmed ACK, poll changes, unavailable transition, timers/routines and voice changes; remove obsolete retained topics with a tombstone; publish inactive/unavailable truth rather than stale “on”. Subscribe validated LIFX command topics on reconnect and map configured on/off payloads to the same serialized ACK-tracked device command path as REST. No command retain; reject unknown ID/topic/payload, malformed input/unknown action and bounded ranges. `/api/lifx` partial update merges with most recent confirmed state: temp changes preserve brightness/hue/saturation policy and brightness changes preserve kelvin/hue/saturation; no accidental power-on if unsupported without explicit compatibility decision. ACK failure returns explicit `ok:false` and error even with HTTP 200; clients must check both response and status. Use real state/availability rather than simulated success. Add revision and timestamps only additively; unknown fields ignored. Publish contract fixtures and protocol version in this **public** repo; other clients pin fixture revision. No production device/broker used in default tests.

Keep all current routes from actual dispatcher: health/state/system/display/events/artlist/art proxy; touch/presence/night/mode; light/lifx/wfrac/thermostat/scene; art favourite/top-up/history; settings/idle/art interval; shell info and update/check/apply; notes/delete; timers/routines; ShowFlow; voice/chat and Telegram/Discord; auth status/login/logout; display info/WoL; wifi configure/ssh key onboarding. Use route-by-route golden tests, match status/body/content-type/permissions, keep REST + SSE (not speculative gRPC). The native panel currently polls state every ~2s, artlist ~120s and shell info ~30s; SSE subscription is intended but not assumed implemented. Migrate to authoritative SSE invalidation + state fetch and backoff poll fallback; reconnect after transport interruption or new server epoch, coalesce burst events. ShowFlow remains read-only metadata from existing external API, refreshing current calendar/grabs endpoints and preserving absent/stale/error behavior; no need to rewrite ShowFlow to deliver Wallfish.

## 5. Data, security and deployment invariants

- Inventory and back up current `PORTAL_STATE_FILE`, sibling `portal-notes.json` (or configured notes path), registry config, user settings, artwork favourites/reservoir/cache and versioned release links; use copied/synthetic data. K8s current namespace `wallfish` uses one production portal, service port contract, Recreate plus PVC `wallfish-state` mounted at `/state`; older docs named a different PVC. Preserve current deployed volume and verify actual manifest/volume before upgrade. Never delete PVC or unrelated volumes; local-path is not a backup. Standalone data stays outside rootfs on /data or existing /var/lib/wall-portal. Keep v0.3 JSON wire/disk format initially (unknown fields preserved); dual-reader or backup/atomic migration only if version changes, no silent default reset. Validate truncation/corruption, permission errors, restore and downgrade. Audit existing favourite-load behavior against real fixtures; don't lose favourites. No DB migration unless a measured history requirement arises.
- Current HTTP helper sets `SSL_VERIFY_NONE` in OpenSSL. Before any public exposure or trusted updater, enforce verified certificates/hostnames, redirect bounds and HTTPS release manifest provenance; SHA-256 alone is not authenticity when manifest transport is untrusted. Keep OpenSSL until pinned Blood TLS passes negative tests and review; use OS trust store. Restrict art proxy and provider URLs against loopback/private-network SSRF (allowlisted expected LAN providers), timeouts, response caps and safe decode. Redact secrets in logs/build artifacts.
- Existing router has auth helpers but per-route enforcement and wildcard CORS need review; auth status alone doesn't protect writes. Use explicit read/control/admin/onboarding capabilities, origin/CSRF checks, scoped client auth, strict MQTT topic/broker ACL and no arbitrary action allow-through. Provision secrets outside git, recover/rotate credentials without exposing them. Default LAN/demo must remain isolated; make local physical onboarding time-limited and explicit; never execute remote-supplied shell strings, arbitrary SSH keys or filesystem paths without validation. Never bake live network credentials into fixtures. Validate demo mode across every effect; no real UDP, MQTT, chats, WoL, ShowFlow, updater or voice calls from fixtures.
- Treat C FFI as unsafe boundary: narrow handles and immutable copies, explicit buffer lengths/ownership and release function, no C pointers to movable Blood objects, single window/context owner, bounded worker queues, defined cancellation and join-before-free, check every init failure and release resources in reverse order. Firewall malformed JSON/oversized HTTP/MQTT frames, reject incomplete requests, counters/rate limits, fail-safe device actions. External device/driver libraries are permitted native seams, not embedded application state.
- Preserve packages `wall-portal-vX.Y.Z-linux-{x64,arm64}.tar.gz` and `wallfish-shell-vX.Y.Z-linux-{x64,arm64}.tar.gz`, manifest version/arch/SHA fields and compatibility `wallfish-electron` binary + metadata shim for old launcher, `exit(75)` re-exec, health checks and atomic symlink flip with previous release retained. Harden archive extraction (no path traversal/link escape), verify manifest and asset before staging, no partial overwrite. K8s/standalone updates staged on copy first, no live auto-update during rewrite. Release tests should cover architecture mismatch and rollback; no new tags until approved.
- Radxa Buildroot/glibc, Cortex-A55 generic ARM64, Mesa/Panfrost/Cage remain the hardware foundation. Keep Surface Book x64 Hyprland/Cage compatibility. A/B OS update is independent: follow [flashing checklist](radxa-flashing.md), preserve live root/eMMC, test on microSD with confirmed recovery and login first; only inactive slot, signed image and boot-health rollback. Rewriting software never implies permission to flash or control live appliances.

## 6. Implementation phases and stop gates

| Gate | Bounded next assignment | Measurable exit / rollback |
|---|---|---|
| W0 baseline | Record old/current release, package hashes, unit/route fixtures and on-device performance from same workload. Build in disposable profile. Pin v0.0.21 control; try 0.0.22 isolated with exact archive SHA and lock. | Reproduce both binaries x64/arm64, smoke current snapshot; if upgrade breaks, keep v0.0.21 and build compatible core until resolved. |
| W1 external light compatibility | Fix public MQTT and partial REST parity in existing server first, no renderer changes. Publish shared sanitized fixtures; test fake broker and fake UDP ACK. | New subscribers get accurate retained state; command + ACK echoes all clients; independent sliders preserved; rejected/offline never confirms; reconnect/tombstone correct. Old clients continue. |
| W2 extract pure server core | Port config, time/mode, device desired/observed state and timers, versioned persistence; leave C I/O adapter. Compare trace outputs. | Deterministic fake-time tests; transitions and state snapshots match; no lost settings/notes/favourites after crash/copy/restore. |
| W3 server network/protocol | Typed router and shared HTTP client/JSON; port MQTT, LIFX/WF-RAC codecs one at a time; external provider/address config and SSE/auth guards. | Route/packet golden vectors, fragmented/oversize input, timeout/reconnect, auth/TLS-negative and demo isolation; all supported features classified. C transport fallback if Blood HTTP/TLS not ready. |
| W4 thin panel core | First synthetic art view + controls using Blood state/render plan and existing EGL; migrate gesture, polling/SSE, cache, animation and delayed effects. | Fake input/layout tests and screenshot comparisons; no direct device writes; same scene updates from remote + panel; stale UI safe. |
| W5 panel hardware parity | Complete forecast/news/onboarding/system/updates/hardware seam; test blank/unblank, local wake, touch, resize/high-DPI, multiple contacts, texture/cache lifecycle. | Real x64 and Radxa arm64 1080p hardware render, 10/10 wake cycles (existing ≤5s/≤1W target where display supports), no idle power/input regression, seven-day soak; compare PSS, thermal/load/FPS to current native and old Electron baseline. Existing docs' ≥30% PSS gain is historical benchmark vs Electron, not promised vs native. |
| W6 packaging + cutover | Stage server/portal migrations independently from panel releases; compare current client against new server, then panel; validate old updater and rollback. | Offline build/ABI audit, x64/arm64 tar/checksum manifest, systemd/k3s/copy restore, old launcher re-exec and previous release rollback, manual smoke with authorized hardware. Until signed off, keep current release available. |

First ticket = W0/W1: a compatibility fixture suite and bounded patch against current native server, **not** a new renderer. Gate review must record exact revision, pinned compiler/package digests, commands, observed outcomes, skips, unresolved issues and separate real hardware acceptance. Current CI builds v0.0.21 x64 and only smoke-checks /health, /state, /artlist, / and /onboard. Extend local offline fixture validation before adding CI workload; do not trigger CI repeatedly. Existing production hardware, MQTT and deployment endpoints were not exercised for this design. Keep migration code on a separate implementation branch; this document alone leaves all installed versions, services, data and workflows unchanged.
