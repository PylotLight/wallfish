# 0001 — Custom portal + MQTT, not Home Assistant

**Context:** The panel needs art ↔ automation switching. The obvious platforms
(Home Assistant + WallPanel/Fully Kiosk) assume running HA. The user does not
use HA and does not want to adopt it for this project.

**Decision:** Build a small custom portal server that owns the state machine
and device state, with MQTT (Mosquitto) as the automation backbone and a
JSON device registry. Devices join by declaring topics; the LIFX adapter
speaks the LAN protocol directly.

**Consequences:**
- (+) Minimal, fully ours; no framework/upgrades churn; works standalone
  (embedded mode) or centrally.
- (+) Plain protocols — ESPHome/Tasmota/Shelly/Zigbee2MQTT all fit without adapters.
- (−) We own auth, persistence, push updates, integrations — phased in
  [roadmap](../roadmap.md) rather than inherited.
- Revisit Node-RED only as a *logic* tool if the JSON rule list outgrows its welcome.
