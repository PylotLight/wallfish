# Hardware & products

What we'd buy, what it costs to run, and what to verify before paying.
Distilled from the dated research in [research-log.md](research-log.md);
prices are AUD as quoted there (Dec 2026 snapshots) — re-check before buying.

## Compute: Radxa Zero 3W (chosen direction)

- **SKU:** `RS107-D4E32H0W15` — 4 GB RAM, 32 GB onboard eMMC, **no GPIO header**
  (or `RS107-D4E0H0W15` without eMMC). Buy from the official Radxa/Allnet
  AliExpress storefront (~AU$65–95 shipped). Avoid Amazon AU 1 GB variants.
  The eMMC variant is worth the ~AU$15: no microSD corruption under 24/7
  browser cache churn.
- **Cables:** flat micro-HDMI→HDMI (bends behind panel), USB-C OTG
  splitter (OTG port = power; USB 3.0 host port = touchscreen).
- **Alternatives if it disappoints:** refurb mini-PC (HP EliteDesk 800 G4
  Mini / Dell OptiPlex Micro, ~AU$180–220 used) or Raspberry Pi 5 — both
  stronger GPUs/CPUs at 3–5× the power. The portal+Electron stack is
  portable between them; the Radxa is the efficiency-first bet.
- **Bench checks on arrival:** Electron GPU accel on Mali-G52/Panfrost
  (try on, fall back `WALL_DISABLE_GPU=1`), PSS memory, thermals in the
  enclosure, Wi-Fi stability (2.4/5 GHz), `wlopm` blank/unblank support.

## Display: 32″ class (shortlist)

Commercial 32″ open-frame touch (Elo 3243L / ViewSonic TD3207) runs
AU$1,800–2,100+ and ~58 mm thick — the reference, not the plan.

| Route | What | Indicative cost | Watch-outs |
|---|---|---|---|
| **A (preferred)** | AliExpress 32″ ultra-thin open-frame PCAP touch monitor (TouchWo/GreenTouch/Prechen class) | AU$450–600 shipped | Confirm with seller *before* paying: true IPS (ask panel part no.), side/rear-facing ports, **DDC/CI support** (else USB relay on 12V line for night blanking) |
| **B** | Local ultra-thin 32″ 1080p IPS VESA monitor (AU$220–280) + 32″ USB IR touch frame (AU$140–170) on VHB tape | AU$400–480 total | IR adds depth/parallax + needs ≥0.25″ bezel lip; local warranty + guaranteed DDC/CI are the wins |
| Reference | Elo 4304L 43″ PCAP (US$2,210–2,271, FHD, 50W) | — | 51 ppi at 43″ FHD is soft up close; 24/7-rated |

Frame TVs (Samsung Frame 43″+, Hisense CanvasTV, TCL NXTFRAME) remain the
best *art* hardware (matte 4K, flush mount, sensors) but have **no touch** —
only worth it as route C with an IR frame inside a custom enclosure, driven
via HDMI from the SBC. Sizes above 43″ touch get impractical to reach.

## Power & running cost (why presence-off matters most)

| Setup | Draw showing | Annual @AU$0.30/kWh, 24/7 | Notes |
|---|---|---|---|
| 43″ LCD + mini-PC | ~77–112 W | AU$200–290 | Signage-guide class figures for 43″ |
| 32″ LCD + mini-PC | ~52–72 W | AU$135–190 | |
| Radxa + 32″ (est.) | ~33 W (28+5) | ~AU$85 | Panel estimate — measure on the bench |
| Same, presence-off (~4h awake/day) | sleep ≲1–4 W | **~AU$15–35** | The single biggest lever |
| E-ink satellite (InkPoster/Seeed) | 0 W holding image | < AU$1 | Art/status only; see below |

Rules of thumb: power scales with panel *area* and brightness; standby
<0.5 W on decent panels; over-specifying nits roughly doubles cost forever.

## Interim test rig: Surface Book 1

The user's Surface Book 1 (13.5" 3000×2000 touch, detachable clipboard) is
the pre-hardware test device for touch/scaling/Electron behaviour.
Recommended install: Fedora Workstation 45 + linux-surface packages
**pinned to kernel 7.3.4-1** (all repos now serve 7.3.6, which freezes
SB1 dGPU on nouveau probe) + iptsd + nouveau blacklisted, then GNOME
smoke test → Cage+Electron. (Ubuntu was the first recommendation and was
rejected by the user; Debian 13 and NixOS-longterm are documented runners-up.
Omarchy 4.6.1 is also viable — stock kernel has no IPTS touch, so it needs
the linux-surface kernel + iptsd added post-install; see the rig doc.)
Full path, quirks (EC detach lock, dGPU freeze on kernel 7.3.6, IPTS
touch regressions on 7.0.x, no S0ix) and rollback:
[surface-book-test-rig.md](surface-book-test-rig.md).

## Already owned / in use

- **LIFX Living Room** — serial `d073d53bbc60`, 192.168.1.67 (DHCP; the
  portal re-discovers by serial via unicast scan). Controlled via LIFX LAN
  protocol by the portal; also fully usable via the user's `lifx` CLI.
- **LIFX Bedroom** — serial `d073d55bc042`, 192.168.1.117. Same.
- Home k3s cluster (1 node) currently hosts the test portal + Mosquitto.

## Expansion hardware (when the software earns it)

- **Presence:** ESPHome mmWave (LD2450-class) sensor beside the panel —
  publishes `kiosk/presence/set`, replacing the harness's simulated button.
  Until then the portal's touch-implies-presence rule covers demos.
- **More switching:** Shelly relays / Tasmota plugs / Zigbee2MQTT bulbs —
  each joins via the MQTT registry, no portal code change.
- **Camera:** any RTSP/WebRTC source (go2rtc) for the camera tile.
- **E-ink satellite(s):** Seeed reTerminal E1004 13.3″ Spectra 6 (US$280,
  ESP32/ESPHome, ~20s refresh) or InkPoster 31.5″ (US$1,699) for an
  always-visible, zero-power art/status face in a hallway. Colour e-ink
  cannot do touch control — that's why it's a satellite, not the panel.
- **Enclosure:** ventilated hardwood frame (vents top/bottom — the SBC +
  panel backlight heat adds up), recessed wall box for power/HDMI, VESA
  mount rated for panel+SBC, centre height ~1.2–1.35 m so controls sit in
  the reachable zone.

## Pre-purchase checklist (route A/B)

1. Panel part number + true IPS? Viewing angles at glancing light?
2. HDMI/DC port orientation (must not fight the wall)?
3. DDC/CI over HDMI verified in writing? (brightness + standby control)
4. Touch controller: USB HID, works in Linux without vendor driver?
5. Resolution/refresh at 1080p60 over micro-HDMI from RK3566?
6. Returns/warranty path from AU, and a spare-panel plan if the model vanishes?
