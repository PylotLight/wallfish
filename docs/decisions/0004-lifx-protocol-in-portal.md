# 0004 — LIFX LAN client in the portal; lifx-cli remains discovery tool of record

**Context:** Real LIFX bulbs (Living Room, Bedroom) needed to be controllable
from the portal. The user's `lifx` CLI is a Bun/TypeScript tool on the
workstation (UDP 56700; broadcast discovery works there, unicast `--scan`
also works from the cluster pod). The portal server runs as a Python
container with no Bun runtime.

**Decision:** Mirror the CLI's wire protocol in the portal's stdlib Python
(superseded language-wise by ADR 0005 — now TypeScript/Bun, same protocol)
client (unicast IP+serial, GetColor→LightState poll, SetLightPower/SetColor
with ack_required). Device IPs/serials in `portal.json` are copied from the
CLI's config (`~/.config/lifx-cli/config.json`); the portal re-discovers
serial→IP by unicast scan at boot, so DHCP moves heal themselves.

**Consequences:**
- (+) No extra sidecar/runtime in the deployment; verified state matches
  `lifx status all --json` exactly; SetPower ack verified live.
- (+) MQTT command topics drive the bulbs too, and the away-rule targets them.
- (−) Two implementations of one protocol to keep honest — cross-check
  occasionally with `lifx status all --json` vs `/api/state`.
- Revisit a Bun sidecar wrapping the actual CLI only if LIFX effects
  (waveforms, zones, animations) become a requirement.
