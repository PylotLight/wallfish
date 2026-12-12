"use strict";
const $ = (s) => document.querySelector(s);

// Hardware profiles: panel/host watts are estimates for budgeting, labelled as such in UI.
const PROFILES = {
  radxa32:  { name: "Radxa Zero 3W + 32in 1080p PCAP (AliExpress open-frame)", w: 1920, h: 1080, diag: 32, panelW: 28, hostW: 5,  sleepW: 1.0, note: "SBC ~5W est. under browser load; panel estimate — verify seller spec. Touch: true PCAP." },
  dell24:   { name: "Dell P2424HT 24in 1080p + refurb mini-PC", w: 1920, h: 1080, diag: 23.8, panelW: 22, hostW: 12, sleepW: 1.5, note: "Anti-glare IPS; mini-PC idle ~12W measured class. Touch: true PCAP." },
  elo43:    { name: "Elo 4304L 43in FHD PCAP + mini-PC", w: 1920, h: 1080, diag: 43, panelW: 50, hostW: 12, sleepW: 3.8, note: "Elo typical ON 50W, sleep 2.3W (panel) per spec sheet. 51 ppi — soft up close." },
  frame43:  { name: "Samsung Frame 43in 4K + IR overlay + mini-PC", w: 3840, h: 2160, diag: 43, panelW: 80, hostW: 12, sleepW: 1.0, note: "Panel draw is a signage-guide class estimate (43in: 65-100W). Best art; IR touch retrofit." },
  inkposter:{ name: "InkPoster 31.5in Spectra 6 e-ink (art only)", w: 2560, h: 1440, diag: 31.5, panelW: 0, hostW: 0, sleepW: 0, note: "0W holding image; 25,000mAh battery up to ~1yr/charge (vendor). Refresh 10-20s, NO touch." },
  e1004:    { name: "Seeed reTerminal E1004 13.3in e-ink ESP32 (DIY)", w: 1200, h: 1600, diag: 13.3, panelW: 0, hostW: 0, sleepW: 0, note: "Deep-sleep ESP32; up to ~6mo at 6h refresh (vendor). Refresh ~20s, buttons only, no touchscreen." },
};

let serverMode = "off";            // from portal server (authoritative)
let presence = false;
let serverState = null;
let artItems = [], artIdx = 0, artFront = true;
let tilesSig = "";
let newsIdx = 0;
let walking = false;

// Inline SVG icons (lucide-style strokes): no emoji font dependency on minimal Linux.
const ICON_PATHS = {
  bulb: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
  fan: '<circle cx="12" cy="12" r="1.5"/><path d="M12 10.6C10.2 7.6 10.4 4.9 12 3.4c1.6 1.5 1.8 4.2 0 7.2z"/><path d="M12 10.6C10.2 7.6 10.4 4.9 12 3.4c1.6 1.5 1.8 4.2 0 7.2z" transform="rotate(120 12 12)"/><path d="M12 10.6C10.2 7.6 10.4 4.9 12 3.4c1.6 1.5 1.8 4.2 0 7.2z" transform="rotate(240 12 12)"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  thermo: '<path d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z"/>',
  video: '<rect x="2" y="6" width="13" height="12" rx="2"/><path d="m15 10 7-3.5v11L15 14"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
  activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  dot: '<circle cx="12" cy="12" r="3.2"/>',
};
function iconSvg(name) {
  const body = ICON_PATHS[name] || ICON_PATHS.dot;
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

// Panel-only mode: inside Electron (preload bridge), ?kiosk=1, or browser fullscreen.
function syncPanelOnly() {
  const on = Boolean(window.kioskAPI) || new URLSearchParams(location.search).has("kiosk") || Boolean(document.fullscreenElement);
  document.body.classList.toggle("panel-only", on);
}
syncPanelOnly();
document.addEventListener("fullscreenchange", syncPanelOnly);

// Client-side UI prefs (persisted in localStorage; server persists idle/art-interval).
const uiPrefs = { mat: false, weather: true, news: true };
try { Object.assign(uiPrefs, JSON.parse(localStorage.getItem("wallportal-prefs") || "{}")); } catch { /* defaults */ }
function saveUiPrefs() { try { localStorage.setItem("wallportal-prefs", JSON.stringify(uiPrefs)); } catch { /* private mode */ } }
function applyUiPrefs() {
  $("#artMat")?.classList.toggle("mat", uiPrefs.mat);
  const m1 = $("#matChk"), m2 = $("#setMat");
  if (m1) m1.checked = uiPrefs.mat;
  if (m2) m2.checked = uiPrefs.mat;
  const wx = document.querySelector(".art-weather");
  if (wx) wx.style.display = uiPrefs.weather ? "" : "none";
  const nw = $("#newsBox");
  if (nw) nw.style.display = uiPrefs.news ? "" : "none";
  const sw = $("#setWeather"), sn = $("#setNews");
  if (sw) sw.checked = uiPrefs.weather;
  if (sn) sn.checked = uiPrefs.news;
}

const stage = $("#stage");
const ppi = (p) => Math.round(Math.hypot(p.w, p.h) / p.diag);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const route = () => (location.hash.replace(/^#\/?/, "") || "controls");

async function post(path, body) {
  try {
    const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
    return await r.json();
  } catch (e) { return null; }
}

// Effective view: server off > art (server mode or #/art route) > dashboard page by route.
function renderView() {
  const r = route();
  const showArt = serverMode === "art" || r === "art";
  $("#artMode").hidden = !(serverMode !== "off" && showArt);
  $("#offMode").hidden = serverMode !== "off";
  $("#dashMode").hidden = !(serverMode === "dashboard" && !showArt);
  for (const p of ["controls", "status", "settings"]) {
    $("#page-" + p).hidden = r !== p;
  }
  document.querySelectorAll("[data-nav]").forEach((b) => b.classList.toggle("active", b.dataset.nav === r));
}
window.addEventListener("hashchange", renderView);
// Explicit dock handlers (don't rely on hashchange alone — some webviews/touch stacks are flaky here).
document.querySelectorAll("[data-nav]").forEach((b) => {
  b.addEventListener("click", () => { location.hash = `#/${b.dataset.nav}`; renderView(); });
});

function applyPresenceUI(on) {
  presence = on;
  $("#artPresence").textContent = on ? "presence detected" : "no presence";
  $("#presenceBtn").textContent = on ? "Simulate: person leaves" : "Simulate: someone walks up";
}

// --- touch: renderer -> portal server (+ Electron main via preload when present)
function onTouch(source) {
  try { window.kioskAPI?.touch?.(source); } catch (e) { /* browser-only */ }
  if (route() === "art") location.hash = "#/controls";
  renderView();
  post("/api/touch", { source });
}
stage.addEventListener("pointerdown", () => onTouch("pointer"));
document.addEventListener("keydown", (e) => {
  if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
  if (e.key.toLowerCase() === "p") setPresence(!presence);
  else onTouch("key");
});
async function setPresence(on) {
  applyPresenceUI(on);
  await post("/api/presence", { present: on });
  poll();
}

// --- dynamic tiles from the portal device registry
function tileStateText(d) {
  if (d.type === "lifx") {
    return d.available ? `${d.on ? "on" : "off"} · ${d.brightness_pct ?? "--"}% · ${d.kelvin ?? "--"}K` : "unreachable";
  }
  if (d.type === "lock") return d.on ? "locked" : "unlocked";
  return d.on ? "on" : "off";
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
        </div>`;
      div.querySelector("[data-lifx-power]").addEventListener("click", async (ev) => {
        ev.stopPropagation();
        const cur = (serverState?.devices || []).find((x) => x.id === d.id);
        const next = !(cur?.on === true);
        div.classList.toggle("on", next);
        await post("/api/light", { id: d.id, on: next });
        poll();
      });
      div.querySelector("[data-lifx-bright]").addEventListener("change", async (ev) => {
        ev.stopPropagation();
        await post("/api/lifx", { id: d.id, action: "brightness", brightness_pct: parseInt(ev.target.value, 10) });
        poll();
      });
      div.querySelectorAll("[data-lifx-temp]").forEach((btn) => {
        btn.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          await post("/api/lifx", { id: d.id, action: "temp", kelvin: parseInt(btn.dataset.lifxTemp, 10) });
          poll();
        });
      });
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
        b.querySelector(".tile-state").textContent = d.type === "lock" ? (next ? "locked" : "unlocked") : (next ? "on" : "off");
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
    const v = Math.round(((cur.value ?? 21) + parseFloat(btn.dataset.thermo)) * 2) / 2;
    await post("/api/thermostat", { value: v });
    poll();
  };
}
function updateTiles(s) {
  const sig = JSON.stringify([(s.devices || []).map((d) => d.id), (s.sensors || []).map((x) => x.id), (s.scenes || []).map((x) => x.id)]);
  if (sig !== tilesSig) { tilesSig = sig; buildTiles(s); }
  for (const d of s.devices || []) {
    const el = document.querySelector(`[data-device="${d.id}"]`);
    if (!el) continue;
    if (d.type === "climate") {
      const v = el.querySelector(".thermo-val");
      if (v) v.textContent = `${(d.value ?? 21).toFixed(1)}${d.unit || ""}`;
    } else {
      el.classList.toggle("on", !!d.on);
      const st = el.querySelector(".tile-state");
      if (st) st.textContent = tileStateText(d);
      const range = el.querySelector("[data-lifx-bright]");
      if (range && d.brightness_pct != null && document.activeElement !== range) range.value = d.brightness_pct;
    }
  }
  for (const sn of s.sensors || []) {
    const el = document.querySelector(`[data-sensor="${sn.id}"]`);
    if (el) el.querySelector(".tile-state").textContent = `${sn.value ?? "—"}${sn.unit || ""}`;
  }
}

// --- status page
function fmtUptime(sec) {
  if (!sec && sec !== 0) return "—";
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}
function renderStatus(s) {
  const rows = (pairs) => pairs.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");
  $("#statusPortal").innerHTML = rows([
    ["Mode", s.mode], ["Presence", s.presence ? "detected" : "none"],
    ["MQTT broker", s.mqtt_connected ? "connected" : "reconnecting…"],
    ["Idle → art", `${s.idle_seconds}s`], ["Uptime", fmtUptime(s.uptime_seconds)],
  ]);
  $("#statusDevices").innerHTML = rows((s.devices || []).map((d) =>
    [d.name, d.type === "climate" ? `${d.value}${d.unit || ""}` : tileStateText(d)]));
  $("#statusSensors").innerHTML = rows((s.sensors || []).map((x) =>
    [x.name, `${x.value ?? "—"}${x.unit || ""}`]));
  $("#statusEvents").innerHTML = (s.events || []).slice(0, 12).map((e) => `<li>${e.replace(/</g, "&lt;")}</li>`).join("");
}

// --- settings page bindings
$("#setIdle").addEventListener("change", async (e) => {
  $("#idleSel").value = e.target.value;
  await post("/api/idle", { seconds: parseInt(e.target.value, 10) });
  poll();
});
$("#setMat").addEventListener("change", (e) => { uiPrefs.mat = e.target.checked; saveUiPrefs(); applyUiPrefs(); });
$("#setWeather").addEventListener("change", (e) => { uiPrefs.weather = e.target.checked; saveUiPrefs(); applyUiPrefs(); });
$("#setNews").addEventListener("change", (e) => { uiPrefs.news = e.target.checked; saveUiPrefs(); applyUiPrefs(); });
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
$("#matChk").addEventListener("change", (e) => { uiPrefs.mat = e.target.checked; saveUiPrefs(); applyUiPrefs(); });
$("#presenceBtn").addEventListener("click", () => setPresence(!presence));
$("#nightBtn").addEventListener("click", async () => {
  await post("/api/night", { on: !(serverState?.manual_off === true) });
  poll();
});
$("#fsBtn").addEventListener("click", () => { if (document.fullscreenElement) document.exitFullscreen(); else stage.requestFullscreen?.(); });
$("#tariffIn").addEventListener("input", renderProfile);
$("#awakeIn").addEventListener("input", renderProfile);

$("#walkBtn").addEventListener("click", async () => {
  if (walking) return;
  walking = true;
  const restoreIdle = parseInt($("#idleSel").value, 10);
  try {
    await post("/api/event", { msg: "walk-away sequence started (server-side, idle forced to 5s)" });
    await post("/api/idle", { seconds: 5 });
    await setPresence(true); await sleep(1500);
    onTouch("demo-sequence"); await sleep(1500);
    await sleep(6500); poll();
    await setPresence(false); await sleep(6500); poll();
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
  const awakeH = Math.min(24, Math.max(0, parseFloat($("#awakeIn").value) || 0));
  const tariff = Math.max(0, parseFloat($("#tariffIn").value) || 0);
  const onW = p.panelW + p.hostW;
  const kwhYr = ((onW * awakeH) + (p.sleepW * (24 - awakeH))) * 365 / 1000;
  const kwh247 = onW * 8760 / 1000;
  stage.style.aspectRatio = `${p.w} / ${p.h}`;
  $("#profileLine").textContent = `${p.name} · ${p.w}×${p.h} · ${p.diag}in · ~${ppi(p)} ppi · ${p.note}`;
  $("#powerOut").innerHTML =
    `Estimate at ${awakeH}h awake/day: <b>${onW}W on</b>, ${p.sleepW}W asleep → <b>${kwhYr.toFixed(0)} kWh/yr ≈ AUD $${(kwhYr * tariff).toFixed(0)}/yr</b> ` +
    `(at $${tariff}/kWh). Always-on would be ${kwh247.toFixed(0)} kWh/yr ≈ AUD $${(kwh247 * tariff).toFixed(0)}/yr. ` +
    `Estimates only — brightness, actual panel draw and host idle vary; measure with a plug meter before trusting them.`;
}

// Art slideshow (interval is server-configured; restarted when it changes)
let artTimer = null;
let artIntervalSec = 8;
function advanceArt() {
  if (!artItems.length) return;
  const a = $("#artA"), b = $("#artB");
  artIdx = (artIdx + 1) % artItems.length;
  const front = artFront ? a : b, back = artFront ? b : a;
  back.src = artItems[artIdx].url;
  const swap = () => { back.classList.add("show"); front.classList.remove("show"); };
  back.onload = swap;
  setTimeout(swap, 800);
  artFront = !artFront;
}
function restartArtTimer() {
  if (artTimer) clearInterval(artTimer);
  artTimer = setInterval(advanceArt, artIntervalSec * 1000);
}
async function initArt() {
  try { artItems = await (await fetch("/api/artlist")).then(r => r.json()); } catch { artItems = []; }
  if (!artItems.length) artItems = [{ url: "/art/gen/1.svg" }];
  $("#artA").src = artItems[0].url; $("#artA").classList.add("show");
  restartArtTimer();
}

// News ticker (art overlay)
function rotateNews() {
  const items = serverState?.news || [];
  const box = $("#newsBox");
  if (!items.length) { box.hidden = true; return; }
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

// Clock + countdown + weather text; transitions are the server's job now.
function tick() {
  const now = new Date();
  const hhmm = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  $("#artClock").textContent = hhmm; $("#offClock").textContent = hhmm;
  $("#artDate").textContent = now.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
  $("#dashClock").textContent = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  if (serverState) {
    const idleFor = Math.max(0, serverState.server_time - (serverState.last_touch || serverState.server_time));
    $("#idleChip").textContent = `idle ${idleFor}s / ${serverState.idle_seconds}s → art`;
    const w = serverState.weather;
    if (w && w.temp_c != null) {
      $("#weatherTemp").textContent = `${Math.round(w.temp_c)}°`;
      $("#weatherLabel").textContent = w.label || "";
      $("#weatherHiLo").textContent = (w.max_c != null && w.min_c != null) ? `H ${Math.round(w.max_c)}° · L ${Math.round(w.min_c)}°` : "";
      $("#weatherPlace").textContent = w.place || "";
    }
  }
}

async function poll() {
  try { serverState = await (await fetch("/api/state")).json(); } catch { return; }
  if (serverState.mode && serverState.mode !== serverMode) serverMode = serverState.mode;
  renderView();
  if (typeof serverState.presence === "boolean" && serverState.presence !== presence) applyPresenceUI(serverState.presence);
  const nightTxt = serverState.manual_off ? "Night: tap to wake" : "Night: panel off";
  $("#nightBtn").textContent = nightTxt;
  const idleSel = $("#idleSel");
  if (serverState.idle_seconds && String(serverState.idle_seconds) !== idleSel.value && !walking) {
    const opt = [...idleSel.options].some((o) => o.value === String(serverState.idle_seconds));
    if (opt) { idleSel.value = String(serverState.idle_seconds); $("#setIdle").value = String(serverState.idle_seconds); }
  } else if (serverState.idle_seconds) {
    const sopt = [...$("#setIdle").options].some((o) => o.value === String(serverState.idle_seconds));
    if (sopt) $("#setIdle").value = String(serverState.idle_seconds);
  }
  if (serverState.art_interval_seconds && serverState.art_interval_seconds !== artIntervalSec) {
    artIntervalSec = serverState.art_interval_seconds;
    restartArtTimer();
    const sel = $("#setArtInterval");
    if (sel && [...sel.options].some((o) => o.value === String(artIntervalSec))) sel.value = String(artIntervalSec);
  }
  updateTiles(serverState);
  if (serverState.news?.length && $("#newsTitle").textContent === "—") rotateNews();
  if (route() === "status") renderStatus(serverState);
  if (serverState.events) $("#log").innerHTML = serverState.events.map((e) => `<li>${e.replace(/</g, "&lt;")}</li>`).join("");
}

async function init() {
  const sel = $("#profileSel");
  Object.entries(PROFILES).forEach(([k, p]) => {
    const o = document.createElement("option"); o.value = k; o.textContent = p.name; sel.appendChild(o);
  });
  sel.value = "radxa32";
  applyUiPrefs();
  if (!location.hash) location.hash = "#/controls";
  renderProfile();
  renderView();
  await initArt();
  await post("/api/idle", { seconds: parseInt($("#idleSel").value, 10) });
  await setPresence(true);
  setInterval(tick, 500);
  setInterval(poll, 1500);
  setInterval(rotateNews, 7000);
  poll();
  rotateNews();
}
init();
