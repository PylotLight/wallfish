# 0006 — Central portal server (NAS/cluster) primary; embedded is fallback

**Context:** The portal server can run centrally (home cluster/NAS, panels
are Electron thin clients) or embedded on each panel device
(`WALL_EMBEDDED_SERVER=1` / compiled binary). Both topologies use identical
code; the question is which is the default deployment shape.

**Decision:** **Central server primary.** Panels run the Electron shell
only, pointed at the central portal. Embedded mode remains supported as
(a) a single-panel standalone install with no NAS, and (b) the planned
offline fallback (shell spawns the embedded server if the central portal
is unreachable for >N seconds) — not yet implemented.

**Why central wins here:**

- **Updates:** most changes are server/UI-side. One central apply updates
  every panel instantly (in-app updater, ADR 0005 follow-up); embedded
  means pushing a bundle + restart to every device.
- **One truth:** settings, notes, presence and device state are shared
  across panels/browsers instead of per-device silos that drift.
- **Load placement:** the always-on server does the LAN-wide work —
  LIFX /24 rediscovery scans, news/weather fetches, online-art proxying
  and caching (MB-scale downloads), Whisper/Ollama/Kokoro proxying.
  Panels stay thin renderers; the Radxa's spare RAM/CPU stays for Electron.
- **Power:** the NAS/cluster is already always-on; marginal cost of the
  ~35 MB-RSS portal is noise. Embedded would tax the panel's power/thermal
  budget for work the NAS is already awake to do.
- **Latency is a non-issue on LAN:** UI polls every 1.5 s; LIFX unicast
  from the cluster pod is already proven against the real bulbs.

**Costs of central (accepted):**

- Single point of failure: NAS/server down ⇒ panels go stale, then the
  Electron watchdog reloads into an error page. Mitigated later by the
  embedded fallback above; art/screensaver continuity is the first
  candidate to survive offline (cached art in Electron shell).
- Panels need LAN reachability to the server (fine at home; embedded is
  the answer for a panel on an isolated network).
- Browser-only use (phone/laptop panels) works against the central
  server with zero install — a feature for testing, but browsers lack
  kiosk lockdown, DPMS blanking control and watchdog restarts, so
  wall panels stay Electron.

**State ownership:** whichever server a client talks to *is* its source of
truth (settings, notes, art cache do not sync between topologies). Pick
central as primary to avoid split-brain; embedded instances are for
standalone panels that never had a central server.
