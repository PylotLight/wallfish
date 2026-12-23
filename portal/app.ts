"use strict";
const $ = (s: string): any => document.querySelector(s);
const $$ = (s: string): any => document["querySelectorAll"](s);

// Preview is simulated and fail-closed for anything mutating: device,
// mode, settings and favourite writes stay local. The one exception is
// artwork — the real (read-only) art list and images are passed through so
// the preview shows the actual pieces the panel would show.
const PREVIEW_MODE = new URLSearchParams(location.search).has("preview");
if (PREVIEW_MODE) {
  document.body.classList.add("preview-mode");
  const realFetch = window.fetch.bind(window);
  const preview: any = {
    mode: "art",
    mode_command: { sequence: 0, mode: "art" },
    version: "preview",
    idle_seconds: 60,
    art_interval_seconds: 60,
    settings: {
      art_source: "all",
      art_favourites: [],
      art_clock_enabled: true,
      edge_frame_enabled: true,
      edge_frame_strength: 45,
      edge_frame_width: 45,
      overlay_idle_seconds: 12,
      ui_theme: "glass",
      news_enabled: false,
      corner_info_enabled: true,
      apps_enabled: {},
      routines: [],
    },
    devices: [
      {
        id: "preview-light",
        name: "Sample light",
        type: "lifx",
        on: true,
        available: true,
        brightness_pct: 70,
      },
      {
        id: "preview-ac",
        name: "Sample aircon",
        type: "wfrac",
        on: false,
        available: true,
        ac_mode: "cool",
        indoor_temp_c: 23,
        preset_temp_c: 24,
      },
    ],
    sensors: [],
    scenes: [],
    news: [],
    events: [],
    weather: null,
    device_timers: {},
  };
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      location.href,
    );
    const method = (
      init?.method || (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    let result: any;
    let status = 200;
    let body: any = {};
    try {
      body = JSON.parse(String(init?.body || "{}"));
    } catch {}
    if (method === "GET" && url.pathname === "/api/state") result = preview;
    else if (method === "GET" && url.pathname === "/api/artlist")
      return realFetch(input, init);
    else if (method === "POST" && url.pathname === "/api/device-timer") {
      if (body.clear) delete preview.device_timers[body.id];
      else
        preview.device_timers[body.id] = {
          at: Date.now() + Number(body.minutes || 0) * 60000,
          on: body.on === true,
        };
      result = { ok: true, timer: preview.device_timers[body.id] || null };
    } else if (method === "POST" && url.pathname === "/api/settings") {
      Object.assign(preview.settings, body.settings || {});
      result = { ok: true };
    } else if (method === "POST" && url.pathname === "/api/mode") {
      if (["art", "dashboard", "off"].includes(body.mode)) {
        preview.mode = body.mode;
        preview.mode_command = {
          sequence: preview.mode_command.sequence + 1,
          mode: body.mode,
        };
      }
      result = { ok: true };
    } else if (
      method === "POST" &&
      ["/api/light", "/api/lifx", "/api/wfrac"].includes(url.pathname)
    ) {
      const device = preview.devices.find((d) => d.id === body.id);
      if (device && typeof body.on === "boolean") device.on = body.on;
      if (
        device &&
        body.action === "temp" &&
        typeof body.preset_temp_c === "number"
      )
        device.preset_temp_c = body.preset_temp_c;
      if (device && body.action === "mode") device.ac_mode = body.mode;
      if (device && body.action === "fan") device.fan = body.fan;
      result = { ok: true };
    } else if (method === "POST" && url.pathname === "/api/art/favourite") {
      const favs = new Set<string>(preview.settings.art_favourites || []);
      if (typeof body.url === "string") {
        if (body.favourite) favs.add(body.url);
        else favs.delete(body.url);
      }
      preview.settings.art_favourites = [...favs];
      result = {
        ok: true,
        favourites: [...favs],
        favourite: body.favourite === true,
      };
    } else if (
      method === "POST" &&
      ["/api/touch", "/api/art/seen", "/api/event"].includes(url.pathname)
    ) {
      if (url.pathname === "/api/touch" && preview.mode === "off")
        preview.mode = "art";
      result = { ok: true };
    } else {
      status = 403;
      result = { ok: false, error: "Unavailable in isolated preview" };
    }
    return new Response(JSON.stringify(result), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  window.addEventListener("message", (event) => {
    if (
      event.source !== window.parent ||
      event.data?.type !== "wallfish-preview-settings"
    )
      return;
    const values = event.data.settings || {};
    for (const key of ["edge_frame_strength", "edge_frame_width"]) {
      if (typeof values[key] === "number" && Number.isFinite(values[key]))
        preview.settings[key] = Math.max(0, Math.min(100, values[key]));
    }
    if (typeof values.art_clock_enabled === "boolean")
      preview.settings.art_clock_enabled = values.art_clock_enabled;
    // Apply immediately; the next poll would otherwise lag the sliders.
    try {
      applyEdgeFrame(preview.settings);
      stage.classList.toggle(
        "clock-off",
        preview.settings.art_clock_enabled === false,
      );
    } catch {}
  });
}

// Hardware profiles: panel/host watts are estimates for budgeting, labelled as such in UI.
const PROFILES = {
  radxa32: {
    name: "Radxa Zero 3W + 32in 1080p PCAP (AliExpress open-frame)",
    w: 1920,
    h: 1080,
    diag: 32,
    panelW: 28,
    hostW: 5,
    sleepW: 1.0,
    note: "SBC ~5W est. under browser load; panel estimate — verify seller spec. Touch: true PCAP.",
  },
  dell24: {
    name: "Dell P2424HT 24in 1080p + refurb mini-PC",
    w: 1920,
    h: 1080,
    diag: 23.8,
    panelW: 22,
    hostW: 12,
    sleepW: 1.5,
    note: "Anti-glare IPS; mini-PC idle ~12W measured class. Touch: true PCAP.",
  },
  elo43: {
    name: "Elo 4304L 43in FHD PCAP + mini-PC",
    w: 1920,
    h: 1080,
    diag: 43,
    panelW: 50,
    hostW: 12,
    sleepW: 3.8,
    note: "Elo typical ON 50W, sleep 2.3W (panel) per spec sheet. 51 ppi — soft up close.",
  },
  frame43: {
    name: "Samsung Frame 43in 4K + IR overlay + mini-PC",
    w: 3840,
    h: 2160,
    diag: 43,
    panelW: 80,
    hostW: 12,
    sleepW: 1.0,
    note: "Panel draw is a signage-guide class estimate (43in: 65-100W). Best art; IR touch retrofit.",
  },
  inkposter: {
    name: "InkPoster 31.5in Spectra 6 e-ink (art only)",
    w: 2560,
    h: 1440,
    diag: 31.5,
    panelW: 0,
    hostW: 0,
    sleepW: 0,
    note: "0W holding image; 25,000mAh battery up to ~1yr/charge (vendor). Refresh 10-20s, NO touch.",
  },
  e1004: {
    name: "Seeed reTerminal E1004 13.3in e-ink ESP32 (DIY)",
    w: 1200,
    h: 1600,
    diag: 13.3,
    panelW: 0,
    hostW: 0,
    sleepW: 0,
    note: "Deep-sleep ESP32; up to ~6mo at 6h refresh (vendor). Refresh ~20s, buttons only, no touchscreen.",
  },
};

let serverMode = "off"; // from portal server (authoritative)
let presence = false;
let serverState: any = null;
let artItems: any[] = [],
  artIdx = -1,
  artFront = true;
let tilesSig = "";
let newsIdx = 0;
let walking = false;

// Inline SVG icons (lucide-style strokes): no emoji font dependency on minimal Linux.
const ICON_PATHS = {
  bulb: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
  fan: '<circle cx="12" cy="12" r="1.5"/><path d="M12 10.6C10.2 7.6 10.4 4.9 12 3.4c1.6 1.5 1.8 4.2 0 7.2z"/><path d="M12 10.6C10.2 7.6 10.4 4.9 12 3.4c1.6 1.5 1.8 4.2 0 7.2z" transform="rotate(120 12 12)"/><path d="M12 10.6C10.2 7.6 10.4 4.9 12 3.4c1.6 1.5 1.8 4.2 0 7.2z" transform="rotate(240 12 12)"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  thermo: '<path d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z"/>',
  snow: '<path d="M12 2v20M4.2 6.5l15.6 11M19.8 6.5L4.2 17.5M12 2 9.5 4.5M12 2l2.5 2.5M12 22l-2.5-2.5M12 22l2.5-2.5"/>',
  power: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.8 0"/>',
  video:
    '<rect x="2" y="6" width="13" height="12" rx="2"/><path d="m15 10 7-3.5v11L15 14"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
  activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  note: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h4"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>',
  pin: '<path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
  chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  sparkles:
    '<path d="M12 3l1.7 4.6L18 9.3l-4.3 1.7L12 15.6l-1.7-4.6L6 9.3l4.3-1.7z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><path d="M12 19v3"/>',
  heart:
    '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
  dot: '<circle cx="12" cy="12" r="3.2"/>',
};
function iconSvg(name) {
  const body = ICON_PATHS[name] || ICON_PATHS.dot;
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

// Panel-only mode: inside Electron (preload bridge), ?kiosk=1, or browser fullscreen.
function syncPanelOnly() {
  const on =
    PREVIEW_MODE ||
    Boolean((window as any).kioskAPI) ||
    new URLSearchParams(location.search).has("kiosk") ||
    Boolean(document.fullscreenElement);
  document.body.classList.toggle("panel-only", on);
}
syncPanelOnly();
document.addEventListener("fullscreenchange", syncPanelOnly);

// Remote console mode (?remote=1): phone/laptop control surface instead of
// the touchscreen stage. The portal server is authoritative, so everything
// done here applies to the wall panel live (see initRemote/renderRemote).
// Preview wins over remote: an auth proxy can mangle query params, and a
// preview frame must never boot back into the remote UI (which would nest).
const REMOTE_MODE =
  !PREVIEW_MODE && new URLSearchParams(location.search).has("remote");
if (REMOTE_MODE) {
  const frame = $("#previewFrame");
  const closeBtn = $("#previewClose");
  const sendPreviewSettings = () => {
    frame?.contentWindow?.postMessage(
      {
        type: "wallfish-preview-settings",
        settings: {
          edge_frame_strength: Number($("#previewStrength").value),
          edge_frame_width: Number($("#previewWidth").value),
          art_clock_enabled: $("#previewClock").checked,
        },
      },
      "*",
    );
  };
  const setPreviewOpen = (open: boolean) => {
    if (!frame) return;
    if (open && !frame.getAttribute("src")) frame.src = "/?preview=1&kiosk=1";
    frame.hidden = !open;
    if (closeBtn) closeBtn.hidden = !open;
    document.body.classList.toggle("preview-open", open);
    if (open) sendPreviewSettings();
  };
  $("#previewOpen")?.addEventListener("click", () => setPreviewOpen(true));
  closeBtn?.addEventListener("click", () => setPreviewOpen(false));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && frame && !frame.hidden) setPreviewOpen(false);
  });
  for (const id of ["#previewStrength", "#previewWidth", "#previewClock"])
    $(id)?.addEventListener("input", sendPreviewSettings);
  frame?.addEventListener("load", sendPreviewSettings);
}

// Client-side UI prefs (persisted in localStorage; server persists idle/art-interval).
const uiPrefs = { mat: false };
try {
  Object.assign(
    uiPrefs,
    JSON.parse(localStorage.getItem("wallportal-prefs") || "{}"),
  );
} catch {
  /* defaults */
}
function saveUiPrefs() {
  try {
    localStorage.setItem("wallportal-prefs", JSON.stringify(uiPrefs));
  } catch {
    /* private mode */
  }
}
function applyUiPrefs() {
  $("#artMat")?.classList.toggle("mat", uiPrefs.mat);
  const m1 = $("#matChk"),
    m2 = $("#setMat");
  if (m1) m1.checked = uiPrefs.mat;
  if (m2) m2.checked = uiPrefs.mat;
  // Weather/news visibility is server settings now (see applyServerSettings).
}

const stage = $("#stage");
const ppi = (p) => Math.round(Math.hypot(p.w, p.h) / p.diag);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const route = () => location.hash.replace(/^#\/?/, "") || "controls";

async function post(path, body) {
  try {
    const r = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    });
    return await r.json();
  } catch {
    return null;
  }
}

// Transient message for a command the server rejected (e.g. a LIFX bulb that
// didn't acknowledge). Kept inside the stage so it shows in fullscreen too.
let cmdToastTimer: any = null;
function flash(msg: string) {
  const t = $("#cmdToast");
  if (!t) return;
  t.textContent = msg;
  t.hidden = false;
  if (cmdToastTimer) clearTimeout(cmdToastTimer);
  cmdToastTimer = setTimeout(() => {
    t.hidden = true;
  }, 3200);
}
async function cmd(path, body) {
  const r = await post(path, body);
  if (r && r.ok === false) flash(r.error || "Command failed");
  return r;
}

// --- Main panel (slide-in glass takeover over the art) -------------------
// Everything lives here now: Controls / Apps / Status / Settings tabs plus
// mini-app pages. There is no separate dashboard/settings mode in the UI:
// the server still owns off/art/dashboard for blanking, but the client
// treats the panel as local UI over the art backdrop. (The old hash routes
// mishmash caused the "swipes break / tap lands in Settings" weirdness: a
// leftover #/settings hash + server-mode art rendered the wrong stack.)
// Hashes remain only as deep links (#/settings, #/app-maps, …).
const PANEL_VIEWS = [
  "controls",
  "apps",
  "status",
  "settings",
  "app-notes",
  "app-japanese",
  "app-voice",
  "app-maps",
  "app-showflow",
  "app-chat",
  "app-ai",
];
let panelView = "controls";
let prevServerMode = "";
let lastModeCommand: number | undefined;
// Last time THIS client expressed intent (tap/overlay/panel open). Polls
// lag the server by up to ~1.5s, so a dashboard transition landing just
// after our own tap can look external; renderView uses this to avoid
// spontaneously popping the panel open over a just-favourited artwork.
let lastLocalIntentAt = 0;
function panelOpen(): boolean {
  const panel = $("#dashMode");
  return Boolean(
    panel && !panel.hidden && !panel.classList.contains("closing"),
  );
}
function showPanelView(view: string) {
  if (!PANEL_VIEWS.includes(view)) view = "controls";
  panelView = view;
  for (const p of PANEL_VIEWS) {
    const el = $("#page-" + p);
    if (el) el.hidden = p !== view;
  }
  const tab = view.startsWith("app-") ? "apps" : view;
  $$("[data-panel-tab]").forEach((b) =>
    b.classList.toggle("active", (b as HTMLElement).dataset.panelTab === tab),
  );
  const back = $("#panelBack");
  if (back) back.hidden = !view.startsWith("app-");
  if (view === "app-notes") loadNotes();
  if (view === "app-japanese") renderJapanese();
  if (view === "app-chat") loadChat();
  if (view === "app-showflow") void loadShowflow();
  if (view === "app-maps") initMapView();
  if (view === "status" && serverState) renderStatus(serverState);
}
let panelCloseTimer: ReturnType<typeof setTimeout> | null = null;
function openPanel(view?: string) {
  const dm = $("#dashMode");
  if (!dm) return;
  lastLocalIntentAt = Date.now();
  if (panelCloseTimer) {
    clearTimeout(panelCloseTimer);
    panelCloseTimer = null;
  }
  dm.classList.remove("closing");
  dm.hidden = false;
  setForecastOpen(false);
  hideOverlay();
  showPanelView(view || panelView || "controls");
  resetOverlayTimer();
}
function closePanel() {
  const dm = $("#dashMode");
  panelView = "controls";
  try {
    setMapExpanded(false);
  } catch {}
  if (!dm || dm.hidden) return;
  // Symmetric fade-out (matches the opacity-only open animation); the
  // element stays mounted until the animation ends. Reopening clears the
  // timer above so a fast swipe/reopen never gets stuck hidden.
  dm.classList.add("closing");
  if (panelCloseTimer) clearTimeout(panelCloseTimer);
  panelCloseTimer = setTimeout(() => {
    panelCloseTimer = null;
    dm.classList.remove("closing");
    dm.hidden = true;
  }, 170);
}
function renderView() {
  const off = serverMode === "off";
  const command = serverState?.mode_command;
  const explicitCommand =
    command &&
    lastModeCommand !== undefined &&
    command.sequence !== lastModeCommand;
  if (command) lastModeCommand = command.sequence;
  $("#offMode").hidden = !off;
  $("#artMode").hidden = off; // art backdrop under the panel for art+dashboard
  if (off) {
    closePanel();
    closeNotifications();
    hideOverlay();
    setForecastOpen(false);
  } else if (explicitCommand && command.mode === "art") {
    closePanel();
    closeNotifications();
    hideOverlay();
    setForecastOpen(false);
  } else if (explicitCommand && command.mode === "dashboard") {
    openPanel("controls");
  } else if (serverMode === "art" && prevServerMode === "dashboard") {
    closePanel();
    closeNotifications();
    hideOverlay();
    setForecastOpen(false);
  } else if (
    serverMode === "dashboard" &&
    prevServerMode !== "dashboard" &&
    !panelOpen() &&
    Date.now() - lastLocalIntentAt > 5000
  ) {
    // Another client switched the server to dashboard: reveal the panel
    // once. Suppressed right after local intent (tap/favourite/panel
    // close) because our own poll may still be catching up with a
    // transition we caused — that race popped the panel open by itself
    // ~1s after favouriting. Local closes aren't overridden either way
    // (no transition while the server stays in dashboard).
    openPanel("controls");
  }
  prevServerMode = serverMode;
}
function applyHashView() {
  // NB: route() defaults "" -> "controls"; deep links must use the raw hash.
  const r = location.hash.replace(/^#\/?/, "");
  if (PANEL_VIEWS.includes(r)) openPanel(r);
  else if (r === "art") closePanel();
}
window.addEventListener("hashchange", applyHashView);
$$("[data-panel-tab]").forEach((b) =>
  b.addEventListener("click", () =>
    openPanel((b as HTMLElement).dataset.panelTab),
  ),
);
$("#panelClose")?.addEventListener("click", closePanel);
$("#panelBack")?.addEventListener("click", () => showPanelView("apps"));
$("#panelAllOff")?.addEventListener("click", async () => {
  await post("/api/voice/chat", { text: "all lights off" });
  poll();
});

function applyPresenceUI(on) {
  presence = on;
  // No presence labels on the panel itself anymore (harness button only).
  const pb = $("#presenceBtn");
  if (pb)
    pb.textContent = on
      ? "Simulate: person leaves"
      : "Simulate: someone walks up";
}

// --- touch: a tap on art toggles the overlay (show, then hide back to clean
// art). Controls are deliberate: swipe up, a two-finger tap, or the overlay
// dock buttons. Server stays in art mode for overlay taps
// (intent:"overlay"); only the controls intent switches mode. Overlay
// auto-hides after the configured idle.
// (A QUICK second tap — double-tap — favourites the piece instead; that is
// intercepted in the gesture handler below before onTouch is reached.)
let overlayShown = false;
let overlayTimer: ReturnType<typeof setTimeout> | null = null;
let overlayHideTimer: ReturnType<typeof setTimeout> | null = null;
function showOverlay() {
  lastLocalIntentAt = Date.now();
  setForecastOpen(false);
  overlayShown = true;
  stage.classList.add("art-awake");
  const ov = $("#artOverlay");
  if (ov) {
    if (overlayHideTimer) {
      clearTimeout(overlayHideTimer);
      overlayHideTimer = null;
    }
    ov.hidden = false;
    // Next frame so the opacity/transform transition actually runs.
    requestAnimationFrame(() => {
      if (overlayShown) ov.classList.add("show");
    });
  }
  try {
    renderCornerInfo(serverState);
  } catch {}
  resetOverlayTimer();
}
function hideOverlay() {
  overlayShown = false;
  stage.classList.remove("art-awake");
  lastArtTap = null; // a stale first tap must not pair with a later one
  const ov = $("#artOverlay");
  if (ov) {
    ov.classList.remove("show");
    if (overlayHideTimer) clearTimeout(overlayHideTimer);
    overlayHideTimer = setTimeout(() => {
      overlayHideTimer = null;
      if (!overlayShown) ov.hidden = true;
    }, 240);
  }
  try {
    renderCornerInfo(serverState);
  } catch {}
  if (overlayTimer) {
    clearTimeout(overlayTimer);
    overlayTimer = null;
  }
}
function resetOverlayTimer() {
  if (overlayTimer) clearTimeout(overlayTimer);
  const sec = serverState?.settings?.overlay_idle_seconds ?? 12;
  overlayTimer = setTimeout(() => {
    lastLocalIntentAt = Date.now();
    hideOverlay();
    closePanel();
    closeNotifications();
    setForecastOpen(false);
  }, sec * 1000);
}
function onTouch(source: string, ev?: any) {
  lastLocalIntentAt = Date.now();
  try {
    (window as any).kioskAPI?.touch?.(source);
  } catch (e) {
    /* browser-only */
  }
  // Interactive chrome keeps the overlay up (its own handlers run); a tap
  // on the overlay backdrop or bare artwork toggles the overlay instead.
  const onInteractiveChrome = Boolean(
    ev?.target?.closest?.(
      "#artOverlay button, #artOverlay select, #artOverlay input, #artOverlay a, " +
        "#dashMode, #notifSheet, #osk, #cornerInfo, #artWeatherBox",
    ),
  );
  // The panel is local UI, so backdrop tap semantics are the same whether
  // the server sits in art or dashboard (dashboard just means some client
  // visited the panel within the idle window, possibly before a manual
  // close). Previously dashboard fell through to openPanel() below, so a
  // single tap after closing the panel skipped the overlay entirely and
  // popped the panel straight back up.
  if (serverMode === "art" || serverMode === "dashboard") {
    if (onInteractiveChrome) {
      resetOverlayTimer();
      post("/api/touch", { source, intent: "overlay" });
      return;
    }
    if (!overlayShown) {
      showOverlay();
      post("/api/touch", { source, intent: "overlay" });
      return;
    }
    // Second tap dismisses the overlay back to clean art. Controls are
    // reached deliberately: swipe up, a two-finger tap, or the overlay's
    // own dock buttons — never by escalating a plain tap.
    hideOverlay();
    post("/api/touch", { source, intent: "overlay" });
    return;
  }
  openPanel("controls");
  post("/api/touch", { source, intent: "controls" });
}
// Tap is handled on pointerup (see gesture section) so swipes aren't misread as taps.

// Quick light toggles inside the art overlay (real LIFX devices, icon + state).
let quickSig = "";
function updateQuickLights(s) {
  const lifx = (s.devices || []).filter((d) => d.type === "lifx");
  const sig = lifx.map((d) => d.id).join(",");
  const wrap = $("#quickLights");
  if (!wrap) return;
  if (sig !== quickSig) {
    quickSig = sig;
    wrap.innerHTML = "";
    for (const d of lifx) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "quick-light";
      b.dataset.quick = d.id;
      b.innerHTML = `${iconSvg(d.icon)}<span>${d.name}</span><span class="ql-state"></span>`;
      b.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        const cur = (serverState?.devices || []).find((x) => x.id === d.id);
        await cmd("/api/light", { id: d.id, on: !(cur?.on === true) });
        poll();
      });
      wrap.appendChild(b);
    }
  }
  for (const d of lifx) {
    const el = document.querySelector(`[data-quick="${d.id}"]`);
    if (!el) continue;
    el.classList.toggle("on", Boolean(d.on));
    const st = el.querySelector(".ql-state");
    if (st)
      st.textContent = d.available
        ? `${d.on ? "on" : "off"} · ${d.brightness_pct ?? "--"}%`
        : "unreachable";
  }
}
// Quick aircon toggles inside the art overlay (same pattern as quick lights).
let quickAcSig = "";
function updateQuickAc(s) {
  const acs = (s.devices || []).filter((d) => d.type === "wfrac");
  const wrap = $("#quickAc");
  if (!wrap) return;
  const sig = acs.map((d) => d.id).join(",");
  if (sig !== quickAcSig) {
    quickAcSig = sig;
    wrap.innerHTML = "";
    for (const d of acs) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "quick-light";
      b.dataset.quickac = d.id;
      b.innerHTML = `${iconSvg(d.icon)}<span>${d.name}</span><span class="ql-state"></span>`;
      b.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        const cur = (serverState?.devices || []).find((x) => x.id === d.id);
        await cmd("/api/wfrac", {
          id: d.id,
          action: "power",
          on: !(cur?.on === true),
        });
        poll();
      });
      wrap.appendChild(b);
    }
  }
  for (const d of acs) {
    const el = document.querySelector(`[data-quickac="${d.id}"]`);
    if (!el) continue;
    el.classList.toggle("on", Boolean(d.on));
    const st = el.querySelector(".ql-state");
    if (st)
      st.textContent =
        d.available === false && d.indoor_temp_c == null
          ? "unreachable"
          : `${d.on ? "on" : "off"} · ${fmtT(d.indoor_temp_c)} · ${d.ac_mode ?? "?"}`;
  }
}
// Corner glance at rest (bottom-left): lights-on count + one chip per aircon
// with live indoor temp. Tap anywhere on it opens the Controls panel.
let cornerSig = "";
function renderCornerInfo(s) {
  const wrap = $("#cornerInfo");
  if (!wrap) return;
  const devs = s.devices || [];
  const sig = devs.map((d) => `${d.id}:${d.type}`).join(",");
  if (sig !== cornerSig) {
    cornerSig = sig;
    wrap.innerHTML = "";
    const lifx = devs.filter((d) => d.type === "lifx");
    if (lifx.length) {
      const c = document.createElement("span");
      c.className = "corner-chip";
      c.dataset.corner = "lights";
      c.innerHTML = `${iconSvg("bulb")}<span class="cc-text"></span>`;
      wrap.appendChild(c);
    }
    for (const d of devs.filter((x) => x.type === "wfrac")) {
      const c = document.createElement("span");
      c.className = "corner-chip";
      c.dataset.corner = d.id;
      c.innerHTML = `${iconSvg(d.icon)}<span class="cc-text"></span>`;
      wrap.appendChild(c);
    }
  }
  const lifx = devs.filter((d) => d.type === "lifx");
  const lc = wrap.querySelector('[data-corner="lights"]');
  if (lc) {
    const n = lifx.filter((d) => d.on).length;
    lc.classList.toggle("on", n > 0);
    lc.querySelector(".cc-text")!.textContent =
      n > 0 ? `${n} light${n === 1 ? "" : "s"} on` : "lights off";
  }
  for (const d of devs.filter((x) => x.type === "wfrac")) {
    const c = wrap.querySelector(`[data-corner="${d.id}"]`);
    if (!c) continue;
    c.classList.toggle("on", Boolean(d.on));
    const t = c.querySelector(".cc-text")!;
    t.innerHTML =
      d.available === false && d.indoor_temp_c == null
        ? `${escapeHtml(d.name)} <span class="cc-dim">unreachable</span>`
        : `${escapeHtml(d.name)} <span class="cc-dim">${fmtT(d.indoor_temp_c)} · ${d.ac_mode ?? "?"}${d.on ? ` set ${fmtT(d.preset_temp_c)}` : ""}</span>`;
  }
  wrap.hidden =
    overlayShown ||
    wrap.children.length === 0 ||
    serverState?.settings?.corner_info_enabled === false;
}
$("#cornerInfo")?.addEventListener("click", () => openPanel("controls"));
document.addEventListener("keydown", (e) => {
  if (
    e.key === "Escape" ||
    e.key === "Tab" ||
    (e.target as HTMLElement)?.closest(
      "button, a, input, select, textarea, [contenteditable]",
    )
  )
    return;
  if (e.key.toLowerCase() === "p") setPresence(!presence);
  else onTouch("key");
});
async function setPresence(on) {
  applyPresenceUI(on);
  await post("/api/presence", { present: on });
  poll();
}

// --- dynamic tiles from the portal device registry
const fmtT = (v) => (v == null ? "--" : `${v}°`);
const AC_MODES = ["auto", "cool", "heat", "dry", "fan"];
const AC_FANS = ["auto", "1", "2", "3", "4"];
function tileStateText(d) {
  if (d.type === "wfrac") {
    if (d.available === false && d.indoor_temp_c == null) return "unreachable";
    const err =
      d.error_code && d.error_code !== 0 ? ` · err ${d.error_code}` : "";
    return `${d.on ? "on" : "off"} · ${d.ac_mode ?? "?"} · set ${fmtT(d.preset_temp_c)} · in ${fmtT(d.indoor_temp_c)} · out ${fmtT(d.outdoor_temp_c)} · fan ${d.fan ?? "?"}${err}`;
  }
  if (d.type === "climate") return "";
  if (d.type === "lifx") {
    return d.available
      ? `${d.on ? "on" : "off"} · ${d.brightness_pct ?? "--"}% · ${d.kelvin ?? "--"}K`
      : "unreachable";
  }
  if (d.type === "lock") return d.on ? "locked" : "unlocked";
  return d.on ? "on" : "off";
}
const TIMER_PRESETS = [5, 10, 20, 30, 60];
function deviceTimerOf(s: any, id: string) {
  return s?.device_timers?.[id] || null;
}
function timerLabel(t: any, d: any): string {
  if (!t) return `⏱ ${d.on ? "Off" : "On"} in…`;
  const ms = t.at - Date.now();
  if (ms <= 0) return `⏱ ${t.on ? "On" : "Off"} now`;
  const mins = Math.ceil(ms / 60000);
  const dur =
    mins < 60
      ? `${mins}m`
      : `${Math.floor(mins / 60)}h${mins % 60 ? ` ${mins % 60}m` : ""}`;
  return `⏱ ${t.on ? "On" : "Off"} in ${dur} ✕`;
}
function timerControlHtml(d: any): string {
  const t = deviceTimerOf(serverState, d.id);
  return `<div class="tile-timer" data-timer-wrap="${d.id}">
    <button type="button" class="timer-toggle" data-timer-toggle><span data-timer-label>${timerLabel(t, d)}</span></button>
    <span class="timer-presets" data-timer-presets hidden>${TIMER_PRESETS.map(
      (m) => `<button type="button" data-timer-minutes="${m}">${m}m</button>`,
    ).join(
      "",
    )}<button type="button" data-timer-cancel${t ? "" : " hidden"}>Cancel</button></span>
  </div>`;
}
function wireTimerControls(root: any, d: any) {
  const toggle = root.querySelector("[data-timer-toggle]");
  const presets = root.querySelector("[data-timer-presets]");
  toggle?.addEventListener("click", async (ev: any) => {
    ev.stopPropagation();
    if (presets) presets.hidden = !presets.hidden;
  });
  presets
    ?.querySelectorAll("[data-timer-minutes]")
    .forEach((btn: HTMLElement) => {
      btn.addEventListener("click", async (ev: any) => {
        ev.stopPropagation();
        const cur =
          (serverState?.devices || []).find((x: any) => x.id === d.id) || d;
        const existing = deviceTimerOf(serverState, d.id);
        const on = existing ? existing.on : !cur.on;
        await cmd("/api/device-timer", {
          id: d.id,
          minutes: Number(btn.dataset.timerMinutes),
          on,
        });
        if (presets) presets.hidden = true;
        poll();
      });
    });
  presets
    ?.querySelector("[data-timer-cancel]")
    ?.addEventListener("click", async (ev: any) => {
      ev.stopPropagation();
      await cmd("/api/device-timer", { id: d.id, clear: true });
      if (presets) presets.hidden = true;
      poll();
    });
}
function refreshTimerControls(root: any, s: any, d: any) {
  const wrap = root.querySelector?.(`[data-timer-wrap="${d.id}"]`);
  if (!wrap) return;
  const t = deviceTimerOf(s, d.id);
  const label = wrap.querySelector("[data-timer-label]");
  if (label) label.textContent = timerLabel(t, d);
  wrap
    .querySelector("[data-timer-toggle]")
    ?.classList.toggle("active", Boolean(t));
  const cancel = wrap.querySelector("[data-timer-cancel]");
  if (cancel) cancel.hidden = !t;
}
function buildTiles(s) {
  const wrap = $("#tiles");
  wrap.innerHTML = "";
  for (const d of s.devices || []) {
    if (d.type === "climate") {
      const div = document.createElement("div");
      div.className = "tile static";
      div.dataset.device = d.id;
      div.innerHTML = `<span class="tile-icon">${iconSvg(d.icon)}</span><span class="tile-name">${d.name}</span>
        <span class="thermo"><button type="button" data-thermo="-0.5">−</button><b class="thermo-val">${(d.value ?? 21).toFixed(1)}${d.unit || ""}</b><button type="button" data-thermo="0.5">+</button></span>`;
      wrap.appendChild(div);
    } else if (d.type === "wfrac") {
      const div = document.createElement("div");
      div.className = "tile wfrac-tile" + (d.on ? " on" : "");
      div.dataset.device = d.id;
      const chip = (group, val, active, label) =>
        `<button type="button" class="ac-chip${active ? " active" : ""}" data-ac-${group}="${val}">${label}</button>`;
      div.innerHTML = `
        <div class="tile-head">
          <span class="tile-icon">${iconSvg(d.icon)}</span>
          <span class="tile-name">${d.name}</span>
          <button type="button" class="ac-power" data-ac-power aria-label="${d.name} power">${iconSvg("power")}</button>
        </div>
        <div class="ac-temps"><b data-ac-indoor>${fmtT(d.indoor_temp_c)}</b><span class="muted" data-ac-out>out ${fmtT(d.outdoor_temp_c)}</span></div>
        <span class="thermo ac-preset"><button type="button" data-ac-step="-0.5" aria-label="setpoint down">−</button><b data-ac-preset>${fmtT(d.preset_temp_c)}</b><button type="button" data-ac-step="0.5" aria-label="setpoint up">+</button></span>
        <div class="ac-chips">${AC_MODES.map((m) => chip("mode", m, d.ac_mode === m, m)).join("")}</div>
        <div class="ac-chips">${AC_FANS.map((f) => chip("fan", f, d.fan === f, f === "auto" ? "auto fan" : `fan ${f}`)).join("")}</div>
        <span class="tile-state" data-ac-state>${tileStateText(d)}</span>
        ${timerControlHtml(d)}`;
      const cur = () =>
        (serverState?.devices || []).find((x) => x.id === d.id) || d;
      div
        .querySelector("[data-ac-power]")!
        .addEventListener("click", async (ev) => {
          ev.stopPropagation();
          await cmd("/api/wfrac", {
            id: d.id,
            action: "power",
            on: !(cur().on === true),
          });
          poll();
        });
      div.querySelectorAll<HTMLElement>("[data-ac-step]").forEach((btn) => {
        btn.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          const v =
            Math.round(
              ((cur().preset_temp_c ?? 24) +
                parseFloat(btn.dataset.acStep || "0")) *
                2,
            ) / 2;
          await cmd("/api/wfrac", {
            id: d.id,
            action: "temp",
            preset_temp_c: v,
          });
          poll();
        });
      });
      div.querySelectorAll<HTMLElement>("[data-ac-mode]").forEach((btn) => {
        btn.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          if (btn.dataset.acMode === cur().ac_mode) return;
          await cmd("/api/wfrac", {
            id: d.id,
            action: "mode",
            mode: btn.dataset.acMode,
          });
          poll();
        });
      });
      div.querySelectorAll<HTMLElement>("[data-ac-fan]").forEach((btn) => {
        btn.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          if (btn.dataset.acFan === cur().fan) return;
          await cmd("/api/wfrac", {
            id: d.id,
            action: "fan",
            fan: btn.dataset.acFan,
          });
          poll();
        });
      });
      wireTimerControls(div, d);
      wrap.appendChild(div);
    } else if (d.type === "lifx") {
      const div = document.createElement("div");
      div.className = "tile" + (d.on ? " on" : "");
      div.dataset.device = d.id;
      div.innerHTML = `
        <button type="button" class="tile-main" data-lifx-power>
          <span class="tile-icon">${iconSvg(d.icon)}</span>
          <span class="tile-name">${d.name}</span>
          <span class="tile-state">${tileStateText(d)}</span>
        </button>
        <div class="lifx-controls">
          <input type="range" min="5" max="100" step="1" value="${d.brightness_pct ?? 60}" data-lifx-bright aria-label="${d.name} brightness">
          <button type="button" class="temp-chip" data-lifx-temp="2200">2200K</button>
          <button type="button" class="temp-chip" data-lifx-temp="2700">2700K</button>
          <button type="button" class="temp-chip" data-lifx-temp="4000">4000K</button>
        </div>
        ${timerControlHtml(d)}`;
      div
        .querySelector("[data-lifx-power]")!
        .addEventListener("click", async (ev) => {
          ev.stopPropagation();
          const cur = (serverState?.devices || []).find((x) => x.id === d.id);
          const next = !(cur?.on === true);
          div.classList.toggle("on", next);
          const r = await cmd("/api/light", { id: d.id, on: next });
          if (r && r.ok === false) {
            // Revert the optimistic toggle; the bulb never acknowledged.
            div.classList.toggle("on", cur?.on === true);
            const st = div.querySelector(".tile-state");
            if (st) st.textContent = "no response";
          }
          poll();
        });
      div
        .querySelector("[data-lifx-bright]")!
        .addEventListener("change", async (ev) => {
          ev.stopPropagation();
          await cmd("/api/lifx", {
            id: d.id,
            action: "brightness",
            brightness_pct: parseInt(ev.target.value, 10),
          });
          poll();
        });
      div.querySelectorAll<HTMLElement>("[data-lifx-temp]").forEach((btn) => {
        btn.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          await cmd("/api/lifx", {
            id: d.id,
            action: "temp",
            kelvin: parseInt(btn.dataset.lifxTemp || "2700", 10),
          });
          poll();
        });
      });
      wireTimerControls(div, d);
      wrap.appendChild(div);
    } else {
      const b = document.createElement("button");
      b.className = "tile" + (d.on ? " on" : "");
      b.dataset.device = d.id;
      b.innerHTML = `<span class="tile-icon">${iconSvg(d.icon)}</span><span class="tile-name">${d.name}</span><span class="tile-state">${tileStateText(d)}</span>`;
      b.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        const cur = (serverState?.devices || []).find((x) => x.id === d.id);
        const next = !(cur?.on === true);
        b.classList.toggle("on", next);
        b.querySelector(".tile-state")!.textContent =
          d.type === "lock"
            ? next
              ? "locked"
              : "unlocked"
            : next
              ? "on"
              : "off";
        await post("/api/light", { id: d.id, on: next });
        poll();
      });
      wrap.appendChild(b);
    }
  }
  for (const sn of s.sensors || []) {
    const div = document.createElement("div");
    div.className = "tile static";
    div.dataset.sensor = sn.id;
    div.innerHTML = `<span class="tile-icon">${iconSvg("activity")}</span><span class="tile-name">${sn.name}</span><span class="tile-state">${sn.value ?? "—"}${sn.unit || ""}</span>`;
    wrap.appendChild(div);
  }
  const cam = document.createElement("div");
  cam.className = "tile static cam";
  cam.innerHTML = `<span class="tile-icon">${iconSvg("video")}</span><span class="tile-name">Front door camera</span><span class="tile-state">placeholder — real: WebRTC via go2rtc</span>`;
  wrap.appendChild(cam);
  for (const sc of s.scenes || []) {
    const b = document.createElement("button");
    b.className = "tile";
    b.innerHTML = `<span class="tile-icon">${iconSvg(sc.icon)}</span><span class="tile-name">${sc.name}</span><span class="tile-state">run</span>`;
    b.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      b.classList.add("on");
      await post("/api/scene", { id: sc.id });
      setTimeout(() => b.classList.remove("on"), 700);
    });
    wrap.appendChild(b);
  }
  wrap.onclick = async (ev) => {
    const btn = ev.target.closest("[data-thermo]");
    if (!btn) return;
    ev.stopPropagation();
    const cur = (serverState?.devices || []).find((x) => x.type === "climate");
    if (!cur) return;
    const v =
      Math.round(((cur.value ?? 21) + parseFloat(btn.dataset.thermo)) * 2) / 2;
    await post("/api/thermostat", { value: v });
    poll();
  };
}
function updateTiles(s) {
  const sig = JSON.stringify([
    (s.devices || []).map((d) => d.id),
    (s.sensors || []).map((x) => x.id),
    (s.scenes || []).map((x) => x.id),
  ]);
  if (sig !== tilesSig) {
    tilesSig = sig;
    buildTiles(s);
  }
  for (const d of s.devices || []) {
    const el = document.querySelector(`[data-device="${d.id}"]`);
    if (!el) continue;
    if (d.type === "wfrac") {
      el.classList.toggle("on", !!d.on);
      const indoor = el.querySelector("[data-ac-indoor]");
      if (indoor) indoor.textContent = fmtT(d.indoor_temp_c);
      const out = el.querySelector("[data-ac-out]");
      if (out) out.textContent = `out ${fmtT(d.outdoor_temp_c)}`;
      const preset = el.querySelector("[data-ac-preset]");
      if (preset) preset.textContent = fmtT(d.preset_temp_c);
      el.querySelectorAll<HTMLElement>("[data-ac-mode]").forEach((b) =>
        b.classList.toggle("active", b.dataset.acMode === d.ac_mode),
      );
      el.querySelectorAll<HTMLElement>("[data-ac-fan]").forEach((b) =>
        b.classList.toggle("active", b.dataset.acFan === d.fan),
      );
      const st = el.querySelector("[data-ac-state]");
      if (st) st.textContent = tileStateText(d);
      refreshTimerControls(el, s, d);
    } else if (d.type === "climate") {
      const v = el.querySelector(".thermo-val");
      if (v) v.textContent = `${(d.value ?? 21).toFixed(1)}${d.unit || ""}`;
    } else {
      el.classList.toggle("on", !!d.on);
      const st = el.querySelector(".tile-state");
      if (st) st.textContent = tileStateText(d);
      const range = el.querySelector<HTMLInputElement>("[data-lifx-bright]");
      if (range && d.brightness_pct != null && document.activeElement !== range)
        range.value = d.brightness_pct;
      refreshTimerControls(el, s, d);
    }
  }
  for (const sn of s.sensors || []) {
    const el = document.querySelector(`[data-sensor="${sn.id}"]`);
    if (el)
      el.querySelector(".tile-state")!.textContent =
        `${sn.value ?? "—"}${sn.unit || ""}`;
  }
}

// --- status page
function fmtUptime(sec) {
  if (!sec && sec !== 0) return "—";
  const h = Math.floor(sec / 3600),
    m = Math.floor((sec % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}
function renderStatus(s) {
  const rows = (pairs) =>
    pairs.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");
  $("#statusPortal").innerHTML = rows([
    ["Mode", s.mode],
    ["Presence", s.presence ? "detected" : "none"],
    ["Portal", location.host],
    [
      "MQTT broker",
      `${s.mqtt_host || "?"}:${s.mqtt_port || "?"} ${
        s.mqtt_connected ? "connected" : `— ${s.mqtt_error || "reconnecting…"}`
      }`,
    ],
    ["Install", s.install_kind || "source"],
    ["Idle → art", `${s.idle_seconds}s`],
    ["Uptime", fmtUptime(s.uptime_seconds)],
  ]);
  $("#statusDevices").innerHTML = rows(
    (s.devices || []).map((d) => [
      d.name,
      d.type === "climate" ? `${d.value}${d.unit || ""}` : tileStateText(d),
    ]),
  );
  $("#statusSensors").innerHTML = rows(
    (s.sensors || []).map((x) => [x.name, `${x.value ?? "—"}${x.unit || ""}`]),
  );
  $("#statusEvents").innerHTML = (s.events || [])
    .slice(0, 12)
    .map((e) => `<li>${e.replace(/</g, "&lt;")}</li>`)
    .join("");
}

// --- settings page bindings
$("#setIdle").addEventListener("change", async (e) => {
  $("#idleSel").value = e.target.value;
  await post("/api/idle", { seconds: parseInt(e.target.value, 10) });
  poll();
});
$("#setMat").addEventListener("change", (e) => {
  uiPrefs.mat = e.target.checked;
  saveUiPrefs();
  applyUiPrefs();
});
const postSettings = (patch) => post("/api/settings", { settings: patch });
$("#setWeather").addEventListener("change", (e) =>
  postSettings({ weather_enabled: e.target.checked }),
);
$("#setOsk")?.addEventListener("change", (e: any) =>
  postSettings({ osk_enabled: e.target.checked }),
);
$("#setNews").addEventListener("change", (e) =>
  postSettings({ news_enabled: e.target.checked }),
);
$("#setClock24").addEventListener("change", (e) =>
  postSettings({ clock_24h: e.target.checked }),
);
$("#setDensity").addEventListener("change", (e) =>
  postSettings({ ui_density: e.target.value }),
);
$("#setAccent").addEventListener("change", (e) =>
  postSettings({ accent: e.target.value }),
);
$("#setOverlayIdle").addEventListener("change", (e) =>
  postSettings({ overlay_idle_seconds: parseInt(e.target.value, 10) }),
);
$("#setArtSource").addEventListener("change", async (e) => {
  await postSettings({ art_source: e.target.value });
  await poll();
});
$("#setStudyCount").addEventListener("change", (e) =>
  postSettings({ study_count: parseInt(e.target.value, 10) }),
);
$("#setWxSave").addEventListener("click", () =>
  postSettings({
    weather_location: {
      label: $("#setWxLabel").value.trim(),
      latitude: parseFloat($("#setWxLat").value),
      longitude: parseFloat($("#setWxLon").value),
    },
  }),
);
const FEED_PACKS = {
  tech: [
    { label: "Hacker News", url: "https://news.ycombinator.com/rss" },
    { label: "Wccftech", url: "https://wccftech.com/feed/" },
  ],
  world: [
    { label: "BBC World", url: "https://feeds.bbci.co.uk/news/world/rss.xml" },
    { label: "Guardian World", url: "https://www.theguardian.com/world/rss" },
  ],
};
function applyFeedPack(name) {
  const feeds = FEED_PACKS[name] || [];
  $("#setNewsFeeds").value = feeds
    .map((f) => `${f.label} | ${f.url}`)
    .join("\n");
  postSettings({ news_feeds: feeds });
}
$("#setFeedsTech")?.addEventListener("click", () => applyFeedPack("tech"));
$("#setFeedsWorld")?.addEventListener("click", () => applyFeedPack("world"));
$("#setFeedsSave").addEventListener("click", () => {
  const feeds = $("#setNewsFeeds")
    .value.split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [label, url] = l.split("|").map((x) => (x || "").trim());
      return url ? { label: label || url, url } : { label: l, url: l };
    })
    .filter((f) => /^https?:\/\//.test(f.url));
  postSettings({ news_feeds: feeds });
});
$$(".app-toggle").forEach((el) => {
  el.addEventListener("change", () =>
    postSettings({ apps_enabled: { [el.dataset.app]: el.checked } }),
  );
});
const chatField = (sel, key) =>
  $(sel)?.addEventListener("change", (e) =>
    postSettings({ chat: { [key]: e.target.value } }),
  );
chatField("#setTgToken", "telegram_bot_token");
chatField("#setTgChat", "telegram_chat_id");
chatField("#setDcWebhook", "discord_webhook_url");
chatField("#setDcBotToken", "discord_bot_token");
chatField("#setDcChannel", "discord_channel_id");
const saveVoice = () =>
  postSettings({
    voice: {
      whisper_base_url: $("#setWhisperUrl").value.trim(),
      tts_base_url: $("#setTtsUrl").value.trim(),
      tts_voice: $("#setTtsVoice").value.trim(),
      ollama_base_url: $("#setOllamaUrl").value.trim(),
      ollama_model: $("#setOllamaModel").value.trim(),
      wake_word: $("#setWakeWord").value.trim(),
    },
  });
for (const sel of [
  "#setWhisperUrl",
  "#setTtsUrl",
  "#setTtsVoice",
  "#setOllamaUrl",
  "#setOllamaModel",
  "#setWakeWord",
]) {
  $(sel)?.addEventListener("change", saveVoice);
}
const saveArtOnline = () =>
  postSettings({
    art_online: {
      enabled: $("#setArtOnline").checked,
      providers: [...$$(".art-provider:checked")].map(
        (e) => e.dataset.provider,
      ),
      queries: {
        wikimedia: $("#setArtQueryWiki").value.trim(),
        wallhaven: $("#setArtQueryWall").value.trim(),
        openverse: $("#setArtQueryOpenverse").value.trim(),
        unsplash: $("#setArtQueryUnsplash").value.trim(),
        pexels: $("#setArtQueryPexels").value.trim(),
        pixabay: $("#setArtQueryPixabay").value.trim(),
      },
      api_keys: {
        unsplash: $("#setUnsplashKey").value.trim(),
        pexels: $("#setPexelsKey").value.trim(),
        pixabay: $("#setPixabayKey").value.trim(),
      },
    },
  });
for (const sel of [
  "#setArtOnline",
  "#setArtQueryWiki",
  "#setArtQueryWall",
  "#setArtQueryOpenverse",
  "#setArtQueryUnsplash",
  "#setArtQueryPexels",
  "#setArtQueryPixabay",
  "#setUnsplashKey",
  "#setPexelsKey",
  "#setPixabayKey",
]) {
  $(sel)?.addEventListener("change", saveArtOnline);
}
$$(".art-provider").forEach((el) =>
  el.addEventListener("change", saveArtOnline),
);
$("#setNaturePack")?.addEventListener("click", async () => {
  $("#setArtQueryWiki").value = "nature landscape";
  $("#setArtQueryWall").value = "nature landscape";
  $("#setArtQueryOpenverse").value = "nature mountains lake";
  $("#setArtQueryUnsplash").value = "nature landscape";
  $("#setArtQueryPexels").value = "nature landscape";
  $("#setArtQueryPixabay").value = "nature landscape";
  const pack = [
    "unsplash",
    "pexels",
    "pixabay",
    "wikimedia",
    "wallhaven",
    "wallpaperaccess",
    "wallpaperscom",
  ];
  $$(".art-provider").forEach((el) => {
    el.checked = pack.includes(el.dataset.provider);
  });
  $("#setArtOnline").checked = true;
  $("#setArtSource").value = "online";
  saveArtOnline();
  await postSettings({ art_source: "online" });
  await poll();
});
$("#setArtHistoryReset")?.addEventListener("click", async () => {
  const b: any = $("#setArtHistoryReset");
  if (b) b.disabled = true;
  await post("/api/art/history/reset", {}).catch(() => {});
  await refreshArtList().catch(() => {});
  if (b) {
    b.textContent = "Seen history cleared ✓";
    setTimeout(() => {
      b.textContent = "Reset seen history";
      b.disabled = false;
    }, 2000);
  }
});
const saveTv = () =>
  postSettings({
    tv: {
      enabled: $("#setTvEnabled").checked,
      ip: $("#setTvIp").value.trim(),
      mac: $("#setTvMac").value.trim(),
      port: parseInt($("#setTvPort").value, 10) || 8001,
      dim_pct: parseInt($("#setTvDim").value, 10) || 35,
    },
  });
$("#setTvEnabled").addEventListener("change", saveTv);
$("#setTvIp").addEventListener("change", saveTv);
$("#setTvMac").addEventListener("change", saveTv);
$("#setTvPort").addEventListener("change", saveTv);
$("#setTvDim")?.addEventListener("change", saveTv);
$("#setUpdateUrl").addEventListener("change", (e) =>
  postSettings({ update: { manifest_url: e.target.value.trim() } }),
);
$("#setRemotePassword")?.addEventListener("change", async (e: any) => {
  await postSettings({ remote_password: e.target.value });
  e.target.value = "";
  poll();
});
$("#setBrightness")?.addEventListener("change", async (e: any) => {
  await postSettings({
    display_brightness_pct: parseInt(e.target.value, 10),
  });
  poll();
});
$("#setPanelMac")?.addEventListener("change", async (e: any) => {
  await postSettings({ panel_mac: e.target.value.trim() });
  poll();
});
$("#setSuspendBtn")?.addEventListener("click", async () => {
  if (
    !confirm(
      "Sleep this device? The screen goes black and the panel pauses until the device wakes (power button/touch/keyboard, depending on hardware).",
    )
  )
    return;
  const api = (window as any).kioskAPI;
  if (api?.suspendDevice) {
    api.suspendDevice();
    return;
  }
  const r = await post("/api/remote/device/suspend", {});
  if (r?.ok === false) flash(r.error || "Suspend request failed");
});
for (const [sel, key] of [
  ["#setTheme", "ui_theme"],
  ["#setFxQuality", "fx_quality"],
  ["#setEdgeFrame", "edge_frame_enabled"],
  ["#setCornerInfo", "corner_info_enabled"],
  ["#setArtClock", "art_clock_enabled"],
] as const) {
  $(sel)?.addEventListener("change", (e: any) =>
    postSettings({
      [key]:
        key === "ui_theme" || key === "fx_quality"
          ? e.target.value
          : e.target.checked,
    }),
  );
}
let edgeFrameSettings: any = {};
function applyEdgeFrame(st: any) {
  edgeFrameSettings = st;
  const strength = Math.max(
    0,
    Math.min(100, Number(st.edge_frame_strength ?? 45)),
  );
  const width = Math.max(0, Math.min(100, Number(st.edge_frame_width ?? 45)));
  // Interpolate every part of the effect from strength along a soft curve.
  // Fixed saturate/brightness at low blur radii is what made low values snap
  // to a strong-looking edge; here 10% is barely-visible and 100% is full.
  const s = strength / 100;
  const curve = Math.pow(s, 1.5);
  stage.style.setProperty("--edge-blur", `${(curve * 16).toFixed(2)}px`);
  stage.style.setProperty("--edge-sat", String(1 + 0.22 * curve));
  stage.style.setProperty("--edge-bright", String(1 - 0.16 * curve));
  stage.style.setProperty("--edge-shade", String(0.2 * Math.pow(s, 1.8)));
  // A feathered rounded rectangle keeps the clear area parallel to the
  // display edges, unlike an elliptical radial gradient on wide screens.
  const w = stage.clientWidth;
  const h = stage.clientHeight;
  if (w && h && width) {
    const edge = Math.min(w, h) * width * 0.0012;
    const inset = edge * 0.8;
    const radius = edge * 1.25;
    const feather = Math.max(0.5, edge * 0.45);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><filter id="soft" x="-1" y="-1" width="3" height="3" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${feather}"/></filter><mask id="frame" maskUnits="userSpaceOnUse"><rect width="${w}" height="${h}" fill="white"/><rect x="${inset}" y="${inset}" width="${Math.max(0, w - 2 * inset)}" height="${Math.max(0, h - 2 * inset)}" rx="${radius}" fill="black" filter="url(#soft)"/></mask></defs><rect width="${w}" height="${h}" fill="white" mask="url(#frame)"/></svg>`;
    const mask = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
    stage.style.setProperty("--edge-mask", mask);
  }
  stage.classList.toggle(
    "edge-off",
    st.edge_frame_enabled === false || !strength || !width,
  );
}
new ResizeObserver(() => applyEdgeFrame(edgeFrameSettings)).observe(stage);
for (const [selector, key] of [
  ["#setEdgeStrength", "edge_frame_strength"],
  ["#setEdgeWidth", "edge_frame_width"],
  ["#remoteEdgeStrength", "edge_frame_strength"],
  ["#remoteEdgeWidth", "edge_frame_width"],
] as const) {
  $(selector)?.addEventListener("input", (e: any) =>
    applyEdgeFrame({ ...serverState?.settings, [key]: Number(e.target.value) }),
  );
  $(selector)?.addEventListener("change", (e: any) =>
    postSettings({ [key]: Number(e.target.value) }),
  );
}
const saveMqtt = () =>
  postSettings({
    mqtt_host: $("#setMqttHost").value.trim() || "127.0.0.1",
    mqtt_port: parseInt($("#setMqttPort").value, 10) || 1883,
  });
$("#setMqttHost")?.addEventListener("change", saveMqtt);
$("#setMqttPort")?.addEventListener("change", saveMqtt);
const DEFAULT_MANIFEST_URL =
  "https://github.com/PylotLight/wallfish/releases/latest/download/manifest.json";
$("#setUpdatePreset")?.addEventListener("click", async () => {
  const el = $("#setUpdateUrl");
  if (el) el.value = DEFAULT_MANIFEST_URL;
  await postSettings({ update: { manifest_url: DEFAULT_MANIFEST_URL } });
  $("#setUpdateStatus").textContent = "GitHub releases preset saved";
  poll();
});
$("#setUpdateCheck").addEventListener("click", async () => {
  const st = $("#setUpdateStatus");
  if (st) st.textContent = "Checking portal…";
  const r = await post("/api/update/check", {});
  const u = r?.update || {};
  if (st)
    st.textContent =
      u.available && u.latest?.version
        ? `Portal v${u.latest.version} available`
        : u.error
          ? `Portal check failed: ${u.error}`
          : `Portal up to date ✓ (v${r?.version || serverState?.version || "?"})`;
  poll();
});
// Shell (Electron panel app) self-update: main process stages the new
// release in the background and notifies us here; applying flips the
// versioned symlink and relaunches the shell.
try {
  const api = (window as any).kioskAPI;
  if (api?.appVersion) {
    api
      .appVersion()
      .then((v: string) => {
        const el = $("#setShellVersion");
        // Unpackaged/dev runs report the Electron library version here;
        // packaged installs stamp the real shell version in resources/app.
        if (el && v)
          el.textContent = v === api.electronVersion ? "dev build" : `v${v}`;
        // Report the real shell version to the portal so the remote
        // console can show/trigger updates for this screen.
        if (v && v !== api.electronVersion)
          void post("/api/shell/info", { version: v });
      })
      .catch(() => {});
    // Display hardware caps (brightnessctl/ddcutil/hyprctl/wlopm/css) +
    // applied results, so Settings/Remote can show what's really driving
    // this screen.
    api
      .displayState?.()
      .then((st: any) => {
        if (!st) return;
        if (st.caps) void post("/api/display/info", st.caps);
        if (st.brightness)
          void post("/api/display/info", {
            method: st.brightness.method,
            brightness_pct: st.brightness.brightness_pct,
            ok: st.brightness.ok,
          });
        if (st.power)
          void post("/api/display/info", {
            method: st.power.method,
            on: st.power.on,
            ok: st.power.ok,
          });
      })
      .catch(() => {});
    api.onDisplayApplied?.((info: any) => {
      void post("/api/display/info", {
        method: info.method,
        brightness_pct: info.brightness_pct,
        ok: info.ok,
      });
    });
    api.onDisplayPower?.((info: any) => {
      void post("/api/display/info", {
        method: info.method,
        on: info.on,
        ok: info.ok,
      });
    });
    api.onDeviceSuspendResult?.((info: any) => {
      void post("/api/device/suspend/result", {
        ok: info.ok,
        method: info.method,
      });
    });
    // GPU renderer probe: software GL (SwiftShader/llvmpipe) makes
    // backdrop blurs very expensive — the renderer auto-enables lowfx
    // (unless fx_quality=high) and reports it for the remote console.
    try {
      const gc = document.createElement("canvas");
      const gl: any =
        gc.getContext("webgl") || (gc as any).getContext("experimental-webgl");
      let gpu = "";
      if (gl) {
        const ext = gl.getExtension("WEBGL_debug_renderer_info");
        gpu = ext
          ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL))
          : String(gl.getParameter(gl.RENDERER) || "");
      }
      if (!gpu) gpu = "none (WebGL unavailable)";
      (window as any).__gpuRenderer = gpu;
      void post("/api/display/info", { gpuRenderer: gpu });
    } catch {}
    const row = $("#setShellUpdate");
    if (row) row.hidden = false;
  } else {
    const el = $("#setShellVersion");
    if (el) el.textContent = "— (browser)";
  }
  api?.onShellUpdate?.((info: any) => {
    void post("/api/shell-update/result", {
      result: "available",
      version: info.version,
      current: info.current,
    });
    const b = $("#shellUpdateBanner");
    const t = $("#shellUpdateText");
    const text = `Panel app v${info.current} → v${info.version} ready`;
    if (t) t.textContent = text;
    if (b) b.hidden = false;
    $("#setShellUpdateStatus").textContent = text;
    $("#setShellUpdate").hidden = false;
    const ab = $("#setShellUpdateApply");
    if (ab) ab.hidden = false;
  });
  api?.onShellUpdateCheck?.((info: any) => {
    void post("/api/shell-update/result", {
      result: info.result,
      version: info.version,
      current: info.current,
    });
    const st = $("#setShellUpdateStatus");
    if (!st) return;
    if (info.result === "up-to-date")
      st.textContent = `Panel app up to date ✓ (v${info.current})`;
    else if (info.result === "available")
      st.textContent = `Panel app v${info.version} ready — restart to apply`;
    else if (info.result === "checking") st.textContent = "Checking panel app…";
    else if (info.result === "disabled")
      st.textContent = "Panel app updates unavailable in this install";
    else
      st.textContent = `Panel app check failed: ${String(info.result).replace(/^failed:/, "")}`;
  });
} catch {}
$("#setShellCheck")?.addEventListener("click", () => {
  const st = $("#setShellUpdateStatus");
  const api = (window as any).kioskAPI;
  if (!api?.checkShellUpdate) {
    if (st)
      st.textContent = "Panel app check is only available in the panel app";
    return;
  }
  if (st) st.textContent = "Checking panel app…";
  api.checkShellUpdate();
});
function restartPanelApp() {
  try {
    (window as any).kioskAPI?.applyShellUpdate();
  } catch {}
}
$("#shellUpdateNowBtn")?.addEventListener("click", restartPanelApp);
$("#setShellUpdateApply")?.addEventListener("click", restartPanelApp);
$("#shellUpdateLaterBtn")?.addEventListener("click", () => {
  const b = $("#shellUpdateBanner");
  if (b) b.hidden = true;
});
$("#setArtInterval").addEventListener("change", async (e) => {
  await post("/api/art-interval", { seconds: parseInt(e.target.value, 10) });
  poll();
});
$("#setNight").addEventListener("click", async () => {
  await post("/api/night", { on: !(serverState?.manual_off === true) });
  poll();
});
$("#setPresence").addEventListener("click", () => setPresence(!presence));

// --- harness
$("#profileSel").addEventListener("change", renderProfile);
$("#idleSel").addEventListener("change", async (e) => {
  $("#setIdle").value = e.target.value;
  await post("/api/idle", { seconds: parseInt(e.target.value, 10) });
  renderProfile();
});
$("#matChk").addEventListener("change", (e) => {
  uiPrefs.mat = e.target.checked;
  saveUiPrefs();
  applyUiPrefs();
});
$("#presenceBtn").addEventListener("click", () => setPresence(!presence));
$("#nightBtn").addEventListener("click", async () => {
  await post("/api/night", { on: !(serverState?.manual_off === true) });
  poll();
});
$("#fsBtn").addEventListener("click", () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else stage.requestFullscreen?.();
});
$("#tariffIn").addEventListener("input", renderProfile);
$("#awakeIn").addEventListener("input", renderProfile);

$("#walkBtn").addEventListener("click", async () => {
  if (walking) return;
  walking = true;
  const restoreIdle = parseInt($("#idleSel").value, 10);
  try {
    await post("/api/event", {
      msg: "walk-away sequence started (server-side, idle forced to 5s)",
    });
    await post("/api/idle", { seconds: 5 });
    await setPresence(true);
    await sleep(1500);
    onTouch("demo-sequence");
    await sleep(1500);
    await sleep(6500);
    poll();
    await setPresence(false);
    await sleep(6500);
    poll();
    await post("/api/event", { msg: "walk-away sequence finished" });
  } finally {
    await post("/api/idle", { seconds: restoreIdle });
    walking = false;
    poll();
  }
});

function renderProfile() {
  const key = $("#profileSel").value || "radxa32";
  const p = PROFILES[key];
  const awakeH = Math.min(
    24,
    Math.max(0, parseFloat($("#awakeIn").value) || 0),
  );
  const tariff = Math.max(0, parseFloat($("#tariffIn").value) || 0);
  const onW = p.panelW + p.hostW;
  const kwhYr = ((onW * awakeH + p.sleepW * (24 - awakeH)) * 365) / 1000;
  const kwh247 = (onW * 8760) / 1000;
  stage.style.aspectRatio = `${p.w} / ${p.h}`;
  $("#profileLine").textContent =
    `${p.name} · ${p.w}×${p.h} · ${p.diag}in · ~${ppi(p)} ppi · ${p.note}`;
  $("#powerOut").innerHTML =
    `Estimate at ${awakeH}h awake/day: <b>${onW}W on</b>, ${p.sleepW}W asleep → <b>${kwhYr.toFixed(0)} kWh/yr ≈ AUD $${(kwhYr * tariff).toFixed(0)}/yr</b> ` +
    `(at $${tariff}/kWh). Always-on would be ${kwh247.toFixed(0)} kWh/yr ≈ AUD $${(kwh247 * tariff).toFixed(0)}/yr. ` +
    `Estimates only — brightness, actual panel draw and host idle vary; measure with a plug meter before trusting them.`;
}

// Art slideshow (interval is server-configured; restarted when it changes).
// Only real source photos are shown (local files / online providers /
// Immich) — there is no generated placeholder fallback: an empty pool
// simply leaves the dark art backdrop under the clock/weather. Rotation
// avoids repeats via the server-persisted seen history (/api/art/seen,
// annotated as `seen` on /api/artlist): advance/next picks a RANDOM unseen
// piece, and fresh online batches are merged in automatically as the
// unseen pool runs low (replenishArtList) — online sources are effectively
// endless, so repeats basically never happen. History is reset only when
// a finite pool (local/Immich/favourites-only) is exhausted. Swipe-back
// walks the play stack.
let artTimer: any = null;
let artIntervalSec = 8;
let artPlayStack: string[] = [];
// URLs preloaded (in HTTP cache) as likely next pieces; pickNextArtIndex
// consumes this queue so advances don't wait on the network.
let artNextQueue: string[] = [];
let artGeneration = 0;
let artSwapGeneration = 0;
let artListRequest = 0;
let artAdvanceGeneration = 0;
const artFailedUntil = new Map<string, number>();
let artSource: string | undefined;
function fillArtPreloadQueue() {
  if (serverState?.settings?.art_source === "favourites") {
    artNextQueue = [];
    return;
  }
  const recent = new Set(artPlayStack.slice(-10));
  let guard = 0;
  while (artNextQueue.length < 3 && guard++ < 24) {
    const j = randomArtIndex(
      (it) => !it.seen || (isFavourite(it) && !recent.has(it.url)),
      artIdx,
    );
    if (j < 0) break;
    const url = artItems[j].url;
    if (url !== currentArtItem()?.url && !artNextQueue.includes(url))
      artNextQueue.push(url);
  }
  for (const url of artNextQueue.slice(0, 3)) {
    const im = new Image();
    im.src = url;
  }
  const prevUrl = artPlayStack[artPlayStack.length - 2];
  if (prevUrl) {
    const im = new Image();
    im.src = prevUrl;
  }
}
function markArtSeen(item: any) {
  if (!item?.url || item.seen) return;
  item.seen = true;
  void post("/api/art/seen", { url: item.url });
}
function unseenArtCount(): number {
  return artItems.reduce((n, it) => n + (it.seen ? 0 : 1), 0);
}
function randomArtIndex(pred: (it: any) => boolean, fromIdx = artIdx): number {
  const cands: number[] = [];
  for (let i = 0; i < artItems.length; i++)
    if (
      i !== fromIdx &&
      (artFailedUntil.get(artItems[i].url) || 0) <= Date.now() &&
      pred(artItems[i])
    )
      cands.push(i);
  return cands.length ? cands[Math.floor(Math.random() * cands.length)] : -1;
}
// Random unseen piece — not the next in list order. Sequential picking made
// the slideshow walk the same fixed order (and, once everything was seen,
// bounce between the favourites forever; see showNextArt). Favourites join
// the candidate pool with a 10-piece cooldown; favourites-only mode is a
// shuffle-bag over unseen favourites first.
function pickNextArtIndex(fromIdx = artIdx): number {
  const n = artItems.length;
  if (!n) return -1;
  const favOnly = serverState?.settings?.art_source === "favourites";
  // Consume the preload queue first: those pieces are already in the HTTP
  // cache, so the advance is instant instead of network-bound. (Random
  // picks without this made every advance a fresh upstream fetch.)
  if (!favOnly) {
    while (artNextQueue.length) {
      const url = artNextQueue.shift()!;
      const j = artItems.findIndex((it: any) => it.url === url);
      if (
        j >= 0 &&
        j !== fromIdx &&
        (artFailedUntil.get(url) || 0) <= Date.now() &&
        (!artItems[j].seen || isFavourite(artItems[j]))
      )
        return j;
    }
  }
  let j: number;
  if (favOnly) {
    j = randomArtIndex((it) => !it.seen, fromIdx);
    if (j < 0) j = randomArtIndex((it) => isFavourite(it), fromIdx);
  } else {
    // Favourites join the random pool (they may repeat) with a cooldown so
    // one can't encore within the last 10 pieces shown.
    const recent = new Set(artPlayStack.slice(-10));
    j = randomArtIndex(
      (it) => !it.seen || (isFavourite(it) && !recent.has(it.url)),
      fromIdx,
    );
  }
  if (j < 0) j = randomArtIndex(() => true, fromIdx);
  if (j >= 0) return j;
  return artItems.findIndex(
    (it) => (artFailedUntil.get(it.url) || 0) <= Date.now(),
  );
}
// Top up the in-memory pool with a fresh random batch from the server
// (online sources are effectively endless; the server filters out anything
// already in seen-history when fresh=1). Seen online pieces that are not
// the current piece, a recent play-stack entry or a favourite are pruned,
// so the pool stays bounded while the supply flows through. Local/Immich
// pieces are always kept (finite user pools cycle eventually).
let artReplenishPromise: Promise<boolean> | null = null;
let artReplenishAt = 0;
async function replenishArtList(force = false): Promise<boolean> {
  if (artReplenishPromise) return artReplenishPromise;
  if (!force && Date.now() - artReplenishAt < 30000) return false;
  const generation = artGeneration;
  const promise = (async () => {
    artReplenishAt = Date.now();
    const r = await fetch("/api/artlist?fresh=1");
    if (!r.ok) throw new Error(`artlist HTTP ${r.status}`);
    const freshItems = await r.json();
    if (generation !== artGeneration) return false;
    if (!Array.isArray(freshItems) || !freshItems.length) return false;
    const curUrl = currentArtItem()?.url;
    const byUrl = new Map(artItems.map((it: any) => [it.url, it]));
    let added = 0;
    for (const it of freshItems) {
      const ex = byUrl.get(it.url);
      if (ex) {
        ex.seen = it.seen;
        ex.favourite = it.favourite;
      } else {
        artItems.push(it);
        added++;
      }
    }
    const recent = new Set(artPlayStack.slice(-5));
    if (curUrl) recent.add(curUrl);
    artItems = artItems.filter(
      (it: any) =>
        !it.seen ||
        isFavourite(it) ||
        recent.has(it.url) ||
        !String(it.url || "").startsWith("/art/proxy"),
    );
    const kept = curUrl
      ? artItems.findIndex((it: any) => it.url === curUrl)
      : -1;
    if (kept >= 0) artIdx = kept;
    updateArtFavUI();
    return added > 0;
  })()
    .catch(() => false)
    .finally(() => {
      if (artReplenishPromise === promise) artReplenishPromise = null;
    });
  artReplenishPromise = promise;
  return artReplenishPromise;
}
function showArtAt(idx: number, opts?: { push?: boolean }) {
  if (!artItems.length || idx < 0) return;
  const n = artItems.length;
  const item = artItems[((idx % n) + n) % n];
  const generation = artGeneration;
  const swapGeneration = ++artSwapGeneration;
  const a = $("#artA"),
    b = $("#artB");
  const front = artFront ? a : b,
    back = artFront ? b : a;
  const image = new Image();
  image.onload = () => {
    if (generation !== artGeneration || swapGeneration !== artSwapGeneration)
      return;
    const actualIdx = artItems.findIndex((it) => it.url === item.url);
    if (actualIdx < 0) return;
    back.onload = () => {
      if (generation !== artGeneration || swapGeneration !== artSwapGeneration)
        return;
      artIdx = artItems.findIndex((it) => it.url === item.url);
      if (artIdx < 0) return;
      artFront = !artFront;
      back.classList.add("show");
      front.classList.remove("show");
      markArtSeen(item);
      if (opts?.push !== false) {
        if (artPlayStack[artPlayStack.length - 1] !== item.url) {
          artPlayStack.push(item.url);
          if (artPlayStack.length > 200) artPlayStack.shift();
        }
      }
      updateArtFavUI();
      // Keep topping up in the background while the server-side reserve is
      // still filling toward thousands of unseen pieces, so the in-memory
      // pool grows with it and advances never wait on the network.
      if (unseenArtCount() <= 1500) void replenishArtList();
      fillArtPreloadQueue();
    };
    back.onerror = () => {
      if (generation === artGeneration && swapGeneration === artSwapGeneration)
        artFailedUntil.set(item.url, Date.now() + 60000);
    };
    back.src = item.url;
  };
  image.onerror = () => {
    if (generation !== artGeneration || swapGeneration !== artSwapGeneration)
      return;
    console.warn("[art] failed to load", item.url);
    artFailedUntil.set(item.url, Date.now() + 60000);
    artNextQueue = artNextQueue.filter((url) => url !== item.url);
  };
  image.src = item.url;
  restartArtTimer();
  // Preload the queued next pieces (consumed by pickNextArtIndex) plus
  // the previous play-stack entry for swipe-back, so advances feel instant.
  fillArtPreloadQueue();
}
async function showNextArt() {
  if (!artItems.length) return;
  const generation = artGeneration;
  const advanceGeneration = ++artAdvanceGeneration;
  // Low on unseen pieces: fetch a fresh random batch first. This is the
  // normal path for online/all sources and is what makes the supply
  // effectively endless — the old code only ever cycled the first batch
  // it loaded, and when everything in it was seen it either reset history
  // (same pieces in the same order again) or, if any favourites existed,
  // bounced between those favourites forever.
  let replenished = false;
  if (unseenArtCount() <= 12) replenished = await replenishArtList(true);
  if (
    generation !== artGeneration ||
    advanceGeneration !== artAdvanceGeneration
  )
    return;
  if (unseenArtCount() > 0) {
    showArtAt(pickNextArtIndex());
    return;
  }
  const source = serverState?.settings?.art_source || "all";
  const finitePool = ["local", "immich", "favourites"].includes(source);
  if (!replenished && !finitePool) {
    // Fresh fetch failed (e.g. network blip): don't wipe seen-history over
    // a transient error — fall back to a random favourite/any piece.
    showArtAt(pickNextArtIndex());
    return;
  }
  // Finite pool exhausted (local files, Immich, favourites-only, or an
  // online universe fully seen): reset history and start a fresh cycle
  // in random order.
  const beforeUrl = currentArtItem()?.url;
  await post("/api/art/history/reset", {}).catch(() => {});
  if (generation !== artGeneration) return;
  await refreshArtList().catch(() => {});
  if (generation !== artGeneration) return;
  if (artItems.length > 1 && currentArtItem()?.url === beforeUrl)
    showArtAt(pickNextArtIndex());
}
function advanceArt() {
  if (serverMode === "off" || document.hidden) return;
  void showNextArt();
}
function stepArt(dir: number) {
  if (artItems.length < 2) return;
  lastArtTap = null;
  hideOverlay();
  if (dir > 0) {
    void showNextArt();
  } else {
    // Back: walk the play stack (intentional revisiting is allowed).
    let target = -1;
    while (artPlayStack.length > 1) {
      artPlayStack.pop();
      const url = artPlayStack[artPlayStack.length - 1];
      target = artItems.findIndex((it: any) => it.url === url);
      if (target >= 0) break;
    }
    showArtAt(
      target >= 0 ? target : (artIdx - 1 + artItems.length) % artItems.length,
      { push: false },
    );
    if (target < 0)
      artPlayStack = [currentArtItem()?.url].filter(Boolean) as string[];
  }
  try {
    (window as any).kioskAPI?.touch?.("swipe-art");
  } catch {}
  post("/api/touch", { source: "swipe-art", intent: "overlay" });
}

// Favourite artwork: server-persisted URLs (settings.art_favourites), toggled
// by double-tap on the art or the overlay ♥ button. "Favourites only" art
// source cycles just these pieces.
let artFavourites = new Set<string>();
let artFavAppliedSig = "";
let artFavToastTimer: any = null;
let artFavToastHideTimer: any = null;
let lastArtTap: any = null;
function currentArtItem(): any {
  return artItems[artIdx] || null;
}
function isFavourite(item: any): boolean {
  return Boolean(
    item && (item.favourite || (item.url && artFavourites.has(item.url))),
  );
}
function updateArtFavUI() {
  const fav = isFavourite(currentArtItem());
  const chip = $("#artFav");
  if (chip) {
    chip.hidden = !fav;
    if (fav) chip.innerHTML = `${iconSvg("heart")}<span>Favourite</span>`;
  }
  const btn = $("#artFavBtn");
  if (btn) {
    btn.classList.toggle("on", fav);
    btn.innerHTML = `${iconSvg("heart")}<span>${fav ? "Favourited" : "Favourite"}</span>`;
  }
  updateArtPoolInfo();
}
function updateArtPoolInfo() {
  const el = $("#setArtPoolInfo");
  if (!el) return;
  const reserve = serverState?.art_reservoir;
  el.textContent = artItems.length
    ? `In rotation now: ${artItems.length} pieces (${unseenArtCount()} unseen${
        reserve
          ? `, reserve ${reserve.unseen} unseen / ${reserve.total} stored`
          : ""
      }). The server keeps a reserve of thousands of unseen pieces topped up from online sources, so the slideshow effectively never repeats.`
    : "No artwork in rotation yet.";
}
function showArtFavToast(fav: boolean) {
  const t = $("#artFavToast");
  if (!t) return;
  t.innerHTML = `${iconSvg("heart")}<span>${fav ? "Favourited" : "Removed from favourites"}</span>`;
  if (artFavToastHideTimer) clearTimeout(artFavToastHideTimer);
  t.hidden = false;
  requestAnimationFrame(() => t.classList.add("show"));
  if (artFavToastTimer) clearTimeout(artFavToastTimer);
  artFavToastTimer = setTimeout(() => {
    t.classList.remove("show");
    artFavToastHideTimer = setTimeout(() => {
      t.hidden = true;
    }, 260);
  }, 1500);
}
async function toggleArtFavourite() {
  const item = currentArtItem();
  if (!item?.url) return;
  const nowFav = !isFavourite(item);
  item.favourite = nowFav;
  if (nowFav) artFavourites.add(item.url);
  else artFavourites.delete(item.url);
  updateArtFavUI();
  showArtFavToast(nowFav);
  showOverlay();
  const r = await post("/api/art/favourite", {
    url: item.url,
    favourite: nowFav,
  });
  if (r && Array.isArray(r.favourites)) {
    artFavourites = new Set(r.favourites);
    item.favourite = Boolean(r.favourite);
    updateArtFavUI();
  } else if (r && typeof r.favourite === "boolean") {
    item.favourite = r.favourite;
    updateArtFavUI();
  }
}
$("#artFavBtn")?.addEventListener("click", async (ev: any) => {
  ev.stopPropagation();
  await toggleArtFavourite();
});
function restartArtTimer() {
  if (artTimer) clearInterval(artTimer);
  artTimer = setInterval(advanceArt, artIntervalSec * 1000);
}
async function refreshArtList(): Promise<boolean> {
  const generation = artGeneration;
  const request = ++artListRequest;
  const r = await fetch("/api/artlist");
  if (!r.ok) throw new Error(`artlist HTTP ${r.status}`);
  const items = await r.json();
  if (generation !== artGeneration || request !== artListRequest) return false;
  const curUrlBefore = currentArtItem()?.url;
  artItems = Array.isArray(items) ? items : [];
  artNextQueue = [];
  if (!artItems.length) {
    artIdx = 0;
    updateArtFavUI();
    return false;
  }
  const kept = curUrlBefore
    ? artItems.findIndex((it: any) => it.url === curUrlBefore)
    : -1;
  if (kept >= 0) {
    artIdx = kept;
    updateArtFavUI();
    return true;
  }
  artIdx = -1;
  showArtAt(pickNextArtIndex(-1));
  return true;
}
async function initArt() {
  for (let attempt = 0; attempt < 3 && !artItems.length; attempt++) {
    try {
      if (await refreshArtList()) break;
    } catch (e) {
      console.warn(
        "[initArt] artlist fetch failed (attempt %d): %o",
        attempt + 1,
        e,
      );
      try {
        post("/api/event", {
          msg: `artlist fetch failed (attempt ${attempt + 1}): ${String(e).slice(0, 120)}`,
        });
      } catch {}
      if (attempt < 2) await new Promise((r) => setTimeout(r, 1500));
    }
  }
  // Empty pool: no placeholder — backdrop stays dark under clock/weather.
  restartArtTimer();
}

// News ticker (art overlay)
function rotateNews() {
  if (serverMode === "off" || document.hidden) return;
  if (serverState?.settings?.news_enabled === false) {
    const b = $("#newsBox");
    if (b) b.hidden = true;
    return;
  }
  const items = serverState?.news || [];
  const box = $("#newsBox");
  if (!items.length) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const titleEl = $("#newsTitle");
  titleEl.classList.add("fade");
  setTimeout(() => {
    const it = items[newsIdx % items.length];
    $("#newsFeed").textContent = (it.feed || "NEWS").toUpperCase();
    titleEl.textContent = it.title;
    titleEl.classList.remove("fade");
    newsIdx++;
  }, 350);
}

// Clock and countdown; transitions are the server's job.
function tick() {
  if (document.hidden) return;
  const now = new Date();
  const hourCycle = serverState?.settings?.clock_24h ? "h23" : undefined;
  const hhmm = now.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle,
  });
  if (serverMode === "off") {
    if ($("#offClock").textContent !== hhmm) $("#offClock").textContent = hhmm;
    return;
  }
  if ($("#artClock").textContent !== hhmm) {
    $("#artClock").textContent = hhmm;
    $("#artDate").textContent = now.toLocaleDateString([], {
      weekday: "long",
      day: "numeric",
      month: "long",
    });
  }
  if (!panelOpen() || panelView !== "controls") return;
  $("#dashClock").textContent = now.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle,
  });
  if (serverState) {
    const idleFor = Math.max(
      0,
      serverState.server_time -
        (serverState.last_touch || serverState.server_time),
    );
    $("#idleChip").textContent =
      `idle ${idleFor}s / ${serverState.idle_seconds}s → art`;
  }
}

let renderedWeatherAt: number | undefined;
let renderedForecastAt: number | undefined;
const forecastWeekday = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  timeZone: "UTC",
});
function renderWeather() {
  const w = serverState?.weather;
  if (w && renderedWeatherAt !== w.updated_at) {
    renderedWeatherAt = w.updated_at;
    $("#weatherTemp").textContent = Number.isFinite(w.temp_c)
      ? `${Math.round(w.temp_c)}°`
      : "—";
    $("#weatherLabel").textContent = w.label || "";
  }
  if ($("#weatherForecast").hidden) return;
  const stale = w?.updated_at && Date.now() - w.updated_at > 45 * 60_000;
  $("#weatherForecastPlace").textContent = [
    w?.place,
    stale ? "Forecast may be out of date" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  if (w?.updated_at && renderedForecastAt === w.updated_at) return;
  renderedForecastAt = w?.updated_at;
  const temp = (v: number | null) =>
    Number.isFinite(v) ? `${Math.round(v!)}°` : "—";
  $("#weatherDays").innerHTML = w?.forecast?.length
    ? w.forecast
        .map((day) => {
          const date = new Date(`${day.date}T00:00:00Z`);
          return `<div class="weather-day">
          <strong>${forecastWeekday.format(date)}</strong>
          <span class="muted">${escapeHtml(day.label || "—")}</span>
          <span aria-label="High ${temp(day.max_c)}, low ${temp(day.min_c)}">${temp(day.max_c)} / ${temp(day.min_c)}</span>
          <span class="muted" aria-label="Chance of rain ${day.rain_pct ?? "unknown"} percent">${Number.isFinite(day.rain_pct) ? `${day.rain_pct}%` : "—"}</span>
        </div>`;
        })
        .join("")
    : '<p class="muted">Forecast unavailable.</p>';
}

function setForecastOpen(open: boolean, restoreFocus = false) {
  const forecast = $("#weatherForecast");
  if (forecast.hidden === !open) return;
  forecast.hidden = !open;
  $("#weatherToggle").setAttribute("aria-expanded", String(open));
  if (open) {
    stage.classList.add("art-awake");
    resetOverlayTimer();
    renderWeather();
    $("#weatherClose").focus();
  } else if (restoreFocus) {
    $("#weatherToggle").focus();
  }
}
$("#weatherToggle").addEventListener("click", () => {
  hideOverlay();
  lastArtTap = null;
  setForecastOpen($("#weatherForecast").hidden);
});
$("#weatherClose").addEventListener("click", () =>
  setForecastOpen(false, true),
);

const ACCENTS = {
  green: "#7ee2a8",
  amber: "#ffd479",
  blue: "#79c7ff",
  pink: "#ff9ecb",
};
function applyServerSettings(s) {
  const st = s.settings;
  if (!st) return;
  const focused = document.activeElement;
  const setVal = (sel, val) => {
    const el = $(sel);
    if (el && focused !== el && val !== undefined && val !== null)
      el.value = String(val);
  };
  const setChk = (sel, val) => {
    const el = $(sel);
    if (el && focused !== el) el.checked = Boolean(val);
  };
  setChk("#setWeather", st.weather_enabled);
  if (typeof st.osk_enabled === "boolean") {
    setChk("#setOsk", st.osk_enabled);
    oskEnabled = st.osk_enabled;
    if (!oskEnabled) closeOsk();
  }
  setChk("#setNews", st.news_enabled);
  setChk("#setClock24", st.clock_24h);
  setVal("#setArtSource", st.art_source);
  setVal("#setOverlayIdle", st.overlay_idle_seconds);
  setVal("#setDensity", st.ui_density);
  setVal("#setAccent", st.accent);
  setVal("#setStudyCount", st.study_count);
  if (st.weather_location) {
    setVal("#setWxLabel", st.weather_location.label);
    setVal("#setWxLat", st.weather_location.latitude);
    setVal("#setWxLon", st.weather_location.longitude);
  }
  const feedsEl = $("#setNewsFeeds");
  if (feedsEl && focused !== feedsEl && Array.isArray(st.news_feeds)) {
    const joined = st.news_feeds.map((f) => `${f.label} | ${f.url}`).join("\n");
    if (feedsEl.value !== joined) feedsEl.value = joined;
  }
  $$(".app-toggle").forEach((el) => {
    if (focused !== el) el.checked = Boolean(st.apps_enabled?.[el.dataset.app]);
  });
  if (st.chat) {
    const tg = $("#setTgToken");
    if (tg && focused !== tg)
      tg.placeholder = st.chat.telegram_configured
        ? "Telegram token configured ✓ (blank = keep)"
        : "Telegram bot token";
    const dw = $("#setDcWebhook");
    if (dw && focused !== dw)
      dw.placeholder = st.chat.discord_webhook_configured
        ? "Discord webhook configured ✓ (blank = keep)"
        : "Discord webhook URL (send-only)";
    const db = $("#setDcBotToken");
    if (db && focused !== db)
      db.placeholder = st.chat.discord_bot_configured
        ? "Discord bot token configured ✓ (blank = keep)"
        : "Discord bot token (read + send)";
    setVal("#setTgChat", st.chat.telegram_chat_id);
    setVal("#setDcChannel", st.chat.discord_channel_id);
  }
  if (st.voice) {
    setVal("#setWhisperUrl", st.voice.whisper_base_url);
    setVal("#setTtsUrl", st.voice.tts_base_url);
    setVal("#setTtsVoice", st.voice.tts_voice);
    setVal("#setOllamaUrl", st.voice.ollama_base_url);
    setVal("#setOllamaModel", st.voice.ollama_model);
    setVal("#setWakeWord", st.voice.wake_word);
  }
  if (st.art_online) {
    setChk("#setArtOnline", st.art_online.enabled);
    $$(".art-provider").forEach((el) => {
      if (focused !== el)
        el.checked = Boolean(
          st.art_online.providers?.includes(el.dataset.provider),
        );
    });
    setVal("#setArtQueryWiki", st.art_online.queries?.wikimedia);
    setVal("#setArtQueryWall", st.art_online.queries?.wallhaven);
    setVal("#setArtQueryOpenverse", st.art_online.queries?.openverse);
    setVal("#setArtQueryUnsplash", st.art_online.queries?.unsplash);
    setVal("#setArtQueryPexels", st.art_online.queries?.pexels);
    setVal("#setArtQueryPixabay", st.art_online.queries?.pixabay);
    const keyPh = (sel, configured, label) => {
      const el = $(sel);
      if (el && focused !== el)
        el.placeholder = configured
          ? `${label} configured ✓ (blank = keep)`
          : label;
    };
    keyPh(
      "#setUnsplashKey",
      st.art_online.api_keys_configured?.unsplash,
      "Unsplash access key (optional)",
    );
    keyPh(
      "#setPexelsKey",
      st.art_online.api_keys_configured?.pexels,
      "Pexels API key (optional)",
    );
    keyPh(
      "#setPixabayKey",
      st.art_online.api_keys_configured?.pixabay,
      "Pixabay API key (optional)",
    );
  }
  if (st.tv) {
    setChk("#setTvEnabled", st.tv.enabled);
    setVal("#setTvIp", st.tv.ip);
    setVal("#setTvMac", st.tv.mac);
    setVal("#setTvPort", st.tv.port);
    setVal("#setTvDim", st.tv.dim_pct);
  }
  if (st.update)
    setVal("#setUpdateUrl", st.update.manifest_url || DEFAULT_MANIFEST_URL);
  const rpState = $("#setRemotePasswordState");
  if (rpState)
    rpState.textContent = st.remote_password_configured
      ? "password set ✓"
      : "not set";
  const rpInput = $("#setRemotePassword");
  if (rpInput && focused !== rpInput)
    rpInput.placeholder = st.remote_password_configured
      ? "Remote password configured ✓ (type to change, clear to remove)"
      : "Optional — gates ?remote=1 login";
  const brSlider = $("#setBrightness");
  if (
    brSlider &&
    focused !== brSlider &&
    st.display_brightness_pct !== undefined
  )
    brSlider.value = String(st.display_brightness_pct);
  const brNote = $("#setBrightnessNote");
  if (brNote) {
    const hw = s.display_hw || {};
    const method = hw.brightness_method || "";
    brNote.textContent =
      method && method !== "css"
        ? `Hardware brightness via ${method}${hw.backlight_device ? ` (${hw.backlight_device})` : ""}${
            hw.brightness_applied === false
              ? " — last command failed, CSS dimming is covering"
              : ""
          }. Screen power: ${hw.power_method || "—"}. TV-on auto-dim (below) overrides while the TV is on.`
        : `No hardware brightness control detected on this device — software (CSS) dimming. Install brightnessctl (internal panel) or ddcutil (HDMI monitor) on the panel device, or set a dim command in the shell config. Screen power: ${hw.power_method || "—"}.`;
  }
  if (["glass", "night", "dawn", "mono"].includes(st.ui_theme))
    document.body.dataset.theme = st.ui_theme;
  if (
    ![
      "setEdgeStrength",
      "setEdgeWidth",
      "remoteEdgeStrength",
      "remoteEdgeWidth",
    ].includes(focused?.id || "")
  )
    applyEdgeFrame(st);
  stage.classList.toggle("clock-off", st.art_clock_enabled === false);
  setChk("#setArtClock", st.art_clock_enabled !== false);
  setChk("#setEdgeFrame", st.edge_frame_enabled !== false);
  setChk("#setCornerInfo", st.corner_info_enabled !== false);
  setVal("#setTheme", st.ui_theme || "glass");
  const esSlider = $("#setEdgeStrength");
  if (esSlider && focused !== esSlider && st.edge_frame_strength !== undefined)
    esSlider.value = String(st.edge_frame_strength);
  const ewSlider = $("#setEdgeWidth");
  if (ewSlider && focused !== ewSlider)
    ewSlider.value = String(st.edge_frame_width ?? 45);
  const macInput = $("#setPanelMac");
  if (macInput && focused !== macInput && st.panel_mac)
    macInput.value = st.panel_mac;
  setVal("#setMqttHost", st.mqtt_host);
  setVal("#setMqttPort", st.mqtt_port);
  const mqSt = $("#setMqttStatus");
  if (mqSt) {
    mqSt.textContent = `Broker ${st.mqtt_host}:${st.mqtt_port} — ${
      s.mqtt_connected
        ? "connected"
        : `not connected${s.mqtt_error ? `: ${s.mqtt_error}` : " (reconnecting…)"}`
    }`;
  }
  if (Array.isArray(st.art_favourites)) {
    // Sig-guard: re-annotating every item (thousands) on every poll is
    // wasted work when the favourites list hasn't changed.
    const favSig = st.art_favourites.join("\n");
    if (favSig !== artFavAppliedSig) {
      artFavAppliedSig = favSig;
      artFavourites = new Set(st.art_favourites);
      for (const it of artItems) it.favourite = artFavourites.has(it.url);
      updateArtFavUI();
    }
  }
  // Visual application.
  document
    .querySelector<HTMLElement>("#stage")
    ?.style.setProperty("--accent", ACCENTS[st.accent] || ACCENTS.green);
  document.body.classList.toggle("compact", st.ui_density === "compact");
  const wx = $("#artWeatherBox");
  if (wx) wx.hidden = st.weather_enabled === false;
  if (wx?.hidden) setForecastOpen(false);
  else renderWeather();
  const pct = s.display_brightness_pct ?? 100;
  // CSS dimming fallback targets the artwork only (not the whole stage):
  // cheaper than filtering the entire UI subtree, and controls stay
  // readable at low brightness.
  const matEl = $("#artMat");
  if (matEl)
    matEl.style.filter =
      !(window as any).__hwDim && pct < 100 ? `brightness(${pct / 100})` : "";
  const fxQ = st.fx_quality || "auto";
  const gpuLow =
    /swiftshader|llvmpipe|software|angle \(google|webgl unavailable/i.test(
      (window as any).__gpuRenderer || "",
    );
  document.body.classList.toggle(
    "lowfx",
    fxQ === "low" || (fxQ === "auto" && gpuLow),
  );
  setVal("#setFxQuality", fxQ);
  // Update banner + settings status.
  const upd = s.update || {};
  const banner = $("#updateBanner");
  const dismissed = (() => {
    try {
      return localStorage.getItem("wallportal-update-dismissed");
    } catch {
      return null;
    }
  })();
  if (banner) {
    if (
      upd.available &&
      upd.latest?.version &&
      dismissed !== upd.latest.version
    ) {
      $("#updateText").textContent =
        `Update available: v${upd.latest.version}${upd.latest.notes ? " — " + upd.latest.notes : ""}`;
      banner.hidden = false;
    } else banner.hidden = true;
  }
  const setApply = $("#setUpdateApply");
  if (setApply) setApply.hidden = !(upd.available && upd.latest?.version);
  const pv = $("#setPortalVersion");
  if (pv && s.version) pv.textContent = `v${s.version}`;
  const ust = $("#setUpdateStatus");
  if (ust && focused !== ust) {
    ust.textContent = !upd.configured
      ? "No update source configured"
      : upd.available
        ? `v${upd.latest.version} available${s.install_kind === "kubernetes" && !s.self_update_enabled ? " — redeploy once to enable self-update" : ""}`
        : upd.error
          ? `check failed: ${upd.error}`
          : upd.checked_at
            ? `Portal up to date ✓ (v${s.version || "?"})`
            : "—";
  }
}
$("#updateLaterBtn")?.addEventListener("click", () => {
  try {
    localStorage.setItem(
      "wallportal-update-dismissed",
      serverState?.update?.latest?.version || "",
    );
  } catch {}
  const b = $("#updateBanner");
  if (b) b.hidden = true;
});
async function applyPortalUpdate() {
  const t = $("#updateText");
  const stEl = $("#setUpdateStatus");
  const btns = [$("#updateNowBtn"), $("#setUpdateApply")].filter(Boolean);
  for (const b of btns) b.disabled = true;
  if (t) t.textContent = "Updating…";
  if (stEl) stEl.textContent = "Updating…";
  const r = await post("/api/update/apply", {});
  const msg = r?.ok
    ? r.restarted
      ? "Updated ✓ — restarting…"
      : r.restart_required
        ? "Updated ✓ — restart the service to run it"
        : "Updated ✓"
    : `Update failed: ${r?.error || r?.errors?.[0] || "see portal log"}`;
  if (t) t.textContent = msg;
  if (stEl) stEl.textContent = msg;
  for (const b of btns) b.disabled = false;
  if (r?.ok && r.restarted) setTimeout(() => location.reload(), 3000);
}
$("#updateNowBtn")?.addEventListener("click", applyPortalUpdate);
$("#setUpdateApply")?.addEventListener("click", applyPortalUpdate);

// ---------------------------------------------------------- remote console
// Phone/laptop control (?remote=1): display mode, devices, artwork and
// updates — everything server-authoritative, so it applies to the wall
// panel live without touching it. Shell (panel app) updates are bridged:
// this console asks via /api/remote/shell-update/*, the panel renderer
// acts on the timestamps in maybeHandleShellCommands() and reports results
// back to /api/shell-update/result.
let remoteAuthRequired = false;
let remoteAuthed = true;
let remoteDevSig = "";
let lastShellCheckAt = 0;
let lastShellApplyAt = 0;
let lastShellSuspendAt = 0;
let lastShellHeartbeat = 0;
let shellCmdSeeded = false;
function maybeHandleShellCommands() {
  const su = serverState?.shell_update;
  if (!su) return;
  const api = (window as any).kioskAPI;
  if (!api) return;
  // Heartbeat: re-report the shell version every minute so the remote
  // console can show "panel seen Xs ago" (and spot a hung/frozen panel).
  const now = Date.now();
  if (api.appVersion && now - lastShellHeartbeat > 60000) {
    lastShellHeartbeat = now;
    api
      .appVersion()
      .then((v: string) => {
        if (v && v !== api.electronVersion)
          void post("/api/shell/info", { version: v });
      })
      .catch(() => {});
  }
  // Seed on first poll: commands requested before this client loaded (or
  // before a reload) are stale and must not re-fire — notably suspend,
  // which would otherwise re-sleep the device right after wake+reload.
  if (!shellCmdSeeded) {
    shellCmdSeeded = true;
    lastShellCheckAt = su.check_requested_at || 0;
    lastShellApplyAt = su.apply_requested_at || 0;
    lastShellSuspendAt = su.suspend_requested_at || 0;
    return;
  }
  if (su.check_requested_at > lastShellCheckAt) {
    lastShellCheckAt = su.check_requested_at;
    try {
      api.checkShellUpdate?.();
    } catch {}
  }
  if (su.apply_requested_at > lastShellApplyAt) {
    lastShellApplyAt = su.apply_requested_at;
    try {
      api.applyShellUpdate?.();
    } catch {}
  }
  if (su.suspend_requested_at > lastShellSuspendAt) {
    lastShellSuspendAt = su.suspend_requested_at;
    try {
      api.suspendDevice?.();
    } catch {}
  }
}
function updateRemoteGate() {
  const locked = remoteAuthRequired && !remoteAuthed;
  const login = $("#remoteLogin");
  const app = $("#remoteApp");
  const lo = $("#remoteLogout");
  if (login) login.hidden = !locked;
  if (app) app.hidden = locked;
  if (lo) lo.hidden = !remoteAuthRequired;
}
async function refreshRemoteAuth() {
  try {
    const r = await (await fetch("/api/auth/status")).json();
    remoteAuthRequired = Boolean(r.required);
    remoteAuthed = !remoteAuthRequired || Boolean(r.authed);
  } catch {
    remoteAuthed = true;
  }
  updateRemoteGate();
}
function initRemote() {
  void refreshRemoteAuth();
  $("#remoteLoginForm")?.addEventListener("submit", async (ev: any) => {
    ev.preventDefault();
    const input = $("#remotePasswordInput");
    const err = $("#remoteLoginError");
    const r = await post("/api/auth/login", {
      password: input?.value || "",
    });
    if (r?.ok) {
      if (input) input.value = "";
      if (err) err.textContent = "";
      await refreshRemoteAuth();
      if (serverState) renderRemote(serverState);
    } else if (err) {
      err.textContent = "Wrong password — try again.";
    }
  });
  $("#remoteLogout")?.addEventListener("click", async () => {
    await post("/api/auth/logout", {});
    remoteAuthed = false;
    updateRemoteGate();
  });
  $$("[data-remote-mode]").forEach((b) =>
    b.addEventListener("click", async () => {
      await post("/api/mode", { mode: (b as HTMLElement).dataset.remoteMode });
      poll();
    }),
  );
  $("#remoteBrightness")?.addEventListener("change", async (e: any) => {
    await postSettings({
      display_brightness_pct: parseInt(e.target.value, 10),
    });
    poll();
  });
  $("#remoteSuspend")?.addEventListener("click", async () => {
    if (
      !confirm(
        "Sleep the panel device? Its screen goes black and it stays asleep until woken (power button/touch/keyboard, depending on hardware).",
      )
    )
      return;
    const st = $("#remoteSuspendStatus");
    const r = await post("/api/remote/device/suspend", {});
    if (st)
      st.textContent = r?.ok
        ? "Sleep requested — the panel device is suspending…"
        : `Request failed: ${r?.error || "?"}`;
    poll();
  });
  $("#remoteWake")?.addEventListener("click", async () => {
    const st = $("#remoteWakeStatus");
    const r = await post("/api/remote/device/wake", {});
    if (st)
      st.textContent = r?.ok
        ? `Magic packet sent to ${r.mac} (${(r.sent_to || []).map((t: any) => t.host).join(", ")}) — if the panel's Wi-Fi/Ethernet WoL is enabled it will wake in a few seconds.`
        : `Wake failed: ${r?.error || "?"}`;
  });
  $("#remoteRoutines")?.addEventListener("click", async (ev: any) => {
    const b = (ev.target as HTMLElement).closest("[data-remote-routine]");
    if (!b) return;
    const r = (serverState?.settings?.routines || []).find(
      (x: any) => x.id === (b as HTMLElement).dataset.remoteRoutine,
    );
    if (!r) return;
    if (
      routineHasSuspend(r) &&
      !confirm(`Run “${r.name}”? It will sleep the panel device at the end.`)
    )
      return;
    const res = await post("/api/routine/run", { id: r.id });
    const st = $("#remoteRoutineStatus");
    if (st)
      st.textContent = res?.ok
        ? `Ran ${r.name}`
        : `Failed: ${res?.error || "?"}`;
    poll();
  });
  $("#remoteTheme")?.addEventListener("change", async (e: any) => {
    await postSettings({ ui_theme: e.target.value });
    poll();
  });
  $("#remoteEdgeFrame")?.addEventListener("change", async (e: any) => {
    await postSettings({ edge_frame_enabled: e.target.checked });
    poll();
  });
  $("#remoteArtClock")?.addEventListener("change", (e: any) =>
    postSettings({ art_clock_enabled: e.target.checked }),
  );
  $("#remoteArtInterval")?.addEventListener("change", async (e: any) => {
    await post("/api/art-interval", {
      seconds: parseInt(e.target.value, 10),
    });
    poll();
  });
  $("#remoteArtSource")?.addEventListener("change", async (e: any) => {
    await postSettings({ art_source: e.target.value });
    poll();
  });
  $("#remoteTopUp")?.addEventListener("click", async () => {
    const b: any = $("#remoteTopUp");
    const st = $("#remoteArtStatus");
    if (b) b.disabled = true;
    if (st)
      st.textContent =
        "Fetching fresh pieces from online sources… (the reserve keeps filling to thousands in the background)";
    const r = await post("/api/art/top-up", {});
    if (st)
      st.textContent = r?.ok
        ? `Reserve: ${r.unseen} unseen (${r.total} stored, target ${r.target}).`
        : `Top-up failed: ${r?.error || "see portal log"}`;
    if (b) b.disabled = false;
    poll();
  });
  $("#remoteHistoryReset")?.addEventListener("click", async () => {
    if (
      !confirm(
        "Reset seen history? Pieces already shown may come around again.",
      )
    )
      return;
    await post("/api/art/history/reset", {});
    poll();
  });
  $("#remotePortalCheck")?.addEventListener("click", async () => {
    const st = $("#remotePortalUpdateStatus");
    if (st) st.textContent = "Checking portal…";
    await post("/api/update/check", {});
    poll();
  });
  $("#remotePortalApply")?.addEventListener("click", async () => {
    if (confirm("Update the portal server now? It may restart."))
      await applyPortalUpdate();
    poll();
  });
  $("#remoteShellCheck")?.addEventListener("click", async () => {
    const st = $("#remoteShellStatus");
    const r = await post("/api/remote/shell-update/check", {});
    if (st)
      st.textContent = r?.ok
        ? "Requested — waiting for the wall panel to check…"
        : `Request failed: ${r?.error || "?"}`;
    poll();
  });
  $("#remoteShellApply")?.addEventListener("click", async () => {
    if (
      !confirm(
        "Restart the panel app to finish updating? The wall screen will go dark briefly.",
      )
    )
      return;
    const r = await post("/api/remote/shell-update/apply", {});
    const st = $("#remoteShellStatus");
    if (st && !r?.ok) st.textContent = `Request failed: ${r?.error || "?"}`;
    poll();
  });
  $("#remoteOpenSettings")?.addEventListener("click", async () => {
    document.body.classList.remove("remote-mode");
    const rm = $("#remoteMode");
    if (rm) rm.hidden = true;
    if (!artItems.length) await initArt().catch(() => {});
    openPanel("settings");
    poll();
  });
}
function remoteDeviceState(d: any): string {
  if (d.type === "climate") return `${d.value ?? "--"}${d.unit || ""}`;
  return tileStateText(d);
}
function renderRemoteDevices(s: any) {
  const wrap = $("#remoteDevices");
  if (!wrap) return;
  const devs = s.devices || [];
  const sig = devs.map((d: any) => d.id).join(",");
  if (sig !== remoteDevSig) {
    remoteDevSig = sig;
    wrap.innerHTML = "";
    for (const d of devs) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "remote-device";
      b.dataset.remoteDevice = d.id;
      b.innerHTML = `<span class="rd-name"></span><span class="rd-state"></span>`;
      b.querySelector(".rd-name")!.textContent =
        d.name + (d.room ? ` · ${d.room}` : "");
      if (d.type === "lifx") {
        b.addEventListener("click", async () => {
          const cur = (serverState?.devices || []).find(
            (x: any) => x.id === d.id,
          );
          await cmd("/api/light", { id: d.id, on: !(cur?.on === true) });
          poll();
        });
      } else if (d.type === "wfrac") {
        b.addEventListener("click", async () => {
          const cur = (serverState?.devices || []).find(
            (x: any) => x.id === d.id,
          );
          await cmd("/api/wfrac", {
            id: d.id,
            action: "power",
            on: !(cur?.on === true),
          });
          poll();
        });
      } else {
        b.classList.add("static");
      }
      if (d.type === "lifx" || d.type === "wfrac") {
        const holder = document.createElement("div");
        holder.className = "remote-device-wrap";
        holder.appendChild(b);
        holder.insertAdjacentHTML("beforeend", timerControlHtml(d));
        wireTimerControls(holder, d);
        wrap.appendChild(holder);
      } else {
        wrap.appendChild(b);
      }
    }
    if (!devs.length)
      wrap.innerHTML = '<p class="muted">No devices configured.</p>';
  }
  for (const d of devs) {
    const el = wrap.querySelector(`[data-remote-device="${d.id}"]`);
    if (!el) continue;
    el.classList.toggle("on", Boolean(d.on));
    el.querySelector(".rd-state")!.textContent = remoteDeviceState(d);
    refreshTimerControls(el.closest(".remote-device-wrap") || wrap, s, d);
  }
}
function renderRemote(s: any) {
  if (!REMOTE_MODE || !s) return;
  updateRemoteGate();
  if (remoteAuthRequired && !remoteAuthed) return;
  const demoNote = $("#remoteDemoNote");
  if (demoNote) demoNote.hidden = !s.demo;
  const statusLine = $("#remoteStatusLine");
  if (statusLine) {
    let txt = `Portal v${s.version || "?"} · mode ${s.mode} · up ${fmtUptime(s.uptime_seconds)}`;
    const seenAt = s.shell_update?.reported_at || 0;
    if (seenAt) {
      const ago = Math.max(0, Math.floor(Date.now() / 1000) - seenAt);
      txt += ` · panel seen ${ago < 60 ? `${ago}s ago` : `${Math.floor(ago / 60)}m ago`}`;
    }
    statusLine.textContent = txt;
  }
  $$("[data-remote-mode]").forEach((b) =>
    b.classList.toggle(
      "active",
      (b as HTMLElement).dataset.remoteMode === s.mode,
    ),
  );
  const modeLine = $("#remoteModeLine");
  if (modeLine)
    modeLine.textContent =
      s.mode === "off"
        ? "Panel screen is off — choose Artwork to wake it."
        : s.mode === "dashboard"
          ? "Panel is showing Controls."
          : "Panel is showing artwork.";
  const brSlider = $("#remoteBrightness");
  if (
    brSlider &&
    document.activeElement !== brSlider &&
    s.settings?.display_brightness_pct !== undefined
  )
    brSlider.value = String(s.settings.display_brightness_pct);
  const dispLine = $("#remoteDisplayLine");
  if (dispLine) {
    const hw = s.display_hw || {};
    dispLine.textContent =
      hw.power_method && hw.power_method !== "none"
        ? `Panel hardware: brightness via ${hw.brightness_method || "—"}, screen power via ${hw.power_method} (Off really blanks the screen), sleep via ${hw.suspend_method || "—"}${hw.adblock ? ", adblock on" : ""}${hw.wol_mac ? `, WoL MAC ${hw.wol_mac}` : ""}${hw.cec_available ? ", CEC device present" : ""}${hw.gpu_renderer ? ` · GPU: ${hw.gpu_renderer}` : ""}.`
        : "This panel has no hardware display control — Off/brightness use software dimming/blank only (browser mode).";
  }
  const themeSel = $("#remoteTheme");
  if (themeSel && document.activeElement !== themeSel && s.settings?.ui_theme)
    themeSel.value = s.settings.ui_theme;
  const edgeChk = $("#remoteEdgeFrame");
  if (edgeChk && document.activeElement !== edgeChk)
    edgeChk.checked = s.settings?.edge_frame_enabled !== false;
  for (const [selector, key] of [
    ["#remoteEdgeStrength", "edge_frame_strength"],
    ["#remoteEdgeWidth", "edge_frame_width"],
  ] as const) {
    const el = $(selector);
    if (el && document.activeElement !== el)
      el.value = String(s.settings?.[key] ?? 45);
  }
  const clockChk = $("#remoteArtClock");
  if (clockChk && document.activeElement !== clockChk)
    clockChk.checked = s.settings?.art_clock_enabled !== false;
  renderRemoteDevices(s);
  {
    const routines = s.settings?.routines || [];
    const rsig = routines
      .map(
        (r: any) =>
          `${r.id}|${r.name}|${r.schedule}|${r.enabled === false ? "!" : ""}`,
      )
      .join(";");
    const rw = $("#remoteRoutines");
    if (rw && rsig !== remoteRoutinesSig) {
      remoteRoutinesSig = rsig;
      rw.innerHTML = "";
      if (!routines.length)
        rw.innerHTML =
          '<p class="muted">No routines yet — add one in Full settings → Routines.</p>';
      for (const r of routines) {
        if (r.enabled === false) continue;
        const b = document.createElement("button");
        b.type = "button";
        b.dataset.remoteRoutine = r.id;
        b.textContent = r.name + (r.schedule ? ` · ${r.schedule}` : "");
        rw.appendChild(b);
      }
    }
    const lr = s.routines_last_run;
    const rst = $("#remoteRoutineStatus");
    if (rst && lr?.at && lr.at !== remoteRoutineStatusAt) {
      remoteRoutineStatusAt = lr.at;
      rst.textContent = `Last run: ${lr.name} — ${lr.summary}`;
    }
  }
  const reserve = s.art_reservoir;
  const artLine = $("#remoteArtLine");
  if (artLine)
    artLine.textContent = reserve
      ? `${reserve.unseen} unseen pieces in reserve (${reserve.total} stored, target ${reserve.target}) · ${s.settings?.art_favourites?.length || 0} favourites · every ${s.art_interval_seconds}s`
      : "—";
  const intSel = $("#remoteArtInterval");
  if (
    intSel &&
    document.activeElement !== intSel &&
    s.art_interval_seconds &&
    [...intSel.options].some(
      (o: any) => o.value === String(s.art_interval_seconds),
    )
  )
    intSel.value = String(s.art_interval_seconds);
  const srcSel = $("#remoteArtSource");
  if (srcSel && document.activeElement !== srcSel && s.settings?.art_source)
    srcSel.value = s.settings.art_source;
  const pv = $("#remotePortalVersion");
  if (pv) pv.textContent = s.version ? `v${s.version}` : "—";
  const upd = s.update || {};
  const pStat = $("#remotePortalUpdateStatus");
  if (pStat)
    pStat.textContent =
      upd.available && upd.latest?.version
        ? `v${upd.latest.version} available${s.install_kind === "kubernetes" && !s.self_update_enabled ? " — redeploy once to enable self-update" : ""}`
        : upd.error
          ? `check failed: ${upd.error}`
          : upd.checked_at
            ? "up to date ✓"
            : "—";
  const pApply = $("#remotePortalApply");
  if (pApply) pApply.hidden = !(upd.available && upd.latest?.version);
  const su = s.shell_update || {};
  const sv = $("#remoteShellVersion");
  if (sv)
    sv.textContent = su.reported_version
      ? `v${su.reported_version} (last seen ${new Date(su.reported_at * 1000).toLocaleTimeString()})`
      : "not reported yet — panel app hasn't loaded since this feature shipped";
  const sStat = $("#remoteShellStatus");
  if (sStat) {
    const res = su.last_result || "";
    sStat.textContent = res.startsWith("available")
      ? `v${su.last_version} ready — restart to apply`
      : res === "up-to-date"
        ? `up to date ✓ (v${su.reported_version || "?"})`
        : res === "checking"
          ? "checking on the panel…"
          : res === "disabled"
            ? "panel app updates unavailable in this install"
            : res.startsWith("failed")
              ? `check failed: ${res.replace(/^failed:/, "")}`
              : su.check_requested_at
                ? "check requested — waiting for the panel…"
                : "—";
  }
  const sApply = $("#remoteShellApply");
  if (sApply) sApply.hidden = su.last_result !== "available";
}

// ------------------------------------------------------------- routines UI
// Panel Controls tiles + Settings → Routines editor. Draft state is sig-
// guarded so polls never rebuild the editor mid-edit; saves debounce and
// pre-seed the sig so the server echo doesn't trigger a rebuild either.
let routineTilesSig = "";
let routineDraft: any[] | null = null;
let routineEditorSig = "";
let routineSaveTimer: any = null;
let remoteRoutinesSig = "";
let remoteRoutineStatusAt = 0;
function routineHasSuspend(r: any): boolean {
  return (r?.actions || []).some((a: any) => a.type === "suspend");
}
async function runRoutineById(id: string, name: string, hasSuspend: boolean) {
  if (
    hasSuspend &&
    !confirm(`Run “${name}”? It will sleep this device at the end.`)
  )
    return;
  const r = await post("/api/routine/run", { id });
  flash(r?.ok ? `Routine ${name} ran` : `Routine failed: ${r?.error || "?"}`);
  poll();
}
function renderRoutineTiles(s: any) {
  const wrap = $("#routineTiles");
  if (!wrap) return;
  const routines = s.settings?.routines || [];
  const sig = routines
    .map((r: any) => `${r.id}|${r.name}|${r.schedule}`)
    .join(";");
  if (sig === routineTilesSig) return;
  routineTilesSig = sig;
  wrap.innerHTML = "";
  for (const r of routines) {
    if (r.enabled === false) continue;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "routine-tile";
    b.innerHTML = `<span></span>${r.schedule ? `<span class="rt-when"></span>` : ""}`;
    b.querySelector("span")!.textContent = r.name;
    const w = b.querySelector(".rt-when");
    if (w) w.textContent = r.schedule;
    b.addEventListener(
      "click",
      () => void runRoutineById(r.id, r.name, routineHasSuspend(r)),
    );
    wrap.appendChild(b);
  }
}
function defaultActionFor(type: string): any {
  const devices = serverState?.devices || [];
  const scenes = serverState?.scenes || [];
  const firstLight = devices.find((d: any) => d.type === "lifx") || devices[0];
  const firstAc = devices.find((d: any) => d.type === "wfrac");
  switch (type) {
    case "light":
      return { type, device_id: firstLight?.id || "", on: true };
    case "ac":
      return {
        type,
        device_id: firstAc?.id || "",
        on: true,
        ac_mode: "",
        temp_c: 24,
      };
    case "scene":
      return { type, scene_id: scenes[0]?.id || "" };
    case "mode":
      return { type, mode: "off" };
    case "brightness":
      return { type, brightness_pct: 40 };
    case "theme":
      return { type, theme: "night" };
    default:
      return { type: "suspend" };
  }
}
function actionControlsHtml(a: any): string {
  const devices = serverState?.devices || [];
  const scenes = serverState?.scenes || [];
  const devOpts = (list: any[]) =>
    list
      .map(
        (d: any) =>
          `<option value="${escapeHtml(d.id)}"${d.id === a.device_id ? " selected" : ""}>${escapeHtml(d.name)}</option>`,
      )
      .join("");
  const onOff = `<select class="ra-on"><option value="on"${a.on !== false ? " selected" : ""}>On</option><option value="off"${a.on === false ? " selected" : ""}>Off</option></select>`;
  switch (a.type) {
    case "light":
      return `<select class="ra-target">${devOpts(devices.filter((d: any) => d.type !== "climate"))}</select>${onOff}<input class="ra-bright txt-input" type="number" min="5" max="100" placeholder="Bright %" value="${a.brightness_pct ?? ""}" style="width:92px">`;
    case "ac":
      return `<select class="ra-target">${devOpts(devices.filter((d: any) => d.type === "wfrac"))}</select>${onOff}<select class="ra-acmode"><option value="">mode keep</option>${["auto", "cool", "heat", "dry", "fan"].map((m) => `<option value="${m}"${a.ac_mode === m ? " selected" : ""}>${m}</option>`).join("")}</select><input class="ra-temp txt-input" type="number" min="16" max="35" step="0.5" placeholder="°C" value="${a.temp_c ?? ""}" style="width:76px">`;
    case "scene":
      return `<select class="ra-target">${scenes.map((sc: any) => `<option value="${escapeHtml(sc.id)}"${sc.id === a.scene_id ? " selected" : ""}>${escapeHtml(sc.name || sc.id)}</option>`).join("")}</select>`;
    case "mode":
      return `<select class="ra-mode">${["art", "dashboard", "off"].map((m) => `<option value="${m}"${a.mode === m ? " selected" : ""}>${m}</option>`).join("")}</select>`;
    case "brightness":
      return `<input class="ra-pct txt-input" type="number" min="5" max="100" value="${a.brightness_pct ?? 60}" style="width:92px"><span class="ra-note">%</span>`;
    case "theme":
      return `<select class="ra-theme">${["glass", "night", "dawn", "mono"].map((t) => `<option value="${t}"${a.theme === t ? " selected" : ""}>${t}</option>`).join("")}</select>`;
    case "suspend":
      return `<span class="ra-note">sleeps the panel device (run last)</span>`;
    default:
      return "";
  }
}
function actionRowHtml(a: any): string {
  const types = [
    "light",
    "ac",
    "scene",
    "mode",
    "brightness",
    "theme",
    "suspend",
  ];
  return `<div class="routine-action-row" data-action-row><select class="ra-type">${types.map((t) => `<option value="${t}"${a.type === t ? " selected" : ""}>${t}</option>`).join("")}</select><span class="ra-controls">${actionControlsHtml(a)}</span><button type="button" data-del-action>✕</button></div>`;
}
function serializeRoutinesEditor(): any[] {
  const cards = [...document.querySelectorAll("[data-routine-card]")];
  return cards.map((card: any) => {
    const actions = [...card.querySelectorAll("[data-action-row]")].map(
      (row: any) => {
        const type = row.querySelector(".ra-type")?.value || "suspend";
        const a: any = { type };
        const target = row.querySelector(".ra-target")?.value;
        const onSel = row.querySelector(".ra-on")?.value;
        if (type === "scene") {
          if (target) a.scene_id = target;
        } else if (target) a.device_id = target;
        if (onSel) a.on = onSel === "on";
        const bright = row.querySelector(".ra-bright")?.value;
        if (bright) a.brightness_pct = parseInt(bright, 10);
        const acmode = row.querySelector(".ra-acmode")?.value;
        if (acmode) a.ac_mode = acmode;
        const temp = row.querySelector(".ra-temp")?.value;
        if (temp) a.temp_c = parseFloat(temp);
        const mode = row.querySelector(".ra-mode")?.value;
        if (mode) a.mode = mode;
        const pct = row.querySelector(".ra-pct")?.value;
        if (pct) a.brightness_pct = parseInt(pct, 10);
        const theme = row.querySelector(".ra-theme")?.value;
        if (theme) a.theme = theme;
        return a;
      },
    );
    return {
      id: card.dataset.routineId || `r-${Date.now()}`,
      name: card.querySelector(".routine-name")?.value || "Routine",
      schedule: card.querySelector(".routine-schedule")?.value || "",
      enabled: card.querySelector(".routine-enabled")?.checked !== false,
      actions,
    };
  });
}
function saveRoutinesSoon() {
  if (routineSaveTimer) clearTimeout(routineSaveTimer);
  routineSaveTimer = setTimeout(() => {
    const draft = serializeRoutinesEditor();
    routineDraft = draft;
    routineEditorSig = JSON.stringify(draft);
    void postSettings({ routines: draft });
  }, 400);
}
function buildRoutineEditorDom() {
  const wrap = $("#routineEditorList");
  if (!wrap) return;
  const routines = routineDraft || [];
  if (!routines.length) {
    wrap.innerHTML = `<p class="muted">No routines yet.</p>`;
    return;
  }
  wrap.innerHTML = routines
    .map(
      (r: any) => `
  <div class="routine-card" data-routine-card data-routine-id="${escapeHtml(r.id)}">
   <div class="routine-head">
     <input class="txt-input routine-name" style="flex:1;min-width:140px" value="${escapeHtml(r.name)}" placeholder="Routine name">
     <label class="ra-note">at <input class="routine-schedule" type="time" value="${escapeHtml(r.schedule || "")}"></label>
     <label class="ra-note"><input type="checkbox" class="routine-enabled"${r.enabled === false ? "" : " checked"}> enabled</label>
     <button type="button" data-run-routine>Run</button>
     <button type="button" data-del-routine>Delete</button>
   </div>
   ${(r.actions || []).map((a: any) => actionRowHtml(a)).join("")}
   <div class="routine-head" style="margin-top:8px"><button type="button" data-add-action>+ Add action</button></div>
  </div>`,
    )
    .join("");
}
function renderRoutineEditor(s: any) {
  const routines = s.settings?.routines || [];
  const sig = JSON.stringify(routines);
  if (sig === routineEditorSig) return;
  const editor = $("#routinesEditor");
  if (editor?.contains(document.activeElement) && routineDraft) return;
  routineDraft = JSON.parse(JSON.stringify(routines));
  routineEditorSig = sig;
  buildRoutineEditorDom();
}
{
  const editorEl = $("#routinesEditor");
  editorEl?.addEventListener("change", (ev: any) => {
    const t = ev.target as any;
    if (t?.classList?.contains("ra-type")) {
      const row = t.closest("[data-action-row]");
      const controls = row?.querySelector(".ra-controls");
      if (row && controls)
        controls.innerHTML = actionControlsHtml(defaultActionFor(t.value));
    }
    saveRoutinesSoon();
  });
  editorEl?.addEventListener("click", async (ev: any) => {
    const btn = (ev.target as HTMLElement).closest("button");
    if (!btn) return;
    const card = (btn as HTMLElement).closest("[data-routine-card]");
    if (btn.hasAttribute("data-del-action")) {
      btn.closest("[data-action-row]")?.remove();
      saveRoutinesSoon();
      return;
    }
    if (btn.hasAttribute("data-add-action") && card) {
      btn
        .closest(".routine-head")
        ?.insertAdjacentHTML(
          "beforebegin",
          actionRowHtml(defaultActionFor("light")),
        );
      saveRoutinesSoon();
      return;
    }
    if (btn.hasAttribute("data-del-routine") && card) {
      card.remove();
      saveRoutinesSoon();
      return;
    }
    if (btn.hasAttribute("data-run-routine") && card) {
      const draft = serializeRoutinesEditor();
      routineDraft = draft;
      routineEditorSig = JSON.stringify(draft);
      await postSettings({ routines: draft });
      const id = (card as HTMLElement).dataset.routineId || "";
      const name =
        (card.querySelector(".routine-name") as any)?.value || "Routine";
      const actions = draft.find((r: any) => r.id === id)?.actions || [];
      await runRoutineById(
        id,
        name,
        actions.some((a: any) => a.type === "suspend"),
      );
    }
  });
  $("#routineAdd")?.addEventListener("click", () => {
    const draft = serializeRoutinesEditor();
    draft.push({
      id: `r-${Date.now()}`,
      name: `Routine ${draft.length + 1}`,
      schedule: "",
      enabled: true,
      actions: [defaultActionFor("suspend")],
    });
    routineDraft = draft;
    buildRoutineEditorDom();
    saveRoutinesSoon();
  });
  $("#routinePresetEvening")?.addEventListener("click", () => {
    const devs = serverState?.devices || [];
    const lifx = devs.filter((d: any) => d.type === "lifx");
    const find = (w: string) =>
      lifx.find((d: any) => (d.id + " " + d.name).toLowerCase().includes(w));
    const acts: any[] = [];
    const living = find("living");
    const bedroom = find("bedroom");
    if (living) acts.push({ type: "light", device_id: living.id, on: false });
    if (bedroom) acts.push({ type: "light", device_id: bedroom.id, on: true });
    acts.push({ type: "suspend" });
    const draft = serializeRoutinesEditor();
    draft.push({
      id: `evening-${Date.now()}`,
      name: "Evening",
      schedule: "",
      enabled: true,
      actions: acts,
    });
    routineDraft = draft;
    buildRoutineEditorDom();
    saveRoutinesSoon();
  });
}

let polling = false;
async function poll() {
  if (polling) return;
  polling = true;
  try {
    const response = await fetch("/api/state", {
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return;
    serverState = await response.json();
  } catch {
    return;
  } finally {
    polling = false;
  }
  const source = serverState.settings?.art_source || "all";
  if (artSource !== undefined && source !== artSource) {
    artGeneration++;
    artSwapGeneration++;
    artNextQueue = [];
    artPlayStack = [];
    artItems = [];
    artIdx = -1;
    artFailedUntil.clear();
    for (const id of ["#artA", "#artB"]) $(id)?.classList.remove("show");
    artReplenishPromise = null;
    artReplenishAt = 0;
    void refreshArtList().catch(() => {});
  }
  artSource = source;
  if (serverState.mode && serverState.mode !== serverMode) {
    serverMode = serverState.mode;
    tick();
  }
  renderView();
  if (
    typeof serverState.presence === "boolean" &&
    serverState.presence !== presence
  )
    applyPresenceUI(serverState.presence);
  $$(".demo-chip").forEach((el: any) => {
    el.hidden = !serverState.demo;
  });
  const nightTxt = serverState.manual_off
    ? "Night: tap to wake"
    : "Night: panel off";
  $("#nightBtn").textContent = nightTxt;
  const idleSel = $("#idleSel");
  if (
    serverState.idle_seconds &&
    String(serverState.idle_seconds) !== idleSel.value &&
    !walking
  ) {
    const opt = [...idleSel.options].some(
      (o) => o.value === String(serverState.idle_seconds),
    );
    if (opt) {
      idleSel.value = String(serverState.idle_seconds);
      $("#setIdle").value = String(serverState.idle_seconds);
    }
  } else if (serverState.idle_seconds) {
    const sopt = [...$("#setIdle").options].some(
      (o) => o.value === String(serverState.idle_seconds),
    );
    if (sopt) $("#setIdle").value = String(serverState.idle_seconds);
  }
  if (
    serverState.art_interval_seconds &&
    serverState.art_interval_seconds !== artIntervalSec
  ) {
    artIntervalSec = serverState.art_interval_seconds;
    restartArtTimer();
    const sel = $("#setArtInterval");
    if (sel && [...sel.options].some((o) => o.value === String(artIntervalSec)))
      sel.value = String(artIntervalSec);
  }
  updateTiles(serverState);
  updateQuickLights(serverState);
  updateQuickAc(serverState);
  renderCornerInfo(serverState);
  applyServerSettings(serverState);
  renderRoutineTiles(serverState);
  renderRoutineEditor(serverState);
  maybeHandleShellCommands();
  if (REMOTE_MODE) renderRemote(serverState);
  renderApps(serverState);
  if (!$("#notifSheet")?.hidden) renderNotifications(serverState);
  if (panelView === "app-chat" && Date.now() - lastChatLoad > 8000) loadChat();
  if (serverState.news?.length && $("#newsTitle").textContent === "—")
    rotateNews();
  if (panelView === "status") renderStatus(serverState);
  if (serverState.events)
    $("#log").innerHTML = serverState.events
      .map((e) => `<li>${e.replace(/</g, "&lt;")}</li>`)
      .join("");
}

// ------------------------------------------------------------- mini apps
const APPS = [
  {
    id: "notes",
    name: "Notes",
    icon: "note",
    desc: "Scratch pad with on-screen keyboard",
  },
  {
    id: "japanese",
    name: "Japanese",
    icon: "book",
    desc: "Daily kanji + kana study",
  },
  {
    id: "voice",
    name: "Voice",
    icon: "mic",
    desc: "Push-to-talk assistant (Whisper + Kokoro + decision model)",
  },
  { id: "maps", name: "Maps", icon: "pin", desc: "Google Maps, large-screen" },
  {
    id: "showflow",
    name: "TV calendar",
    icon: "video",
    desc: "What’s on today, upcoming episodes and latest grabs",
  },
  {
    id: "chat",
    name: "Chat",
    icon: "chat",
    desc: "Telegram / Discord updates",
  },
  {
    id: "ai",
    name: "AI search",
    icon: "sparkles",
    desc: "Ask AI in a popup window",
  },
];
let appsSig = "";
function renderApps(s) {
  const en = s.settings?.apps_enabled || {};
  const sig = APPS.map((a) => `${a.id}:${en[a.id] ? 1 : 0}`).join(",");
  if (sig === appsSig) return;
  appsSig = sig;
  const grid = $("#appsGrid");
  if (!grid) return;
  grid.innerHTML = "";
  for (const app of APPS) {
    const enabled = Boolean(en[app.id]);
    const el = document.createElement(enabled ? "button" : "div");
    el.className = "app-card" + (enabled ? "" : " disabled");
    if (enabled) (el as HTMLButtonElement).type = "button";
    el.innerHTML = `${iconSvg(app.icon)}<span class="app-name">${app.name}</span><span class="app-desc">${enabled ? app.desc : "Disabled — enable in Settings"}</span>`;
    if (enabled) el.addEventListener("click", () => openPanel(`app-${app.id}`));
    grid.appendChild(el);
  }
}

// --- ShowFlow
let showflowTab = "today";
let showflowData: any;
let showflowLoading = false;
let showflowError = "";

async function loadShowflow() {
  if (showflowLoading) return;
  showflowLoading = true;
  renderShowflow();
  try {
    const response = await fetch("/api/showflow", {
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error();
    showflowData = await response.json();
    showflowError = "";
  } catch {
    showflowError = "Couldn’t reach the portal for ShowFlow updates.";
  } finally {
    showflowLoading = false;
    renderShowflow();
  }
}

function renderShowflow() {
  const list = $("#showflowList");
  const status = $("#showflowStatus");
  const grabs = showflowTab === "grabs";
  const feed = showflowData?.[grabs ? "grabs" : "calendar"];
  const problem = showflowError || feed?.error;
  list.replaceChildren();
  status.textContent = problem
    ? `${problem}${feed?.updatedAt ? " · Showing last successful fetch" : ""}`
    : showflowLoading && !feed
      ? "Loading ShowFlow…"
      : showflowData?.configured === false
        ? "ShowFlow isn’t available on this portal."
        : "";
  if (!feed?.updatedAt) return;

  const timeZone = serverState?.settings?.weather_location?.timezone;
  let day: Intl.DateTimeFormat;
  try {
    day = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short" });
  } catch {
    day = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short" });
  }
  const zone = day.resolvedOptions().timeZone;
  const time = new Intl.DateTimeFormat(undefined, {
    timeZone: zone,
    timeStyle: "short",
    hour12: !serverState?.settings?.clock_24h,
  });
  const date = new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  const today = day.format(new Date());
  const limit = new Date(`${today}T00:00:00Z`);
  limit.setUTCDate(limit.getUTCDate() + 14);
  const end = limit.toISOString().slice(0, 10);
  const groups = new Map<string, string[]>();
  const rows = feed.items.map((item) => ({
    item,
    stamp: Date.parse(grabs ? item.grabbedAt : item.airDate),
  }));
  rows.sort((a, b) =>
    grabs
      ? (b.stamp || 0) - (a.stamp || 0)
      : (a.stamp || Infinity) - (b.stamp || Infinity),
  );
  for (const { item, stamp } of rows) {
    // Preserve a date-only air date as a calendar date, rather than midnight UTC.
    const dateOnly = !grabs && /^\d{4}-\d\d-\d\d$/.test(item.airDate || "");
    const key = dateOnly
      ? item.airDate
      : Number.isFinite(stamp)
        ? day.format(stamp)
        : "";
    if (
      !grabs &&
      (showflowTab === "today" ? key !== today : key < today || key >= end)
    )
      continue;
    const code =
      Number.isInteger(item.season) && Number.isInteger(item.episode)
        ? `S${String(item.season).padStart(2, "0")}E${String(item.episode).padStart(2, "0")}`
        : "";
    const title =
      item.showTitle || (grabs ? item.releaseTitle : "") || "Unknown show";
    const detail = [
      code,
      grabs ? item.showTitle && item.releaseTitle : item.episodeTitle,
    ]
      .filter(Boolean)
      .join(" · ");
    const badge = grabs ? item.status : item.available ? "In library" : "";
    const row = `<article class="showflow-row">
      <div><strong>${escapeHtml(title)}</strong><div class="muted">${escapeHtml(detail)}</div></div>
      <span class="showflow-meta">${key && !dateOnly ? time.format(stamp) : ""}${badge ? ` <span class="chip">${escapeHtml(String(badge))}</span>` : ""}</span>
    </article>`;
    const group = groups.get(key) || [];
    group.push(row);
    groups.set(key, group);
  }
  list.innerHTML = groups.size
    ? [...groups]
        .map(
          ([key, rows]) =>
            `<h3 class="sub-title">${key === today ? "Today" : key ? date.format(new Date(`${key}T00:00:00Z`)) : "Date unknown"}</h3>${rows.join("")}`,
        )
        .join("")
    : `<p class="muted">${grabs ? "No recent grabs." : showflowTab === "today" ? "Nothing scheduled today." : "Nothing scheduled in the next 14 days."}</p>`;
}

for (const tab of $$("[data-showflow-tab]")) {
  tab.addEventListener("click", () => {
    showflowTab = tab.dataset.showflowTab;
    for (const button of $$("[data-showflow-tab]"))
      button.setAttribute("aria-pressed", String(button === tab));
    renderShowflow();
  });
}
setInterval(() => {
  if (panelView === "app-showflow" && panelOpen()) void loadShowflow();
}, 60_000);

// --- Notes (server-persisted)
let notesCache: any[] = [];
let currentNoteId = null;
async function loadNotes() {
  try {
    notesCache = await (await fetch("/api/notes")).json();
  } catch {
    notesCache = [];
  }
  renderNotesList();
}
function renderNotesList() {
  const wrap = $("#notesList");
  if (!wrap) return;
  wrap.innerHTML = "";
  for (const n of notesCache) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "note-item" + (n.id === currentNoteId ? " active" : "");
    b.textContent = n.title || "Untitled";
    b.addEventListener("click", () => {
      currentNoteId = n.id;
      $("#noteTitle").value = n.title;
      $("#noteBody").value = n.body;
      renderNotesList();
    });
    wrap.appendChild(b);
  }
}
$("#noteNew")?.addEventListener("click", () => {
  currentNoteId = null;
  $("#noteTitle").value = "";
  $("#noteBody").value = "";
  renderNotesList();
});
$("#noteSave")?.addEventListener("click", async () => {
  const r = await post("/api/notes", {
    id: currentNoteId,
    title: $("#noteTitle").value.trim() || "Untitled",
    body: $("#noteBody").value,
  });
  if (r?.notes) {
    notesCache = r.notes;
    const saved = notesCache.find(
      (n) => n.title === $("#noteTitle").value.trim(),
    );
    if (saved) currentNoteId = saved.id;
    renderNotesList();
  }
});
$("#noteDelete")?.addEventListener("click", async () => {
  if (!currentNoteId) return;
  const r = await post("/api/notes/delete", { id: currentNoteId });
  if (r?.notes) notesCache = r.notes;
  currentNoteId = null;
  $("#noteTitle").value = "";
  $("#noteBody").value = "";
  renderNotesList();
});

// --- Japanese study (kana chart + daily kanji, seeded by date)
const HIRAGANA =
  "あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん";
const KATAKANA =
  "アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲン";
const ROMAJI =
  "a i u e o|ka ki ku ke ko|sa shi su se so|ta chi tsu te to|na ni nu ne no|ha hi fu he ho|ma mi mu me mo|ya yu yo|ra ri ru re ro|wa wo n"
    .split("|")
    .flatMap((s) => s.trim().split(/\s+/));
const KANJI = [
  ["日", "ニチ / び", "sun · day"],
  ["月", "ゲツ / つき", "moon · month"],
  ["火", "カ / ひ", "fire"],
  ["水", "スイ / みず", "water"],
  ["木", "モク / き", "tree"],
  ["金", "キン / かね", "gold · money"],
  ["土", "ド / つち", "earth"],
  ["山", "サン / やま", "mountain"],
  ["川", "セン / かわ", "river"],
  ["田", "デン / た", "rice field"],
  ["天", "テン / あめ", "heaven · sky"],
  ["雨", "ウ / あめ", "rain"],
  ["電", "デン", "electric"],
  ["車", "シャ / くるま", "car · vehicle"],
  ["学", "ガク / まなぶ", "learn"],
  ["校", "コウ", "school"],
  ["先", "セン", "before · ahead"],
  ["生", "セイ / いきる", "life · birth"],
  ["友", "ユウ / とも", "friend"],
  ["人", "ジン / ひと", "person"],
  ["語", "ゴ / かたる", "language"],
  ["年", "ネン / とし", "year"],
  ["話", "ワ / はなす", "talk · story"],
  ["読", "ドク / よむ", "read"],
  ["聞", "ブン / きく", "listen · hear"],
  ["見", "ケン / みる", "see"],
  ["行", "コウ / いく・ゆく", "go"],
  ["来", "ライ / くる", "come"],
  ["帰", "キ / かえる", "return home"],
  ["食", "ショク / たべる", "eat · food"],
  ["飲", "イン / のむ", "drink"],
  ["買", "バイ / かう", "buy"],
  ["売", "バイ / うる", "sell"],
  ["作", "サク / つくる", "make"],
  ["会", "カイ / あう", "meet"],
  ["思", "シ / おもう", "think"],
  ["考", "コウ / かんがえる", "consider"],
  ["書", "ショ / かく", "write"],
  ["字", "ジ", "character"],
  ["勉", "ベン", "effort · study"],
  ["強", "キョウ / つよい", "strong"],
  ["新", "シン / あたらしい", "new"],
  ["古", "コ / ふるい", "old"],
  ["高", "コウ / たかい", "tall · expensive"],
  ["安", "アン / やすい", "cheap · safe"],
  ["明", "メイ / あかるい", "bright · clear"],
  ["暗", "アン / くらい", "dark"],
  ["朝", "チョウ / あさ", "morning"],
  ["夜", "ヤ / よる・よ", "night"],
  ["今", "コン / いま", "now"],
  ["何", "カ / なに", "what"],
];
function rng32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function dailySeed() {
  const d = new Date();
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}
function pickDaily(arr, count, offset) {
  const rng = rng32(dailySeed() + offset);
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, count);
}
let jpChartType = "hira";
function jpProgress() {
  try {
    return JSON.parse(localStorage.getItem("jp-progress") || "{}");
  } catch {
    return {};
  }
}
function renderJapanese() {
  const count = serverState?.settings?.study_count || 3;
  // Kanji cards
  const wrap = $("#jpKanjiCards");
  if (wrap) {
    wrap.innerHTML = "";
    const prog = jpProgress();
    for (const [c, read, mean] of pickDaily(KANJI, count, 7)) {
      const card = document.createElement("div");
      card.className = "jp-card";
      card.dataset.kanji = c;
      const mark = prog[c]
        ? `<div class="jp-mean">${prog[c] === "known" ? "✓ got it" : "still learning"}</div>`
        : "";
      card.innerHTML = `<div class="jp-card-inner">
        <div class="jp-face jp-front"><span class="jp-char">${c}</span><span class="jp-mean">tap to reveal</span>${mark}</div>
        <div class="jp-face jp-back"><span class="jp-char" style="font-size:40px">${c}</span><span class="jp-read">${read}</span><span class="jp-mean">${mean}</span>
        <span class="jp-mark"><button type="button" data-jp-mark="known">Got it</button><button type="button" data-jp-mark="learning">Learning</button></span></div></div>`;
      wrap.appendChild(card);
    }
  }
  // Today's kana
  const today = $("#jpKanaToday");
  if (today) {
    today.innerHTML = "";
    const h = pickDaily([...HIRAGANA], 5, 101),
      k = pickDaily([...KATAKANA], 5, 202);
    for (const ch of [...h, ...k]) {
      const idx = (jpChartType === "hira" ? HIRAGANA : KATAKANA).indexOf(ch);
      const globalIdx = [...HIRAGANA, ...KATAKANA].indexOf(ch);
      const romaji = ROMAJI[globalIdx < 46 ? globalIdx : globalIdx - 46] || "";
      const el = document.createElement("div");
      el.className = "kana-chip";
      el.innerHTML = `<span class="kana-char">${ch}</span><span class="kana-rom">${romaji}</span>`;
      today.appendChild(el);
      void idx;
    }
  }
  renderJpChart();
}
function renderJpChart() {
  const grid = $("#jpChart");
  if (!grid) return;
  grid.innerHTML = "";
  const chars = jpChartType === "hira" ? HIRAGANA : KATAKANA;
  [...chars].forEach((ch, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "kana-cell";
    b.textContent = ch;
    b.addEventListener("click", () => {
      $("#jpDetail").innerHTML =
        `<span class="jp-char" style="font-size:44px">${ch}</span>
        <div class="jp-read">${ROMAJI[i] || ""}</div>
        <div class="jp-mean">${jpChartType === "hira" ? "Hiragana" : "Katakana"} · tap another character</div>`;
    });
    grid.appendChild(b);
  });
  $("#jpChartH")?.classList.toggle("active", jpChartType === "hira");
  $("#jpChartK")?.classList.toggle("active", jpChartType === "kata");
}
$("#jpChartH")?.addEventListener("click", () => {
  jpChartType = "hira";
  renderJpChart();
});
$("#jpChartK")?.addEventListener("click", () => {
  jpChartType = "kata";
  renderJpChart();
});
$("#jpKanjiCards")?.addEventListener("click", (e) => {
  const markBtn = e.target.closest("[data-jp-mark]");
  const card = e.target.closest(".jp-card");
  if (!card) return;
  if (markBtn) {
    e.stopPropagation();
    const prog = jpProgress();
    prog[card.dataset.kanji] = markBtn.dataset.jpMark;
    try {
      localStorage.setItem("jp-progress", JSON.stringify(prog));
    } catch {}
    renderJapanese();
    return;
  }
  card.classList.toggle("flipped");
});

// --- Maps (embed) + AI search (popup window; Electron keeps the login session)
// Expand: cover the whole stage, and try native fullscreen on top of that
// (fills the browser window too). Esc/fullscreen-exit collapses it back.
const mapSectionEl = $("#page-app-maps");
function setMapExpanded(exp: boolean) {
  mapSectionEl?.classList.toggle("expanded", exp);
  const b = $("#mapExpandBtn");
  if (b) b.textContent = exp ? "Close map" : "Expand map";
}
$("#mapExpandBtn")?.addEventListener("click", () => {
  const exp = !mapSectionEl?.classList.contains("expanded");
  setMapExpanded(exp);
  if (exp) {
    try {
      const p = mapSectionEl.requestFullscreen?.();
      p?.catch?.(() => {});
    } catch {}
  } else if (document.fullscreenElement) {
    try {
      const p = document.exitFullscreen();
      p?.catch?.(() => {});
    } catch {}
  }
});
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement) setMapExpanded(false);
});
// In Electron the iframe is replaced by a <webview> guest loading the full
// consumer Maps UI (no output=embed) in the persistent-login partition the
// AI popups use — tap Sign in once and the login (saved places, lists,
// account menu) persists there. The main process fences the guest to
// Google hosts and strips the Electron token from its User-Agent so
// Google's sign-in doesn't refuse it. Plain browsers keep the anonymous
// iframe embed (Google won't iframe a signed-in session) plus the button.
function mapsUrl(q: string, embed: boolean): string {
  const base = `https://www.google.com/maps?q=${encodeURIComponent(q)}`;
  return embed ? `${base}&output=embed` : base;
}
let mapEmbedded = false;
let mapWebview: any = null;
// First load is deferred until the Maps page is actually opened, so the
// panel doesn't pull Google Maps on every start/ art cycle.
function initMapView() {
  if (mapEmbedded && mapWebview && !mapWebview.getAttribute("src")) {
    const q = $("#mapQ")?.value?.trim() || "Melbourne";
    mapWebview.setAttribute("src", mapsUrl(q, false));
  }
}
function initEmbeddedMaps() {
  if ((window as any).kioskAPI?.webview !== true) return;
  const frame = $("#mapsFrame");
  if (!frame?.parentElement) return;
  const wv: any = document.createElement("webview");
  wv.id = "mapsFrame";
  wv.className = "mapframe";
  wv.setAttribute("title", "Map");
  wv.setAttribute("partition", "persist:ai-browser");
  wv.setAttribute(
    "useragent",
    navigator.userAgent.replace(/\sElectron\/[\d.]+/g, "").trim(),
  );
  // No src yet: initMapView() sets it on first open of the Maps page.
  // Older Electron fired new-window on guests instead of the main-process
  // setWindowOpenHandler; handle either way (main-process handler wins).
  wv.addEventListener("new-window", (e: any) => {
    e.preventDefault();
    try {
      (window as any).kioskAPI?.openWindow?.(String(e.url || ""));
    } catch {}
  });
  frame.replaceWith(wv);
  mapEmbedded = true;
  mapWebview = wv;
  const openBtn = $("#mapOpenBtn");
  if (openBtn) openBtn.hidden = true; // embedded view replaces the popup
}
initEmbeddedMaps();
$("#mapOpenBtn")?.addEventListener("click", () => {
  const q = $("#mapQ").value.trim() || "Melbourne";
  const url = mapsUrl(q, false);
  try {
    if ((window as any).kioskAPI?.openWindow)
      (window as any).kioskAPI.openWindow(url);
    else window.open(url, "_blank", "noopener,noreferrer");
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
});
function searchMaps(q) {
  const frame = $("#mapsFrame");
  if (frame && q) frame.src = mapsUrl(q, !mapEmbedded);
}
$("#mapSearch")?.addEventListener("click", () =>
  searchMaps($("#mapQ").value.trim()),
);
$("#mapQ")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") searchMaps(e.target.value.trim());
});
$$("[data-mapq]").forEach((b) =>
  b.addEventListener("click", () => {
    $("#mapQ").value = b.dataset.mapq;
    searchMaps(b.dataset.mapq);
  }),
);
const AI_URLS = {
  perplexity: (q) =>
    `https://www.perplexity.ai/search?q=${encodeURIComponent(q)}`,
  chatgpt: (q) => `https://chatgpt.com/?q=${encodeURIComponent(q)}`,
  claude: (q) => `https://claude.ai/new?q=${encodeURIComponent(q)}`,
  maps: (q) => `https://www.google.com/maps?q=${encodeURIComponent(q)}`,
};
$$("[data-ai]").forEach((b) =>
  b.addEventListener("click", () => {
    const q = $("#aiQ").value.trim() || "hello";
    const url = AI_URLS[b.dataset.ai]?.(q);
    if (!url) return;
    try {
      if ((window as any).kioskAPI?.openWindow)
        (window as any).kioskAPI.openWindow(url);
      else window.open(url, "_blank", "noopener,noreferrer");
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  }),
);

// --- Chat (Telegram / Discord via portal server endpoints)
let chatSource = "telegram";
let lastChatLoad = 0;
const escapeHtml = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
async function loadChat() {
  lastChatLoad = Date.now();
  const box = $("#chatMessages"),
    status = $("#chatStatus");
  if (!box) return;
  try {
    const r = await (await fetch(`/api/chat/${chatSource}`)).json();
    status.textContent = r.error
      ? `⚠ ${r.error}`
      : r.send_only
        ? "Webhook: send-only (no read history)"
        : "Connected — updating…";
    box.innerHTML =
      (r.messages || [])
        .map(
          (m) =>
            `<div class="chat-msg"><span class="chat-from">${escapeHtml(m.from)}</span><div class="chat-text">${escapeHtml(m.text)}</div></div>`,
        )
        .join("") || `<div class="muted">No messages yet.</div>`;
    box.scrollTop = box.scrollHeight;
  } catch (e) {
    status.textContent = `Chat load failed: ${e}`;
  }
  $$("[data-chat-tab]").forEach((b) =>
    b.classList.toggle("active", b.dataset.chatTab === chatSource),
  );
}
async function sendChat() {
  const input = $("#chatInput");
  const text = input.value.trim();
  if (!text) return;
  const r = await post(`/api/chat/${chatSource}`, { text });
  if (r?.ok) {
    input.value = "";
    setTimeout(loadChat, 900);
  } else if (r?.error) {
    const st = $("#chatStatus");
    if (st) st.textContent = `⚠ ${r.error}`;
  }
}
$$("[data-chat-tab]").forEach((b) =>
  b.addEventListener("click", () => {
    chatSource = b.dataset.chatTab;
    loadChat();
  }),
);
$("#chatSend")?.addEventListener("click", sendChat);
$("#chatInput")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") sendChat();
});

// --- Voice assistant (push-to-talk): mic -> Whisper (NAS) -> deterministic/Ollama intent -> Kokoro TTS
let voiceRecorder: any = null,
  voiceStream: any = null,
  voiceChunks: any[] = [],
  voiceRecording = false;
function setVoiceStatus(t) {
  const el = $("#voiceStatus");
  if (el) el.textContent = t;
}
async function speakReply(text) {
  if (!text) return;
  try {
    const res = await fetch("/api/voice/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    if (res.ok && (res.headers.get("content-type") || "").includes("audio")) {
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = new Audio(url);
      a.onended = () => URL.revokeObjectURL(url);
      await a.play();
      return;
    }
  } catch {
    /* fall through to browser TTS */
  }
  try {
    speechSynthesis.cancel();
    speechSynthesis.speak(new SpeechSynthesisUtterance(text));
  } catch {}
}
async function runVoiceText(text) {
  const t = String(text || "").trim();
  if (!t) return;
  $("#voiceText").textContent = t;
  setVoiceStatus("Thinking…");
  const r = await post("/api/voice/chat", { text: t });
  const reply = r?.reply || "I didn't manage that.";
  $("#voiceReplyText").textContent = reply;
  setVoiceStatus(
    r?.source ? `via ${r.source}${r.executed ? " · acted" : ""}` : "",
  );
  poll();
  await speakReply(reply);
}
async function processVoiceAudio() {
  setVoiceStatus("Transcribing…");
  const blob = new Blob(voiceChunks, {
    type: voiceRecorder?.mimeType || "audio/webm",
  });
  voiceChunks = [];
  if (!blob.size) {
    setVoiceStatus("No audio captured — tap again and speak after the prompt.");
    return;
  }
  try {
    const fd = new FormData();
    fd.append("file", blob, "audio.webm");
    const r = await (
      await fetch("/api/voice/transcribe", { method: "POST", body: fd })
    ).json();
    if (!r.ok || !r.text) {
      setVoiceStatus(
        r.error
          ? `Transcription unavailable: ${r.error}`
          : "Couldn't hear that — try again closer to the mic.",
      );
      return;
    }
    await runVoiceText(r.text);
  } catch (e) {
    setVoiceStatus(
      `Transcription failed: ${e} (is Whisper configured in Settings → Voice?)`,
    );
  }
}
async function toggleVoice() {
  const btn = $("#voiceBtn");
  if (voiceRecording) {
    try {
      voiceRecorder?.stop();
    } catch {}
    voiceStream?.getTracks().forEach((t) => t.stop());
    voiceRecording = false;
    btn?.classList.remove("recording");
    $("#voiceBtnLabel").textContent = "Tap to talk";
    return;
  }
  try {
    voiceStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e: any) {
    setVoiceStatus(
      `Microphone unavailable: ${e?.name || e} — allow mic permission (Electron prompts once; check OS privacy settings).`,
    );
    return;
  }
  voiceChunks = [];
  voiceRecorder = new MediaRecorder(voiceStream);
  voiceRecorder.ondataavailable = (e) => {
    if (e.data?.size) voiceChunks.push(e.data);
  };
  voiceRecorder.onstop = () => {
    void processVoiceAudio();
  };
  voiceRecorder.start();
  voiceRecording = true;
  btn?.classList.add("recording");
  $("#voiceBtnLabel").textContent = "Listening… tap to stop";
  setVoiceStatus("Listening…");
}
$("#voiceBtn")?.addEventListener("click", () => {
  void toggleVoice();
});
$$("[data-voice-cmd]").forEach((b) =>
  b.addEventListener("click", () => {
    void runVoiceText(b.dataset.voiceCmd);
  }),
);

// --- Notifications sheet (swipe down / top edge)
let notifTab = "alerts";
function renderNotifications(s) {
  const list = $("#notifList"),
    summary = $("#notifSummary");
  if (!list || !s) return;
  $$("[data-notif-tab]").forEach((b) =>
    b.classList.toggle("active", b.dataset.notifTab === notifTab),
  );
  const onCount = (s.devices || []).filter(
    (d) => d.on && d.type === "lifx",
  ).length;
  if (summary) {
    summary.textContent =
      `Mode ${s.mode} · MQTT ${s.mqtt_connected ? "connected" : "reconnecting"} · ${onCount} light(s) on` +
      (s.settings?.tv?.enabled && s.tv_on === true ? " · TV on (dimmed)" : "");
  }
  const row = (t, x) =>
    `<div class="notif-item"><span class="notif-time">${escapeHtml(t)}</span><span>${escapeHtml(x)}</span></div>`;
  let html: string;
  if (notifTab === "alerts") {
    const alerts: [string, string][] = [];
    if (s.update?.available)
      alerts.push([
        "Update",
        `v${s.update.latest?.version} available — see Settings → System`,
      ]);
    if (!s.mqtt_connected)
      alerts.push([
        "MQTT",
        `Broker ${s.mqtt_host || ""}:${s.mqtt_port || ""} disconnected${s.mqtt_error ? ` — ${s.mqtt_error}` : " — reconnecting"}`,
      ]);
    for (const d of s.devices || [])
      if ((d.type === "lifx" || d.type === "wfrac") && d.available === false)
        alerts.push([
          d.type === "wfrac" ? "Aircon" : "Light",
          `${d.name} unreachable`,
        ]);
    if (s.settings?.tv?.enabled && s.tv_on === true)
      alerts.push(["TV", "TV is on — panel dimmed"]);
    for (const e of s.events || []) {
      if (/fail|error|unreachable|lost|taken over/i.test(e)) {
        const m = String(e).match(/^(\S+)\s+(.*)$/);
        alerts.push([m ? m[1] : "", m ? m[2] : String(e)]);
      }
    }
    html =
      alerts
        .slice(0, 20)
        .map(([t, x]) => row(t, x))
        .join("") || `<div class="muted">No alerts ✓</div>`;
  } else if (notifTab === "news") {
    const items = s.news || [];
    html =
      items.map((n) => row(n.feed || "News", n.title)).join("") ||
      `<div class="muted">No headlines cached yet (check feed/settings).</div>`;
  } else if (notifTab === "status") {
    const rows: [string, string][] = [];
    for (const d of s.devices || [])
      rows.push([d.room || "Device", `${d.name}: ${tileStateText(d)}`]);
    for (const sn of s.sensors || [])
      rows.push(["Sensor", `${sn.name}: ${sn.value ?? "—"}${sn.unit || ""}`]);
    rows.push([
      "Portal",
      `idle→art ${s.idle_seconds}s · uptime ${Math.floor((s.uptime_seconds || 0) / 60)}m · v${s.version || "?"}`,
    ]);
    html =
      rows.map(([t, x]) => row(t, x)).join("") ||
      `<div class="muted">Nothing to show.</div>`;
  } else {
    // events
    html =
      (s.events || [])
        .slice(0, 25)
        .map((e) => {
          const m = String(e).match(/^(\S+)\s+(.*)$/);
          return row(m ? m[1] : "", m ? m[2] : String(e));
        })
        .join("") || `<div class="muted">Nothing yet.</div>`;
  }
  list.innerHTML = html;
}
$$("[data-notif-tab]").forEach((b) => {
  b.addEventListener("click", () => {
    notifTab = b.dataset.notifTab;
    if (serverState) renderNotifications(serverState);
  });
});
function openNotifications() {
  setForecastOpen(false);
  if (serverState) renderNotifications(serverState);
  const sh = $("#notifSheet");
  if (sh) sh.hidden = false;
  resetOverlayTimer();
}
function closeNotifications() {
  const sh = $("#notifSheet");
  if (sh) sh.hidden = true;
}
$("#notifClose")?.addEventListener("click", closeNotifications);

// --- Gestures ---------------------------------------------------------------
// Single finger on the art backdrop: sideways = browse art (from anywhere,
// edges included), swipe up = Controls panel, swipe down = notifications,
// tap = overlay toggle, double-tap = favourite, two-finger tap = Controls. There are no
// single-finger edge panels anymore: a sideways swipe starting near the
// right edge used to open Settings instead of changing artwork, which read
// as "taps randomly bring up Settings".
//
// Deliberate two-finger swipes on the art backdrop open the deeper pages:
// swipe left = Settings, swipe right = Apps. Both fingers must travel
// together, so a palm/second-finger rest can't trigger them. Settings is
// also a labelled button in the overlay dock and a tab inside the panel —
// single-finger interaction with those stays taps, as they are deliberate
// activations, not gestures. Panel open: pull down closes it (unless a
// panel page is scrolled down — then the swipe belongs to the content).
// Notifications open: swipe up anywhere closes them.
//
// Robustness: pointers are tracked per pointerId in a Map (the old single
// `gesture` slot was overwritten by a second finger, orphaning the first
// finger's pointerup, which then fired as a phantom tap). An up/cancel for
// an untracked pointer is ignored — never synthesised into a tap — and
// lostpointercapture just drops that pointer. A pointercancel (browser
// scroll takeover) still evaluates swipes from the last known position.
const CHROME_SELECTOR =
  "#artOverlay, #dashMode, #notifSheet, #osk, #cornerInfo, #artWeatherBox";
let gesturePointers = new Map<number, any>();
let gesturePrimaryId: number | null = null;
let gestureTwoFinger = false;
let gestureConsumed = false;
const SWIPE_MIN = 55;
const TWO_FINGER_MIN = 70;
const DOUBLE_TAP_MS = 600;
const DOUBLE_TAP_PX = 140;
function resetGestureState() {
  gesturePointers.clear();
  gesturePrimaryId = null;
  gestureTwoFinger = false;
  gestureConsumed = false;
}
stage.addEventListener("pointerdown", (e) => {
  if (
    overlayShown ||
    panelOpen() ||
    !$("#notifSheet")?.hidden ||
    !$("#weatherForecast")?.hidden
  )
    resetOverlayTimer();
  const id = e.pointerId;
  if (gesturePointers.size === 0) {
    gesturePrimaryId = id;
    gestureTwoFinger = false;
    gestureConsumed = false;
  } else if (id !== gesturePrimaryId) {
    gestureTwoFinger = true;
    if (gesturePointers.size >= 2) gestureConsumed = true; // 3+ fingers: ignore
  }
  gesturePointers.set(id, {
    x: e.clientX,
    y: e.clientY,
    lx: e.clientX,
    ly: e.clientY,
    chrome: Boolean(e.target?.closest?.(CHROME_SELECTOR)),
  });
});
stage.addEventListener("pointermove", (e) => {
  const p = gesturePointers.get(e.pointerId);
  if (p) {
    p.lx = e.clientX;
    p.ly = e.clientY;
  }
});
function evalTwoFingerTap(a: any, b: any): boolean {
  if (a.chrome || b.chrome) return false;
  if (panelOpen() || serverMode === "off") return false;
  if (!$("#notifSheet")?.hidden || !$("#weatherForecast")?.hidden) return false;
  const moved = (p: any) =>
    Math.abs(p.lx - p.x) >= SWIPE_MIN || Math.abs(p.ly - p.y) >= SWIPE_MIN;
  if (moved(a) || moved(b)) return false;
  openPanel("controls");
  post("/api/touch", { source: "two-finger-tap", intent: "controls" });
  return true;
}
function evalTwoFingerSwipe(a: any, b: any) {
  if (a.chrome || b.chrome) return;
  if (panelOpen() || serverMode === "off") return;
  if (!$("#notifSheet")?.hidden || !$("#weatherForecast")?.hidden) return;
  const dxA = a.lx - a.x;
  const dxB = b.lx - b.x;
  const avgDx = (dxA + dxB) / 2;
  const avgDy = (a.ly - a.y + (b.ly - b.y)) / 2;
  const adx = Math.abs(avgDx);
  const ady = Math.abs(avgDy);
  if (adx < TWO_FINGER_MIN || adx <= ady * 1.3) return;
  // Both fingers must genuinely swipe the same way (not one drag + one rest).
  if (
    Math.sign(dxA) !== Math.sign(avgDx) ||
    Math.sign(dxB) !== Math.sign(avgDx)
  )
    return;
  if (Math.min(Math.abs(dxA), Math.abs(dxB)) < 30) return;
  openPanel(avgDx < 0 ? "settings" : "apps");
}
function endGesture(e: any, cancelled: boolean) {
  const id = e.pointerId;
  const point = gesturePointers.get(id);
  if (!point) return; // untracked up (lost capture/stray): ignore, never tap
  const wasPrimary = id === gesturePrimaryId;
  const two = gestureTwoFinger;
  const consumed = gestureConsumed;
  if (two && gesturePointers.size >= 2) {
    point.lx = cancelled ? point.lx : e.clientX;
    point.ly = cancelled ? point.ly : e.clientY;
  }
  const pair =
    two && gesturePointers.size === 2 ? [...gesturePointers.values()] : null;
  gesturePointers.delete(id);
  if (gesturePointers.size === 0) resetGestureState();
  if (consumed) return;
  if (two) {
    gestureConsumed = true; // evaluate once, on the first finger to lift
    if (pair && !evalTwoFingerTap(pair[0], pair[1]))
      evalTwoFingerSwipe(pair[0], pair[1]);
    return;
  }
  if (!wasPrimary) return;
  const g = point;
  const x1 = cancelled ? g.lx : e.clientX;
  const y1 = cancelled ? g.ly : e.clientY;
  const dx = x1 - g.x;
  const dy = y1 - g.y;
  const inChrome = Boolean(e.target.closest?.(CHROME_SELECTOR));
  const adx = Math.abs(dx);
  const ady = Math.abs(dy);
  const vert = ady >= SWIPE_MIN && ady > adx * 1.3;
  const horiz = adx >= SWIPE_MIN && adx > ady * 1.3;

  if (!$("#weatherForecast").hidden) {
    if ((vert && dy < 0) || !e.target.closest?.("#artWeatherBox"))
      setForecastOpen(false);
    return;
  }
  if (panelOpen()) {
    if (!vert && !horiz && !e.target.closest?.("#dashMode")) {
      closePanel();
      return;
    }
    if (vert && dy > 0) {
      const scroller = e.target.closest?.(".page");
      if (!(scroller && scroller.scrollTop > 4)) closePanel();
    }
    return; // everything else inside the panel is content interaction
  }
  if (!$("#notifSheet")?.hidden) {
    if (vert && dy < 0) closeNotifications();
    return;
  }
  if (serverMode === "off") {
    if (!cancelled) onTouch("pointer", e);
    return;
  }
  // No edge panels for single fingers (see gesture header): horizontal
  // swipes browse art from anywhere including the edges.
  if (horiz) {
    if (!inChrome) stepArt(dx < 0 ? 1 : -1);
    return;
  }
  if (!vert) {
    if (cancelled) return;
    // Tap. A quick second tap on the artwork (first tap showed the overlay)
    // favourites the piece instead of toggling the overlay off. The overlay itself
    // appearing after tap #1 must not block tap #2 if it lands on the same
    // spot, so only its interactive children count as chrome here.
    const onArtwork = !e.target.closest?.(
      "#artOverlay button, #artOverlay select, #artOverlay input, " +
        "#dashMode, #notifSheet, #osk, #cornerInfo, #artWeatherBox",
    );
    if (onArtwork) {
      const now = Date.now();
      const dbl =
        lastArtTap &&
        now - lastArtTap.t < DOUBLE_TAP_MS &&
        Math.hypot(e.clientX - lastArtTap.x, e.clientY - lastArtTap.y) <
          DOUBLE_TAP_PX;
      if (dbl) {
        lastArtTap = null;
        try {
          (window as any).kioskAPI?.touch?.("double-tap");
        } catch {}
        void toggleArtFavourite();
        // Consume the overlay-shown state tap #1 created: the next single
        // tap should show the overlay afresh. (The ♥ button path keeps the
        // overlay up, as intended there; the favourite toast + chip carry
        // the feedback here.)
        hideOverlay();
        return;
      }
      lastArtTap = { t: now, x: e.clientX, y: e.clientY };
      if (!overlayShown) {
        stage.classList.add("tap-pending");
        setTimeout(() => stage.classList.remove("tap-pending"), DOUBLE_TAP_MS);
      }
    } else {
      lastArtTap = null;
    }
    onTouch("pointer", e);
    return;
  }
  // Vertical swipes on the backdrop.
  if (inChrome) return;
  if (dy < 0) openPanel("controls");
  else openNotifications();
}
stage.addEventListener("pointerup", (e) => endGesture(e, false));
stage.addEventListener("pointercancel", (e) => endGesture(e, true));
stage.addEventListener("lostpointercapture", (e) => {
  gesturePointers.delete(e.pointerId);
  if (gesturePointers.size === 0) resetGestureState();
});
document.addEventListener("keydown", (e) => {
  if (
    overlayShown ||
    panelOpen() ||
    !$("#notifSheet")?.hidden ||
    !$("#weatherForecast")?.hidden
  )
    resetOverlayTimer();
  if (e.key === "Escape") {
    setForecastOpen(false, true);
    closePanel();
    closeNotifications();
    hideOverlay();
  }
});

// --- On-screen keyboard (shared by notes, maps, AI, chat, settings text fields)
let oskTarget: any = null,
  oskShift = false,
  oskNum = false;
const OSK_ALPHA = [
  ["q", "w", "e", "r", "t", "y", "u", "i", "o", "p"],
  ["a", "s", "d", "f", "g", "h", "j", "k", "l"],
  ["shift", "z", "x", "c", "v", "b", "n", "m", "back"],
  ["num", "space", "enter", "close"],
];
const OSK_NUM = [
  ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
  ["-", "/", ":", ";", "(", ")", "&", "@", '"', "."],
  ["abc", "+", "*", ",", "?", "!", "'", "#", "back"],
  ["num", "space", "enter", "close"],
];
function renderOsk() {
  const rowsEl = $("#oskRows");
  if (!rowsEl) return;
  const rows = oskNum ? OSK_NUM : OSK_ALPHA;
  rowsEl.innerHTML = rows
    .map(
      (row) =>
        `<div class="osk-row">${row
          .map((k) => {
            const label =
              k === "back"
                ? "⌫"
                : k === "space"
                  ? "Space"
                  : k === "enter"
                    ? "Enter"
                    : k === "close"
                      ? "Close"
                      : k === "num"
                        ? oskNum
                          ? "ABC"
                          : "123"
                        : k === "shift"
                          ? "⇧"
                          : k;
            const val =
              !oskNum && k.length === 1 && oskShift ? k.toUpperCase() : k;
            const wide = [
              "space",
              "enter",
              "close",
              "num",
              "abc",
              "shift",
            ].includes(k)
              ? " wide"
              : "";
            return `<button type="button" class="osk-key${wide}" data-key="${val}">${label}</button>`;
          })
          .join("")}</div>`,
    )
    .join("");
}
// OSK behaviour: open only for touch/pen (never mouse/physical-keyboard),
// minimise + drag by the header, close on outside tap or real keypress, and
// a Settings kill-switch (osk_enabled, server-persisted). The update banner
// lifts above the keyboard so its buttons are never covered.
let oskEnabled = true;
let oskMinimised = false;
let lastPointerType = "";
let oskSuppressed = false;
function liftBannerForOsk() {
  const b = $("#updateBanner");
  if (!b) return;
  const o = $("#osk");
  if (!o || o.hidden) {
    b.style.bottom = "";
    return;
  }
  const sr = $("#stage").getBoundingClientRect();
  const orr = o.getBoundingClientRect();
  b.style.bottom = `${Math.max(18, sr.bottom - orr.top + 10)}px`;
}
function setOskMinimised(min: boolean) {
  oskMinimised = min;
  const o = $("#osk");
  if (o) o.classList.toggle("min", min);
  const btn = $("#oskMin");
  if (btn) btn.textContent = min ? "Expand" : "Minimise";
  requestAnimationFrame(liftBannerForOsk);
}
function resetOskPosition() {
  const o = $("#osk");
  if (!o) return;
  o.style.left = "";
  o.style.right = "";
  o.style.top = "";
  o.style.bottom = "";
  o.style.width = "";
}
function openOsk(el) {
  oskTarget = el;
  const nameEl = $("#oskTargetName");
  if (nameEl)
    nameEl.textContent = `Keyboard — ${el.placeholder || el.id || "input"} · drag header to move`;
  const osk = $("#osk");
  if (osk) osk.hidden = false;
  resetOskPosition();
  setOskMinimised(false);
  renderOsk();
  requestAnimationFrame(liftBannerForOsk);
}
function closeOsk() {
  const o = $("#osk");
  if (o) o.hidden = true;
  oskTarget = null;
  liftBannerForOsk();
}
function maybeOpenOsk(el: any) {
  if (!oskEnabled || oskSuppressed) return;
  if (lastPointerType === "mouse") return;
  openOsk(el);
}
document.addEventListener("pointerdown", (e: any) => {
  lastPointerType = e.pointerType || "";
  if (lastPointerType && lastPointerType !== "mouse") oskSuppressed = false;
  const o = $("#osk");
  if (
    o &&
    !o.hidden &&
    !e.target?.closest?.("#osk") &&
    !e.target?.closest?.("[data-kbd]")
  )
    closeOsk();
});
document.addEventListener("keydown", (e: any) => {
  const o = $("#osk");
  if (!o || o.hidden) return;
  if (e.target?.closest?.("#osk")) return;
  if (e.key?.length === 1 || ["Backspace", "Enter", "Tab"].includes(e.key)) {
    // A real keyboard is in use: hide the OSK until the next touch tap.
    oskSuppressed = true;
    closeOsk();
  }
});
document.addEventListener("focusin", (e) => {
  if ((e.target as any)?.matches?.("[data-kbd]")) maybeOpenOsk(e.target as any);
});
document.addEventListener("click", (e) => {
  if ((e.target as any)?.matches?.("[data-kbd]")) maybeOpenOsk(e.target as any);
});
$("#oskClose")?.addEventListener("click", closeOsk);
$("#oskMin")?.addEventListener("click", () => setOskMinimised(!oskMinimised));
// Drag the keyboard by its header (clamped to the stage).
let oskDrag: any = null;
const oskHeadEl = $("#oskHead");
oskHeadEl?.addEventListener("pointerdown", (e: any) => {
  if (e.target?.closest?.("button")) return;
  const o = $("#osk");
  if (!o) return;
  const r = o.getBoundingClientRect();
  const sr = $("#stage").getBoundingClientRect();
  oskDrag = { dx: e.clientX - r.left, dy: e.clientY - r.top, w: r.width };
  o.style.width = `${r.width}px`;
  o.style.left = `${r.left - sr.left}px`;
  o.style.top = `${r.top - sr.top}px`;
  o.style.right = "auto";
  o.style.bottom = "auto";
  try {
    oskHeadEl.setPointerCapture?.(e.pointerId);
  } catch {}
  e.preventDefault();
});
oskHeadEl?.addEventListener("pointermove", (e: any) => {
  if (!oskDrag) return;
  const o = $("#osk");
  const sr = $("#stage").getBoundingClientRect();
  const x = Math.max(
    0,
    Math.min(e.clientX - sr.left - oskDrag.dx, sr.width - oskDrag.w),
  );
  const y = Math.max(
    0,
    Math.min(e.clientY - sr.top - oskDrag.dy, sr.height - 48),
  );
  o.style.left = `${x}px`;
  o.style.top = `${y}px`;
  liftBannerForOsk();
});
for (const evName of ["pointerup", "pointercancel"] as const) {
  oskHeadEl?.addEventListener(evName, () => {
    oskDrag = null;
    liftBannerForOsk();
  });
}
$("#osk")?.addEventListener("pointerdown", (e) => {
  const btn = e.target.closest("[data-key]");
  if (!btn || !oskTarget) return;
  e.preventDefault();
  const k = btn.dataset.key;
  const el = oskTarget;
  if (k === "close") {
    closeOsk();
    return;
  }
  if (k === "shift") {
    oskShift = !oskShift;
    renderOsk();
    return;
  }
  if (k === "num" || k === "abc") {
    oskNum = !oskNum;
    renderOsk();
    return;
  }
  if (k === "back") el.value = el.value.slice(0, -1);
  else if (k === "space") el.value += " ";
  else if (k === "enter") {
    if (el.id === "chatInput") {
      sendChat();
    } else if (el.tagName === "TEXTAREA") el.value += "\n";
    else {
      closeOsk();
      el.blur?.();
      return;
    }
  } else el.value += k;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.focus?.();
});

// Group the settings rows into tabbed panes at runtime (existing controls keep working).
function showSetPane(name) {
  $$(".set-pane").forEach((p) => {
    p.hidden = p.dataset.pane !== name;
  });
  $$("[data-set-tab]").forEach((b) =>
    b.classList.toggle("active", b.dataset.setTab === name),
  );
  try {
    localStorage.setItem("wallportal-settab", name);
  } catch {}
}
function organizeSettingsTabs() {
  const panel = document.querySelector<HTMLElement>(".settings-panel");
  if (!panel || panel.dataset.organized) return;
  panel.dataset.organized = "1";
  const groups = {
    display: [
      "#setIdle",
      "#setBrightness",
      "#setFxQuality",
      "#setTheme",
      "#setEdgeFrame",
      "#setEdgeStrength",
      "#setCornerInfo",
      "#setMat",
      "#setOsk",
      "#setWeather",
      "#setNews",
      "#setOverlayIdle",
      "#setClock24",
      "#setDensity",
      "#setAccent",
    ],
    art: ["#setArtInterval", "#setArtSource", "#setArtOnline"],
    feeds: ["#setWxLabel", "#setNewsFeeds"],
    apps: ["#setStudyCount", "#setWhisperUrl", "#setTgToken"],
    system: [
      "#setNight",
      "#setPresence",
      "#setTvEnabled",
      "#setMqttHost",
      "#setUpdateUrl",
    ],
    routines: ["#routinesEditor"],
  };
  const panes: Record<string, HTMLElement> = {};
  for (const name of Object.keys(groups)) {
    const d = document.createElement("div");
    d.className = "set-pane";
    d.dataset.pane = name;
    d.hidden = name !== "display";
    panel.appendChild(d);
    panes[name] = d;
  }
  const grab = (el) =>
    el ? el.closest(".set-block") || el.closest(".set-row") || el : null;
  for (const [name, sels] of Object.entries(groups)) {
    for (const sel of sels) {
      const el = grab(document.querySelector(sel));
      if (el && !panes[name].contains(el)) panes[name].appendChild(el);
    }
  }
  $$(".app-toggle").forEach((el) => {
    const row = grab(el);
    if (row) panes.apps.appendChild(row);
  });
  const note = panel.querySelector(":scope > .set-note");
  if (note) panes.system.appendChild(note);
  $$("[data-set-tab]").forEach((b) =>
    b.addEventListener("click", () => showSetPane(b.dataset.setTab)),
  );
  let initial: string = "display";
  try {
    const saved = localStorage.getItem("wallportal-settab");
    if (saved && (groups as Record<string, string[]>)[saved]) initial = saved;
  } catch {}
  showSetPane(initial);
}

async function init() {
  organizeSettingsTabs();
  const sel = $("#profileSel");
  Object.entries(PROFILES).forEach(([k, p]) => {
    const o = document.createElement("option");
    o.value = k;
    o.textContent = p.name;
    sel.appendChild(o);
  });
  sel.value = "radxa32";
  applyUiPrefs();
  renderProfile();
  renderView();
  if (REMOTE_MODE) {
    document.body.classList.add("remote-mode");
    const rm = $("#remoteMode");
    if (rm) rm.hidden = false;
    initRemote();
  }
  applyHashView(); // deep link only (#/settings, #/app-maps…); default = art
  // Remote console doesn't display art itself — skip the (large) artlist.
  if (!REMOTE_MODE) void initArt(); // Online art discovery should not delay the first state poll.
  // Presence is controlled by sensors only when explicitly enabled.
  tick();
  setInterval(tick, 1000);
  setInterval(poll, 1500);
  setInterval(rotateNews, 7000);
  poll();
  rotateNews();
}
init();
