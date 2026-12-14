# 0007 — WF-RAC protocol extracted into the portal

Status: accepted (v0.2.6)

## Context

Mitsubishi WF-RAC air conditioners (Smart M-Air / "beaver" WLAN modules)
are controlled locally over HTTP JSON on port 51443 with a base64
`airconStat` blob codec (CRC16, set-bits, thermistor tables). A proven pure
Bun/TypeScript CLI already implements this: `wfrac-cli` (status with
indoor/outdoor temps, on/off, mode, setpoint, fan).

Three ways to connect it to the portal:

1. **Shell out** to the `wfrac` CLI from the portal. Rejected: the CLI is
   not present inside the cluster pod or the standalone binary, and
   spawn-per-poll is brittle (throttling, write-lock retries taking minutes,
   JSON scraping).
2. **API mode in wfrac-cli** — add a `wfrac serve` HTTP daemon and run it as
   a sidecar next to the portal, with its own deployment, Service, identity
   persistence, and unauthenticated LAN API surface. Viable, but it's a
   second moving part for what is ultimately a small pure-function protocol
   library, and it splits the deployment story ("update the cluster" would
   mean updating two things).
3. **Extract the protocol core into the portal** (chosen). `blob.ts` +
   `temp_tables.ts` + a trimmed client live as `portal/wfrac.ts`, vendored
   from wfrac-cli (MIT, same project). The portal already has the same
   pattern for LIFX (ADR 0004): a direct-LAN protocol adapter running in the
   portal process, devices declared in `portal.json`.

## Decisions

- Devices are registry entries `type: "wfrac"` with `ip` and `aircon_id`
  (aircon_id optional — resolved via `getDeviceInfo` when absent).
- The portal polls each unit every `wfrac.poll_seconds` (default 30s; the
  module needs ≥1.1s between requests and is single-threaded).
- Writes go through `setState` (V2 format, verified by read-back). Unlike
  the CLI, lock-until-`expires` retries are capped (`maxWaitMs`, default
  12s): an HTTP handler can't wait out a 60s write-lock, so refusals surface
  as a "busy" error the UI toasts.
- Identity needs no on-disk state: reads accept any operatorId (verified
  live from the pod), writes use `operatorId = airconId`, and `deviceId`
  (which keys the write-lock) is a stable derived constant
  (`WFRAC_DEVICE_ID` / `WFRAC_OPERATOR_ID` override).
- Demo mode seeds virtual units; `/api/wfrac` is on the demo POST allowlist.

## Consequences

- `wfrac.ts` must be shipped anywhere `server.ts` is: cluster ConfigMaps
  (`deploy/apply.sh`, `deploy/demo/apply.sh`), the binary package stage
  (`scripts/package-linux.sh`), and the source updater's copy list.
- Protocol fixes in wfrac-cli need a manual re-vendor (header comment in
  `wfrac.ts` says so). If a third consumer appears, extract a shared package
  instead of copying a third time.
- No new cluster workloads, ports, or credentials.
