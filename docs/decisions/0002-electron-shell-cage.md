# 0002 — Electron shell on Cage/Wayland, custom portal UI

**Context:** The panel client must be fullscreen, locked down, auto-starting,
and able to blank the physical display. Options ranged from plain Chromium
kiosk and TouchKio (Electron, HA-oriented, X11) to a fully custom Yocto/Cog
image.

**Decision:** Our own minimal Electron shell (pinned `46.0.0-beta.3`) loading
the portal web UI, running on Armbian minimal + Cage (Wayland). Display power
via compositor commands (`wlopm`) driven by portal mode; software-render and
X11/Openbox fallbacks documented.

**Consequences:**
- (+) One web UI for browser test and appliance; Electron main owns only
  shell concerns (window, watchdog, blanking, embedded-server spawn).
- (+) No `powerSaveBlocker` — on Wayland it becomes a display idle inhibitor
  and would fight the portal's off state.
- (−) Electron is heavy (~0.5 GB summed RSS measured on x86; re-measure PSS
  on the Radxa). Weekly restart timer planned.
- Yocto/Cog/WPE remains the phase-6+ option if a fleet of panels ever
  justifies a custom OS image.
