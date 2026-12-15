/**
 * Minimal Electron shell for the custom wall portal.
 *
 * Responsibilities (only these):
 *  - frameless fullscreen kiosk window, locked-down navigation
 *  - load the portal web UI (remote cluster portal, or an embedded local
 *    bun portal server when WALL_EMBEDDED_SERVER=1)
 *  - poll portal /api/state; on mode transitions run configured
 *    blank/unblank shell commands (e.g. wlopm on Wayland, xset on X11)
 *  - reload watchdog if the page fails to load
 * Everything else (art, weather/news, controls, menus, idle logic) is the
 * web UI + portal server — identical code in a plain browser.
 *
 * Deliberately NOT using Electron powerSaveBlocker: on Wayland its
 * prevent-app-suspension maps to a display idle inhibitor, which would
 * fight the portal's own off state. Display power/brightness use the
 * auto-detected local tools (hyprctl/wlopm/xset, brightnessctl/ddcutil,
 * or explicit WALL_*_CMD config) instead; OS suspend is disabled at the
 * OS level.
 */
import {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  Menu,
  powerMonitor,
  screen,
  session,
} from "electron";
import { exec, execFile, spawn, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const execFileAsync = promisify(execFile);
// Bun's bundler substitutes __dirname with the build machine's source path.
const appDir = app.isPackaged
  ? app.getAppPath()
  : path.dirname(path.resolve(process.argv[1]));
const DEFAULT_UPDATE_URL =
  "https://github.com/PylotLight/wallfish/releases/latest/download/manifest.json";

interface ShellConfig {
  portalUrl: string;
  kiosk: boolean;
  blankCommand: string;
  unblankCommand: string;
  dimCommand: string;
  backlightDevice: string;
  pollMs: number;
  embeddedServer: boolean;
  serverScript: string;
  serverBin: string;
  updateUrl: string;
  updateCheckEnabled: boolean;
  autoApplyUpdate: boolean;
}
function loadConfig(): ShellConfig {
  const cfgPath = path.join(appDir, "config.json");
  let cfg: any = {};
  try {
    cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  } catch {
    /* defaults below */
  }
  return {
    portalUrl:
      process.env.PORTAL_URL || cfg.portalUrl || "http://127.0.0.1:8099",
    kiosk: process.env.WALL_KIOSK !== "0" && cfg.kiosk !== false,
    blankCommand: process.env.WALL_BLANK_CMD || cfg.blankCommand || "",
    unblankCommand: process.env.WALL_UNBLANK_CMD || cfg.unblankCommand || "",
    dimCommand: process.env.WALL_DIM_CMD || cfg.dimCommand || "",
    backlightDevice:
      process.env.WALL_BACKLIGHT_DEVICE || cfg.backlightDevice || "",
    pollMs: Number(process.env.WALL_POLL_MS || cfg.pollMs || 2000),
    embeddedServer: process.env.WALL_EMBEDDED_SERVER === "1",
    serverScript:
      process.env.WALL_SERVER_TS ||
      path.join(appDir, "..", "portal", "server.ts"),
    serverBin: process.env.WALL_SERVER_BIN || "",
    updateUrl:
      process.env.WALL_UPDATE_URL || cfg.updateUrl || DEFAULT_UPDATE_URL,
    updateCheckEnabled:
      process.env.WALL_NO_UPDATE !== "1" && cfg.updateCheck !== false,
    autoApplyUpdate:
      process.env.WALL_AUTO_APPLY_UPDATE === "1" ||
      cfg.autoApplyShellUpdate === true,
  };
}

const CFG = loadConfig();
const SHOT_PREFIX = process.env.WALL_SHOT_PREFIX || "";

// Persistent session shared by the AI-search popups and the embedded Maps
// webview, so a Google login in one is signed in in the other.
const AI_PARTITION = "persist:ai-browser";
// Google sign-in rejects browsers whose User-Agent advertises Electron
// ("this browser or app may not be secure"). Stripping the Electron token
// (keeping the real Chromium version) is enough for the normal sign-in flow
// in a real BrowserWindow/webview guest — no system-browser OAuth detour,
// which could never transfer Google's session cookies to the panel anyway.
let chromeUserAgent = "";
function stripElectronUA(ua: string): string {
  return ua.replace(/\sElectron\/[\d.]+/g, "").trim();
}
function isGoogleHost(u: URL): boolean {
  return /(^|\.)google\.[a-z]+(\.[a-z]+)?$/i.test(u.hostname);
}
function configureGoogleUserAgent(): void {
  try {
    chromeUserAgent = stripElectronUA(session.defaultSession.getUserAgent());
  } catch {}
  try {
    // The partition session is what popups/webviews actually use — the
    // default session header hook would never see their Google requests.
    session
      .fromPartition(AI_PARTITION)
      .webRequest.onBeforeSendHeaders((details, callback) => {
        try {
          const u = new URL(details.url);
          if (isGoogleHost(u) && chromeUserAgent) {
            details.requestHeaders["User-Agent"] = chromeUserAgent;
          }
        } catch {}
        callback({ requestHeaders: details.requestHeaders });
      });
  } catch (e: any) {
    console.log(`[maps] Google UA setup failed: ${e.message}`);
  }
}
// ------------------------------------------------------------- adblock
// Built-in domain blocklist for all shell web content (portal page, Maps
// webview guests, AI-search popups): known ad/tracker hosts are cancelled
// at the request layer. Deliberately dependency-free (the maintained
// @ghostery/adblocker-electron engine is the upgrade path if filter-rule
// support is ever needed); suffix-matched on exact domains so e.g.
// "downloads." hosts are never caught by an "ads." substring. Disable with
// WALL_ADBLOCK=0.
const AD_BLOCK_HOSTS = [
  "doubleclick.net",
  "googlesyndication.com",
  "googleadservices.com",
  "adservice.google.com",
  "googletagmanager.com",
  "google-analytics.com",
  "connect.facebook.net",
  "ads.amazon.com",
  "amazon-adsystem.com",
  "adnxs.com",
  "pubmatic.com",
  "rubiconproject.com",
  "criteo.com",
  "taboola.com",
  "outbrain.com",
  "mgid.com",
  "smartadserver.com",
  "casalemedia.com",
  "indexww.com",
  "sharethrough.com",
  "openx.net",
  "adsrvr.org",
  "adroll.com",
  "quantserve.com",
  "scorecardresearch.com",
  "moatads.com",
  "adsafeprotected.com",
  "integralads.com",
  "doubleverify.com",
  "serving-sys.com",
  "adtechus.com",
  "yieldmo.com",
  "triplelift.com",
  "gumgum.com",
  "revcontent.com",
  "exoclick.com",
  "popads.net",
  "propellerads.com",
  "trafficjunky.net",
  "ads.yahoo.com",
];
let adBlockCount = 0;
function isAdHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return AD_BLOCK_HOSTS.some((d) => h === d || h.endsWith("." + d));
}
function installAdblock(targetSession: Electron.Session, label: string): void {
  if (process.env.WALL_ADBLOCK === "0") return;
  targetSession.webRequest.onBeforeRequest((_details, callback) => {
    try {
      const u = new URL(_details.url);
      if (isAdHost(u.hostname)) {
        adBlockCount++;
        if (adBlockCount <= 5 || adBlockCount % 50 === 0)
          console.log(
            `[adblock] blocked ${u.hostname} (${label}, total ${adBlockCount})`,
          );
        callback({ cancel: true });
        return;
      }
    } catch {}
    callback({});
  });
}
function openExternalWindow(rawUrl: string): void {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") return;
    const popup = new BrowserWindow({
      width: 1180,
      height: 820,
      autoHideMenuBar: true,
      backgroundColor: "#111111",
      ...(chromeUserAgent ? { userAgent: chromeUserAgent } : {}),
      webPreferences: {
        partition: AI_PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    popup.setMenuBarVisibility(false);
    // Google popups (account chooser) stay in this window; other sites'
    // window.open targets are denied rather than spawning loose windows.
    popup.webContents.setWindowOpenHandler(({ url }) => {
      try {
        const target = new URL(url);
        if (isGoogleHost(target))
          void popup.loadURL(target.toString()).catch(() => {});
      } catch {}
      return { action: "deny" };
    });
    popup.loadURL(u.toString()).catch(() => {});
  } catch (e: any) {
    console.log(`[open-window] refused: ${e.message}`);
  }
}

if (process.env.WALL_DISABLE_GPU === "1") app.disableHardwareAcceleration();
if (process.env.WALL_OZONE)
  app.commandLine.appendSwitch("ozone-platform", process.env.WALL_OZONE);
// Wayland: Electron >= 38.2 uses Wayland by default; older builds need the switch above.

let win: BrowserWindow | null = null;
let serverChild: ChildProcess | null = null;
let lastMode: string | null = null;
let blanked = false;
let quitting = false;

let hwBrightness = 100;
// ------------------------------------------------------------- display control
// The server decides policy (mode off → blank; display_brightness_pct from
// settings/TV rule); the shell executes locally. Explicit config commands
// (WALL_BLANK_CMD/WALL_UNBLANK_CMD/WALL_DIM_CMD) always win. Otherwise tools
// are auto-detected per environment:
//   power:      Hyprland `hyprctl dispatch dpms` (Omarchy/Hyprland),
//               wlroots/Cage `wlopm`, X11 `xset dpms force`
//   brightness: `brightnessctl` on /sys/class/backlight (laptop/DSI panel),
//               `ddcutil setvcp 10` (external HDMI/DP monitor, DDC/CI),
//               else the renderer CSS-dims (window.__hwDim gate).
function findOnPath(name: string): string | null {
  for (const dir of (process.env.PATH || "").split(":")) {
    if (!dir) continue;
    const p = path.join(dir, name);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {}
  }
  return null;
}
function primaryNetwork(): { mac: string; ip: string } {
  try {
    const ifaces = os.networkInterfaces();
    for (const name of Object.keys(ifaces)) {
      if (name === "lo" || /docker|veth|br-/.test(name)) continue;
      for (const a of ifaces[name] || []) {
        if (
          a.family === "IPv4" &&
          !a.internal &&
          a.mac &&
          a.mac !== "00:00:00:00:00:00"
        )
          return { mac: a.mac, ip: a.address };
      }
    }
  } catch {}
  return { mac: "", ip: "" };
}
function detectBacklightDevice(): string {
  if (CFG.backlightDevice) return CFG.backlightDevice;
  try {
    return fs.readdirSync("/sys/class/backlight").sort()[0] || "";
  } catch {
    return "";
  }
}
interface DisplayCaps {
  brightnessMethod: string;
  powerMethod: string;
  backlightDevice: string;
  suspendMethod: string;
  adblockEnabled: boolean;
  wolMac: string;
  panelIp: string;
  cecAvailable: boolean;
  configuredBlank: boolean;
  configuredUnblank: boolean;
  configuredDim: boolean;
}
let cachedCaps: DisplayCaps | null = null;
function displayCaps(): DisplayCaps {
  if (cachedCaps) return cachedCaps;
  const wayland = Boolean(process.env.WAYLAND_DISPLAY);
  const hypr =
    Boolean(process.env.HYPRLAND_INSTANCE_SIGNATURE) ||
    Boolean(wayland && findOnPath("hyprctl"));
  let powerMethod = "none";
  if (CFG.blankCommand || CFG.unblankCommand) powerMethod = "configured";
  else if (hypr && findOnPath("hyprctl")) powerMethod = "hyprctl";
  else if (wayland && findOnPath("wlopm")) powerMethod = "wlopm";
  else if (process.env.DISPLAY && findOnPath("xset")) powerMethod = "xset";
  const device = detectBacklightDevice();
  let brightnessMethod = "css";
  if (CFG.dimCommand) brightnessMethod = "configured";
  else if (device && findOnPath("brightnessctl"))
    brightnessMethod = "brightnessctl";
  else if (findOnPath("ddcutil")) brightnessMethod = "ddcutil";
  const suspendMethod = findOnPath("systemctl")
    ? "systemctl"
    : findOnPath("loginctl")
      ? "loginctl"
      : "none";
  const net = primaryNetwork();
  cachedCaps = {
    brightnessMethod,
    powerMethod,
    backlightDevice: device,
    suspendMethod,
    adblockEnabled: process.env.WALL_ADBLOCK !== "0",
    wolMac: net.mac,
    panelIp: net.ip,
    cecAvailable: fs.existsSync("/dev/cec0"),
    configuredBlank: Boolean(CFG.blankCommand),
    configuredUnblank: Boolean(CFG.unblankCommand),
    configuredDim: Boolean(CFG.dimCommand),
  };
  console.log(
    `[display] caps: brightness=${brightnessMethod}${device ? ` (${device})` : ""} power=${powerMethod} suspend=${suspendMethod} adblock=${cachedCaps.adblockEnabled} cec=${cachedCaps.cecAvailable}`,
  );
  return cachedCaps;
}
function runShellCmd(cmd: string, label: string): Promise<boolean> {
  if (!cmd) return Promise.resolve(false);
  return new Promise((resolve) => {
    exec(cmd, { timeout: 8000 }, (err) => {
      console.log(
        `[display] ${label}: ${cmd}${err ? ` -> FAILED ${err.message}` : " -> ok"}`,
      );
      resolve(!err);
    });
  });
}
async function runDisplayArgv(argv: string[]): Promise<boolean> {
  try {
    await execFileAsync(argv[0], argv.slice(1), { timeout: 8000 });
    return true;
  } catch (e: any) {
    console.log(`[display] ${argv.join(" ")} -> FAILED ${e.message}`);
    return false;
  }
}
let lastBrightnessApplied: any = null;
let lastPowerApplied: any = null;
function notifyDisplayApplied(kind: string, info: any): void {
  // Cached too: an apply that beats the renderer's listener registration
  // (common at boot with a persisted brightness) is picked up via the
  // display-state query instead of being lost.
  if (kind === "applied") lastBrightnessApplied = info;
  else if (kind === "power") lastPowerApplied = info;
  try {
    win?.webContents.send(`wall-display-${kind}`, info);
  } catch {}
}
async function detectDdcBus(): Promise<number | null> {
  // First I2C bus ddcutil reports — needed when DDC is rerouted to a GPIO
  // I2C controller (e.g. RK3566 I2C5 DT overlay), where the default bus
  // probe finds nothing usable.
  try {
    const res: any = await execFileAsync("ddcutil", ["detect"], {
      timeout: 10000,
    });
    const m = String(res?.stdout || "").match(/i2c-(\d+)/);
    return m ? parseInt(m[1], 10) : null;
  } catch {
    return null;
  }
}
async function tryWlrRandrPower(off: boolean): Promise<boolean> {
  // Fallback for compositors without output-power management (stock Cage:
  // PR still open upstream). wlr-randr uses output *management*, which Cage
  // implements: disabling the output stops HDMI video; the monitor then
  // decides whether to truly standby (per-model, bench-proven).
  if (!process.env.WAYLAND_DISPLAY || !findOnPath("wlr-randr")) return false;
  try {
    const res: any = await execFileAsync("wlr-randr", [], { timeout: 8000 });
    const names = String(res?.stdout || "")
      .split("\n")
      .filter((l) => l.trim() && !/^\s/.test(l))
      .map((l) => l.trim().split(/\s+/)[0])
      .filter(Boolean);
    let ok = names.length > 0;
    for (const n of names) {
      ok =
        (await runDisplayArgv([
          "wlr-randr",
          "--output",
          n,
          off ? "--off" : "--on",
        ])) && ok;
    }
    return ok;
  } catch {
    return false;
  }
}
async function applyHwBrightness(target: number): Promise<void> {
  // Attempt once per change; the renderer CSS-fallbacks when this reports
  // failure (window.__hwDim gate prevents double-dimming on success).
  if (target === hwBrightness) return;
  hwBrightness = target;
  const caps = displayCaps();
  let ok = false;
  let methodUsed = caps.brightnessMethod;
  if (caps.brightnessMethod === "configured") {
    ok = await runShellCmd(
      CFG.dimCommand.replaceAll("{value}", String(target)),
      "dim",
    );
  } else if (caps.brightnessMethod === "brightnessctl") {
    ok = await runDisplayArgv([
      "brightnessctl",
      "-d",
      caps.backlightDevice,
      "s",
      `${target}%`,
    ]);
  } else if (caps.brightnessMethod === "ddcutil") {
    ok = await runDisplayArgv([
      "ddcutil",
      "--display",
      "1",
      "setvcp",
      "10",
      String(target),
    ]);
    if (!ok) {
      // Retry on an explicitly detected I2C bus — required when DDC is
      // rerouted to a GPIO I2C controller (RK3566 I2C5 overlay), where
      // ddcutil's default bus probe finds nothing usable.
      const bus = await detectDdcBus();
      if (bus !== null) {
        ok = await runDisplayArgv([
          "ddcutil",
          "--i2c-bus",
          String(bus),
          "--display",
          "1",
          "setvcp",
          "10",
          String(target),
        ]);
        if (ok) methodUsed = `ddcutil(i2c-${bus})`;
      }
    }
  }
  console.log(
    `[display] brightness ${target}% via ${methodUsed} -> ${ok ? "ok" : "FAILED/none (CSS fallback)"}`,
  );
  try {
    win?.webContents
      .executeJavaScript(`window.__hwDim = ${ok}`)
      .catch(() => {});
  } catch {}
  notifyDisplayApplied("applied", {
    brightness_pct: target,
    ok,
    method: methodUsed,
  });
}
// Whole-device suspend (systemctl suspend from the user session; polkit
// normally allows it for the active local session). Spawned detached — the
// machine freezes mid-flight, so callers report the result *before* this
// runs (see the wall-suspend IPC handler).
function suspendDeviceNow(): boolean {
  const caps = displayCaps();
  try {
    if (caps.suspendMethod === "systemctl") {
      spawn("systemctl", ["suspend"], {
        detached: true,
        stdio: "ignore",
      }).unref();
      return true;
    }
    if (caps.suspendMethod === "loginctl") {
      spawn("loginctl", ["suspend"], {
        detached: true,
        stdio: "ignore",
      }).unref();
      return true;
    }
  } catch (e: any) {
    console.log(`[display] suspend spawn failed: ${e.message}`);
  }
  console.log(`[display] suspend unavailable (method=${caps.suspendMethod})`);
  return false;
}
async function applyHwPower(off: boolean): Promise<void> {
  const caps = displayCaps();
  let ok = false;
  let methodUsed = caps.powerMethod;
  if (caps.powerMethod === "configured") {
    ok = await runShellCmd(
      off ? CFG.blankCommand : CFG.unblankCommand,
      off ? "blank" : "unblank",
    );
  } else if (caps.powerMethod === "hyprctl") {
    ok = await runDisplayArgv([
      "hyprctl",
      "dispatch",
      "dpms",
      off ? "off" : "on",
    ]);
  } else if (caps.powerMethod === "wlopm") {
    ok = await runDisplayArgv(["wlopm", off ? "--off" : "--on", "*"]);
  } else if (caps.powerMethod === "xset") {
    ok = await runDisplayArgv(["xset", "dpms", "force", off ? "off" : "on"]);
  }
  if (
    !ok &&
    caps.powerMethod !== "configured" &&
    (await tryWlrRandrPower(off))
  ) {
    ok = true;
    methodUsed = "wlr-randr";
  }
  console.log(
    `[display] power ${off ? "off" : "on"} via ${methodUsed} -> ${ok ? "ok" : "FAILED/none"}`,
  );
  notifyDisplayApplied("power", { on: !off, ok, method: methodUsed });
}

function portalLoadUrl(): string {
  try {
    const u = new URL(CFG.portalUrl);
    if (CFG.kiosk || SHOT_PREFIX) u.searchParams.set("kiosk", "1");
    return u.toString();
  } catch {
    return CFG.portalUrl;
  }
}

function portalOrigin(): string | null {
  try {
    return new URL(CFG.portalUrl).origin;
  } catch {
    return null;
  }
}
// API base = origin only: PORTAL_URL may carry a ?kiosk=1 query (added by
// portalLoadUrl for the page load), which must not leak into API paths
// like "?kiosk=1/api/display".
function portalBase(): string {
  return portalOrigin() || CFG.portalUrl.replace(/\/$/, "");
}

async function waitForPortal(tries = 60): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`${portalBase()}/api/state`);
      if (r.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

function startEmbeddedServer(): void {
  let port = "8099";
  try {
    port = new URL(CFG.portalUrl).port || "8099";
  } catch {
    /* keep default */
  }
  const env = {
    ...process.env,
    PORT: port,
    ART_DIR: process.env.ART_DIR || path.join(appDir, "..", "art"),
    MQTT_HOST: process.env.MQTT_HOST || "127.0.0.1",
    MQTT_PORT: process.env.MQTT_PORT || "1883",
  };
  if (CFG.serverBin) {
    console.log(
      `[embedded] starting compiled portal server: ${CFG.serverBin} (port ${port})`,
    );
    serverChild = spawn(CFG.serverBin, [], { env, stdio: "inherit" });
  } else {
    console.log(
      `[embedded] starting portal server: bun run ${CFG.serverScript} (port ${port})`,
    );
    serverChild = spawn("bun", ["run", CFG.serverScript], {
      env,
      stdio: "inherit",
    });
  }
  serverChild.on("exit", (code) => {
    console.log(`[embedded] portal server exited (${code})`);
    serverChild = null;
    // A staged update exits cleanly so systemd can restart it; when the shell
    // owns the child (embedded mode) it has to respawn instead.
    if (CFG.embeddedServer && code === 0 && !quitting) {
      console.log("[embedded] restarting portal server after update");
      setTimeout(() => startEmbeddedServer(), 1000);
    }
  });
}

function applyMode(mode: string): void {
  if (mode === lastMode) return;
  console.log(`[portal] mode ${lastMode} -> ${mode}`);
  if (mode === "off" && !blanked) {
    blanked = true;
    void applyHwPower(true);
  } else if (mode !== "off" && blanked) {
    blanked = false;
    void applyHwPower(false);
  }
  lastMode = mode;
}

function startModePoll(): void {
  let statePath = "/api/display";
  const base = portalBase();
  const tick = async () => {
    try {
      const signal = AbortSignal.timeout(4000);
      let r = await fetch(`${base}${statePath}`, { signal });
      if (r.status === 404 && statePath === "/api/display") {
        statePath = "/api/state"; // Older portals still expose display state here.
        r = await fetch(`${base}${statePath}`, { signal });
      }
      if (r.ok) {
        const s = await r.json();
        if (s && typeof s.mode === "string") applyMode(s.mode);
        if (s && typeof s.display_brightness_pct === "number")
          void applyHwBrightness(s.display_brightness_pct);
      }
    } catch {
      /* portal briefly down; load watchdog handles the UI side */
    } finally {
      if (!quitting) setTimeout(tick, Math.max(500, CFG.pollMs));
    }
  };
  void tick();
}

function createWindow(): BrowserWindow {
  const shot = Boolean(SHOT_PREFIX);
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: shot ? Number(process.env.WALL_WIN_W || 1280) : width,
    height: shot ? Number(process.env.WALL_WIN_H || 720) : height,
    x: 0,
    y: 0,
    frame: false,
    fullscreen: CFG.kiosk && !shot,
    kiosk: CFG.kiosk && !shot,
    autoHideMenuBar: true,
    backgroundColor: "#000000",
    show: true,
    webPreferences: {
      preload: path.join(appDir, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Kiosk is always the foreground app; never throttle its timers/rAF
      // when the compositor considers the window occluded (e.g. DPMS off).
      backgroundThrottling: false,
      // Embedded signed-in Google Maps (<webview> guest, Maps page only).
      // Guests get no portal preload; navigation is fenced to Google hosts
      // in registerReady's web-contents-created handler below.
      webviewTag: true,
    },
  });

  // Lockdown: never navigate away from the portal origin, no extra windows.
  const origin = portalOrigin();
  (win as BrowserWindow).webContents.on("will-navigate", (event, url) => {
    try {
      if (origin && new URL(url).origin !== origin) event.preventDefault();
    } catch {
      event.preventDefault();
    }
  });
  (win as BrowserWindow).webContents.setWindowOpenHandler(() => ({
    action: "deny",
  }));
  (win as BrowserWindow).webContents.on("context-menu", (event) =>
    event.preventDefault(),
  );

  // Kiosk re-assertion: some Wayland compositors drop fullscreen/kiosk when the
  // window maps; re-apply on load and whenever fullscreen is left (non-shot).
  let lastAssert = 0;
  const assertKiosk = () => {
    if (!CFG.kiosk || shot || !win || win.isDestroyed()) return;
    const now = Date.now();
    if (now - lastAssert < 2000) return;
    lastAssert = now;
    try {
      win.setKiosk(true);
      win.setFullScreen(true);
    } catch (e: any) {
      console.log(`[kiosk] assert failed: ${e.message}`);
    }
  };
  (win as BrowserWindow).webContents.on("did-finish-load", assertKiosk);
  win.on("leave-full-screen", () => setTimeout(assertKiosk, 600));
  (win as BrowserWindow).webContents.on("did-fail-load", (_e, code, desc) => {
    console.log(
      `[load] failed (${code} ${desc}); retrying in 5s -> ${CFG.portalUrl}`,
    );
    setTimeout(() => {
      if (win && !win.isDestroyed())
        win.loadURL(portalLoadUrl()).catch(() => {});
    }, 5000);
  });

  if (shot) {
    (win as BrowserWindow).webContents.once("did-finish-load", async () => {
      const delay = Number(process.env.WALL_SHOT_DELAY_MS || 3000);
      await new Promise((r) => setTimeout(r, delay));
      try {
        const img = await (win as BrowserWindow).webContents.capturePage();
        const artPath = `${SHOT_PREFIX}-art.png`;
        fs.mkdirSync(path.dirname(path.resolve(artPath)), { recursive: true });
        fs.writeFileSync(artPath, img.toPNG());
        console.log(`[shot] wrote ${artPath}`);
        const tapStage = () =>
          (win as BrowserWindow).webContents.executeJavaScript(
            "(()=>{const el=document.querySelector('#stage');const o={pointerId:7,bubbles:true,clientX:640,clientY:400};el.dispatchEvent(new PointerEvent('pointerdown',o));el.dispatchEvent(new PointerEvent('pointerup',o));})()",
          );
        const swipeStage = (x1, y1, x2, y2) =>
          (win as BrowserWindow).webContents.executeJavaScript(
            `(()=>{const el=document.querySelector('#stage');el.dispatchEvent(new PointerEvent('pointerdown',{pointerId:9,bubbles:true,clientX:${x1},clientY:${y1}}));el.dispatchEvent(new PointerEvent('pointerup',{pointerId:9,bubbles:true,clientX:${x2},clientY:${y2}}));})()`,
          );
        // Gesture tour: swipe up = control sheet, swipe down = close, swipe down again = notifications, swipe up = close.
        await swipeStage(640, 620, 640, 260);
        await new Promise((r) => setTimeout(r, 1200));
        const imgSheet = await (win as BrowserWindow).webContents.capturePage();
        const sheetPath = `${SHOT_PREFIX}-sheet.png`;
        fs.writeFileSync(sheetPath, imgSheet.toPNG());
        console.log(`[shot] wrote ${sheetPath}`);
        await swipeStage(640, 300, 640, 620);
        await new Promise((r) => setTimeout(r, 700));
        await swipeStage(640, 300, 640, 620);
        await new Promise((r) => setTimeout(r, 1200));
        const imgNotif = await (win as BrowserWindow).webContents.capturePage();
        const notifPath = `${SHOT_PREFIX}-notif.png`;
        fs.writeFileSync(notifPath, imgNotif.toPNG());
        console.log(`[shot] wrote ${notifPath}`);
        await (win as BrowserWindow).webContents.executeJavaScript(
          "document.querySelector('[data-notif-tab=\"news\"]')?.click()",
        );
        await new Promise((r) => setTimeout(r, 1200));
        const imgNews = await (win as BrowserWindow).webContents.capturePage();
        const newsPath = `${SHOT_PREFIX}-notif-news.png`;
        fs.writeFileSync(newsPath, imgNews.toPNG());
        console.log(`[shot] wrote ${newsPath}`);
        await (win as BrowserWindow).webContents.executeJavaScript(
          "document.querySelector('[data-notif-tab=\"alerts\"]')?.click()",
        );
        await swipeStage(640, 620, 640, 300);
        await new Promise((r) => setTimeout(r, 700));
        // Sideways swipe = next artwork; double-tap from rest = favourite it
        // (overlay + ♥ button state + toast + persistent chip in the shot).
        await swipeStage(900, 400, 300, 400);
        await new Promise((r) => setTimeout(r, 1200));
        await tapStage();
        await new Promise((r) => setTimeout(r, 150));
        await tapStage();
        await new Promise((r) => setTimeout(r, 1200));
        const imgFav = await (win as BrowserWindow).webContents.capturePage();
        const favPath = `${SHOT_PREFIX}-art-fav.png`;
        fs.writeFileSync(favPath, imgFav.toPNG());
        console.log(`[shot] wrote ${favPath}`);
        // Hide the overlay again (Escape would also fire the app's key→touch path).
        await (win as BrowserWindow).webContents.executeJavaScript(
          "(()=>{try{window.hideOverlay?.()}catch(e){}})()",
        );
        await new Promise((r) => setTimeout(r, 700));
        // Rightward swipe = previous artwork (back to the pre-favourite piece).
        await swipeStage(300, 400, 900, 400);
        await new Promise((r) => setTimeout(r, 1200));
        const imgPrev = await (win as BrowserWindow).webContents.capturePage();
        const prevPath = `${SHOT_PREFIX}-art-prev.png`;
        fs.writeFileSync(prevPath, imgPrev.toPNG());
        console.log(`[shot] wrote ${prevPath}`);
        await tapStage(); // first tap: art overlay (quick lights)
        await new Promise((r) => setTimeout(r, 1200));
        const imgOv = await (win as BrowserWindow).webContents.capturePage();
        const ovPath = `${SHOT_PREFIX}-overlay.png`;
        fs.writeFileSync(ovPath, imgOv.toPNG());
        console.log(`[shot] wrote ${ovPath}`);
        await tapStage(); // second tap: controls
        await new Promise((r) => setTimeout(r, 2500));
        const img2 = await (win as BrowserWindow).webContents.capturePage();
        const dashPath = `${SHOT_PREFIX}-dash.png`;
        fs.writeFileSync(dashPath, img2.toPNG());
        console.log(`[shot] wrote ${dashPath}`);
        // Exercise panel-tab navigation explicitly (status, settings, apps, notes).
        for (const page of ["status", "settings", "apps"]) {
          await (win as BrowserWindow).webContents.executeJavaScript(
            `document.querySelector('#panelTabs [data-panel-tab="${page}"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 1500));
          const imgP = await (win as BrowserWindow).webContents.capturePage();
          const pagePath = `${SHOT_PREFIX}-${page}.png`;
          fs.writeFileSync(pagePath, imgP.toPNG());
          console.log(`[shot] wrote ${pagePath}`);
          if (page === "settings") {
            await (win as BrowserWindow).webContents.executeJavaScript(
              "document.querySelector('[data-set-tab=\"art\"]')?.click()",
            );
            await new Promise((r) => setTimeout(r, 1000));
            const imgA = await (win as BrowserWindow).webContents.capturePage();
            const artSetPath = `${SHOT_PREFIX}-settings-art.png`;
            fs.writeFileSync(artSetPath, imgA.toPNG());
            console.log(`[shot] wrote ${artSetPath}`);
          }
          if (page === "apps") {
            await (win as BrowserWindow).webContents.executeJavaScript(
              "document.querySelector('[data-app-open=\"notes\"]')?.click() || document.querySelector('#appsGrid .app-card')?.click()",
            );
            await new Promise((r) => setTimeout(r, 1500));
            const imgN = await (win as BrowserWindow).webContents.capturePage();
            const notesPath = `${SHOT_PREFIX}-notes.png`;
            fs.writeFileSync(notesPath, imgN.toPNG());
            console.log(`[shot] wrote ${notesPath}`);
            await (win as BrowserWindow).webContents.executeJavaScript(
              "document.querySelector('#panelTabs [data-panel-tab=\"apps\"]')?.click()",
            );
            await new Promise((r) => setTimeout(r, 900));
            await (win as BrowserWindow).webContents.executeJavaScript(
              "[...document.querySelectorAll('#appsGrid .app-card')].find((c) => c.textContent.includes('Voice'))?.click()",
            );
            await new Promise((r) => setTimeout(r, 1200));
            const imgV = await (win as BrowserWindow).webContents.capturePage();
            const voicePath = `${SHOT_PREFIX}-voice.png`;
            fs.writeFileSync(voicePath, imgV.toPNG());
            console.log(`[shot] wrote ${voicePath}`);
          }
        }
        // Maps: fills the page height; Expand covers the stage.
        await (win as BrowserWindow).webContents.executeJavaScript(
          "location.hash = '#/app-maps'",
        );
        await new Promise((r) => setTimeout(r, 2500));
        const imgMaps = await (win as BrowserWindow).webContents.capturePage();
        const mapsPath = `${SHOT_PREFIX}-maps.png`;
        fs.writeFileSync(mapsPath, imgMaps.toPNG());
        console.log(`[shot] wrote ${mapsPath}`);
        await (win as BrowserWindow).webContents.executeJavaScript(
          "document.querySelector('#mapExpandBtn')?.click()",
        );
        await new Promise((r) => setTimeout(r, 1800));
        const imgMapsX = await (win as BrowserWindow).webContents.capturePage();
        const mapsXPath = `${SHOT_PREFIX}-maps-expanded.png`;
        fs.writeFileSync(mapsXPath, imgMapsX.toPNG());
        console.log(`[shot] wrote ${mapsXPath}`);
        await (win as BrowserWindow).webContents.executeJavaScript(
          "document.querySelector('#mapExpandBtn')?.click()",
        );
        await new Promise((r) => setTimeout(r, 700));
        // On-screen keyboard: touch-tap a field opens it, Minimise collapses
        // it to the header bar, and the header drags it around the stage.
        await (win as BrowserWindow).webContents.executeJavaScript(
          "document.querySelector('#panelTabs [data-panel-tab=\"apps\"]')?.click()",
        );
        await new Promise((r) => setTimeout(r, 900));
        await (win as BrowserWindow).webContents.executeJavaScript(
          "[...document.querySelectorAll('#appsGrid .app-card')].find((c) => c.textContent.includes('Notes'))?.click()",
        );
        await new Promise((r) => setTimeout(r, 1200));
        await (win as BrowserWindow).webContents.executeJavaScript(
          `(()=>{const el=document.querySelector('#noteTitle');const o={pointerId:13,bubbles:true,pointerType:'touch',clientX:400,clientY:300};el.dispatchEvent(new PointerEvent('pointerdown',o));el.dispatchEvent(new PointerEvent('pointerup',o));el.dispatchEvent(new MouseEvent('click',{bubbles:true}));})()`,
        );
        await new Promise((r) => setTimeout(r, 900));
        const imgOsk = await (win as BrowserWindow).webContents.capturePage();
        const oskPath = `${SHOT_PREFIX}-osk.png`;
        fs.writeFileSync(oskPath, imgOsk.toPNG());
        console.log(`[shot] wrote ${oskPath}`);
        await (win as BrowserWindow).webContents.executeJavaScript(
          "document.querySelector('#oskMin')?.click()",
        );
        await new Promise((r) => setTimeout(r, 700));
        const imgOskMin = await (
          win as BrowserWindow
        ).webContents.capturePage();
        const oskMinPath = `${SHOT_PREFIX}-osk-min.png`;
        fs.writeFileSync(oskMinPath, imgOskMin.toPNG());
        console.log(`[shot] wrote ${oskMinPath}`);
        await (win as BrowserWindow).webContents.executeJavaScript(
          `(()=>{const h=document.querySelector('#oskHead');const r=h.getBoundingClientRect();const x=r.left+60,y=r.top+20;const o={pointerId:14,bubbles:true,pointerType:'touch',clientX:x,clientY:y};h.dispatchEvent(new PointerEvent('pointerdown',o));h.dispatchEvent(new PointerEvent('pointermove',{...o,clientX:x,clientY:Math.max(80,y-180)}));h.dispatchEvent(new PointerEvent('pointerup',{...o,clientX:x,clientY:Math.max(80,y-180)}));})()`,
        );
        await new Promise((r) => setTimeout(r, 700));
        const imgOskDrag = await (
          win as BrowserWindow
        ).webContents.capturePage();
        const oskDragPath = `${SHOT_PREFIX}-osk-drag.png`;
        fs.writeFileSync(oskDragPath, imgOskDrag.toPNG());
        console.log(`[shot] wrote ${oskDragPath}`);
      } catch (e: any) {
        console.error("[shot] failed:", e);
      }
      app.quit();
    });
  }

  win
    .loadURL(portalLoadUrl())
    .catch((e) => console.log(`[load] initial load failed: ${e.message}`));
  return win;
}

function registerReady(): void {
  app.on("ready", async () => {
    appMenuOff();
    configureGoogleUserAgent();
    installAdblock(session.defaultSession, "default");
    installAdblock(session.fromPartition(AI_PARTITION), "ai");
    // Embedded Maps webview guests: Google hosts only (incl. the sign-in
    // flow on accounts.google.com). Links leaving Google open in a popup
    // window instead of navigating the embed away.
    app.on("web-contents-created", (_event, contents) => {
      if (contents.getType() !== "webview") return;
      contents.setWindowOpenHandler(({ url }) => {
        try {
          const u = new URL(url);
          if (isGoogleHost(u))
            void contents.loadURL(u.toString()).catch(() => {});
          else openExternalWindow(url);
        } catch {}
        return { action: "deny" };
      });
      contents.on("will-navigate", (event, url) => {
        try {
          const u = new URL(url);
          if (u.protocol === "about:") return;
          if (!isGoogleHost(u)) {
            event.preventDefault();
            openExternalWindow(url);
          }
        } catch {
          event.preventDefault();
        }
      });
    });
    // Voice app: allow microphone (push-to-talk) + notifications, deny the rest.
    try {
      session.defaultSession.setPermissionRequestHandler(
        (_wc, permission, cb) =>
          cb(permission === "media" || permission === "notifications"),
      );
      session.defaultSession.setPermissionCheckHandler(
        (_wc, permission) =>
          permission === "media" || permission === "notifications",
      );
    } catch (e: any) {
      console.log(`[permissions] setup failed: ${e.message}`);
    }
    if (CFG.embeddedServer) {
      startEmbeddedServer();
      const up = await waitForPortal();
      console.log(`[embedded] portal reachable: ${up}`);
    }
    createWindow();
    win?.webContents.on("did-finish-load", notifyShellUpdate);
    try {
      console.log("[gpu] features:", JSON.stringify(app.getGPUFeatureStatus()));
    } catch {}
    startModePoll();
    scheduleShellUpdateChecks();

    if (CFG.kiosk && !SHOT_PREFIX) {
      try {
        globalShortcut.register("Alt+Tab", () =>
          console.log("[keys] Alt+Tab swallowed (kiosk)"),
        );
        globalShortcut.register("Alt+F4", () =>
          console.log("[keys] Alt+F4 swallowed (kiosk)"),
        );
      } catch (e: any) {
        console.log(
          `[keys] global shortcuts unavailable on this platform/session: ${e.message}`,
        );
      }
    }

    powerMonitor.on("resume", () => {
      console.log("[power] system resumed; reloading portal");
      if (win && !win.isDestroyed())
        win.loadURL(portalLoadUrl()).catch(() => {});
    });

    // AI-search popups (and links out of the Maps webview): separate window
    // with the persistent session partition so logins survive (sites refuse
    // to be iframed).
    ipcMain.on("open-external-window", (_e, url) =>
      openExternalWindow(String(url || "")),
    );

    // Settings → System: shell version display + manual update check with
    // feedback (previously the shell only checked in the background, so
    // "Check now" appeared to do nothing for the panel app itself).
    ipcMain.handle("app-version", () => app.getVersion());
    ipcMain.handle("display-caps", () => displayCaps());
    ipcMain.handle("display-state", () => ({
      caps: displayCaps(),
      brightness: lastBrightnessApplied,
      power: lastPowerApplied,
    }));
    // Sleep the whole device (suspend). Same sender guard as shell-update
    // apply: only the portal page in the main window may trigger it. The
    // result is reported *before* spawning, since suspend freezes the
    // process immediately.
    ipcMain.on("wall-suspend", (e) => {
      if (
        e.sender !== win?.webContents ||
        !e.senderFrame ||
        e.senderFrame !== win.webContents.mainFrame ||
        new URL(e.senderFrame.url).origin !== portalOrigin()
      )
        return;
      const caps = displayCaps();
      const ok = caps.suspendMethod !== "none";
      try {
        win.webContents.send("wall-device-suspend-result", {
          ok,
          method: caps.suspendMethod,
        });
      } catch {}
      console.log(`[display] suspend requested via ${caps.suspendMethod}`);
      if (ok) setTimeout(() => suspendDeviceNow(), 300);
    });
    ipcMain.on("wall-shell-update-check", async () => {
      const result = await shellCheckForUpdate();
      if (win && !win.isDestroyed())
        win.webContents.send("wall-shell-update-check-result", {
          current: app.getVersion(),
          result,
          version: stagedShellUpdate?.version || null,
        });
    });

    ipcMain.on("wall-touch", (_e, source) => {
      if (blanked) {
        blanked = false;
        void applyHwPower(false);
      }
      console.log(`[touch] ${source}`);
    });
  });

  app.on("before-quit", () => {
    quitting = true;
    try {
      globalShortcut.unregisterAll();
    } catch {
      /* ignore */
    }
    if (serverChild && !serverChild.killed) serverChild.kill("SIGTERM");
  });
  app.on("window-all-closed", () => app.quit());
}

if (app.requestSingleInstanceLock()) registerReady();
else app.quit();

// ---------------------------------------------------------- shell self-update
// Versioned tarball + symlink-swap, same pattern as the portal binary:
// download the per-arch tarball from the release manifest, verify SHA256,
// stage releases/v<new>, flip releases/current atomically, relaunch via the
// stable <root>/wallfish launcher script. Only active in the packaged
// layout (<root>/releases/v<ver>/wallfish-electron); dev checkouts never
// self-update. Old releases are kept for manual rollback.
interface ShellUpdateInfo {
  version: string;
}
let shellUpdateChecking = false;
let stagedShellUpdate: ShellUpdateInfo | null = null;

function shellRoot(): string | null {
  if (process.env.WALLFISH_LAUNCHED !== "1") return null;
  const dir = path.dirname(process.execPath); // <root>/releases/v<ver>
  const parent = path.dirname(dir); // <root>/releases
  if (
    path.basename(parent) === "releases" &&
    /^v\d+\.\d+\.\d+$/.test(path.basename(dir)) &&
    fs.existsSync(path.join(parent, "..", "wallfish"))
  )
    return path.dirname(parent);
  return null;
}
function cmpVer(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}
// Returns a short status for the manual Settings check:
// "available" | "up-to-date" | "checking" | "disabled" | "failed:<msg>".
async function shellCheckForUpdate(): Promise<string> {
  if (stagedShellUpdate) return "available";
  if (shellUpdateChecking) return "checking";
  if (!CFG.updateCheckEnabled || SHOT_PREFIX) return "disabled";
  const root = shellRoot();
  const arch = process.arch;
  if (!root || (arch !== "x64" && arch !== "arm64")) {
    console.log(
      "[shell-update] disabled (not a packaged versioned install; see INSTALL.md)",
    );
    return "disabled";
  }
  shellUpdateChecking = true;
  let staging: string | undefined;
  try {
    const feed = new URL(CFG.updateUrl);
    const isTrustedTransport = (url: URL) =>
      url.protocol === "https:" ||
      (url.protocol === "http:" && url.hostname === "127.0.0.1");
    if (!isTrustedTransport(feed))
      throw new Error("The shell update feed must use HTTPS");
    const res = await fetch(feed, {
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok || !isTrustedTransport(new URL(res.url)))
      throw new Error(`manifest HTTP ${res.status} or insecure redirect`);
    const man: any = await res.json();
    const shell = man?.shell;
    const entry = shell?.binaries?.[arch];
    const latest = String(shell?.version || "");
    const current = app.getVersion();
    if (!entry) {
      console.log("[shell-update] manifest has no shell section");
      return "failed:manifest has no shell section";
    }
    if (
      !/^\d+\.\d+\.\d+$/.test(latest) ||
      !/^[a-f0-9]{64}$/i.test(entry.sha256)
    )
      throw new Error("Invalid shell version or missing SHA-256");
    if (cmpVer(latest, current) <= 0) {
      console.log(`[shell-update] up to date (v${current})`);
      return "up-to-date";
    }
    console.log(
      `[shell-update] v${latest} available (current v${current}); downloading…`,
    );
    const top = `wallfish-shell-v${latest}-linux-${arch}`;
    const url = new URL(entry.tarball_url, feed);
    if (!isTrustedTransport(url))
      throw new Error("The shell download must use HTTPS");
    const releasesDir = path.join(root, "releases");
    staging = fs.mkdtempSync(path.join(releasesDir, ".staging-"));
    const file = path.join(staging, "release.tar.gz");
    const resp = await fetch(url, { signal: AbortSignal.timeout(180000) });
    if (!resp.ok || !resp.body || !isTrustedTransport(new URL(resp.url)))
      throw new Error(`tarball HTTP ${resp.status} or insecure redirect`);
    const hash = createHash("sha256");
    let bytes = 0;
    await pipeline(
      Readable.from(resp.body as AsyncIterable<Uint8Array>),
      new Transform({
        transform(chunk: Buffer, _encoding, done) {
          bytes += chunk.length;
          if (bytes > 512 * 1024 * 1024)
            return done(new Error("Shell package exceeds 512 MiB"));
          hash.update(chunk);
          done(null, chunk);
        },
      }),
      fs.createWriteStream(file),
    );
    if (hash.digest("hex") !== entry.sha256.toLowerCase())
      throw new Error("Shell package SHA-256 mismatch");
    await execFileAsync("tar", [
      "-xzf",
      file,
      "--no-same-owner",
      "--no-same-permissions",
      "-C",
      staging,
      "--",
      top,
    ]);
    const extracted = path.join(staging, top);
    fs.accessSync(path.join(extracted, "wallfish-electron"), fs.constants.X_OK);
    const pkg = JSON.parse(
      fs.readFileSync(
        path.join(extracted, "resources/app/package.json"),
        "utf8",
      ),
    );
    if (
      pkg.version !== latest ||
      pkg.main !== "main.js" ||
      !fs.existsSync(path.join(extracted, "resources/app/main.js"))
    )
      throw new Error("Shell package version or entry point does not match");
    const dest = path.join(releasesDir, `v${latest}`);
    const marker = ".wallfish-release-sha256";
    if (fs.existsSync(dest)) {
      if (
        fs.readFileSync(path.join(dest, marker), "utf8") !==
        entry.sha256.toLowerCase()
      )
        throw new Error(`v${latest} already exists with a different package`);
    } else {
      fs.writeFileSync(
        path.join(extracted, marker),
        entry.sha256.toLowerCase(),
      );
      fs.renameSync(extracted, dest);
    }
    stagedShellUpdate = { version: latest };
    console.log(`[shell-update] staged v${latest} at ${dest}`);
    if (CFG.autoApplyUpdate) {
      applyStagedShellUpdate();
      return "available";
    }
    notifyShellUpdate();
    return "available";
  } catch (e: any) {
    console.log(`[shell-update] check failed: ${e.message}`);
    return `failed:${e.message}`;
  } finally {
    shellUpdateChecking = false;
    if (staging) fs.rmSync(staging, { recursive: true, force: true });
  }
}
function notifyShellUpdate(): void {
  if (stagedShellUpdate && win && !win.isDestroyed())
    win.webContents.send("wall-shell-update", {
      version: stagedShellUpdate.version,
      current: app.getVersion(),
    });
}
function applyStagedShellUpdate(): void {
  const root = shellRoot();
  if (!root || !stagedShellUpdate) return;
  const releasesDir = path.join(root, "releases");
  const tmpLink = path.join(releasesDir, `.current.tmp-${process.pid}`);
  try {
    fs.rmSync(tmpLink, { force: true });
  } catch {}
  fs.symlinkSync(`v${stagedShellUpdate.version}`, tmpLink);
  fs.renameSync(tmpLink, path.join(releasesDir, "current"));
  console.log(
    `[shell-update] current -> v${stagedShellUpdate.version}; restarting`,
  );
  stagedShellUpdate = null;
  // The launcher waits for this process to fully exit, then opens current.
  // This also guarantees the previous instance has released Electron's lock.
  app.exit(75);
}
function scheduleShellUpdateChecks(): void {
  if (!CFG.updateCheckEnabled || SHOT_PREFIX) return;
  const delay = Number(process.env.WALL_UPDATE_DELAY_MS || 20000);
  setTimeout(() => void shellCheckForUpdate(), delay);
  setInterval(() => void shellCheckForUpdate(), 6 * 3600_000);
}
ipcMain.on("wall-shell-update-apply", (e) => {
  if (
    e.sender !== win?.webContents ||
    !e.senderFrame ||
    e.senderFrame !== win.webContents.mainFrame ||
    new URL(e.senderFrame.url).origin !== portalOrigin()
  )
    return;
  try {
    applyStagedShellUpdate();
  } catch (error) {
    console.error("[shell-update] apply failed:", error);
  }
});

function appMenuOff(): void {
  try {
    Menu.setApplicationMenu(null);
  } catch {
    /* ignore */
  }
}
