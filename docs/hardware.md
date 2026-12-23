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
  enclosure, Wi-Fi stability (2.4/5 GHz).
- **Radxa display-control self-tests (run BEFORE buying any panel, with any
  known-good monitor — Astra re-check 2026-12-15):** `ddcutil detect` is
  expected to fail on the Zero 3W (the `dw-hdmi` driver rejects DDC/CI
  multi-byte transfers at 0x37 with `-EOPNOTSUPP`, upstream and Rockchip
  6.1 alike — verify on your image anyway); stock Cage lacks
  `zwlr_output_power_manager_v1` (open PR), so check
  `wayland-info | grep -E 'output_power|output_manager'` and test
  `wlr-randr --output <conn> --off/--on` (Cage implements output
  *management*); `ls /dev/cec*` + `cec-ctl --list-devices` (Zero 3W
  schematic/DT do wire `HDMI_TX_CEC_PORT` — runtime unproven).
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
| **JEESTON 32″ FHD IPS** (Amazon AU `B0H8SWJRF5`) | IPS per title, FHD, ~300 nit claimed; listing dims 75.4×44.9×4.2 cm, model no. "03", 1-yr warranty, origin China (listing fields — still unverified; connectivity list even claims Ethernet, likely boilerplate) | PCAP 10-pt USB; HID/driverless expected, verify IC | **Seller confirmed 2026-12-21 (Amazon chat): technical team tested DDC/CI (VCP 0x10 brightness / 0xD6 power) and HDMI-CEC standby/wake — unsupported, cancel invited if essential.** Treat DDC/CEC as absent pending a contradicting PC-side bench. **Follow-up 2026-12-22: seller states HDMI signal lost/unplugged → screen goes black and auto-wakes on signal return; AC disconnected/reconnected → auto-on with no power button; order not yet shipped as of 22 Dec (cancellation still offered).** Remaining paths therefore claimed-but-unverified: no-signal standby after output-off, smart-plug AC + verified auto-on, IR only if a receiver exists (TBC), controller-board swap (last resort). "Goes black" ≠ measured ≲1 W standby — bench with power meter decides | AU$788, Amazon AU returns | **Ordered 2026-12-16 (AU$788, ETA 5–11 Jan) — conditional keep, bench before mounting:** the DDC/CEC answer alone does not kill the project (primary blanking was always output-off → no-signal standby, and Radxa DDC was already blocked pending the unproven I2C5 overlay; brightness falls back to shipped CSS dimming), but it removes hardware-brightness-over-HDMI from this unit's plan. The 22 Dec follow-up claims both power paths below behave as needed — seller-grade evidence only (same chat previously retracted a CEC claim), so bench-verified or returned. **Keep only if** touch is Linux USB-HID **and** at least one power path passes: (a) 120 s output-off → backlight fully dark, ≲1 W, wake ≤5 s, 10/10 cycles, or (b) smart-plug AC-loss auto-on ×5 with settings retained. First-hour bench: PC-side `ddcutil detect`/`getvcp 10` (definitive vs seller boilerplate; if DDC answers, the I2C5 path revives), `evtest` touch (ABS_MT_*), no-signal standby w/ power meter, AC auto-on ×5, IR-receiver check, overnight soak — keep packaging until proven. **If both power paths fail, or touch is not Linux HID: return in window → Dell P2424HT.** |
| **ADM LISS-WM-32-PC** (shop.admtech.com.au) | 1080p, 350 cd/m², substrate unstated | PCAP 10-pt, HDMI AD board; HID TBC | TBC | AU$772.63 + shipping, **made-to-order 8 weeks** | Tier 1/2 — genuinely local (AU company/support/warranty); needs datasheet answers (IPS? viewing angle? watts? VESA?); **special orders excluded from change-of-mind returns** (warranty intact) — best technical enquiry: ask ADM (1300 236 467) about an RS-232/USB-controllable controller board, which would bypass the Radxa DDC/CI blocker |
| **GreenTouch GT-TM-3202C-CTW-HD** (Amazon AU `B08NV7WKCZ`) | LCD (substrate unstated), FHD, 1200:1, glossy front | PCAP 1–10pt USB, EETI or ILITEK per mfr datasheet, Linux explicitly supported (exact Amazon revision TBC) | TBC | Amazon AU listing (price/stock-from TBC); US$913 Amazon US; AliExpress same-class ~US$381+ship | Tier 2 — manufacturer datasheet (related 3202C variants): 400 cd/m², 1200:1, EETI/ILITEK PCAP with stated Linux support, ~40 W, **12.6 kg** (heavier than earlier notes — confirm exact Amazon revision/drawing); glossy reflections are the art-display con. AU-stocking check applies |
| **Dell P2424HT 23.8″** (Dell AU) | IPS anti-glare, 99% sRGB, FHD; 18 W on / 0.5 W standby / 0.3 W off (Dell specs) | PCAP, **explicit Linux multitouch (3-point)** per Dell manual/support, DDC/CI stated, VESA 100×100, 3-yr warranty | AU$534.60 (Dell AU) | **Best-documented alternative (Astra re-check 15 Dec):** only candidate with verified Linux touch + IPS + warranty; compromise is size (~45% less area than 32″) — cardboard mock-up first; DDC standby behaviour still to prove on Radxa |
| ~~Beetronics 32TS7M~~ (beetronics.com, US$919) | IPS-LCD FHD, 350 nit (min 1), 1200:1, 178° | PCAP 10-pt, **USB HID-compliant, Linux stated by mfr** | 35 W on / 0.4 W standby, auto-on, dimmer/IR accessories | — | **Excluded: no confirmed AU purchase path** (US + EU storefronts exist). Best spec sheet of the bunch — revisit only if an AU channel appears |
| AliExpress open-frame route A (TouchWo/Prechen class) | Ask panel part no. | Ask touch IC | Ask DDC/CI | AU$450–600 shipped | Tier 3 — cheapest, most seller-dependent |
| Fallback: **Pisichen 27″ QHD** (`B0G5PP1PMV`) | 27″ IPS 2560×1440 (~109 ppi vs 69 ppi at 32″ FHD) | 10-pt USB-C/HDMI/DP | TBC; check VESA (sibling-model reviews report non-standard circular mount) | ~AU$370 | If 32″ FHD looks too soft after the 267 ppi Surface: sharper and cheaper, smaller wall presence — but the Radxa caps at 1080p60, so QHD detail is unreachable from the SBC anyway |

**27″ 1080p search (2026-12-22): no AU-buyable option beats the shortlist above.** Best on paper is the iiyama ProLite T2752MSC-B1/T2755MSC-B1 (27″ IPS FHD, bonded PCAP 10-pt USB HID, iiyama states Plug & Play Windows/Linux, VESA 100×100, ~21 W typ / 1.5 W standby listed, DDC/CI on T2755MSC-B1 spec sheets; €363–430 EU / £283–375 UK street) — but no AU distributor/stock found, only marketplace imports, so it fails the AU-only rule and landed cost likely ≥ the JEESTON. AU-stocked brand-name 27″ FHD touch found: ViewSonic TD2760 (**VA not IPS**, 250 nit, 10-pt PCAP, selected-Linux support stated, RS-232 serial port, ~AU$999–1,190) — certainty + wired control at a price/panel-type compromise; Elo 2703LM Gen 2 (FHD PCAP, sleep 1.0 W / off 0.24 W documented, VESA 100, ~AU$1,709 in AU listings) is medical-grade money. Acer UT272 is the FHD sibling but AU availability was import-only; its AU-stocked UT272U sibling is QHD (AU$707–749) — downscaled from the Radxa's 1080p60 cap, Linux touch not manufacturer-stated. Dell/Lenovo/HP/Philips/ASUS FHD touch lines stop at 23.8″ in AU listings (P2424HT, T24d-4t, 242B9T…).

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

Power-off reality check (corrected 15 Dec 2026, Astra re-check):
HDMI-CEC is a *TV* feature — most PCAP signage monitors don't implement
it (the JEESTON Amazon-chat CEC claim was retracted; no sink-side evidence
exists — assign it zero value until demonstrated). Two Radxa-side blockers
the shortlist missed: **(a)** the RK3566 DesignWare HDMI driver rejects
DDC/CI multi-byte transfers (`-EOPNOTSUPP` at 0x37, verified in upstream
and Rockchip 6.1 `dw-hdmi.c`), so `ddcutil` brightness/power over the Zero
3W's own HDMI should be assumed **unavailable** regardless of monitor —
don't buy a panel for its DDC/CI support alone (promising workaround to
investigate: reroute HDMI DDC to RK3566 I2C5 via a DT overlay,
`ddc-i2c-bus = <&i2c5>` — upstream Powkiddy X55 does exactly this on the
same pins; credible but untested on Zero 3W, prove with a borrowed
known-good monitor first); **(b)** stock Cage lacks
`zwlr_output_power_manager_v1` (upstream PR still open), so `wlopm` likely
fails — `wlr-randr --output <conn> --off` (output *management*, which Cage
does implement) is the testable blanking path, and what the monitor then
does on signal loss (true standby vs "No signal" OSD loop vs backlight
stays on) is per-model and unverified for the JEESTON. The Zero 3W
schematic/DT do wire HDMI CEC (`HDMI_TX_CEC_PORT`) — runtime unproven,
and per the **2026-12-21 seller answer the JEESTON sink implements
neither CEC nor DDC/CI** ("technical team has tested it… unable to
support this feature"). Asked separately on **2026-12-22**, the seller
states signal loss → screen goes black + auto-wake on return, and AC
restore → auto-on (order then not yet shipped) — both unverified
("goes black" gives no watts or time-to-black). Don't buy a USB-CEC adapter
(~AU$70–80): there is no sink-side CEC to talk to on this unit.
Seller chat is boilerplate-grade evidence (earlier CEC claim was
already retracted), so the PC-side `ddcutil` bench on arrival is the
definitive test — if DDC answers from a PC despite the seller, the
I2C5 reroute path revives; if not, it is closed for this model.
Ranked blanking paths for this pairing (if the I2C5 DDC reroute is proven on your image *and* a
DDC-capable monitor is used, verified DDC brightness + reversible
standby jumps to #1 — neither holds for the JEESTON per seller):
**(1)** output-off via
`wlr-randr` (or `wlopm` on a compositor that implements it, e.g. labwc) +
monitor auto-standby on signal loss (accept only if backlight fully dark,
standby ideally ≤1 W, wake ≤5 s, 10/10 cycles) — **this is now the
make-or-break JEESTON test**; **(2)** smart plug on the
monitor's AC only + *verified* auto-on and settings retention (most
dependable overnight path; whole-system standby incl. plug must be
measured — "~0.4 W" was unverified — and touch-wake is lost while
unpowered unless the plug itself is portal/MQTT-controllable, e.g.
Shelly/Tasmota, in which case portal wake still works); **(3)**
documented RS-232/USB monitor control if offered
(promote to #1 if available — ask ADM); (4) CEC only if proven at the
sink (dead on JEESTON per seller); (5) IR blaster (only if the unit
has an IR receiver — unlisted, bench-check); (6) generic controller-
board swap for the panel's LVDS/eDP interface (last resort: teardown
to identify the panel part, ~AU$50–100 board, touch usually survives
as a separate USB controller — only worth it if panel/touch prove
excellent and size justifies the surgery).
**Hardware brightness over HDMI has no verified path on the Zero 3W
today** (barring the I2C5 reroute, and none at all on the JEESTON per
seller) — for this unit accept fixed backlight + shipped CSS dimming
(artwork-scoped, perceptually effective at night, backlight/power
unchanged while awake), or solve it source-side. Touch "response time" marketing (5 ms vs 30 ms)
establishes neither latency nor report rate — measure with `evtest`.

**Kogan 32″ Frameo frame (AU$439, Kogan AU):** verified specs — IPS FHD
touch, 792×486×57 mm, 9.7 kg, VESA 100×100, RK3326/Android 11, 32 GB eMMC,
2.4 GHz Wi-Fi, built-in sleep scheduling, 12 V/3 A adapter, 1-yr warranty.
Deliberately not a wallfish panel candidate: it's a closed Android photo
frame appliance with **no HDMI input** (USB/microSD for media), so the
Radxa/portal stack cannot drive it — interesting only as a standalone
Frameo photo frame or hallway satellite, not as the automation/apps panel.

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
