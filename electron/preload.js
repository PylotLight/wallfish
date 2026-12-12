"use strict";
// Minimal bridge: the web UI stays a normal web app; Electron only adds touch pings.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("kioskAPI", {
  isElectron: true,
  platform: process.platform,
  electronVersion: process.versions.electron,
  touch(source) {
    ipcRenderer.send("wall-touch", String(source || "renderer"));
  },
  openWindow(url) {
    ipcRenderer.send("open-external-window", String(url || ""));
  },
});
