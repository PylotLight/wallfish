# Hardware & products

What we'd buy, what it costs to run, and what to verify before paying.
Distilled from the dated research in [research-log.md](research-log.md);
prices are AUD as quoted there (Dec 2026 snapshots) — re-check before buying.

## Compute: Radxa Zero 3W (chosen direction)

- **SKU:** `RS107-D4E32H0W15` — 4 GB RAM, 32 GB onboard eMMC, **no GPIO header**
  (or `RS107-D4E0H0W15` without eMMC). Avoid Amazon AU 1 GB variants.
  The eMMC variant is worth the ~AU$15: no microSD corruption under 24/7
  browser cache churn.
- **Channels (checked 2026-12-14; links to verify in person):**
  - **ALLNET China — the storefront Radxa's launch notes name** (hackster /
    Tom's Hardware coverage): `shop.allnetchina.cn` → collection `zero-1`
    ("3W Price From $32.90"), product `copy-of-radxa-zero-3w`. Launch
    ladder: 1GB no-eMMC US$15 → 8GB/64GB US$65; 4GB/32GB eMMC sits
    mid-ladder (~US$40–50 ≈ AU$60–78 + ship — the AU$65–95 band). The host
    429'd fetchers at check time, so click "4GB / 32GB eMMC" + the no-pin
    header option yourself to confirm the landed price.
  - **AliExpress variant-matrix listing `1005007614734251`** — the only
    listing seen with an explicit **"3W no GPIO"** bundle + "4GB 32GB" RAM
    option (base US$37.64); click both to match `RS107-D4E32H0W15`.
  - **AliExpress `1005011763879522`** — same board ~US$49.66.
  - SKU source of truth: `radxa.com/products/zeros/zero3w/`.
  - Avoid-reference: Amazon AU 1GB-with-GPIO `B0CZD4HS2H` = AU$121.43.
  - Third-party "Smart Board Store" (AliExpress `1005012640253374`, the
    user-supplied link) quotes **AU$197.39 + AU$18.16 ship ≈ AU$215.55** for
    4GB/32GB — a ~2.5× markup bought for in-stock immediacy (23 units,
    90-day returns, 5.0★/7, delivery Dec 21–Jan 5); its selector offers a
    **"4GB 32GB NOPINSolder"** variant. **Bought 2026-12-14: that exact
    variant, AU$177.40 total, est. delivery Jan 5 2027** (order
    `8216648747072799`) — the in-stock bet, no-pin SKU shape.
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
  _management_); `ls /dev/cec*` + `cec-ctl --list-devices` (Zero 3W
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

### Bench results (2026-12-23 — first board on the bench)

Board verified live (USB-C OTG + adb, then SSH key auth): **the 4 GB /
32 GB eMMC no-GPIO SKU as purchased** — DT model "Radxa ZERO 3",
silkscreen v1.12, running the Radxa Debian 11 image (kernel 5.10.160
vendor BSP). Full dated record: [research-log.md](research-log.md)
2026-12-23 entry.

- **Wi-Fi = AIC8800D80 confirmed** (the "much less certain" branch of
  the module-revision note above): `aic8800_fdrv` v6.4.3.0 (DKMS) +
  `aic8800_bsp` on SDIO mmc2. Wi-Fi 6 HE 1x1 40 MHz — PHY up to
  206.5 Mbit/s, measured ~80 Mbit/s on home 5 GHz ch48 (-63 dBm),
  ping gw 3.4 ms. WoWLAN present but disabled; suspend→wake still
  untested — the bullet above stands.
- **Bluetooth: hci0 present but DOWN** — UART HCI init times out, zeroed
  BD addr, `bt_default` rfkill soft-blocked; AIC BT firmware init is
  missing on this image. Open item — re-test on the Armbian 6.1 image
  (it ships the WiFi/BT module).
- **CPU/thermals:** 4×A55 @ 1.8 GHz sustained; 25 s full sha256 load:
  46.7→76.3 °C, **zero throttling**. Fanless-kiosk viable.
- **Storage:** eMMC 171 MB/s read / 119 write (root fs 3.6 G used of
  29 G). SD slot: old 16 GB Windows FAT32 card (23.6/5.1 MB/s) = rescue
  duty only — its ios shows sd-high-speed 3.3 V/50 MHz (~25 MB/s
  ceiling; today's eMMC→SD clone runs ~6.6 MB/s write); the slot itself
  does UHS-I SDR104 (DT flag present) — **no
  32 GB card cap** (the "32 G" on this board is the onboard eMMC of the
  purchased SKU). **SD bench deferred (2026-12-23):** the Armbian
  minimal image (~0.4 GB xz) + portal data fit the 32 GB eMMC with ~25 GB
  to spare, so flash the eMMC directly instead — it is the faster, more
  reliable disk anyway. A SanDisk Extreme 64 GB A2/V30 (~AU$33–52) stays
  the pick if an SD is ever wanted; the old 16 GB card remains rescue.
- **GPU/VPU:** vendor libmali = GLES-only, **no Vulkan** (Mesa 20.3) —
  the blocker for a native-GPU UI rewrite (blood `ui` needs
  wgpu/vulkan → panfrost+panvk, Mesa 23+, kernel 6.x). VPU dec/enc
  nodes present; VPU is vendor-only on RK3566 — another argument for the
  6.1 vendor kernel.
- **Display/CEC/I2C:** `/dev/cec0` + dw_hdmi_cec loaded — board-side CEC
  is runtime-present (the schematic claim is now confirmed); HDMI
  connector disconnected pending a monitor. I2C buses 0/3/6 live (0x30
  free on bus-6); **no i2c-5 yet** — the DDC-reroute overlay is pending,
  consistent with the display-control notes below.
- **No-GPIO SKU caveat:** gpiochip0–5 exist in DT but the header is
  unsoldered on this unit — panel buttons/rotary need a header soldered
  (pads present) or a test-point harness.
- **OS decision:** stay on Debian 11 to finish the bench; then flash
  **Armbian Trixie vendor 6.1.115 minimal** to the new SD card (bench
  from SD per the original plan, eMMC untouched as fallback); product
  path = build our own Buildroot/Yocto image (vendor 6.1 + aic8800 +
  mesa-panvk + cage + blood services). Rationale and full comparison in
  the research-log entry.
- **Access:** `ssh radxa@<radxa-ip>` (key installed); the adb chain
  lacks CAP_SYS_ADMIN/SYSLOG/NET_RAW (mount/dmesg/ping need SSH).
  Change the image's default credentials on first login.

## Display: 32″ touch IPS (lock-down shortlist, updated 2026-12-23)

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

**eBay AU scan (2026-12-14, user's "nothing better" claim — checked):** no
IPS+PCAP+AU-stock unit under ~AU$800. The Elo 3243L's AU listings are
AU$5,850 (Ozcostcom) or US-shipped (US$500 BO + ~US$637 freight); 32″ IR
touch overlay frames exist (the Option B retrofit path); the remainder is
unbranded or 4K-no-touch noise. Claim holds.

## Locked pair (2026-12-14): JEESTON order-now + verified board links

Decision: **lock + order JEESTON now** — order-now posture: 4.9★/46 and
change-of-mind returns are the trust; the six questions below run in
parallel and a disappointing answer still leaves the return path. Display
lock-in targeted within days of 2026-12-14. **Board: bought 2026-12-14 via
the Smart Board Store reseller link** (the in-stock fallback), 4GB/32GB
**NOPINSolder** variant, AU$177.40 total — see the compute bullet.

- **Compute:** Radxa Zero 3W, 4 GB / 32 GB eMMC — **bought 2026-12-14 via
  the Smart Board Store reseller link** (`1005012640253374`), order
  `8216648747072799` (Afterpay, Heathmont 3135): **4GB 32GB NOPINSolder**
  variant — the documented no-pin SKU shape — **AU$177.40 total** (AU$192.69
  - AU$18.16 ship − AU$24.40 coupons + AU$20.95 GST − AU$30 payment
    discount), estimated delivery **Jan 5 2027**, 90-day returns. Board-only
    order: flat micro-HDMI + USB-C OTG splitter still to buy. (4 GB is enough
    — the Electron shell measured ~501 MB summed RSS; the official
    ALLNET/AliExpress no-GPIO links above stay the cheaper reference for
    future boards.)
- **Display:** JEESTON 32″ FHD IPS PCAP touch, _Touch Monitor_ variant,
  **AU$788** (Amazon AU, Jestone store) — **locked 2026-12-14**.
  (Its "Android 14" AU$919 sibling stays rejected: all-in-one rationale.)
- **Fallback order** if the seller dodges: ADM LISS-WM-32-PC (AU$772.63,
  8-wk made-to-order, AU company) → Pisichen 27″ QHD (`B0G5PP1PMV`, ~AU$370,
  sharper but smaller wall presence) → AliExpress open-frame route A.
- **Bundle budget:** board **AU$177.40** + panel **AU$788** = **AU$965.40**
  landed, plus flat micro-HDMI + USB-C OTG splitter + VESA wall plate
  (~AU$70–100 more).

**Seller message to send (JEESTON / Jestone store, Amazon chat):**

1. LCD panel part number + substrate (IPS confirmed?) and viewing angles.
2. Touch controller IC + is it USB HID (`hid-multitouch`) on Linux, no driver?
3. DDC/CI over HDMI for brightness + standby? Any CEC? IR remote codes?
4. Auto-on when power is restored after a smart-plug/relay cut? Standby watts?
5. Glossy or matte/anti-reflective front? HDMI/DC port orientation (side/bottom)?
6. VESA pattern (100×100?) and which warehouse AU orders ship from.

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
HDMI-CEC is a _TV_ feature — most PCAP signage monitors don't implement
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
fails — `wlr-randr --output <conn> --off` (output _management_, which Cage
does implement) is the testable blanking path, and what the monitor then
does on signal loss (true standby vs "No signal" OSD loop vs backlight
stays on) is per-model and unverified for the JEESTON. The Zero 3W
schematic/DT wire HDMI CEC (`HDMI_TX_CEC_PORT`) and the Dec 23 bench
confirmed it runtime-present on the board (`/dev/cec0` + `dw_hdmi_cec`
loaded; HDMI disconnected pending a monitor) —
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
best _art_ hardware (matte 4K, flush mount, sensors) but have **no touch** —
only worth it as route C with an IR frame inside a custom enclosure, driven
via HDMI from the SBC. Sizes above 43″ touch get impractical to reach.

## Power & running cost (why presence-off matters most)

| Setup                              | Draw showing      | Annual @AU$0.30/kWh, 24/7 | Notes                                 |
| ---------------------------------- | ----------------- | ------------------------- | ------------------------------------- |
| 43″ LCD + mini-PC                  | ~77–112 W         | AU$200–290                | Signage-guide class figures for 43″   |
| 32″ LCD + mini-PC                  | ~52–72 W          | AU$135–190                |                                       |
| Radxa + 32″ (est.)                 | ~33 W (28+5)      | ~AU$85                    | Panel estimate — measure on the bench |
| Same, presence-off (~4h awake/day) | sleep ≲1–4 W      | **~AU$15–35**             | The single biggest lever              |
| E-ink satellite (InkPoster/Seeed)  | 0 W holding image | < AU$1                    | Art/status only; see below            |

Rules of thumb: power scales with panel _area_ and brightness; standby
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
8. Power path in writing: DDC/CI? CEC? IR codes? Auto-on after PSU restore? (CEC assumed _absent_ unless proven)
9. Matte/anti-reflective front option? (glossy PCAP at 32″ reflects windows across the room — the art-quality tax)
