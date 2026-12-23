# 0008 — Blood is the appliance application language

Status: accepted (2026-12-23 — direction endorsed; hardware gates pending)

## Context

Wallfish targets a dedicated wall appliance: the Radxa ZERO 3W (RK3566,
4 GB, Mali-G52) plus a touch wall panel. The current client is the
Electron + TypeScript shell on Cage/Wayland (ADR 0002) talking to the
central Bun/TypeScript portal (ADR 0006). That works, but a purpose-built
appliance that boots straight into its own interface argues for a
purpose-built stack.

Blood (github.com/anomalyco/blood, MIT) reached its first public pre-alpha
v0.0.19 on 2026-12-22: a self-hosting compiler with ownership without GC,
structured concurrency, and bundled `ui` (native GPU windows), `tui`/`vt`,
`sql`/`bsqlite`, `http`/`grpc`/`jsonrpc`, `otel`/`metrics`, and
toml/yaml/csv/proto/compress/image/audio libraries. The bench day
confirmed the fit on this board: glibc 2.31 ≥ 2.27, the linux-arm64
"generic" release archive works, and A55×4@1.8 GHz is adequate
(research-log → "Blood scoping").

Two open hardware questions sit directly in the path: Blood's `ui`
renderer is Vulkan-first (wgpu-native) while the stock image is
GLES-only, and Blood's Wayland backend registers only keyboard + pointer
(no `wl_touch`) while Wallfish lives on two-finger gestures. The panel UI
review ([native-panel-migration.md](../native-panel-migration.md),
2026-12-21) already established the pattern: keep Electron as the working
fallback until a native candidate passes hardware and rollback gates.

## Decisions

- Adopt **Blood** as the language for new Wallfish appliance code: panel
  UI, hardware services and device orchestration. The Buildroot-built
  minimal Linux ("blood OS", glibc not musl) is the OS endgame target;
  the central Bun/TypeScript portal is retained initially and its
  migration reconsidered only once Blood matures.
- Follow the staged plan in
  [docs/blood-appliance.md](../blood-appliance.md): (1) cross-compiled
  native client on stock Debian, (2) graphics experiment — Vulkan/Wayland/
  touch from microSD, (3) native application, (4) benchmark against
  Electron, (5) custom OS, (6) full-stack reconsideration.
- Keep Electron/Chromium as the working fallback and the Maps/AI
  compatibility reference throughout; cut over only after the benchmark
  gates pass (memory, power, boot time, responsiveness, seven-day
  stability).
- Treat Blood development as part of the project: pin an exact compiler
  release, test `BLOOD_CPU=generic` on Cortex-A55, keep a known-working
  compiler archive, run app tests against new releases before upgrading,
  and contribute fixes upstream where practical.
- `blood ui` joins the native-panel-migration milestone structure as the
  native candidate; the two critical gates are Vulkan (panvk) on Mali-G52
  and two-contact `wl_touch`. If Vulkan proves unreliable, a GLES backend
  contribution to Blood is the serious alternative.

## Consequences

- Two language stacks coexist (Bun/TS portal + Blood appliance). The
  typed API contract around `/api/state`, `/api/display`, `/api/touch`
  and device commands — already called for by the migration review — is
  what keeps them split at renderer-surviving boundaries.
- The Buildroot image work only starts after the app is proven on Debian
  (step 5); until then the OS experiments ride the existing Armbian/
  microSD route (flashing checklist applies).
- Blood's pre-alpha churn means pinned versions, reproducible arm64
  builds and a compiler archive are project infrastructure, not
  preferences.
- ADR 0002's scope is unchanged: the Electron shell remains the current
  panel client and the reference implementation the Blood UI is measured
  against.
