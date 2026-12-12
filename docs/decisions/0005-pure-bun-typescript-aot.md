# 0005 — Pure Bun/TypeScript server; AOT where it pays

**Context:** The portal server was Python stdlib. The panel already runs
Electron (Chromium+Node), and the user's tooling is Bun-first (their `lifx`
CLI is Bun/TypeScript). Two runtimes/languages on one tiny appliance is
dead weight; Bun can also compile the server to a standalone binary, and
canary adds true AOT machine-code compilation.

**Decision:** The portal server is TypeScript on Bun with **zero
dependencies** (`Bun.serve`, hand-rolled MQTT/LIFX over native sockets,
`fetch` for weather/news/Immich). No Python remains in the deployed stack.
Deployment modes by context:
- Cluster dev/test: `oven/bun:canary` running the TS source (JIT).
- Appliance: compiled binary — canary AOT (`bun compile --trim`, built on
  the target arch since AOT can't cross-compile) or stable JIT compile
  (`bun build --compile --bytecode`, cross-compiles to `bun-linux-arm64`).

**Measured on this machine** (portal server, x86_64, single run each):
AOT binary 45 MB, ready ~53 ms, ~34 MB RSS · JIT compiled 84 MB, ~52 ms,
~43 MB · `bun run` 1.4.4 ~38 MB · `bun run` canary ~35 MB. The win for
this ~900-line server is mostly artifact size and no JIT warmup; the
bigger prize is one toolchain/runtime everywhere (Electron shell spawns
either `bun run server.ts` or the compiled binary).

**Consequences:**
- (+) One language/runtime for shell + server + LIFX tooling; single-binary
  appliance installs; no pip/apt Python on the panel image.
- (+) Static UI + bundled `portal.json` embed into compiled builds
  (file/JSON imports); on-disk `portal.json`/`WALL_PORTAL_CONFIG` still
  overrides when present.
- (−) AOT is experimental in canary (compiler rewrite had perf regressions
  flagged in Nov 2026 issues; our server's hot paths are I/O-bound, and
  `--no-aot` JIT compile is the documented fallback).
- (−) New canary `--no-compile-runtime` shared-runtime `.aot` program files
  (Dec 2026 PR) aren't in the installed canary build yet — revisit when
  they land; per-app artifact would drop to ~1–2 MB beside a shared `bun`.
- ADR 0004's protocol decision is unchanged; only the implementation
  language moved from Python to TypeScript.
