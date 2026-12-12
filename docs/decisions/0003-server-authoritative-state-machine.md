# 0003 — The portal server owns mode/presence/idle state

**Context:** The first simulator computed idle transitions in the browser
tab's JS timer (throttled in background tabs) and its dashboard→art rule was
gated on presence being true. Live bug: panel stuck on dashboard with
presence=false, server idle (60s) disagreeing with the UI (20s).

**Decision:** All transitions happen in a 1s server ticker:
`off --presence→ art --touch→ dashboard --idle(presence or not)→ art
--no presence→ off`, plus a manual night override. Clients render server
state and only send events.

**Consequences:**
- (+) Idle behaviour is correct with the tab closed, phone locked, or
  multiple clients open; one source of truth for automations and logs.
- (+) Touch-implies-presence keeps semantics sane when the mmWave sensor lags.
- (−) Polling latency until push (SSE) lands in phase 1.
