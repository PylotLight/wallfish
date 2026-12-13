# Design

Principles and the current glass UI, so future changes stay coherent.
Captured references: `docs/assets/{art,art-favourite,controls,notifications}.jpg`
(Electron shot tour under Xvfb — `bun run shot` in `electron/` regenerates
the full set into `electron/shots/`.)

## Principles

1. **Art first.** The panel's resting face is artwork with only a whisper of
   information (clock, weather, one news headline). Anything that looks like
   a computer screen has failed.
2. **Controls on tap, one tap.** No menus to dig through: touch anywhere in
   art mode → controls. A small dock is always one tap away.
3. **Server owns the truth** (ADR 0003). The UI renders server state; it
   never invents mode locally. Multi-client (browser + panel) stays in sync.
4. **Glanceable at distance.** Big clock, large numerals, no body text
   except news headlines. Type scales with the *simulated panel size*
   (CSS container-query units on the stage), not the browser window.
5. **Touch-first ergonomics.** Tiles ≥ ~44px effective, controls in the
   lower/reachable zone, no hover-only affordances, no precision gestures.
6. **Dark when it should be.** Night/off is near-black with a dim clock;
   presence wakes art, touch wakes controls.
7. **No font lucky dips.** Icons are inline SVGs — minimal Linux images
   often lack emoji fonts (we hit tofu boxes in testing).

## Modes & pages

| View | When | Contents |
|---|---|---|
| **Art** | Server mode `art`, or `#/art` route | Full-bleed artwork (crossfade, ~8s), glass clock/date (top-left), weather card (top-right), bottom glass bar: rotating news headline + dock (Controls/Status/Settings). Optional passe-partout mat. |
| **Controls** | Server mode `dashboard`, route `#/controls` | Glass tiles generated from the device registry: tap toggles power; LIFX tiles add brightness slider + temperature chips; climate tile has −/+ stepper; scene tiles are momentary; camera tile placeholder. Idle chip counts down to art. |
| **Status** | Dashboard route `#/status` | Portal health (mode/presence/MQTT/uptime), device states, sensor values, recent event log. |
| **Settings** | Dashboard route `#/settings` | Idle timeout, artwork mat, night toggle, presence simulation (test). Applies immediately. |
| **Off** | Server mode `off` | Near-black, dim clock, "tap anywhere to wake". |

Navigation rules: tapping the art surface goes to Controls (consumed tap,
as in WallPanel-style kiosks); the dock switches pages; any touch resets
the idle timer server-side; leaving the room (presence off) eventually
returns the panel to off even if it was left on Controls→Art. On the art
surface itself: sideways swipe browses pieces (left = next, right =
previous), and a double-tap from rest ♥-favourites the current piece
instead of opening Controls (overlay ♥ button when the overlay is already
up; a ♥ chip lingers bottom-right on favourited pieces).

## Visual language

- **Glass**: `rgba(255,255,255,.05–.16)` gradients, 16–18px backdrop blur
  with saturation, 1px light borders, soft inner top highlight, deep soft
  shadows. Tiles/cards/dock all share the same material.
- **Colour**: art is the colour; UI is neutral white-on-dark. Accent =
  soft green (`#7ee2a8` family) for "on" states; warm amber for the news
  label. Dashboard backdrop is a deep blue-charcoal radial so glass reads
  consistently over any artwork behind art-mode overlays.
- **Motion**: slow crossfades (1.2s art, 0.35s news), no bounces/spinners;
  the only animated thing at rest is the artwork itself.
- **Imagery**: artwork fills the panel (16:9). Portrait art gets a digital
  mat (passe-partout toggle mirrors InkPoster/Frame-TV presentation).

## Responsive behaviour

The stage is a CSS container; all panel type sizes use `cqw` units clamped
to sane px ranges, so the 13.3″→43″ hardware profiles in the test harness
genuinely change feel (target sizes, glance distance). Below ~760px the
tile grid drops to 2 columns and the weather card hides in art mode.

## What good looks like next

- Push updates (SSE) so mode changes are instant, not up-to-2s polls.
- Real camera tile (WebRTC), calendar page, forecast strip in weather card.
- A settings page that persists (server-side config store) and a first-run
  setup flow (broker address, feeds, art source) instead of editing JSON.
- On-screen keyboard only where text entry truly exists (none today —
  deliberately).
