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
 * fight the portal's own off state. Display power is done via wlopm/xset
 * commands from config instead; OS suspend is disabled at the OS level.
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
import { exec, spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

interface ShellConfig {
  portalUrl: string;
  kiosk: boolean;
  blankCommand: string;
  unblankCommand: string;
  dimCommand: string;
  pollMs: number;
  embeddedServer: boolean;
  serverScript: string;
  serverBin: string;
}
function loadConfig(): ShellConfig {
  const cfgPath = path.join(__dirname, "config.json");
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
    pollMs: Number(process.env.WALL_POLL_MS || cfg.pollMs || 2000),
    embeddedServer: process.env.WALL_EMBEDDED_SERVER === "1",
    serverScript:
      process.env.WALL_SERVER_TS ||
      path.join(__dirname, "..", "portal", "server.ts"),
    serverBin: process.env.WALL_SERVER_BIN || "",
  };
}

const CFG = loadConfig();
const SHOT_PREFIX = process.env.WALL_SHOT_PREFIX || "";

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
function applyHwBrightness(target: number): void {
  // Hardware dimming (DDC) when configured; the renderer CSS-fallbacks otherwise
  // (it checks window.__hwDim to avoid double-dimming).
  if (!CFG.dimCommand || target === hwBrightness) return;
  hwBrightness = target;
  runCmd(CFG.dimCommand.replaceAll("{value}", String(target)), "dim");
  try {
    win?.webContents.executeJavaScript("window.__hwDim = true").catch(() => {});
  } catch {}
}

function runCmd(cmd: string, label: string): void {
  if (!cmd) return;
  exec(cmd, { timeout: 5000 }, (err) => {
    console.log(
      `[display] ${label}: ${cmd}${err ? ` -> FAILED ${err.message}` : " -> ok"}`,
    );
  });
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

async function waitForPortal(tries = 60): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`${CFG.portalUrl.replace(/\/$/, "")}/api/state`);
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
    ART_DIR: process.env.ART_DIR || path.join(__dirname, "..", "art"),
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
    runCmd(CFG.blankCommand, "blank");
  } else if (mode !== "off" && blanked) {
    blanked = false;
    runCmd(CFG.unblankCommand, "unblank");
  }
  lastMode = mode;
}

function startModePoll(): void {
  const tick = async () => {
    try {
      const r = await fetch(`${CFG.portalUrl.replace(/\/$/, "")}/api/state`);
      if (r.ok) {
        const s = await r.json();
        if (s && typeof s.mode === "string") applyMode(s.mode);
        if (s && typeof s.display_brightness_pct === "number")
          applyHwBrightness(s.display_brightness_pct);
      }
    } catch {
      /* portal briefly down; load watchdog handles the UI side */
    }
  };
  tick();
  setInterval(tick, Math.max(500, CFG.pollMs));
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
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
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

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("ready", async () => {
    appMenuOff();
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
    startModePoll();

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

    // AI-search / signed-in Maps popup: separate window with a persistent
    // session partition so logins survive (sites refuse to be iframed).
    ipcMain.on("open-external-window", (_e, url) => {
      try {
        const u = new URL(String(url));
        if (u.protocol !== "https:" && u.protocol !== "http:") return;
        const popup = new BrowserWindow({
          width: 1180,
          height: 820,
          autoHideMenuBar: true,
          backgroundColor: "#111111",
          webPreferences: {
            partition: "persist:ai-browser",
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
          },
        });
        popup.setMenuBarVisibility(false);
        popup.loadURL(u.toString()).catch(() => {});
      } catch (e: any) {
        console.log(`[open-window] refused: ${e.message}`);
      }
    });

    ipcMain.on("wall-touch", (_e, source) => {
      if (blanked) {
        blanked = false;
        runCmd(CFG.unblankCommand, "unblank(touch)");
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

function appMenuOff(): void {
  try {
    Menu.setApplicationMenu(null);
  } catch {
    /* ignore */
  }
}
