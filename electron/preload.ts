// Minimal bridge: the web UI stays a normal web app; Electron only adds touch pings
// and the AI-popup window opener. Context-isolated — no Node surface leaks into the page.
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("kioskAPI", {
  isElectron: true,
  // Shells before the embedded-Maps change lack webviewTag support; the
  // portal only swaps the Maps iframe for a <webview> when this is set, so
  // a portal-first deploy can't blank Maps on an older shell.
  webview: true,
  platform: process.platform,
  electronVersion: process.versions.electron,
  touch(source?: unknown): void {
    ipcRenderer.send("wall-touch", String(source || "renderer"));
  },
  openWindow(url?: unknown): void {
    ipcRenderer.send("open-external-window", String(url || ""));
  },
  // Shell self-update: main sends {version, current} once staged; the page
  // shows a banner whose button calls applyShellUpdate().
  onShellUpdate(
    cb: (info: { version: string; current: string }) => void,
  ): void {
    ipcRenderer.on("wall-shell-update", (_e, info) => cb(info));
  },
  applyShellUpdate(): void {
    ipcRenderer.send("wall-shell-update-apply");
  },
  // Shell version for Settings → System → Updates (the portal page has no
  // other way to know which panel-app build it is running under).
  appVersion(): Promise<string> {
    return ipcRenderer.invoke("app-version");
  },
  checkShellUpdate(): void {
    ipcRenderer.send("wall-shell-update-check");
  },
  // Display control capabilities (auto-detected in the shell): which tool
  // drives brightness/power on this device. Renderer reports these to the
  // portal (display_hw) and the shell reports each applied result back.
  displayCaps(): Promise<{
    brightnessMethod: string;
    powerMethod: string;
    backlightDevice: string;
  }> {
    return ipcRenderer.invoke("display-caps");
  },
  displayState(): Promise<any> {
    return ipcRenderer.invoke("display-state");
  },
  onDisplayApplied(
    cb: (info: { brightness_pct: number; ok: boolean; method: string }) => void,
  ): void {
    ipcRenderer.on("wall-display-applied", (_e, info) => cb(info));
  },
  onDisplayPower(
    cb: (info: { on: boolean; ok: boolean; method: string }) => void,
  ): void {
    ipcRenderer.on("wall-display-power", (_e, info) => cb(info));
  },
  // Sleep the whole device (systemctl/logind suspend in the shell).
  suspendDevice(): void {
    ipcRenderer.send("wall-suspend");
  },
  onDeviceSuspendResult(
    cb: (info: { ok: boolean; method: string }) => void,
  ): void {
    ipcRenderer.on("wall-device-suspend-result", (_e, info) => cb(info));
  },
  onShellUpdateCheck(
    cb: (info: {
      current: string;
      result: string;
      version: string | null;
    }) => void,
  ): void {
    ipcRenderer.on("wall-shell-update-check-result", (_e, info) => cb(info));
  },
});
