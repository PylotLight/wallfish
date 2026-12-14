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
- **3E vs 3W:** the suffix is Ethernet vs Wireless. ZERO 3E is the wired
  board (Gigabit Ethernet + PoE header, microSD boot, no onboard Wi-Fi
  story); ZERO 3W is the wireless board (optional onboard eMMC, optional
  GPIO header). Our recorded SKU `RS107-D4E32H0W15` is a 3W (4 GB / 32 GB
  eMMC / no GPIO). Tell-tale: an RJ45 jack + PoE pins = 3E; none = 3W.
  It really matters: a 3E would make WoL trivial (`ethtool -s eth0 wol g`)
  and single-cable PoE possible.
- **Wi-Fi module revision (within 3W):** early 3W units ship an AP6212
  (Broadcom/brcmfmac, Wi-Fi 5 class despite the Wi-Fi 6 marketing);
  later units ship an AIC8800D80 (genuine Wi-Fi 6, out-of-tree `aic8800`
  driver). Identify on the running board:
  `cat /proc/device-tree/model; lsmod | grep -E 'brcmfmac|8800|aic'; iw phy0 wowlan show`.
  brcmfmac has cfg80211 WoWLAN support (needs DT SDIO wakeup routing +
  firmware patterns; enable via `iw phy0 wowlan enable magic-packet` or
  NetworkManager `wifi.wake-on-wlan magic`); the AIC8800 driver path is
  much less certain (`iw phy0 wowlan show` answers instantly). Bench-test
  suspend→magic-packet wake before relying on it; fallbacks in order:
  display-DPMS-off instead of suspend (~1–2 W idle), RTC alarm wake,
  Ethernet (USB-NIC WoL is unreliable), smart-plug power cycle.

## Display: 32″ touch IPS (lock-down shortlist, updated 2026-12-13)

Criteria, in order: true IPS (glancing-angle colour stability across a room),
PCAP touch that is **USB HID** (Linux `hid-multitouch`, no vendor driver),
dumb-display architecture (our Radxa/mini-PC owns compute + power policy),
a power-off path we control, and **buyable in Australia** (AU stock/warranty/
returns — this knocked out the otherwise-excellent Beetronics 32TS7M, US
store only; specs retained in research-log.md in case that ever changes).
Full research + Amazon-chat fact-check:
[research-log.md](research-log.md) (2026-12-13 entry).

| Candidate | Panel | Touch / Linux | Power control | Price snapshot | Verdict |
|---|---|---|---|---|---|
| **JEESTON 32″ FHD IPS** (Amazon AU `B0H8SWJRF5`) | IPS per title, FHD, ~300 nit claimed | PCAP 10-pt USB; HID/driverless expected, verify IC | **No CEC evidence anywhere**; DDC/CI, IR codes, auto-on-after-PSU all TBC via seller | AU$788, Amazon AU returns | **Tier 1 (AU-available leader)** — *if* seller confirms panel part no. + touch IC + a power path, **and** the listing ships from within AU (not Amazon global-store import) |
| **ADM LISS-WM-32-PC** (shop.admtech.com.au) | 1080p, 350 cd/m², substrate unstated | PCAP 10-pt, HDMI AD board; HID TBC | TBC | AU$772.63 + shipping, **made-to-order 8 weeks** | Tier 1/2 — genuinely local (AU company/support/warranty); needs datasheet answers (IPS? viewing angle? watts? VESA? DDC/CI?) |
| **GreenTouch GT-TM-3202C-CTW-HD** (Amazon AU `B08NV7WKCZ`) | LCD (substrate unstated), FHD, 1200:1, glossy front | PCAP G+G 10-pt USB, driverless on Windows (Linux HID verify) | TBC | Amazon AU listing (price/stock-from TBC); US$913 Amazon US; AliExpress same-class ~US$381+ship | Tier 2 — proven reviewed hardware, IK08/IP65-ish front; glossy reflections are the art-display con. AU-stocking check applies |
| ~~Beetronics 32TS7M~~ (beetronics.com, US$919) | IPS-LCD FHD, 350 nit (min 1), 1200:1, 178° | PCAP 10-pt, **USB HID-compliant, Linux stated by mfr** | 35 W on / 0.4 W standby, auto-on, dimmer/IR accessories | — | **Excluded: no AU purchase path** (US store). Best spec sheet of the bunch — revisit only if an AU channel appears |
| AliExpress open-frame route A (TouchWo/Prechen class) | Ask panel part no. | Ask touch IC | Ask DDC/CI | AU$450–600 shipped | Tier 3 — cheapest, most seller-dependent |
| Fallback: **Pisichen 27″ QHD** (`B0G5PP1PMV`) | 27″ IPS 2560×1440 (~109 ppi vs 69 ppi at 32″ FHD) | 10-pt USB-C/HDMI/DP | TBC; check VESA (sibling-model reviews report non-standard circular mount) | ~AU$370 | If 32″ FHD looks too soft after the 267 ppi Surface: sharper and cheaper, smaller wall presence |

**Deliberately not shortlisted:** Android all-in-one 32″ panels (Generic
`B0G2LNQ134` RK3576/Android 14, ~AU$889–929; JEESTON Android, ~AU$919).
They duplicate the Radxa/Cage computer with a signage OS we then fight:
power/display control becomes whatever their Android APIs allow, and the
portal's blank-on-absence policy stops being authoritative. Fine as
standalone kiosks; wrong shape for this build.

**Reference shelf** (quality bars, not plans): iiyama ProLite TF3215MC-B2
(31.5″ **VA** — retailer "IPS" claims are wrong — 500 cd/m², 3000:1, 30-pt
PCAP, £642 ex VAT, AU availability poor); Faytech 32″ capacitive (US$1,633+,
notable anti-reflective etched-glass options); ALOGIC Clarity 6K Touch
(6016×3384 IPS, ~AU$2.6k — art-quality king, but 6K/scaling on an RK3566 is
overkill and touch is marketed for Win/macOS); Elo 3243L-class commercial
(AU$1,800–2,100+).

Power-off reality check: HDMI-CEC is a *TV* feature — most PCAP signage
monitors simply don't implement it (the Amazon chat's "control it via CEC"
claim for the JEESTON has no evidence behind it; the chat itself retracts
it). Ranked blanking paths for any candidate: **(1)** smart plug / USB relay
on the PSU brick + confirmed auto-on (works everywhere, standby ~0.4 W),
**(2)** DDC/CI via `ddcutil` (the Electron shell already executes display
commands), (3) IR blaster. Touch "response time" marketing (5 ms vs 30 ms
in the JEESTON listings) is panel GtG noise for a kiosk — ignore it.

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

- **LIFX ×2** (Living Room, Bedroom) — serials/IPs live in the local
  (gitignored) `portal/portal.local.json`; the portal re-discovers by serial
  via unicast scan. Controlled via LIFX LAN protocol by the portal; also
  fully usable via the user's `lifx` CLI.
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
7. Touch controller IC + USB HID multitouch descriptor (Linux without vendor driver)?
8. Power path in writing: DDC/CI? CEC? IR codes? Auto-on after PSU restore? (CEC assumed *absent* unless proven)
9. Matte/anti-reflective front option? (glossy PCAP at 32″ reflects windows across the room — the art-quality tax)
