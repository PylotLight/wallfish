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
});
