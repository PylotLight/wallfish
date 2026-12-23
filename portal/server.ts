/**
 * Wall Portal server — Bun/TypeScript, zero dependencies.
 *
 * Server-authoritative state machine (off/art/dashboard), MQTT publish/subscribe,
 * LIFX LAN adapter, weather/news fetchers, art serving (local files +
 * online-source proxy + optional Immich proxy; no generated/placeholder
 * art). Runs identically via `bun run server.ts`, as a
 * JIT-compiled binary (`bun build --compile --bytecode`), or as a canary
 * AOT binary (`bun compile`, machine code, no JIT). Static UI files and
 * portal.json are embedded in compiled builds via file/JSON imports;
 * on-disk portal.json next to the source/executable overrides the bundled copy.
 */
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
const execFileAsync = promisify(execFile);
import portalPkg from "./package.json" with { type: "json" };
const VERSION = (portalPkg as any).version || "dev";
import * as net from "node:net";
import * as dgram from "node:dgram";
import * as nodePath from "node:path";
import { fileURLToPath } from "node:url";
import bundledConfig from "./portal.json" with { type: "json" };
import { createWeatherFetcher } from "./weather.ts";
import indexHtmlFile from "./index.html" with { type: "file" };
import styleCssFile from "./style.css" with { type: "file" };
import {
  WfracClient,
  WF_FANS,
  WF_MODES,
  type StateChanges,
  type WfracStatus,
} from "./wfrac.ts";

const APP_DIR = nodePath.dirname(fileURLToPath(import.meta.url));
// Compiled (bun compile) installs run from a read-only virtual fs: APP_DIR
// is /$bunfs/... there, so on-disk paths must be resolved separately (the
// install dir's portal/ folder, found via cwd or the executable location).
const IS_BINARY = APP_DIR.includes("$bunfs");
// systemd-installed binary layout (see packaging/install.sh):
//   <root>/releases/vX.Y.Z/{wall-portal,portal/}
//   <root>/releases/current -> vX.Y.Z
//   <root>/portal -> releases/current/portal
//   <root>/portal.json           (device registry, preserved across updates)
// The updater stages a new release here and flips `current`, then exits so
// systemd restarts into it (a binary cannot overwrite itself in place).
const INSTALL_ROOT = process.env.WALL_INSTALL_ROOT || process.cwd();
const RELEASES_DIR = nodePath.join(INSTALL_ROOT, "releases");
const CURRENT_LINK = nodePath.join(RELEASES_DIR, "current");
const MANAGED =
  process.env.WALL_MANAGED === "1" ||
  (APP_DIR.startsWith("/app") &&
    existsSync("/var/run/secrets/kubernetes.io/serviceaccount/token"));
const INSTALL_KIND = IS_BINARY ? "binary" : MANAGED ? "kubernetes" : "source";
const K8S_RELEASES_DIR = MANAGED ? process.env.WALL_K8S_RELEASES_DIR || "" : "";
function diskPortalDir(): string {
  const exeDir = nodePath.dirname(process.execPath);
  const cands = [
    APP_DIR,
    nodePath.join(process.cwd(), "portal"),
    process.cwd(),
    nodePath.join(exeDir, "portal"),
    exeDir,
  ];
  for (const d of cands) {
    if (d.includes("$bunfs")) continue;
    try {
      if (
        existsSync(nodePath.join(d, "app.ts")) ||
        existsSync(nodePath.join(d, "index.html")) ||
        existsSync(nodePath.join(d, "portal.json")) ||
        existsSync(nodePath.join(d, "server.ts"))
      )
        return d;
    } catch {}
  }
  return APP_DIR;
}
const DISK_PORTAL_DIR = diskPortalDir();
const ART_DIR = process.env.ART_DIR || "/art";
// Mutable: Settings can repoint the broker at runtime (reconnects).
let mqttHost = process.env.MQTT_HOST || "127.0.0.1";
let mqttPort = Number(process.env.MQTT_PORT || "1883");
const PORT = Number(process.env.PORT || "8080");

interface Device {
  id: string;
  name: string;
  type: string;
  room?: string;
  icon?: string;
  serial?: string;
  ip?: string;
  state_topic?: string;
  command_topic?: string;
  payload_on?: string;
  payload_off?: string;
  unit?: string;
  initial_on?: boolean;
  initial_value?: number;
  on: boolean;
  value?: number;
  // WF-RAC aircon (type "wfrac"): aircon_id is the module's MAC-derived id.
  aircon_id?: string;
  ac_mode?: string | null;
  fan?: string | null;
  preset_temp_c?: number | null;
  indoor_temp_c?: number | null;
  outdoor_temp_c?: number | null;
  compressor_demand?: boolean | null;
  error_code?: number | null;
  brightness_pct?: number | null;
  kelvin?: number | null;
  hue?: number | null;
  saturation_pct?: number | null;
  available?: boolean;
  label?: string;
}
interface Sensor {
  id: string;
  name: string;
  unit?: string;
  state_topic?: string;
  value: string | null;
}
interface Rule {
  name?: string;
  trigger_topic: string;
  trigger_payload: string;
  publish_topic: string;
  payload: string;
}
interface Scene {
  id: string;
  name: string;
  icon?: string;
  command_topic?: string;
}
interface PortalConfig {
  weather?: {
    latitude: number;
    longitude: number;
    timezone: string;
    label: string;
  };
  art?: { interval_seconds?: number };
  news?: {
    feeds?: { label: string; url: string }[];
    max_items?: number;
    refresh_seconds?: number;
  };
  immich?: { enabled?: boolean; base_url?: string; count?: number };
  lifx?: { scan_cidr?: string; poll_seconds?: number };
  wfrac?: { poll_seconds?: number };
  devices?: any[];
  sensors?: any[];
  scenes?: Scene[];
  presence_topic?: string;
  rules?: Rule[];
}

function loadConfig(): PortalConfig {
  try {
    const candidates = [
      process.env.WALL_PORTAL_CONFIG || "",
      nodePath.join(APP_DIR, "portal.json"),
      nodePath.join(DISK_PORTAL_DIR, "portal.json"),
    ];
    for (const p of candidates) {
      if (p && existsSync(p))
        return JSON.parse(readFileSync(p, "utf8")) as PortalConfig;
    }
  } catch {
    /* fall through to bundled */
  }
  return bundledConfig as PortalConfig;
}
const CONFIG = loadConfig();

// Demo mode (WALL_DEMO=1): the public-facing example deployment at
// wallfish.<domain>. LIFX devices are virtual (no network traffic, seeded
// state), and POSTs are allowlisted to harmless virtual interactions —
// settings/notes/voice/chat/update writes are refused with 403. This makes
// the demo safe to expose even though the portal itself has no auth.
const DEMO = process.env.WALL_DEMO === "1";
// Presence is opt-in; without sensors the panel rests on art until manually off.
const PRESENCE_ENABLED = process.env.WALL_PRESENCE_ENABLED === "1";
const DEMO_POST_ALLOW = new Set([
  "/api/touch",
  "/api/presence",
  "/api/mode",
  "/api/light",
  "/api/lifx",
  "/api/wfrac",
  "/api/device-timer",
  "/api/thermostat",
  "/api/scene",
  "/api/art/favourite",
  "/api/auth/login",
  "/api/auth/logout",
  "/api/shell/info",
  "/api/shell-update/result",
  "/api/display/info",
  "/api/device/suspend/result",
  "/api/routine/run",
]);

const events: string[] = [];
let lastMqttFailLog = 0;
function logEvent(msg: string): void {
  const ts = new Date().toLocaleTimeString("en-AU", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  events.unshift(`${ts} ${msg}`);
  if (events.length > 50) events.length = 50;
  console.log(`[${ts}] ${msg}`);
}
// Last MQTT error, surfaced through /api/state so the UI can say *why* the
// broker is unreachable (ENOTFOUND host vs ECONNREFUSED) instead of just
// "reconnecting" forever.
let mqttLastError = "";
function logMqttFail(e: unknown, topic: string): void {
  mqttLastError = String((e as any)?.message || e);
  const now = Date.now() / 1000;
  if (now - lastMqttFailLog > 60) {
    lastMqttFailLog = now;
    logEvent(`MQTT problem (${topic}): ${e}`);
  }
}

const devices = new Map<string, Device>();
for (const raw of CONFIG.devices || []) {
  const dev: Device = { ...raw, on: Boolean(raw.initial_on) };
  if (dev.type === "climate") dev.value = Number(raw.initial_value ?? 21);
  if (dev.type === "lifx")
    Object.assign(dev, {
      brightness_pct: null,
      kelvin: null,
      hue: null,
      saturation_pct: null,
      available: false,
    });
  if (dev.type === "wfrac")
    Object.assign(dev, {
      ac_mode: null,
      fan: null,
      preset_temp_c: null,
      indoor_temp_c: null,
      outdoor_temp_c: null,
      compressor_demand: null,
      error_code: null,
      available: false,
    });
  devices.set(dev.id, dev);
}
const sensors = new Map<string, Sensor>();
for (const s of CONFIG.sensors || []) sensors.set(s.id, { ...s, value: null });

const START = Math.floor(Date.now() / 1000);
const state = {
  version: 0,
  mode: PRESENCE_ENABLED ? "off" : "art",
  manual_off: false,
  presence: false,
  presence_since: START,
  mode_since: START,
  last_touch: START,
  idle_seconds: 60,
};
// Explicit mode selections are commands even when the mode already matches.
// Clients use the sequence to synchronize local panel visibility.
let modeCommand = { sequence: 0, mode: "" };
// Persisted settings (device/UI config survives restarts where writable).
const SETTINGS_FILE =
  process.env.PORTAL_STATE_FILE ||
  nodePath.join(DISK_PORTAL_DIR, "portal-state.json");
interface RoutineAction {
  type: string; // light | ac | scene | mode | brightness | theme | suspend
  device_id?: string;
  scene_id?: string;
  on?: boolean;
  brightness_pct?: number;
  mode?: string;
  ac_mode?: string;
  temp_c?: number;
  theme?: string;
}
interface Routine {
  id: string;
  name: string;
  schedule?: string; // "HH:MM" local time, "" = manual only
  enabled?: boolean;
  actions: RoutineAction[];
}
interface Settings {
  idle_seconds: number;
  art_interval_seconds: number;
  art_source: string;
  art_favourites: string[];
  news_enabled: boolean;
  osk_enabled: boolean;
  mqtt_host: string;
  mqtt_port: number;
  weather_enabled: boolean;
  clock_24h: boolean;
  ui_density: string;
  accent: string;
  overlay_idle_seconds: number;
  study_count: number;
  news_feeds: { label: string; url: string }[];
  weather_location: {
    latitude: number;
    longitude: number;
    label: string;
    timezone?: string;
  };
  apps_enabled: Record<string, boolean>;
  voice: {
    whisper_base_url: string;
    tts_base_url: string;
    tts_voice: string;
    ollama_base_url: string;
    ollama_model: string;
    wake_word: string;
  };
  chat: {
    telegram_bot_token: string;
    telegram_chat_id: string;
    discord_webhook_url: string;
    discord_bot_token: string;
    discord_channel_id: string;
  };
  tv: {
    enabled: boolean;
    ip: string;
    mac: string;
    port: number;
    dim_pct: number;
  };
  update: { manifest_url: string };
  remote_password: string;
  display_brightness_pct: number;
  edge_frame_enabled: boolean;
  edge_frame_strength: number;
  edge_frame_width: number;
  art_clock_enabled: boolean;
  ui_theme: string;
  corner_info_enabled: boolean;
  panel_mac: string;
  routines: Routine[];
  device_timers: Record<string, { at: number; on: boolean }>;
  fx_quality: string;
  art_online: {
    enabled: boolean;
    providers: string[];
    queries: {
      wikimedia: string;
      wallhaven: string;
      openverse: string;
      unsplash: string;
      pexels: string;
      pixabay: string;
    };
    api_keys: { unsplash: string; pexels: string; pixabay: string };
  };
}
interface PersistedSettings {
  idle_seconds?: number;
  art_interval_seconds?: number;
  settings?: Partial<Settings>;
}
let persistedSettings: PersistedSettings = {};
try {
  if (existsSync(SETTINGS_FILE))
    persistedSettings = JSON.parse(readFileSync(SETTINGS_FILE, "utf8"));
} catch {
  /* defaults below */
}
// Default update source: the GitHub release manifest. The Settings field is
// prefilled with this; leaving it blank also falls back to it (manifestUrl()).
const DEFAULT_MANIFEST_URL =
  "https://github.com/PylotLight/wallfish/releases/latest/download/manifest.json";
function manifestUrl(): string {
  return settings.update.manifest_url.trim() || DEFAULT_MANIFEST_URL;
}
const settings: Settings = {
  idle_seconds: 60,
  art_interval_seconds: Number((CONFIG.art || {}).interval_seconds || 15),
  art_source: "all",
  art_favourites: [],
  news_enabled: false,
  osk_enabled: true,
  mqtt_host: process.env.MQTT_HOST || "127.0.0.1",
  mqtt_port: Number(process.env.MQTT_PORT || "1883"),
  weather_enabled: true,
  clock_24h: false,
  ui_density: "comfortable",
  accent: "green",
  overlay_idle_seconds: 12,
  study_count: 3,
  news_feeds: (CONFIG.news || {}).feeds || [],
  weather_location: {
    latitude: CONFIG.weather?.latitude ?? -37.8136,
    longitude: CONFIG.weather?.longitude ?? 144.9631,
    label: CONFIG.weather?.label || "",
    timezone: CONFIG.weather?.timezone || "Australia/Melbourne",
  },
  apps_enabled: {
    notes: true,
    japanese: true,
    voice: true,
    maps: false,
    chat: false,
    ai: false,
    showflow: !DEMO && Boolean(process.env.SHOWFLOW_URL),
  },
  voice: {
    whisper_base_url: "", // e.g. http://nas:8000/v1 (faster-whisper-server, OpenAI-compatible)
    tts_base_url: "http://kokoros-service.default.svc.cluster.local:3000/v1",
    tts_voice: "af_heart",
    ollama_base_url: "",
    ollama_model: "llama3.2:3b",
    wake_word: "portal",
  },
  chat: {
    telegram_bot_token: "",
    telegram_chat_id: "",
    discord_webhook_url: "",
    discord_bot_token: "",
    discord_channel_id: "",
  },
  tv: { enabled: false, ip: "", mac: "", port: 8001, dim_pct: 35 },
  update: { manifest_url: DEFAULT_MANIFEST_URL },
  remote_password: "",
  display_brightness_pct: 100,
  edge_frame_enabled: true,
  edge_frame_strength: 45,
  edge_frame_width: 45,
  art_clock_enabled: true,
  ui_theme: "glass",
  corner_info_enabled: true,
  panel_mac: "",
  routines: [],
  device_timers: {},
  fx_quality: "auto",
  art_online: {
    enabled: true,
    providers: ["picsum", "wikimedia", "wallhaven"],
    queries: {
      wikimedia: "nature landscape",
      wallhaven: "nature landscape",
      openverse: "nature mountains lake",
      unsplash: "nature landscape",
      pexels: "nature landscape",
      pixabay: "nature landscape",
    },
    api_keys: { unsplash: "", pexels: "", pixabay: "" },
  },
};
function mergeSettings(p: any): void {
  if (!p || typeof p !== "object") return;
  const clamp = (v: any, lo: number, hi: number, dflt: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt;
  };
  if (p.idle_seconds !== undefined)
    settings.idle_seconds = clamp(
      p.idle_seconds,
      5,
      3600,
      settings.idle_seconds,
    );
  if (p.art_interval_seconds !== undefined)
    settings.art_interval_seconds = clamp(
      p.art_interval_seconds,
      3,
      600,
      settings.art_interval_seconds,
    );
  if (p.overlay_idle_seconds !== undefined)
    settings.overlay_idle_seconds = clamp(
      p.overlay_idle_seconds,
      4,
      120,
      settings.overlay_idle_seconds,
    );
  if (p.study_count !== undefined)
    settings.study_count = clamp(p.study_count, 1, 10, settings.study_count);
  for (const k of [
    "news_enabled",
    "weather_enabled",
    "clock_24h",
    "osk_enabled",
  ] as const)
    if (typeof p[k] === "boolean") (settings as any)[k] = p[k];
  // "generated" placeholder art was removed; saved settings naming it
  // self-heal to "all" so the pool is never empty-by-surprise.
  if (p.art_source === "generated") settings.art_source = "all";
  else if (
    ["all", "local", "immich", "online", "favourites"].includes(p.art_source)
  )
    settings.art_source = p.art_source;
  if (Array.isArray(p.art_favourites))
    settings.art_favourites = [
      ...new Set<string>(
        (p.art_favourites as any[])
          .filter((x: any) => typeof x === "string" && x.trim())
          .map((x: any) => String(x).trim().slice(0, 2048)),
      ),
    ].slice(0, 500);
  if (p.art_online && typeof p.art_online === "object") {
    if (typeof p.art_online.enabled === "boolean")
      settings.art_online.enabled = p.art_online.enabled;
    if (Array.isArray(p.art_online.providers)) {
      settings.art_online.providers = p.art_online.providers.filter((x: any) =>
        [
          "picsum",
          "wikimedia",
          "wallhaven",
          "openverse",
          "unsplash",
          "pexels",
          "pixabay",
          "wallpaperaccess",
          "wallpaperscom",
        ].includes(String(x)),
      );
    }
    if (p.art_online.queries && typeof p.art_online.queries === "object") {
      for (const k of [
        "wikimedia",
        "wallhaven",
        "openverse",
        "unsplash",
        "pexels",
        "pixabay",
      ] as const) {
        if (typeof p.art_online.queries[k] === "string")
          settings.art_online.queries[k] = p.art_online.queries[k]
            .trim()
            .slice(0, 120);
      }
    }
    if (p.art_online.api_keys && typeof p.art_online.api_keys === "object") {
      // Secrets: only overwrite when a non-empty value is supplied.
      for (const k of ["unsplash", "pexels", "pixabay"] as const) {
        const v = p.art_online.api_keys[k];
        if (typeof v === "string" && v.trim())
          settings.art_online.api_keys[k] = v.trim();
      }
    }
  }
  if (["comfortable", "compact"].includes(p.ui_density))
    settings.ui_density = p.ui_density;
  if (["green", "amber", "blue", "pink"].includes(p.accent))
    settings.accent = p.accent;
  if (Array.isArray(p.news_feeds))
    settings.news_feeds = p.news_feeds
      .filter((f: any) => f && typeof f.url === "string" && f.url.trim())
      .slice(0, 6)
      .map((f: any) => ({
        label: String(f.label || f.url).slice(0, 48),
        url: String(f.url).trim(),
      }));
  if (p.weather_location && typeof p.weather_location === "object") {
    const w = p.weather_location;
    if (Number.isFinite(Number(w.latitude)))
      settings.weather_location.latitude = Number(w.latitude);
    if (Number.isFinite(Number(w.longitude)))
      settings.weather_location.longitude = Number(w.longitude);
    if (typeof w.label === "string")
      settings.weather_location.label = w.label.slice(0, 64);
  }
  if (p.apps_enabled && typeof p.apps_enabled === "object")
    for (const k of Object.keys(settings.apps_enabled))
      if (typeof p.apps_enabled[k] === "boolean")
        settings.apps_enabled[k] = p.apps_enabled[k];
  if (p.chat && typeof p.chat === "object") {
    // Secrets: only overwrite when a non-empty value is supplied (UI sends masked blanks).
    for (const k of Object.keys(
      settings.chat,
    ) as (keyof typeof settings.chat)[]) {
      if (typeof p.chat[k] === "string" && p.chat[k].trim())
        settings.chat[k] = p.chat[k].trim();
    }
  }
  if (p.tv && typeof p.tv === "object") {
    if (typeof p.tv.enabled === "boolean") settings.tv.enabled = p.tv.enabled;
    if (typeof p.tv.ip === "string") settings.tv.ip = p.tv.ip.trim();
    if (typeof p.tv.mac === "string") settings.tv.mac = p.tv.mac.trim();
    if (p.tv.port !== undefined)
      settings.tv.port = clamp(p.tv.port, 1, 65535, settings.tv.port);
    if (p.tv.dim_pct !== undefined)
      settings.tv.dim_pct = clamp(p.tv.dim_pct, 5, 100, settings.tv.dim_pct);
  }
  if (p.update && typeof p.update.manifest_url === "string")
    settings.update.manifest_url = p.update.manifest_url.trim();
  // Remote-console password: non-empty sets it, empty (from the Settings
  // field's change event) clears it. Env WALL_REMOTE_PASSWORD overrides.
  if (typeof p.remote_password === "string")
    settings.remote_password = p.remote_password.trim().slice(0, 200);
  if (p.display_brightness_pct !== undefined)
    settings.display_brightness_pct = clamp(
      p.display_brightness_pct,
      5,
      100,
      settings.display_brightness_pct,
    );
  if (typeof p.edge_frame_enabled === "boolean")
    settings.edge_frame_enabled = p.edge_frame_enabled;
  if (typeof p.art_clock_enabled === "boolean")
    settings.art_clock_enabled = p.art_clock_enabled;
  if (p.edge_frame_width !== undefined)
    settings.edge_frame_width = clamp(
      p.edge_frame_width,
      0,
      100,
      settings.edge_frame_width,
    );
  if (typeof p.corner_info_enabled === "boolean")
    settings.corner_info_enabled = p.corner_info_enabled;
  if (p.edge_frame_strength !== undefined)
    settings.edge_frame_strength = clamp(
      p.edge_frame_strength,
      0,
      100,
      settings.edge_frame_strength,
    );
  if (["glass", "night", "dawn", "mono"].includes(p.ui_theme))
    settings.ui_theme = p.ui_theme;
  if (typeof p.panel_mac === "string")
    settings.panel_mac = p.panel_mac.trim().slice(0, 32);
  if (["auto", "high", "low"].includes(p.fx_quality))
    settings.fx_quality = p.fx_quality;
  if (p.device_timers && typeof p.device_timers === "object") {
    const now = Date.now();
    const clean: Record<string, { at: number; on: boolean }> = {};
    for (const [id, t] of Object.entries(p.device_timers as any)) {
      const at = Number((t as any)?.at);
      if (typeof id === "string" && id && Number.isFinite(at) && at > now)
        clean[id.slice(0, 64)] = { at, on: (t as any).on === true };
    }
    settings.device_timers = clean;
  }
  if (Array.isArray(p.routines)) {
    const cleanAction = (a: any): RoutineAction | null => {
      if (!a || typeof a !== "object") return null;
      const types = [
        "light",
        "ac",
        "scene",
        "mode",
        "brightness",
        "theme",
        "suspend",
      ];
      if (!types.includes(String(a.type))) return null;
      const out: RoutineAction = { type: String(a.type) };
      if (typeof a.device_id === "string")
        out.device_id = a.device_id.slice(0, 64);
      if (typeof a.scene_id === "string")
        out.scene_id = a.scene_id.slice(0, 64);
      if (typeof a.on === "boolean") out.on = a.on;
      if (a.brightness_pct !== undefined)
        out.brightness_pct = clamp(a.brightness_pct, 5, 100, 100);
      if (typeof a.mode === "string") out.mode = a.mode.slice(0, 16);
      if (typeof a.ac_mode === "string") out.ac_mode = a.ac_mode.slice(0, 16);
      if (a.temp_c !== undefined) out.temp_c = clamp(a.temp_c, 12, 35, 24);
      if (typeof a.theme === "string") out.theme = a.theme.slice(0, 16);
      return out;
    };
    settings.routines = (p.routines as any[])
      .filter((r: any) => r && typeof r === "object")
      .slice(0, 20)
      .map((r: any, i: number) => ({
        id:
          typeof r.id === "string" && r.id
            ? r.id.slice(0, 64)
            : `routine-${i + 1}`,
        name: String(r.name || `Routine ${i + 1}`).slice(0, 48),
        schedule:
          typeof r.schedule === "string" && /^\d{2}:\d{2}$/.test(r.schedule)
            ? r.schedule
            : "",
        enabled: r.enabled !== false,
        actions: (Array.isArray(r.actions) ? r.actions : [])
          .map(cleanAction)
          .filter(Boolean)
          .slice(0, 20) as RoutineAction[],
      }));
  }
  if (typeof p.mqtt_host === "string" && p.mqtt_host.trim())
    settings.mqtt_host = p.mqtt_host.trim().slice(0, 64);
  if (p.mqtt_port !== undefined)
    settings.mqtt_port = clamp(p.mqtt_port, 1, 65535, settings.mqtt_port);
  if (p.voice && typeof p.voice === "object") {
    for (const k of Object.keys(
      settings.voice,
    ) as (keyof typeof settings.voice)[]) {
      if (typeof p.voice[k] === "string") settings.voice[k] = p.voice[k].trim();
    }
  }
}
mergeSettings(persistedSettings.settings || {});
// Seed a starter "Evening" routine on first run (living lights off,
// bedroom lights on, sleep the panel) when matching LIFX devices exist.
// Editable/deletable in Settings → Routines.
if (!settings.routines.length) {
  const lifxDevs = [...devices.values()].filter((d) => d.type === "lifx");
  const byWord = (w: string) =>
    lifxDevs.find(
      (d) => d.id.toLowerCase().includes(w) || d.name.toLowerCase().includes(w),
    );
  const living = byWord("living");
  const bedroom = byWord("bedroom");
  const actions: RoutineAction[] = [];
  if (living) actions.push({ type: "light", device_id: living.id, on: false });
  if (bedroom) actions.push({ type: "light", device_id: bedroom.id, on: true });
  if (actions.length) {
    actions.push({ type: "suspend" });
    settings.routines = [
      { id: "evening", name: "Evening", schedule: "", enabled: true, actions },
    ];
    logEvent("seeded default Evening routine");
  }
}
// An explicitly exported MQTT_HOST/MQTT_PORT wins over the persisted setting:
// a systemd Environment= line (or a one-off `MQTT_HOST=... ./wall-portal`)
// is a deliberate operator override, and it is what bites when a stale
// saved "mosquitto" default silently shadows it. Settings changes made in
// the UI still apply live for the rest of the process lifetime.
mqttHost = process.env.MQTT_HOST?.trim() || settings.mqtt_host;
mqttPort = Number(process.env.MQTT_PORT || settings.mqtt_port || 1883);
if (persistedSettings.idle_seconds)
  settings.idle_seconds = Math.max(
    5,
    Math.min(3600, persistedSettings.idle_seconds),
  );
if (persistedSettings.art_interval_seconds)
  settings.art_interval_seconds = Math.max(
    3,
    Math.min(600, persistedSettings.art_interval_seconds),
  );
state.idle_seconds = settings.idle_seconds;
let artIntervalSeconds = settings.art_interval_seconds;
let settingsWritable = true;
function saveSettings(): void {
  settings.idle_seconds = state.idle_seconds;
  settings.art_interval_seconds = artIntervalSeconds;
  try {
    writeFileSync(
      SETTINGS_FILE + ".tmp",
      JSON.stringify({
        settings,
        idle_seconds: state.idle_seconds,
        art_interval_seconds: artIntervalSeconds,
      }),
    );
    renameSync(SETTINGS_FILE + ".tmp", SETTINGS_FILE);
    settingsWritable = true;
  } catch (e) {
    if (settingsWritable)
      logEvent(`settings persistence unavailable (${SETTINGS_FILE}): ${e}`);
    settingsWritable = false;
  }
}
function publicSettings(): any {
  return {
    ...settings,
    remote_password: "",
    remote_password_configured: Boolean(remotePassword()),
    art_online: {
      ...settings.art_online,
      api_keys: { unsplash: "", pexels: "", pixabay: "" },
      api_keys_configured: {
        unsplash: Boolean(settings.art_online.api_keys.unsplash),
        pexels: Boolean(settings.art_online.api_keys.pexels),
        pixabay: Boolean(settings.art_online.api_keys.pixabay),
      },
    },
    chat: {
      telegram_bot_token: "",
      telegram_chat_id: settings.chat.telegram_chat_id,
      telegram_configured: Boolean(settings.chat.telegram_bot_token),
      discord_webhook_url: "",
      discord_webhook_configured: Boolean(settings.chat.discord_webhook_url),
      discord_bot_token: "",
      discord_bot_configured: Boolean(settings.chat.discord_bot_token),
      discord_channel_id: settings.chat.discord_channel_id,
    },
  };
}

// Notes mini-app store (persisted beside the settings file).
const NOTES_FILE =
  process.env.PORTAL_NOTES_FILE ||
  nodePath.join(nodePath.dirname(SETTINGS_FILE), "portal-notes.json");
interface Note {
  id: string;
  title: string;
  body: string;
  updated: number;
}
let notes: Note[] = [];
try {
  if (existsSync(NOTES_FILE))
    notes = JSON.parse(readFileSync(NOTES_FILE, "utf8"));
} catch {
  notes = [];
}
function saveNotes(): void {
  try {
    writeFileSync(NOTES_FILE + ".tmp", JSON.stringify(notes));
    renameSync(NOTES_FILE + ".tmp", NOTES_FILE);
  } catch (e) {
    logEvent(`notes persistence unavailable: ${e}`);
  }
}

// Seen-art history (persisted beside settings/notes, i.e. on the PVC in the
// cluster deploy): URLs the panel has actually shown. The client picks
// random unseen pieces when advancing and tops up with fresh online
// batches (?fresh=1 excludes these URLs); the client resets this only when
// a finite pool (local/Immich/favourites) is exhausted (see app.ts).
const ART_HISTORY_FILE =
  process.env.PORTAL_ART_HISTORY_FILE ||
  nodePath.join(nodePath.dirname(SETTINGS_FILE), "portal-art-history.json");
const ART_HISTORY_MAX = 20000;
let artHistory: string[] = [];
try {
  if (existsSync(ART_HISTORY_FILE)) {
    const j = JSON.parse(readFileSync(ART_HISTORY_FILE, "utf8"));
    if (Array.isArray(j))
      artHistory = j
        .filter((x: any) => typeof x === "string" && x)
        .slice(-ART_HISTORY_MAX);
  }
} catch {
  artHistory = [];
}
let artHistorySet = new Set(artHistory);
function saveArtHistory(): void {
  try {
    writeFileSync(ART_HISTORY_FILE + ".tmp", JSON.stringify(artHistory));
    renameSync(ART_HISTORY_FILE + ".tmp", ART_HISTORY_FILE);
  } catch (e) {
    logEvent(`art history persistence unavailable: ${e}`);
  }
}
// The history file is rewritten wholesale, so coalesce marks: flush at most
// every few seconds instead of on every displayed piece. A crash between
// flushes loses at most a couple of seen marks (one piece may repeat once).
let artHistorySaveTimer: ReturnType<typeof setTimeout> | null = null;
function saveArtHistorySoon(): void {
  if (artHistorySaveTimer) return;
  artHistorySaveTimer = setTimeout(() => {
    artHistorySaveTimer = null;
    saveArtHistory();
  }, 5000);
  (artHistorySaveTimer as any)?.unref?.();
}
function markArtSeen(rawUrl: string): boolean {
  const u = String(rawUrl || "")
    .trim()
    .slice(0, 2048);
  if (!u || artHistorySet.has(u)) return false;
  artHistorySet.add(u);
  artHistory.push(u);
  if (artHistory.length > ART_HISTORY_MAX) {
    for (const dropped of artHistory.splice(
      0,
      artHistory.length - ART_HISTORY_MAX,
    ))
      artHistorySet.delete(dropped);
  }
  saveArtHistorySoon();
  return true;
}

// ------------------------------------------------------- remote console auth
// The panel itself stays LAN-trusted (it has no login UI and loads over the
// LAN like before). A password — Settings → System, or the env override —
// gates the phone/laptop remote console (?remote=1) and its privileged
// actions (shell update commands, art top-up): login sets an HttpOnly
// cookie whose token is kept in memory until logout/restart.
const remoteTokens = new Set<string>();
function remotePassword(): string {
  return process.env.WALL_REMOTE_PASSWORD?.trim() || settings.remote_password;
}
function passwordMatches(given: string): boolean {
  const expected = remotePassword();
  if (!expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
function remoteCookieToken(req: Request): string {
  const cookie = req.headers.get("cookie") || "";
  const m = cookie.match(/(?:^|;\s*)wall_remote=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : "";
}
function remoteAuthed(req: Request): boolean {
  if (!remotePassword()) return true; // unset password = LAN-trusted mode
  const t = remoteCookieToken(req);
  return Boolean(t && remoteTokens.has(t));
}
function remoteGate(req: Request): Response | null {
  if (remoteAuthed(req)) return null;
  return new Response(
    JSON.stringify({ ok: false, error: "remote login required" }),
    {
      status: 401,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    },
  );
}
// Panel-app (Electron shell) status/commands, bridged through the portal so
// the remote console can check/apply shell updates without touching the
// panel: the shell reports its version + check results here, and remote
// check/apply requests appear as timestamps the panel renderer acts on when
// it next polls (see maybeHandleShellCommands in app.ts).
const shellUpdateState: {
  reported_version: string;
  reported_at: number;
  check_requested_at: number;
  apply_requested_at: number;
  last_result: string;
  last_version: string;
  last_checked_at: number;
  suspend_requested_at: number;
  suspend_last_result: string;
  suspend_last_at: number;
} = {
  reported_version: "",
  reported_at: 0,
  check_requested_at: 0,
  apply_requested_at: 0,
  last_result: "",
  last_version: "",
  last_checked_at: 0,
  suspend_requested_at: 0,
  suspend_last_result: "",
  suspend_last_at: 0,
};

// TV presence probe (parked feature: off unless configured; see docs/architecture.md).
let tvOn: boolean | null = null;
function tcpProbe(ip: string, port: number, timeoutMs = 700): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createConnection({ host: ip, port });
    const done = (v: boolean) => {
      try {
        s.destroy();
      } catch {}
      resolve(v);
    };
    s.setTimeout(timeoutMs, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}
async function tvProbeTick(): Promise<void> {
  const tv = settings.tv;
  if (!tv.enabled || !tv.ip) {
    if (tvOn !== null) {
      tvOn = null;
      state.version++;
    }
    return;
  }
  const on = await tcpProbe(tv.ip, tv.port || 8001);
  if (on !== tvOn) {
    tvOn = on;
    state.version++;
    logEvent(`tv probe -> ${on ? "on (dimming panel)" : "off/unknown"}`);
    publish("wallportal/tv_on", on ? "ON" : "OFF", true);
  }
}

// In-app updater state (manifest check + bundle apply; see ADR 0005 follow-up in docs/features.md).
const updateState: any = {
  configured: false,
  available: false,
  latest: null,
  checked_at: 0,
  applying: false,
  error: "",
};
function archTag(): string {
  return process.arch === "x64"
    ? "x64"
    : process.arch === "arm64"
      ? "arm64"
      : "";
}

// Kubernetes starts the portal through releases/current on its state volume.
// Extract only expected regular files, never arbitrary paths from the archive.
async function applyKubernetesUpdate(man: any): Promise<Response> {
  if (!K8S_RELEASES_DIR)
    throw new Error(
      "Self-update is not enabled in this deployment; redeploy with the updated Kubernetes manifest first.",
    );
  if (
    !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/.test(
      String(man.version || ""),
    )
  )
    throw new Error("Invalid release version");
  if (!/^[a-f0-9]{64}$/i.test(String(man.sha256 || "")))
    throw new Error("A SHA-256 checksum is required for Kubernetes updates");
  const response = await fetch(
    new URL(String(man.tarball_url), manifestUrl()),
    {
      signal: AbortSignal.timeout(120000),
    },
  );
  if (!response.ok)
    throw new Error(`Release download failed: HTTP ${response.status}`);
  if (Number(response.headers.get("content-length") || 0) > 16 * 1024 * 1024)
    throw new Error("Release bundle is too large");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > 16 * 1024 * 1024)
    throw new Error("Release bundle is too large");
  if (
    createHash("sha256").update(bytes).digest("hex") !==
    String(man.sha256).toLowerCase()
  )
    throw new Error("Release bundle checksum mismatch");
  mkdirSync(K8S_RELEASES_DIR, { recursive: true });
  const stage = mkdtempSync(nodePath.join(K8S_RELEASES_DIR, ".staging-"));
  let selected = false;
  try {
    const archive = nodePath.join(stage, "bundle.tar.gz");
    writeFileSync(archive, bytes);
    const files = [
      "server.ts",
      "wfrac.ts",
      "weather.ts",
      "index.html",
      "app.ts",
      "imports.d.ts",
      "style.css",
      "portal.json",
      "package.json",
    ];
    for (const name of files) {
      const { stdout } = await execFileAsync(
        "tar",
        ["-xOzf", archive, `portal/${name}`],
        {
          encoding: "buffer",
          maxBuffer: 8 * 1024 * 1024,
        },
      );
      if (!stdout.length) throw new Error(`Release file is empty: ${name}`);
      writeFileSync(nodePath.join(stage, name), stdout);
    }
    const pkg = JSON.parse(
      readFileSync(nodePath.join(stage, "package.json"), "utf8"),
    );
    if (pkg.version !== man.version)
      throw new Error("Bundle version does not match manifest");
    unlinkSync(archive);
    const link = nodePath.join(K8S_RELEASES_DIR, `.current-${randomUUID()}`);
    symlinkSync(nodePath.basename(stage), link);
    try {
      renameSync(link, nodePath.join(K8S_RELEASES_DIR, "current"));
    } catch (e) {
      unlinkSync(link);
      throw e;
    }
    selected = true;
    logEvent(
      `Kubernetes update staged: ${VERSION} -> ${man.version}; restarting`,
    );
    setTimeout(() => process.exit(0), 1000);
    return jsonRes({
      ok: true,
      restarted: true,
      note: "Update staged; the portal is restarting.",
    });
  } finally {
    if (!selected) rmSync(stage, { recursive: true, force: true });
  }
}

// Stage a new compiled release next to the running one and flip
// releases/current. A running binary cannot replace its own read-only
// $bunfs, but it *can* write a sibling directory; systemd (Restart=always)
// then restarts into the new symlink.
async function applyBinaryUpdate(man: any): Promise<Response> {
  const arch = archTag();
  if (!arch)
    return jsonRes({
      ok: false,
      error: `binary self-update not supported on ${process.arch}`,
    });
  const bin = man?.binaries?.[arch];
  if (!bin?.tarball_url)
    return jsonRes({
      ok: false,
      install_kind: "binary",
      error: `manifest has no binaries.${arch} entry — download wall-portal-v${man?.version ?? "X"}-linux-${arch}.tar.gz and run sudo ./install.sh`,
    });
  if (!existsSync(RELEASES_DIR) || !existsSync(CURRENT_LINK))
    return jsonRes({
      ok: false,
      install_kind: "binary",
      error:
        "legacy flat install: run the packaged install.sh once to switch to the versioned releases/ layout; self-update works after that",
    });
  let curStat;
  try {
    curStat = lstatSync(CURRENT_LINK);
  } catch {}
  if (!curStat?.isSymbolicLink())
    return jsonRes({
      ok: false,
      install_kind: "binary",
      error: `${CURRENT_LINK} is not a symlink — reinstall with install.sh`,
    });

  const tarballUrl = new URL(String(bin.tarball_url), manifestUrl()).toString();
  const buf = Buffer.from(await (await fetch(tarballUrl)).arrayBuffer());
  if (bin.sha256) {
    const digest = createHash("sha256").update(buf).digest("hex");
    if (digest !== String(bin.sha256).toLowerCase())
      throw new Error(`sha256 mismatch (${digest})`);
  }
  const dir = mkdtempSync(nodePath.join(tmpdir(), "wallportal-bin-"));
  const tarPath = nodePath.join(dir, "release.tar.gz");
  writeFileSync(tarPath, buf);
  await execFileAsync("tar", ["-xzf", tarPath, "-C", dir]);
  const pkg = readdirSync(dir).find(
    (n) =>
      n.startsWith("wall-portal-v") &&
      existsSync(nodePath.join(dir, n, "wall-portal")),
  );
  if (!pkg) throw new Error("release tarball has no wall-portal binary");
  const src = nodePath.join(dir, pkg);

  // Never reuse a directory that might be the running release.
  let dest = nodePath.join(RELEASES_DIR, `v${man.version}`);
  for (let n = 2; existsSync(dest); n++)
    dest = nodePath.join(RELEASES_DIR, `v${man.version}-${n}`);
  mkdirSync(nodePath.join(dest, "portal"), { recursive: true });
  cpSync(nodePath.join(src, "wall-portal"), nodePath.join(dest, "wall-portal"));
  cpSync(nodePath.join(src, "portal"), nodePath.join(dest, "portal"), {
    recursive: true,
  });
  chmodSync(nodePath.join(dest, "wall-portal"), 0o755);

  const tmpLink = nodePath.join(RELEASES_DIR, `.current-${process.pid}`);
  try {
    unlinkSync(tmpLink);
  } catch {}
  symlinkSync(nodePath.relative(RELEASES_DIR, dest), tmpLink);
  renameSync(tmpLink, CURRENT_LINK); // atomic POSIX rename over the old symlink

  const underSystemd = Boolean(process.env.INVOCATION_ID);
  logEvent(
    `binary update staged: ${nodePath.relative(INSTALL_ROOT, dest)} -> releases/current${underSystemd ? " (restarting)" : ""}`,
  );
  updateState.applied_version = man.version;
  if (underSystemd) setTimeout(() => process.exit(0), 1200);
  return jsonRes({
    ok: true,
    install_kind: "binary",
    staged: nodePath.relative(INSTALL_ROOT, dest),
    restarted: underSystemd,
    restart_required: !underSystemd,
    note: underSystemd
      ? "New release staged; the service is restarting into it."
      : "New release staged. Restart the wall-portal process to run it.",
  });
}

function compareVersions(a: string, b: string): number {
  const pa = String(a)
    .split(".")
    .map((x) => parseInt(x, 10) || 0);
  const pb = String(b)
    .split(".")
    .map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}
async function checkForUpdate(): Promise<any> {
  const url = manifestUrl();
  updateState.configured = true;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`manifest HTTP ${res.status}`);
    const man: any = await res.json();
    updateState.latest = man;
    updateState.available =
      compareVersions(String(man.version || ""), VERSION) > 0;
    updateState.checked_at = Math.floor(Date.now() / 1000);
    updateState.error = "";
    if (updateState.available)
      logEvent(`update available: v${man.version} (current v${VERSION})`);
  } catch (e) {
    updateState.error = String(e);
    logEvent(`update check failed: ${e}`);
  }
  state.version++;
  return updateState;
}

const weather: { data: any; fetched: number } = { data: null, fetched: 0 };
const newsState: { items: any[]; fetched: number } = { items: [], fetched: 0 };
const immichCache: { items: any[]; fetched: number } = {
  items: [],
  fetched: 0,
};

// ------------------------------------------------------------------ MQTT client
function encLen(n: number): number[] {
  const out: number[] = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return out;
}
function mqttPacket(first: number, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from([first, ...encLen(body.length)]), body]);
}
interface MqttPacket {
  type: number;
  flags: number;
  body: Buffer;
}
// Unique per process instance: a duplicate/stale instance (dev server vs
// cluster pod during rollouts) must not session-takeover the live one.
const MQTT_CLIENT_ID = `wallportal-${process.pid}-${Math.floor(Math.random() * 0xffff).toString(16)}`;

class Mqtt {
  sock: net.Socket | null = null;
  buf: Buffer = Buffer.alloc(0);
  connected = false;
  lastPing = Date.now();
  topics: string[];
  onMessage: (topic: string, payload: string) => void;
  private connackResolve: (() => void) | null = null;

  constructor(topics: string[], onMessage: (t: string, p: string) => void) {
    this.topics = topics;
    this.onMessage = onMessage;
  }

  private tryExtract(): MqttPacket | null {
    const b = this.buf;
    if (b.length < 2) return null;
    let idx = 1,
      mult = 1,
      len = 0;
    for (;;) {
      if (b.length <= idx) return null;
      const byte = b[idx++];
      len += (byte & 0x7f) * mult;
      mult *= 128;
      if (!(byte & 0x80)) break;
    }
    if (b.length < idx + len) return null;
    const pkt = {
      type: b[0] >> 4,
      flags: b[0] & 0x0f,
      body: b.subarray(idx, idx + len),
    };
    this.buf = b.subarray(idx + len);
    return pkt;
  }

  private handle(pkt: MqttPacket): void {
    if (pkt.type === 2) {
      // CONNACK
      if (this.connackResolve) {
        const r = this.connackResolve;
        this.connackResolve = null;
        r();
      }
    } else if (pkt.type === 3) {
      // PUBLISH
      const tlen = pkt.body.readUInt16BE(0);
      const topic = pkt.body.subarray(2, 2 + tlen).toString();
      let off = 2 + tlen;
      const qos = (pkt.flags >> 1) & 0x3;
      if (qos > 0) off += 2;
      const payload = pkt.body.subarray(off).toString();
      try {
        this.onMessage(topic, payload);
      } catch (e) {
        logEvent(`MQTT handler error (${topic}): ${e}`);
      }
    }
  }

  private subscribe(): void {
    const id = Buffer.from([0, 1]);
    const parts: Buffer[] = [id];
    for (const t of this.topics) {
      const tb = Buffer.from(t);
      parts.push(
        Buffer.from([(tb.length >> 8) & 0xff, tb.length & 0xff]),
        tb,
        Buffer.from([0]),
      );
    }
    this.sock?.write(mqttPacket(0x82, Buffer.concat(parts)));
  }

  publish(topic: string, payload: string, retain = false): boolean {
    const tb = Buffer.from(topic);
    const body = Buffer.concat([
      Buffer.from([(tb.length >> 8) & 0xff, tb.length & 0xff]),
      tb,
      Buffer.from(payload),
    ]);
    const pkt = mqttPacket(0x30 | (retain ? 1 : 0), body);
    if (this.connected && this.sock) {
      try {
        this.sock.write(pkt);
        return true;
      } catch (e) {
        logMqttFail(e, topic);
        this.connected = false;
      }
    }
    // one-shot fallback (distinct client id so it doesn't kick the persistent connection)
    try {
      const cid = Buffer.from(MQTT_CLIENT_ID + "-pub");
      const varPart = Buffer.concat([
        Buffer.from("\x00\x04MQTT\x04\x02\x00\x3c", "binary"),
        Buffer.from([(cid.length >> 8) & 0xff, cid.length & 0xff]),
        cid,
      ]);
      const s = net.createConnection(mqttPort, mqttHost);
      s.on("error", () => {});
      s.write(mqttPacket(0x10, varPart));
      const t = setTimeout(() => {
        try {
          s.write(pkt);
          s.write(Buffer.from([0xe0, 0]));
        } catch {}
      }, 120);
      setTimeout(() => {
        clearTimeout(t);
        try {
          s.destroy();
        } catch {}
      }, 1200);
      return true;
    } catch (e) {
      logMqttFail(e, topic);
      return false;
    }
  }

  reconnect(): void {
    // Force the run loop's next iteration to dial mqttHost/mqttPort afresh.
    this.connected = false;
    try {
      this.sock?.destroy();
    } catch {}
    this.sock = null;
  }

  async runLoop(): Promise<void> {
    for (;;) {
      try {
        await this.connectOnce();
        // connected: ping timer handled in the read loop below
        for (;;) {
          if (Date.now() - this.lastPing > 20000 && this.sock) {
            this.sock.write(Buffer.from([0xc0, 0]));
            this.lastPing = Date.now();
          }
          await new Promise((r) => setTimeout(r, 1000));
          if (!this.connected) throw new Error("disconnected");
        }
      } catch (e) {
        if (this.connected)
          logEvent(`MQTT connection lost (${e}); will reconnect`);
        else logMqttFail(e, "connect");
        this.connected = false;
        try {
          this.sock?.destroy();
        } catch {}
        this.sock = null;
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  private connectOnce(): Promise<void> {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection(mqttPort, mqttHost);
      this.sock = sock;
      this.buf = Buffer.alloc(0);
      const timer = setTimeout(
        () => reject(new Error("connect+CONNACK timeout")),
        5000,
      );
      sock.on("connect", () => {
        const cid = Buffer.from(MQTT_CLIENT_ID);
        const varPart = Buffer.concat([
          Buffer.from("\x00\x04MQTT\x04\x02\x00\x3c", "binary"),
          Buffer.from([(cid.length >> 8) & 0xff, cid.length & 0xff]),
          cid,
        ]);
        sock.write(mqttPacket(0x10, varPart));
      });
      sock.on("data", (chunk: Buffer) => {
        this.buf = Buffer.concat([this.buf, chunk]);
        let pkt: MqttPacket | null;
        while ((pkt = this.tryExtract()) !== null) {
          if (pkt.type === 2 && this.connackResolve) {
            this.connected = true;
            this.lastPing = Date.now();
            mqttLastError = "";
            this.subscribe();
            logEvent(
              `MQTT connected, subscribed to ${this.topics.length} topics`,
            );
            const r = this.connackResolve;
            this.connackResolve = null;
            r();
          } else this.handle(pkt);
        }
      });
      sock.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      sock.on("close", () => {
        clearTimeout(timer);
        if (this.connected) {
          this.connected = false;
          reject(new Error("closed"));
        }
      });
      this.connackResolve = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
}

function subscriptionTopics(): string[] {
  const topics = new Set<string>();
  if (PRESENCE_ENABLED && CONFIG.presence_topic)
    topics.add(CONFIG.presence_topic);
  for (const d of devices.values()) {
    if (d.state_topic) topics.add(d.state_topic);
    if (d.type === "lifx" && d.command_topic) topics.add(d.command_topic);
  }
  for (const s of sensors.values())
    if (s.state_topic) topics.add(s.state_topic);
  for (const r of CONFIG.rules || [])
    if (
      r.trigger_topic &&
      (PRESENCE_ENABLED || r.trigger_topic !== CONFIG.presence_topic)
    )
      topics.add(r.trigger_topic);
  return [...topics];
}

const mqtt = new Mqtt(subscriptionTopics(), onMqttMessage);
function publish(topic: string, payload: string, retain = false): boolean {
  return mqtt.publish(topic, payload, retain);
}

function publishAllState(reason = ""): void {
  publish("wallportal/availability", "online", true);
  publish("wallportal/mode", state.mode, true);
  publish("wallportal/presence", state.presence ? "PRESENT" : "AWAY", true);
  publish("wallportal/last_touch_epoch", String(state.last_touch), true);
  publish("wallportal/idle_seconds", String(state.idle_seconds), true);
  for (const d of devices.values()) {
    if (d.type === "wfrac") {
      publish(
        `wallportal/aircon/${d.id}`,
        JSON.stringify({
          on: d.on,
          mode: d.ac_mode,
          preset_temp_c: d.preset_temp_c,
          indoor_temp_c: d.indoor_temp_c,
          outdoor_temp_c: d.outdoor_temp_c,
          fan: d.fan,
          available: d.available,
        }),
        true,
      );
    }
    if (!d.state_topic) continue;
    if (d.type === "wfrac") continue; // poll is authoritative; MQTT state ignored
    if (d.type === "climate") publish(d.state_topic, String(d.value), true);
    else
      publish(
        d.state_topic,
        d.on ? d.payload_on || "ON" : d.payload_off || "OFF",
        true,
      );
  }
  // Retained per-light JSON for external clients (glowfish menu-bar app +
  // widget): one topic per LIFX device, self-describing (command topic +
  // payloads) so clients can control lights without reading portal.json.
  for (const d of devices.values()) {
    if (d.type !== "lifx") continue;
    publish(
      `wallportal/light/${d.id}`,
      JSON.stringify({
        id: d.id,
        name: d.name,
        type: d.type,
        on: d.on,
        brightness_pct: d.brightness_pct,
        kelvin: d.kelvin,
        hue: d.hue,
        saturation_pct: d.saturation_pct,
        available: d.available,
        command_topic: d.command_topic || "",
        payload_on: d.payload_on || "ON",
        payload_off: d.payload_off || "OFF",
      }),
      true,
    );
  }
  if (reason) publish("wallportal/activity", reason);
}

// ------------------------------------------------------------- LIFX LAN client
// Mirrors lifx-cli packet.ts/client.ts: UDP 56700, GetColor 101 -> LightState 107,
// SetLightPower 117 / SetColor 102 with ack_required (expect Acknowledgement 45).
const LIFX_PORT = 56700;
const LIFX_SOURCE = 2 + Math.floor(Math.random() * 0x7fffffff);
const lifxSeq = new Map<string, number>();
let lifxSock: dgram.Socket | null = null;
const lifxPending = new Map<
  string,
  {
    resolve: (p: LifxPacket) => void;
    reject: (e: Error) => void;
    timer: ReturnType<typeof setTimeout>;
    expect?: number;
    sequence: number;
  }
>();
const lifxCollectors = new Set<(p: LifxPacket, addr: string) => void>();

interface LifxPacket {
  type: number;
  payload: Buffer;
  source: number;
  sequence: number;
  serial: string | null;
}

function lifxEncode(
  type: number,
  payload: Buffer,
  serial: string | null,
  sequence: number,
  tagged = false,
  ack = false,
): Buffer {
  const buf = Buffer.alloc(36 + payload.length);
  buf.writeUInt16LE(buf.length, 0);
  buf.writeUInt16LE(1024 | (1 << 12) | ((tagged ? 1 : 0) << 13), 2);
  buf.writeUInt32LE(LIFX_SOURCE >>> 0, 4);
  if (serial) Buffer.from(serial, "hex").copy(buf, 8, 0, 6);
  buf[22] = ack ? 2 : 0;
  buf[23] = sequence & 0xff;
  buf.writeUInt16LE(type, 32);
  payload.copy(buf, 36);
  return buf;
}
function lifxDecode(data: Buffer): LifxPacket | null {
  if (data.length < 36) return null;
  const size = data.readUInt16LE(0);
  if (size < 36 || size > data.length) return null;
  const proto = data.readUInt16LE(2);
  if ((proto & 0x0fff) !== 1024 || ((proto >> 12) & 1) !== 1) return null;
  const serialHex = data.subarray(8, 14).toString("hex");
  return {
    type: data.readUInt16LE(32),
    payload: data.subarray(36, size),
    source: data.readUInt32LE(4),
    sequence: data[23],
    serial: /^0+$/.test(serialHex) ? null : serialHex,
  };
}
function lifxSocket(): dgram.Socket {
  if (!lifxSock) {
    lifxSock = dgram.createSocket("udp4");
    lifxSock.on("error", () => {});
    lifxSock.on("message", (msg: Buffer, rinfo: dgram.RemoteInfo) => {
      const pkt = lifxDecode(msg);
      if (!pkt || pkt.source !== LIFX_SOURCE) return;
      for (const c of [...lifxCollectors]) {
        try {
          c(pkt, rinfo.address);
        } catch {}
      }
      for (const [key, p] of [...lifxPending]) {
        if (
          p.sequence === pkt.sequence &&
          (p.expect === undefined || p.expect === pkt.type)
        ) {
          lifxPending.delete(key);
          clearTimeout(p.timer);
          p.resolve(pkt);
          break;
        }
      }
    });
    lifxSock.bind(0);
  }
  return lifxSock;
}
function lifxNextSeq(key: string): number {
  const next = ((lifxSeq.get(key) ?? 0) + 1) & 0xff;
  lifxSeq.set(key, next);
  return next;
}
async function lifxRequest(
  ip: string,
  serial: string | null,
  type: number,
  payload: Buffer = Buffer.alloc(0),
  expect?: number,
  timeoutMs = 1200,
  retries = 1,
  ack = false,
  tagged = false,
): Promise<LifxPacket> {
  const sock = lifxSocket();
  const sequence = lifxNextSeq(serial || ip);
  const buf = lifxEncode(type, payload, serial, sequence, tagged, ack);
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await new Promise<LifxPacket>((resolve, reject) => {
        const key = `${ip}:${sequence}:${Math.random()}`;
        const timer = setTimeout(() => {
          lifxPending.delete(key);
          reject(new Error(`timeout waiting for ${ip}`));
        }, timeoutMs);
        lifxPending.set(key, { resolve, reject, timer, expect, sequence });
        sock.send(buf, LIFX_PORT, ip, (err?: Error | null) => {
          if (err) {
            const p = lifxPending.get(key);
            if (p) {
              lifxPending.delete(key);
              clearTimeout(p.timer);
              reject(err);
            }
          }
        });
      });
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e));
    }
  }
  throw lastErr || new Error("lifx request failed");
}

interface LifxState {
  on: boolean;
  hue: number;
  saturation_pct: number;
  brightness_pct: number;
  kelvin: number;
  label: string;
}
async function lifxGetState(dev: Device): Promise<LifxState> {
  const r = await lifxRequest(
    dev.ip!,
    dev.serial || null,
    101,
    Buffer.alloc(0),
    107,
  );
  const p = r.payload;
  const hueRaw = p.readUInt16LE(0),
    satRaw = p.readUInt16LE(2),
    brightRaw = p.readUInt16LE(4),
    kelvin = p.readUInt16LE(6);
  const power = p.readUInt16LE(10);
  const label = p.subarray(12, 44).toString().split("\0")[0];
  return {
    on: power > 0,
    hue: Math.round((hueRaw * 360) / 0x10000),
    saturation_pct: Math.round((satRaw / 0xffff) * 100),
    brightness_pct: Math.round((brightRaw / 0xffff) * 100),
    kelvin,
    label,
  };
}
async function lifxSet(
  dev: Device,
  type: number,
  payload: Buffer,
): Promise<boolean> {
  if (DEMO) return true; // virtual device: ack without touching the network
  try {
    await lifxRequest(
      dev.ip!,
      dev.serial || null,
      type,
      payload,
      45,
      800,
      2,
      true,
    );
    return true;
  } catch {
    return false;
  }
}
async function lifxSetPower(
  dev: Device,
  on: boolean,
  durationMs = 400,
): Promise<boolean> {
  const payload = Buffer.alloc(6);
  payload.writeUInt16LE(on ? 0xffff : 0, 0);
  payload.writeUInt32LE(Math.max(0, Math.round(durationMs)), 2);
  const ack = await lifxSet(dev, 117, payload);
  logEvent(`lifx ${dev.name} power -> ${on ? "ON" : "OFF"} (ack=${ack})`);
  return ack;
}
async function lifxSetColor(
  dev: Device,
  hueDeg: number,
  satPct: number,
  brightPct: number,
  kelvin: number,
  durationMs = 400,
): Promise<boolean> {
  const pct = (v: number) =>
    Math.round((Math.max(0, Math.min(100, Number(v))) / 100) * 0xffff);
  const payload = Buffer.alloc(13);
  payload.writeUInt16LE(
    Math.round(((Number(hueDeg) % 360) / 360) * 0x10000) % 0x10000,
    1,
  );
  payload.writeUInt16LE(pct(satPct), 3);
  payload.writeUInt16LE(pct(brightPct), 5);
  payload.writeUInt16LE(Math.round(Number(kelvin)), 7);
  payload.writeUInt32LE(Math.max(0, Math.round(durationMs)), 9);
  const ack = await lifxSet(dev, 102, payload);
  logEvent(
    `lifx ${dev.name} color -> h=${hueDeg} s=${satPct} b=${brightPct} k=${kelvin} (ack=${ack})`,
  );
  return ack;
}
async function lifxScan(cidr: string): Promise<void> {
  const hosts: string[] = [];
  try {
    const m = cidr.match(/^(\d{1,3}\.){3}\d{1,3}\/(\d{1,2})$/);
    if (!m) throw new Error("bad cidr");
    const prefix = Number(m[2]);
    if (prefix < 24 || prefix > 32) throw new Error("cidr too large");
    const parts = cidr.split("/")[0].split(".").map(Number);
    const base =
      ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
    const network = (base & ((0xffffffff << (32 - prefix)) >>> 0)) >>> 0;
    const count = 1 << (32 - prefix);
    for (let i = 1; i < count - 1; i++) {
      const v = (network + i) >>> 0;
      hosts.push(
        `${(v >>> 24) & 255}.${(v >>> 16) & 255}.${(v >>> 8) & 255}.${v & 255}`,
      );
    }
  } catch (e) {
    logEvent(`lifx scan skipped (${cidr}): ${e}`);
    return;
  }
  const found = new Map<string, string>();
  const collector = (pkt: LifxPacket, addr: string) => {
    if (pkt.type === 3 && pkt.serial && pkt.serial !== "000000000000")
      found.set(pkt.serial, addr);
  };
  lifxCollectors.add(collector);
  const sock = lifxSocket();
  for (const ip of hosts) {
    const seq = lifxNextSeq(`discover:${ip}`);
    try {
      sock.send(lifxEncode(2, Buffer.alloc(0), null, seq, true), LIFX_PORT, ip);
    } catch {}
  }
  await new Promise((r) => setTimeout(r, 4000));
  lifxCollectors.delete(collector);
  for (const d of devices.values()) {
    if (
      d.type === "lifx" &&
      d.serial &&
      found.has(d.serial) &&
      found.get(d.serial) !== d.ip
    ) {
      logEvent(`lifx ${d.name} ip ${d.ip} -> ${found.get(d.serial)} (scan)`);
      d.ip = found.get(d.serial);
    }
  }
  logEvent(`lifx scan ${cidr}: ${found.size} device(s) answered`);
}
async function lifxPollLoop(): Promise<void> {
  if (DEMO) {
    // Seed plausible virtual state once; /api/light + /api/lifx update it in
    // memory (lifxSet is a no-op ack in demo mode).
    for (const dev of [...devices.values()].filter((d) => d.type === "lifx")) {
      dev.available = true;
      dev.brightness_pct = dev.brightness_pct ?? 60;
      dev.kelvin = dev.kelvin ?? 2700;
      dev.hue = dev.hue ?? 0;
      dev.saturation_pct = dev.saturation_pct ?? 100;
    }
    logEvent("demo mode: virtual LIFX devices seeded (no network)");
    return;
  }
  const cfg = CONFIG.lifx || {};
  if (cfg.scan_cidr) await lifxScan(cfg.scan_cidr);
  const pollS = Number(cfg.poll_seconds || 20);
  for (;;) {
    let anyChanged = false;
    for (const dev of [...devices.values()].filter((d) => d.type === "lifx")) {
      try {
        const st = await lifxGetState(dev);
        let changed = false;
        for (const k of [
          "on",
          "brightness_pct",
          "kelvin",
          "hue",
          "saturation_pct",
        ] as const) {
          if ((dev as any)[k] !== st[k]) changed = true;
          (dev as any)[k] = st[k];
        }
        if (!dev.available) {
          dev.available = true;
          changed = true;
        }
        dev.label = st.label;
        if (changed) {
          state.version++;
          logEvent(
            `lifx ${dev.name}: ${st.on ? "ON" : "OFF"} ${st.brightness_pct}% ${st.kelvin}K`,
          );
          anyChanged = true;
        }
      } catch (e) {
        if (dev.available) {
          logEvent(`lifx ${dev.name} unreachable (${e})`);
          anyChanged = true;
        }
        dev.available = false;
      }
    }
    if (anyChanged) publishAllState("lifx-poll");
    await new Promise((r) => setTimeout(r, pollS * 1000));
  }
}

// ------------------------------------------------------- WF-RAC aircon client
// Mitsubishi WF-RAC WLAN modules ("beaver", Smart M-Air): HTTP JSON on
// :51443 from the portal host's LAN — same shape as LIFX above, protocol core
// vendored in wfrac.ts (extracted from wfrac-cli). Polls each unit for live
// indoor/outdoor temps + mode/setpoint/fan; writes via /api/wfrac are
// verified by the module's read-back (setState re-reads after writing).
const wfracClient = new WfracClient();
const wfracLocks = new Map<string, Promise<unknown>>();

interface WfracLive {
  operation: boolean;
  mode: string;
  presetTempC: number;
  indoorTempC: number | null;
  outdoorTempC: number | null;
  fan: string;
  compressorDemand?: boolean | null;
  errorCode?: number | null;
}

/** Fold a live status read into the device record. Returns true if changed. */
function applyWfracStatus(dev: Device, st: WfracLive): boolean {
  const before = [
    dev.on,
    dev.ac_mode,
    dev.preset_temp_c,
    dev.indoor_temp_c,
    dev.outdoor_temp_c,
    dev.fan,
    dev.available,
  ];
  dev.on = st.operation;
  dev.ac_mode = st.mode;
  dev.preset_temp_c = st.presetTempC;
  dev.indoor_temp_c = st.indoorTempC;
  dev.outdoor_temp_c = st.outdoorTempC;
  dev.fan = st.fan;
  dev.compressor_demand = st.compressorDemand ?? null;
  dev.error_code = st.errorCode ?? null;
  dev.value = st.indoorTempC ?? st.presetTempC; // generic temp displays
  dev.available = true;
  const after = [
    dev.on,
    dev.ac_mode,
    dev.preset_temp_c,
    dev.indoor_temp_c,
    dev.outdoor_temp_c,
    dev.fan,
    dev.available,
  ];
  return before.some((v, i) => v !== after[i]);
}

/**
 * Write changes to a unit and fold the verified read-back into state.
 * Writes to the same unit are serialized (the module is single-threaded and
 * takes a ~60s write-lock per successful write).
 */
async function wfracApply(dev: Device, changes: StateChanges): Promise<void> {
  if (DEMO) {
    // Virtual unit: mutate memory only, no network.
    if (changes.operation !== undefined) dev.on = changes.operation;
    if (changes.mode) dev.ac_mode = changes.mode;
    if (changes.presetTempC !== undefined)
      dev.preset_temp_c = changes.presetTempC;
    if (changes.fan) dev.fan = changes.fan;
    dev.available = true;
    return;
  }
  if (!dev.ip) throw new Error(`${dev.name}: no ip in portal.json`);
  const run = async () => {
    const st: WfracStatus = await wfracClient.setState(
      dev.ip!,
      changes,
      dev.aircon_id,
    );
    applyWfracStatus(dev, st);
  };
  const prev = wfracLocks.get(dev.id) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(run);
  wfracLocks.set(
    dev.id,
    next.catch(() => {}),
  );
  await next;
}

// ------------------------------------------------- per-device power timers
// One-shot "turn X on/off in N minutes" per device, server-side so reloads
// and remote changes can't lose them. Persisted with settings; a manual
// power command for the device cancels its pending timer.
function clearDeviceTimer(id: string): void {
  const timers = settings.device_timers || (settings.device_timers = {});
  if (!timers[id]) return;
  delete timers[id];
  saveSettings();
  state.version++;
  logEvent(`device timer cleared: ${id}`);
}
async function applyDevicePower(dev: Device, on: boolean): Promise<boolean> {
  if (dev.type === "lifx") {
    const ack = await lifxSetPower(dev, on, 400);
    if (ack) dev.on = on;
    return ack;
  }
  if (dev.type === "wfrac") {
    await wfracApply(dev, { operation: on });
    return true;
  }
  if (dev.command_topic) {
    dev.on = on;
    return publish(
      dev.command_topic,
      on ? dev.payload_on || "ON" : dev.payload_off || "OFF",
    );
  }
  return false;
}
async function deviceTimerTick(): Promise<void> {
  const now = Date.now();
  const timers = settings.device_timers || {};
  for (const [id, t] of Object.entries(timers)) {
    if (!t || typeof t.at !== "number" || t.at > now) continue;
    delete timers[id];
    saveSettings();
    const dev = devices.get(id);
    if (!dev) continue;
    try {
      const ok = await applyDevicePower(dev, !!t.on);
      logEvent(
        `device timer: ${dev.name} -> ${t.on ? "ON" : "OFF"} (${ok ? "ok" : "failed"})`,
      );
    } catch (e) {
      logEvent(
        `device timer: ${dev.name} -> ${t.on ? "ON" : "OFF"} FAILED — ${e}`,
      );
    }
    state.version++;
    publishAllState("device-timer");
  }
}

async function wfracPollLoop(): Promise<void> {
  const units = [...devices.values()].filter((d) => d.type === "wfrac");
  if (!units.length) return;
  if (DEMO) {
    // Seed plausible virtual state once; /api/wfrac updates it in memory.
    for (const dev of units) {
      applyWfracStatus(dev, {
        operation: dev.on,
        mode: "cool",
        presetTempC: 24,
        indoorTempC: 25.5,
        outdoorTempC: 31,
        fan: "auto",
        compressorDemand: dev.on,
        errorCode: 0,
      });
    }
    logEvent("demo mode: virtual WF-RAC aircons seeded (no network)");
    return;
  }
  const pollS = Math.max(10, Number(CONFIG.wfrac?.poll_seconds || 30));
  for (;;) {
    for (const dev of units) {
      try {
        const st = await wfracClient.status(dev.ip!, dev.aircon_id);
        if (applyWfracStatus(dev, st)) {
          state.version++;
          logEvent(
            `wfrac ${dev.name}: ${st.operation ? "ON" : "OFF"} ${st.mode} set ${st.presetTempC}°C in ${st.indoorTempC}°C out ${st.outdoorTempC}°C fan ${st.fan}`,
          );
          publishAllState("wfrac-poll");
        }
      } catch (e) {
        if (dev.available)
          logEvent(`wfrac ${dev.name} unreachable (${dev.ip}:51443) — ${e}`);
        if (dev.available !== false) {
          dev.available = false;
          state.version++;
        }
      }
    }
    await new Promise((r) => setTimeout(r, pollS * 1000));
  }
}

// ------------------------------------------------------------- state machine
function setModeLocked(newMode: string, why: string): boolean {
  if (state.mode !== newMode) {
    state.mode = newMode;
    state.mode_since = Math.floor(Date.now() / 1000);
    state.version++;
    logEvent(`mode -> ${newMode} (${why})`);
    return true;
  }
  return false;
}
function evaluate(): boolean {
  const now = Math.floor(Date.now() / 1000);
  if (state.manual_off) return setModeLocked("off", "manual night/off");
  if (state.mode === "dashboard" && now - state.last_touch > state.idle_seconds)
    return setModeLocked("art", `idle > ${state.idle_seconds}s`);
  if (
    state.mode === "art" &&
    PRESENCE_ENABLED &&
    !state.presence &&
    now - state.mode_since > state.idle_seconds
  )
    return setModeLocked("off", "no presence");
  if (PRESENCE_ENABLED && state.mode === "off" && state.presence)
    return setModeLocked("art", "presence");
  return false;
}
setInterval(() => {
  if (evaluate()) {
    publish("wallportal/mode", state.mode, true);
    publish("wallportal/activity", "mode-change");
  }
}, 1000);

function applyPresence(present: boolean, source: string): void {
  if (state.presence !== present) {
    state.presence = present;
    state.presence_since = Math.floor(Date.now() / 1000);
    state.version++;
    logEvent(`presence ${present ? "ON" : "OFF"} (${source})`);
  }
  if (present) state.manual_off = false;
  const changed = evaluate();
  publish("wallportal/presence", present ? "PRESENT" : "AWAY", true);
  if (changed) publish("wallportal/mode", state.mode, true);
}

function onMqttMessage(topic: string, payloadRaw: string): void {
  const p = payloadRaw.trim();
  for (const r of CONFIG.rules || []) {
    if (!PRESENCE_ENABLED && r.trigger_topic === CONFIG.presence_topic)
      continue;
    if (r.trigger_topic === topic && p === String(r.trigger_payload).trim()) {
      if (publish(r.publish_topic, String(r.payload))) {
        logEvent(
          `rule '${r.name || ""}' fired: ${r.publish_topic} <- ${r.payload}`,
        );
        for (const d of devices.values()) {
          if (d.command_topic === r.publish_topic && d.type !== "climate") {
            d.on = String(r.payload) === d.payload_on;
            state.version++;
          }
        }
      }
    }
  }
  if (PRESENCE_ENABLED && topic === CONFIG.presence_topic) {
    applyPresence(
      ["PRESENT", "ON", "TRUE", "1", "OCCUPIED", "HOME"].includes(
        p.toUpperCase(),
      ),
      "mqtt",
    );
    return;
  }
  for (const d of devices.values()) {
    if (d.type === "lifx" && d.command_topic === topic) {
      const want = p === d.payload_on;
      d.on = want;
      state.version++;
      logEvent(`lifx ${d.name} MQTT command -> ${want ? "ON" : "OFF"}`);
      void lifxSetPower(d, want, 400);
      return;
    }
  }
  for (const d of devices.values()) {
    if (d.state_topic === topic) {
      if (d.type === "climate") {
        const v = Number(p);
        if (!Number.isNaN(v)) d.value = v;
      } else if (d.type === "wfrac") {
        // WF-RAC state comes from polling the unit, never MQTT.
      } else d.on = p === d.payload_on;
      state.version++;
      logEvent(`device ${d.id} state <- ${p} (${topic})`);
    }
  }
  for (const s of sensors.values()) {
    if (s.state_topic === topic) {
      s.value = p;
      state.version++;
      logEvent(`sensor ${s.id} <- ${p}`);
    }
  }
}

// ---------------------------------------------------------------- weather/news
const fetchWeather = createWeatherFetcher(
  weather,
  () => settings.weather_location,
  logEvent,
);
setInterval(() => {
  void fetchWeather();
}, 900_000);

function stripTags(s: string): string {
  return s
    .replace(/<!\[CDATA\[|\]\]>/g, "")
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) =>
      String.fromCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .trim();
}
function rssItems(xml: string, feedLabel: string): any[] {
  const blocks = xml
    .split(/<item[\s>]/)
    .slice(1)
    .map((b) => b.split("</item>")[0]);
  const entBlocks = blocks.length
    ? blocks
    : xml
        .split(/<entry[\s>]/)
        .slice(1)
        .map((b) => b.split("</entry>")[0]);
  const grab = (b: string, tag: string) => {
    const m = b.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`));
    return m ? stripTags(m[1]) : "";
  };
  const out: any[] = [];
  for (const b of entBlocks) {
    const title = grab(b, "title");
    if (!title) continue;
    out.push({
      feed: feedLabel,
      title,
      published: grab(b, "pubDate") || grab(b, "published"),
      link: grab(b, "link"),
    });
  }
  return out;
}
async function fetchNews(): Promise<void> {
  const cfg = CONFIG.news || {};
  const perFeed: any[][] = [];
  for (const feed of settings.news_feeds?.length
    ? settings.news_feeds
    : cfg.feeds || []) {
    try {
      const xml = await (
        await fetch(feed.url, { headers: { "User-Agent": "wallportal/1.0" } })
      ).text();
      perFeed.push(rssItems(xml, feed.label));
    } catch (e) {
      logEvent(`news fetch failed (${feed.label}): ${e}`);
    }
  }
  const max = Number(cfg.max_items || 14);
  const items: any[] = [];
  let idx = 0;
  for (;;) {
    let progressed = false;
    for (const list of perFeed) {
      if (idx < list.length && items.length < max) {
        items.push(list[idx]);
        progressed = true;
      }
    }
    if (!progressed) break;
    idx++;
  }
  if (items.length) {
    newsState.items = items;
    newsState.fetched = Date.now() / 1000;
    logEvent(`news: ${items.length} headlines cached`);
  }
}
setInterval(
  () => {
    void fetchNews();
  },
  Number((CONFIG.news || {}).refresh_seconds || 1800) * 1000,
);

// ----------------------------------------------------------------------- immich
async function immichItems(force = false): Promise<any[]> {
  const cfg = CONFIG.immich || {};
  if (!cfg.enabled || !cfg.base_url) return [];
  const now = Date.now() / 1000;
  if (!force && immichCache.items.length && now - immichCache.fetched < 600)
    return immichCache.items;
  const key = process.env.IMMICH_API_KEY || "";
  if (!key) {
    logEvent("immich enabled but IMMICH_API_KEY is not set");
    return [];
  }
  try {
    const res = await fetch(
      `${cfg.base_url.replace(/\/$/, "")}/api/assets/random?count=${Number(cfg.count || 5)}`,
      { headers: { "x-api-key": key, Accept: "application/json" } },
    );
    const assets: any[] = await res.json();
    immichCache.items = assets
      .filter((a) => a?.id)
      .map((a) => ({
        url: `/art/immich/${a.id}`,
        source: "immich",
        label: `immich ${String(a.id).slice(0, 8)}`,
      }));
    immichCache.fetched = now;
    logEvent(`immich: fetched ${immichCache.items.length} random assets`);
    return immichCache.items;
  } catch (e) {
    logEvent(`immich fetch failed: ${e}`);
    return immichCache.items;
  }
}

// ------------------------------------------------------------- online art sources
let onlineInflight: Promise<any[]> | null = null;
let proxyCacheWrites = 0;
const proxyUrl = (src: string) => `/art/proxy?u=${encodeURIComponent(src)}`;
const randInt = (min: number, max: number) =>
  Math.floor(Math.random() * (max - min + 1)) + min;
const randToken = () => randomUUID().replace(/-/g, "").slice(0, 12);
function sampleRandom<T>(arr: T[], n: number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
}
async function fetchJson(
  url: string,
  headers: Record<string, string> = {},
): Promise<any> {
  const res = await fetch(url, {
    headers: { "User-Agent": "wallportal/1.0", ...headers },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url.slice(0, 80)}`);
  const j = await res.json();
  // Several APIs report failures as HTTP 200 + an error payload (Wikimedia
  // CirrusSearch "too busy", rate limits); surface those instead of silently
  // returning an empty batch.
  if (j?.error)
    throw new Error(
      `API ${j.error.code || "error"}: ${String(j.error.info || "").slice(0, 120)}`,
    );
  return j;
}
// Online sources are effectively endless (Wallhaven alone lists ~35k
// matches for the default query), so instead of caching one fixed batch for
// an hour and cycling it forever, every fetch draws a NEW random slice:
// random Picsum list pages, random Wikimedia search offset, fresh Wallhaven
// random seed, random page on the keyed providers. Slices accumulate in the
// art reservoir below (see topUpArtReservoir); concurrent callers share one
// in-flight fetch.
async function fetchOnlineBatch(): Promise<any[]> {
  if (onlineInflight) return onlineInflight;
  onlineInflight = onlineArtItemsInner().finally(() => {
    onlineInflight = null;
  });
  return onlineInflight;
}
async function onlineArtItemsInner(): Promise<any[]> {
  const cfg = settings.art_online;
  if (!cfg.enabled || !cfg.providers.length) return [];
  const fetchText = async (url: string): Promise<string> => {
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 wallportal/1.0" },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return res.text();
  };
  const jobs: { name: string; p: Promise<any[]> }[] = [];
  const add = (name: string, p: Promise<any[]>) => jobs.push({ name, p });
  if (cfg.providers.includes("picsum")) {
    // Random page of the 1084-photo Picsum list (landscape, >=1920 wide
    // originals), served by stable /id/{id}/1920/1080 URLs so seen-history
    // keys stay valid across batches.
    for (const _page of [1, 2]) {
      add(
        "picsum",
        fetchJson(
          `https://picsum.photos/v2/list?page=${randInt(1, 10)}&limit=100`,
        ).then((j: any) =>
          (Array.isArray(j) ? j : [])
            .filter(
              (p: any) =>
                p?.id !== undefined &&
                (p.width || 0) >= (p.height || 0) &&
                (p.width || 0) >= 1920,
            )
            .map((p: any) => ({
              url: proxyUrl(`https://picsum.photos/id/${p.id}/1920/1080`),
              source: "picsum",
              label: `picsum: ${String(p.author || p.id).slice(0, 60)}`,
            })),
        ),
      );
    }
  }
  if (cfg.providers.includes("wikimedia")) {
    const q = encodeURIComponent(`${cfg.queries.wikimedia} filetype:bitmap`);
    const wmFetch = async (): Promise<any[]> => {
      const j: any = await fetchJson(
        `https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrsearch=${q}` +
          `&gsrnamespace=6&gsrlimit=50&gsroffset=${randInt(0, 5000)}` +
          `&prop=imageinfo&iiprop=url|size|mime&iiurlwidth=1920`,
      );
      return Object.values<any>(j?.query?.pages || {})
        .filter((pg) => {
          const ii = pg.imageinfo?.[0];
          return (
            ii?.thumburl &&
            (ii.width || 0) >= 1600 &&
            (ii.width || 0) > (ii.height || 0) &&
            ["image/jpeg", "image/png", "image/webp"].includes(ii.mime || "")
          );
        })
        .map((pg: any) => ({
          url: proxyUrl(pg.imageinfo[0].thumburl),
          source: "wikimedia",
          label: `wikimedia: ${String(pg.title || "")
            .replace(/^File:/, "")
            .slice(0, 60)}`,
        }));
    };
    // Commons search intermittently answers "too busy" / 429; one retry
    // with a fresh offset usually lands, and other providers cover a miss.
    add(
      "wikimedia",
      wmFetch().catch(async (e) => {
        if (!/cirrussearch-too-busy|429/.test(String(e))) throw e;
        await new Promise((r) => setTimeout(r, 1200));
        return wmFetch();
      }),
    );
  }
  if (cfg.providers.includes("wallhaven")) {
    const q = encodeURIComponent(cfg.queries.wallhaven);
    // A fresh random seed per batch re-shuffles the whole matching set
    // (tens of thousands), so page 1+2 rarely repeats a previous batch.
    const seed = randToken();
    for (const page of [1, 2, 3]) {
      add(
        "wallhaven",
        fetchJson(
          `https://wallhaven.cc/api/v1/search?q=${q}&categories=100&purity=100&atleast=1920x1080&sorting=random&seed=${seed}&page=${page}`,
        ).then((j: any) =>
          (j.data || []).map((w: any) => ({
            url: proxyUrl(w.path),
            source: "wallhaven",
            label: `wallhaven: ${w.id || ""}`,
          })),
        ),
      );
    }
  }
  if (cfg.providers.includes("openverse")) {
    const q = encodeURIComponent(cfg.queries.openverse);
    add(
      "openverse",
      fetchJson(
        `https://api.openverse.org/v1/images/?q=${q}&page_size=20&page=${randInt(1, 12)}&fields=id,title,url,width,height`,
      ).then((j: any) =>
        (j.results || [])
          .filter((r: any) => r.url && (r.width || 0) >= 1600)
          .map((r: any) => ({
            url: proxyUrl(r.url),
            source: "openverse",
            label: `openverse: ${String(r.title || "untitled").slice(0, 60)}`,
          })),
      ),
    );
  }
  if (cfg.providers.includes("unsplash") && cfg.api_keys.unsplash) {
    const q = encodeURIComponent(cfg.queries.unsplash);
    add(
      "unsplash",
      fetchJson(
        `https://api.unsplash.com/search/photos?query=${q}&orientation=landscape&per_page=20&page=${randInt(1, 20)}&order_by=relevant`,
        { Authorization: `Client-ID ${cfg.api_keys.unsplash}` },
      ).then((j: any) =>
        (j.results || []).map((r: any) => ({
          url: proxyUrl(
            `${r.urls.raw}${r.urls.raw.includes("?") ? "&" : "?"}w=1920&q=80&fit=crop&fm=jpg`,
          ),
          source: "unsplash",
          label: `unsplash: ${String(r.alt_description || r.description || "nature").slice(0, 60)}`,
        })),
      ),
    );
  }
  if (cfg.providers.includes("pexels") && cfg.api_keys.pexels) {
    const q = encodeURIComponent(cfg.queries.pexels);
    add(
      "pexels",
      fetchJson(
        `https://api.pexels.com/v1/search?query=${q}&orientation=landscape&per_page=20&page=${randInt(1, 10)}&size=large`,
        { Authorization: cfg.api_keys.pexels },
      ).then((j: any) =>
        (j.photos || [])
          .map((r: any) => ({
            url: proxyUrl(r.src?.large2x || r.src?.large || ""),
            source: "pexels",
            label: `pexels: ${String(r.alt || "nature").slice(0, 60)}`,
          }))
          .filter((x: any) => x.url.includes("/art/proxy")),
      ),
    );
  }
  if (cfg.providers.includes("pixabay") && cfg.api_keys.pixabay) {
    const q = encodeURIComponent(cfg.queries.pixabay);
    add(
      "pixabay",
      fetchJson(
        `https://pixabay.com/api/?key=${cfg.api_keys.pixabay}&q=${q}&image_type=photo&orientation=horizontal&min_width=1920&per_page=20&page=${randInt(1, 20)}`,
      ).then((j: any) =>
        (j.hits || [])
          .map((r: any) => ({
            url: proxyUrl(r.largeImageURL || r.webformatURL || ""),
            source: "pixabay",
            label: `pixabay: ${String(r.tags || "nature").slice(0, 60)}`,
          }))
          .filter((x: any) => x.url.includes("/art/proxy")),
      ),
    );
  }
  if (cfg.providers.includes("wallpaperaccess")) {
    add(
      "wallpaperaccess",
      fetchText("https://wallpaperaccess.com/nature-art").then((html) =>
        sampleRandom(
          [
            ...new Set(
              html.match(/https:\/\/wallpaperaccess\.com\/full\/\d+\.jpg/g) ||
                [],
            ),
          ],
          40,
        ).map((u, i) => ({
          url: proxyUrl(u),
          source: "wallpaperaccess",
          label: `wallpaperaccess: nature #${i + 1}`,
        })),
      ),
    );
  }
  if (cfg.providers.includes("wallpaperscom")) {
    add(
      "wallpaperscom",
      fetchText("https://wallpapers.com/nature").then((html) =>
        sampleRandom(
          [
            ...new Set(
              [
                ...html.matchAll(/\/images\/thumbnail\/([a-z0-9-]+)\.jpg/gi),
              ].map((m) => m[1]),
            ),
          ],
          60,
        ).map((slug) => ({
          url: proxyUrl(`https://wallpapers.com/images/hd/${slug}.jpg`),
          source: "wallpaperscom",
          label: `wallpaperscom: ${slug}`,
        })),
      ),
    );
  }
  const settled = await Promise.allSettled(jobs.map((j) => j.p));
  const items: any[] = [];
  settled.forEach((r, i) => {
    if (r.status === "fulfilled") items.push(...r.value);
    else logEvent(`online art (${jobs[i].name}) failed: ${r.reason}`);
  });
  // Dedupe overlapping random slices (same URL from two jobs/pages).
  const seenUrls = new Set<string>();
  const deduped = items.filter((it: any) => {
    if (!it?.url || seenUrls.has(it.url)) return false;
    seenUrls.add(it.url);
    return true;
  });
  // Interleave providers so the slideshow mixes sources instead of blocking by provider.
  const interleaved: any[] = [];
  const buckets = new Map<string, any[]>();
  for (const it of deduped) {
    const key = String(it.source || it.label).split(":")[0];
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(it);
  }
  let progressed = true;
  while (interleaved.length < deduped.length && progressed) {
    progressed = false;
    for (const b of buckets.values()) {
      const n = b.shift();
      if (n) {
        interleaved.push(n);
        progressed = true;
      }
    }
  }
  logEvent(`online art batch: ${interleaved.length} items`);
  return interleaved;
}

// ------------------------------------------------------- art reservoir
// Online artwork accumulates here: batches of fresh random slices are
// merged into a persisted reservoir (beside settings/history, i.e. on the
// PVC), and a background loop keeps it topped up to RESERVOIR_TARGET unseen
// pieces. /api/artlist serves reservoir pieces + local/Immich, so the panel
// draws from thousands of pieces and repeats essentially never happen
// (seen pieces are pruned from the reservoir; seen-history stops them
// being re-drawn). First fill is async: artlist awaits only a minimum,
// the background loop continues to target afterwards.
const ART_RESERVOIR_FILE =
  process.env.PORTAL_ART_RESERVOIR_FILE ||
  nodePath.join(nodePath.dirname(SETTINGS_FILE), "portal-art-reservoir.json");
const RESERVOIR_MAX = 6000;
const RESERVOIR_TARGET_UNSEEN = 3000;
const RESERVOIR_MIN_UNSEEN = 600;
let artReservoir: any[] = [];
try {
  if (existsSync(ART_RESERVOIR_FILE)) {
    const j = JSON.parse(readFileSync(ART_RESERVOIR_FILE, "utf8"));
    if (Array.isArray(j))
      artReservoir = j
        .filter(
          (x: any) =>
            x &&
            typeof x.url === "string" &&
            x.url.startsWith("/art/proxy?u=") &&
            typeof x.source === "string",
        )
        .map((x: any) => ({
          url: x.url,
          source: x.source,
          label: String(x.label || x.source),
        }))
        .slice(-RESERVOIR_MAX);
  }
} catch {
  artReservoir = [];
}
const artReservoirUrls = new Set(artReservoir.map((it: any) => it.url));
function saveArtReservoir(): void {
  try {
    writeFileSync(ART_RESERVOIR_FILE + ".tmp", JSON.stringify(artReservoir));
    renameSync(ART_RESERVOIR_FILE + ".tmp", ART_RESERVOIR_FILE);
  } catch (e) {
    logEvent(`art reservoir persistence unavailable: ${e}`);
  }
}
function reservoirUnseenCount(): number {
  let n = 0;
  for (const it of artReservoir) if (!artHistorySet.has(it.url)) n++;
  return n;
}
function reservoirItems(): any[] {
  const cfg = settings.art_online;
  if (!cfg.enabled) return [];
  const favSet = new Set(settings.art_favourites);
  const all = artReservoir.filter(
    (it: any) =>
      cfg.providers.includes(it.source) &&
      (!artHistorySet.has(it.url) || favSet.has(it.url)),
  );
  // Cap the wire payload: a random slice is plenty for the panel's
  // in-memory pool (the full reserve stays server-side; replenish merges
  // fresh slices). Favourites are always included.
  const CAP = 1600;
  if (all.length <= CAP) return all;
  const favs = all.filter((it: any) => favSet.has(it.url));
  const rest = all.filter((it: any) => !favSet.has(it.url));
  return [...favs, ...sampleRandom(rest, Math.max(0, CAP - favs.length))];
}
let reservoirTopupInflight: Promise<number> | null = null;
async function topUpArtReservoir(
  minUnseen = RESERVOIR_TARGET_UNSEEN,
  maxBatches = 3,
): Promise<number> {
  if (reservoirTopupInflight) return reservoirTopupInflight;
  reservoirTopupInflight = (async () => {
    const favSet = new Set(settings.art_favourites);
    let batches = 0;
    while (reservoirUnseenCount() < minUnseen && batches < maxBatches) {
      const batch = await fetchOnlineBatch();
      batches++;
      let added = 0;
      for (const it of batch) {
        if (
          it?.url &&
          !artHistorySet.has(it.url) &&
          !artReservoirUrls.has(it.url)
        ) {
          artReservoir.push({
            url: it.url,
            source: it.source,
            label: it.label,
          });
          artReservoirUrls.add(it.url);
          added++;
        }
      }
      // Prune seen pieces (favourites stay) and cap size, keeping newest.
      artReservoir = artReservoir.filter(
        (it: any) => !artHistorySet.has(it.url) || favSet.has(it.url),
      );
      if (artReservoir.length > RESERVOIR_MAX)
        artReservoir = artReservoir.slice(-RESERVOIR_MAX);
      artReservoirUrls.clear();
      for (const it of artReservoir) artReservoirUrls.add(it.url);
      if (added || batches === 1) saveArtReservoir();
      logEvent(
        `art reservoir: ${reservoirUnseenCount()} unseen (${artReservoir.length} stored, +${added} from batch ${batches})`,
      );
      if (!batch.length) break;
    }
    return reservoirUnseenCount();
  })().finally(() => {
    reservoirTopupInflight = null;
  });
  return reservoirTopupInflight;
}
function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    h === "localhost" ||
    h.endsWith(".local") ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^169\.254\./.test(h) ||
    h === "::1"
  );
}

function publicState(): any {
  const s: any = {
    ...state,
    mode_command: modeCommand,
    devices: [...devices.values()].map((d) => ({
      id: d.id,
      name: d.name,
      type: d.type,
      room: d.room,
      icon: d.icon,
      unit: d.unit,
      on: d.on,
      value: d.value,
      ac_mode: d.ac_mode,
      fan: d.fan,
      preset_temp_c: d.preset_temp_c,
      indoor_temp_c: d.indoor_temp_c,
      outdoor_temp_c: d.outdoor_temp_c,
      compressor_demand: d.compressor_demand,
      error_code: d.error_code,
      brightness_pct: d.brightness_pct,
      kelvin: d.kelvin,
      hue: d.hue,
      saturation_pct: d.saturation_pct,
      available: d.available,
    })),
    sensors: [...sensors.values()].map((s) => ({
      id: s.id,
      name: s.name,
      unit: s.unit,
      value: s.value,
    })),
    scenes: CONFIG.scenes || [],
    server_time: Math.floor(Date.now() / 1000),
    events: [...events],
    weather: weather.data,
    news: newsState.items,
    mqtt_connected: mqtt.connected,
    mqtt_error: mqttLastError,
    art_interval_seconds: artIntervalSeconds,
    settings_writable: settingsWritable,
    install_kind: INSTALL_KIND,
    self_update_enabled:
      INSTALL_KIND !== "kubernetes" || Boolean(K8S_RELEASES_DIR),
    mqtt_host: mqttHost,
    mqtt_port: mqttPort,
    demo: DEMO,
    settings: publicSettings(),
    device_timers: settings.device_timers || {},
    tv_on: tvOn,
    display_brightness_pct: displayBrightness(),
    update: updateState,
    shell_update: shellUpdateState,
    display_hw: displayHwState,
    routines_last_run: routinesLastRun,
    art_reservoir: {
      unseen: reservoirUnseenCount(),
      total: artReservoir.length,
      target: RESERVOIR_TARGET_UNSEEN,
    },
    version: VERSION,
    uptime_seconds: Math.floor(Date.now() / 1000) - START,
  };
  return s;
}
const jsonRes = (obj: unknown) =>
  Response.json(obj, { headers: { "Cache-Control": "no-store" } });

function displayBrightness() {
  // TV-on auto-dim wins while the TV is on; otherwise the manual setting.
  return settings.tv.enabled && tvOn === true
    ? settings.tv.dim_pct
    : settings.display_brightness_pct;
}
// Hardware display state as reported by the panel shell (which tool drives
// brightness/power on that device + last applied results). Shown in
// Settings/Remote so it's obvious whether control is real hardware or the
// CSS fallback. Updated via /api/display/info (panel renderer only).
const displayHwState: {
  reported_at: number;
  brightness_method: string;
  power_method: string;
  backlight_device: string;
  brightness_pct: number;
  brightness_applied: boolean | null;
  power_on: boolean | null;
  power_applied: boolean | null;
  suspend_method: string;
  adblock: boolean | null;
  wol_mac: string;
  panel_ip: string;
  gpu_renderer: string;
  cec_available: boolean | null;
} = {
  reported_at: 0,
  brightness_method: "",
  power_method: "",
  backlight_device: "",
  brightness_pct: 100,
  brightness_applied: null,
  power_on: null,
  power_applied: null,
  suspend_method: "",
  adblock: null,
  wol_mac: "",
  panel_ip: "",
  gpu_renderer: "",
  cec_available: null,
};

// ------------------------------------------------------------- routines
// Named multi-action sequences (lights/AC/scenes/display/sleep), run from
// panel tiles, the remote console, or a daily HH:MM schedule. Execution
// reuses the same internal paths as the device APIs. Suspend is applied
// last (after every other action) via the shell command timestamp.
const routinesLastRun: {
  id: string;
  name: string;
  at: number;
  ok: boolean;
  summary: string;
} = { id: "", name: "", at: 0, ok: false, summary: "" };
async function executeRoutine(r: Routine): Promise<string[]> {
  const notes: string[] = [];
  let wantSuspend = false;
  for (const a of r.actions || []) {
    try {
      if (a.type === "light") {
        const dev = devices.get(String(a.device_id || ""));
        if (!dev) throw new Error(`unknown device ${a.device_id}`);
        if (dev.type === "lifx") {
          const ack = await lifxSetPower(dev, !!a.on, 400);
          if (ack) {
            dev.on = !!a.on;
            state.version++;
          }
          notes.push(
            `${dev.name} ${a.on ? "on" : "off"}${ack ? "" : " (no LIFX ack)"}`,
          );
          if (ack && a.on && a.brightness_pct) {
            await lifxSetColor(
              dev,
              dev.hue || 0,
              dev.saturation_pct || 0,
              a.brightness_pct,
              dev.kelvin || 2700,
              400,
            );
            dev.brightness_pct = a.brightness_pct;
          }
        } else if (dev.type === "wfrac") {
          await wfracApply(dev, { operation: !!a.on });
          notes.push(`${dev.name} ${a.on ? "on" : "off"}`);
        } else {
          executeDevicePower(dev, !!a.on);
          notes.push(`${dev.name} ${a.on ? "on" : "off"}`);
        }
      } else if (a.type === "ac") {
        const dev = devices.get(String(a.device_id || ""));
        if (!dev || dev.type !== "wfrac")
          throw new Error(`unknown aircon ${a.device_id}`);
        const changes: StateChanges = {};
        if (a.on !== undefined) changes.operation = a.on;
        if (a.ac_mode) changes.mode = a.ac_mode as StateChanges["mode"];
        if (a.temp_c !== undefined) changes.presetTempC = a.temp_c;
        await wfracApply(dev, changes);
        notes.push(
          `${dev.name} AC ${a.on === false ? "off" : "on"}${a.ac_mode ? " " + a.ac_mode : ""}${a.temp_c ? " " + a.temp_c + "°" : ""}`,
        );
      } else if (a.type === "scene") {
        const scene = (CONFIG.scenes || []).find(
          (s) => s.id === String(a.scene_id || ""),
        );
        if (!scene?.command_topic)
          throw new Error(`unknown scene ${a.scene_id}`);
        publish(scene.command_topic, "ON");
        notes.push(`scene ${scene.id}`);
      } else if (a.type === "mode") {
        const mode = String(a.mode || "");
        if (!["off", "art", "dashboard"].includes(mode))
          throw new Error(`bad mode ${mode}`);
        state.manual_off = mode === "off";
        setModeLocked(mode, `routine ${r.name}`);
        publish("wallportal/mode", state.mode, true);
        notes.push(`panel mode ${mode}`);
      } else if (a.type === "brightness") {
        if (DEMO) {
          notes.push("brightness skipped (demo)");
          continue;
        }
        settings.display_brightness_pct = Math.max(
          5,
          Math.min(100, Number(a.brightness_pct || 100)),
        );
        saveSettings();
        state.version++;
        notes.push(`brightness ${settings.display_brightness_pct}%`);
      } else if (a.type === "theme") {
        if (DEMO) {
          notes.push("theme skipped (demo)");
          continue;
        }
        if (!["glass", "night", "dawn", "mono"].includes(String(a.theme)))
          throw new Error(`bad theme ${a.theme}`);
        settings.ui_theme = String(a.theme);
        saveSettings();
        state.version++;
        notes.push(`theme ${a.theme}`);
      } else if (a.type === "suspend") {
        wantSuspend = true;
        notes.push("device suspend requested");
      } else {
        notes.push(`skipped unknown action ${a.type}`);
      }
    } catch (e) {
      notes.push(`${a.type} failed: ${e}`);
    }
  }
  if (wantSuspend) {
    shellUpdateState.suspend_requested_at = Math.floor(Date.now() / 1000);
    state.version++;
  }
  routinesLastRun.id = r.id;
  routinesLastRun.name = r.name;
  routinesLastRun.at = Math.floor(Date.now() / 1000);
  routinesLastRun.ok = !notes.some((n) => n.includes("failed"));
  routinesLastRun.summary = notes.join("; ");
  state.version++;
  logEvent(`routine "${r.name}" ran: ${routinesLastRun.summary}`);
  return notes;
}
const routineFiredToday = new Set<string>();
function routineScheduleTick(): void {
  const now = new Date();
  const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const day = now.toDateString();
  for (const r of settings.routines) {
    if (r.enabled === false || !r.schedule || r.schedule !== hhmm) continue;
    const key = `${r.id}@${day}`;
    if (routineFiredToday.has(key)) continue;
    routineFiredToday.add(key);
    void executeRoutine(r);
  }
}

// ------------------------------------------------------------- wake-on-LAN
// Magic packet sender (Ethernet WoL, and WoWLAN magic-packet wake when the
// panel's Wi-Fi/driver/DT supports it — see INSTALL.md). Sent both as LAN
// broadcast and unicast to the panel's reported IP (the unicast copy is
// what an AP delivers to a power-saving associated station).
function normalizeMac(raw: string): string {
  const hex = String(raw || "").replace(/[^0-9a-fA-F]/g, "");
  if (hex.length !== 12) return "";
  return hex.toLowerCase().match(/../g)!.join(":");
}
function sendMagicPacket(
  macRaw: string,
  targets: { host: string; port: number }[],
): number {
  const mac = normalizeMac(macRaw);
  if (!mac) return 0;
  const macBuf = Buffer.from(mac.replace(/:/g, ""), "hex");
  const pkt = Buffer.concat([
    Buffer.alloc(6, 0xff),
    ...Array.from({ length: 16 }, () => macBuf),
  ]);
  const sock = dgram.createSocket("udp4");
  let sent = 0;
  for (const t of targets) {
    try {
      sock.send(pkt, t.port, t.host, () => {});
      sent++;
    } catch {}
  }
  setTimeout(() => {
    try {
      sock.close();
    } catch {}
  }, 400);
  return sent;
}

// Only project fields used by the panel; upstream responses contain file paths,
// indexer details and failure diagnostics.
const showflowUrl = DEMO ? "" : process.env.SHOWFLOW_URL?.trim();
const showflowFeed = {
  calendar: {
    items: [] as unknown[],
    updatedAt: null as number | null,
    error: "",
  },
  grabs: {
    items: [] as unknown[],
    updatedAt: null as number | null,
    error: "",
  },
};
let showflowRefresh: Promise<void[]> | undefined;
let showflowCheckedAt = 0;

async function refreshShowflowFeed(
  key: keyof typeof showflowFeed,
  endpoint: string,
  project: (row: any) => unknown,
) {
  const feed = showflowFeed[key];
  try {
    const response = await fetch(new URL(endpoint, showflowUrl), {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    const items = key === "calendar" ? payload : payload?.items;
    if (!Array.isArray(items)) throw new Error("Unexpected response");
    feed.items = items
      .filter((row) => row && typeof row === "object")
      .map(project);
    feed.updatedAt = Date.now();
    feed.error = "";
  } catch {
    feed.error =
      key === "calendar" ? "Calendar unavailable" : "Latest grabs unavailable";
  }
}

async function showflowState() {
  if (!showflowUrl || !settings.apps_enabled.showflow)
    return { configured: false };
  if (!showflowRefresh && Date.now() - showflowCheckedAt >= 60_000) {
    showflowRefresh = Promise.all([
      refreshShowflowFeed("calendar", "/api/calendar?days=15&past=1", (ep) => ({
        showTitle: ep.showTitle,
        episodeTitle: ep.episodeTitle,
        season: ep.season,
        episode: ep.episode,
        airDate: ep.airDate,
        available: Boolean(ep.file || ep.filePath),
      })),
      refreshShowflowFeed("grabs", "/api/grabs?limit=20", (grab) => ({
        showTitle: grab.showTitle,
        season: grab.seasonNumber,
        episode: grab.episodeNumber,
        releaseTitle: grab.releaseTitle,
        status: grab.status,
        grabbedAt: grab.grabbedAt,
      })),
    ]).finally(() => {
      showflowCheckedAt = Date.now();
      showflowRefresh = undefined;
    });
  }
  await showflowRefresh;
  return { configured: true, ...showflowFeed };
}

// ---------------------------------------------------------------------- HTTP
// Static UI comes from disk when present: that is what makes a copied
// index.html/style.css take effect on a compiled install (the embedded copies
// are frozen at build time). Falls back to the build-time files for a
// bare binary with no portal/ directory next to it.
function staticFile(p: string): string | null {
  const name =
    p === "/" || p === "/index.html"
      ? "index.html"
      : p === "/style.css"
        ? "style.css"
        : "";
  if (!name) return null;
  const disk = nodePath.join(DISK_PORTAL_DIR, name);
  if (!disk.includes("$bunfs") && existsSync(disk)) return disk;
  return (
    (name === "index.html"
      ? (indexHtmlFile as unknown as string)
      : (styleCssFile as unknown as string)) || null
  );
}
// Frontend is TypeScript: transpile once at startup from the app.ts sitting
// next to this server file (source mode, cluster CM, and compiled-binary
// installs all ship portal/ as a directory — see portal/package.json scripts).
function loadAppJs(): string {
  const transpiler = new Bun.Transpiler({ loader: "ts", target: "browser" });
  const candidates = [
    nodePath.join(DISK_PORTAL_DIR, "app.ts"),
    nodePath.join(APP_DIR, "app.ts"),
    nodePath.join(process.cwd(), "portal", "app.ts"),
    nodePath.join(process.cwd(), "app.ts"),
  ];
  for (const p of candidates) {
    try {
      if (!existsSync(p)) continue;
      const out: any = transpiler.transformSync(readFileSync(p, "utf8"));
      return typeof out === "string" ? out : out.code;
    } catch (e) {
      console.log(`[app.ts] transpile failed for ${p}: ${e}`);
    }
  }
  console.log(
    "[app.ts] WARNING: app.ts not found next to server — UI script will be empty",
  );
  return "// app.ts not found\n";
}
const APP_JS = loadAppJs();

function executeDevicePower(dev: Device, on: boolean): void {
  if (dev.type === "lifx") void lifxSetPower(dev, on, 400);
  else if (dev.command_topic)
    publish(
      dev.command_topic,
      on ? dev.payload_on || "ON" : dev.payload_off || "OFF",
    );
  dev.on = on;
  state.version++;
}
function executeDeviceBrightness(dev: Device, brightPct: number): void {
  if (dev.type === "lifx")
    void lifxSetColor(
      dev,
      dev.hue || 0,
      dev.saturation_pct || 0,
      brightPct,
      dev.kelvin || 2700,
      400,
    );
  dev.on = true;
  dev.brightness_pct = brightPct;
  state.version++;
}
function findDeviceByText(lower: string): Device | undefined {
  return [...devices.values()].find(
    (d) =>
      lower.includes(d.name.toLowerCase()) ||
      lower.includes(d.id.replace(/_/g, " ")),
  );
}
async function voiceChat(textRaw: string): Promise<any> {
  const text = String(textRaw || "").trim();
  const lower = text.toLowerCase();
  state.last_touch = Math.floor(Date.now() / 1000);
  if (!text)
    return {
      reply: "I didn't catch that.",
      intent: null,
      executed: false,
      source: "help",
    };
  if (/\b(what time|current time|time is it)\b/.test(lower)) {
    return {
      reply: `It's ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`,
      intent: { action: "time" },
      executed: true,
      source: "deterministic",
    };
  }
  if (/weather/.test(lower) && weather.data) {
    const w = weather.data;
    return {
      reply: `${w.label || "Clear"} now at ${Math.round(w.temp_c)} degrees. High ${Math.round(w.max_c)}${w.min_c != null ? `, low ${Math.round(w.min_c)}` : ""}.`,
      intent: { action: "weather" },
      executed: true,
      source: "deterministic",
    };
  }
  if (/(all lights|everything).*(on|off)/.test(lower)) {
    const wantOn = lower.includes(" on") && !lower.includes("off");
    const targets = [...devices.values()].filter(
      (d) => d.type === "lifx" || d.type === "switch",
    );
    for (const d of targets) executeDevicePower(d, wantOn);
    return {
      reply: `${targets.length} lights ${wantOn ? "on" : "off"}.`,
      intent: { action: "set_power", scope: "all", on: wantOn },
      executed: true,
      source: "deterministic",
    };
  }
  const dev = findDeviceByText(lower);
  const brightMatch = lower.match(
    /(?:dim|set|brightness).*?(\d{1,3})\s*(%|percent)?/,
  );
  if (dev && brightMatch && !/turn (on|off)/.test(lower)) {
    const v = Math.max(1, Math.min(100, parseInt(brightMatch[1], 10)));
    executeDeviceBrightness(dev, v);
    return {
      reply: `${dev.name} to ${v} percent.`,
      intent: { action: "set_brightness", device: dev.id, value: v },
      executed: true,
      source: "deterministic",
    };
  }
  if (
    dev &&
    (/\bturn on\b|\bswitch on\b|\bon\b/.test(lower) ||
      /\bturn off\b|\bswitch off\b|\boff\b/.test(lower))
  ) {
    const on = !/\boff\b/.test(lower);
    executeDevicePower(dev, on);
    return {
      reply: `${dev.name} ${on ? "on" : "off"}.`,
      intent: { action: "set_power", device: dev.id, on },
      executed: true,
      source: "deterministic",
    };
  }
  // Open-ended: small decision model on the NAS (Ollama), constrained to a JSON intent.
  const ollama = settings.voice.ollama_base_url;
  if (ollama) {
    try {
      const deviceList = [...devices.values()].map((d) => ({
        id: d.id,
        name: d.name,
        type: d.type,
        room: d.room,
        on: d.on,
      }));
      const prompt =
        "You are a home-automation intent parser. Devices: " +
        JSON.stringify(deviceList) +
        ". " +
        'Reply with ONLY JSON: {"reply": "short spoken reply", "action": "set_power"|"set_brightness"|null, "device": "<device id or null>", "on": true|false|null, "value": number|null}. ' +
        "Use action null for general questions and answer briefly in reply.";
      const res = await fetch(`${ollama.replace(/\/$/, "")}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: settings.voice.ollama_model || "llama3.2:3b",
          stream: false,
          format: "json",
          messages: [
            { role: "system", content: prompt },
            { role: "user", content: text },
          ],
        }),
      });
      const j: any = await res.json();
      const content = String(j?.message?.content || "");
      const parsed = JSON.parse(
        content.slice(content.indexOf("{"), content.lastIndexOf("}") + 1),
      );
      const target = parsed.device
        ? devices.get(String(parsed.device))
        : undefined;
      let executed = false;
      if (target && parsed.action === "set_power") {
        executeDevicePower(target, Boolean(parsed.on));
        executed = true;
      } else if (target && parsed.action === "set_brightness") {
        executeDeviceBrightness(target, Number(parsed.value || 50));
        executed = true;
      }
      return {
        reply: String(parsed.reply || "Done."),
        intent: parsed,
        executed,
        source: "ollama",
      };
    } catch (e) {
      logEvent(`voice decision model failed: ${e}`);
    }
  }
  return {
    reply:
      "I can control lights — try 'turn on Living Room' or 'dim Bedroom to 30 percent'. Configure a decision model in Settings for open questions.",
    intent: null,
    executed: false,
    source: "help",
  };
}

async function handlePost(path: string, req: Request): Promise<Response> {
  if (DEMO && !DEMO_POST_ALLOW.has(path)) {
    return new Response(
      JSON.stringify({
        ok: false,
        demo: true,
        error: "Demo instance: this action is disabled (virtual lights only)",
      }),
      {
        status: 403,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        },
      },
    );
  }
  if (path === "/api/voice/transcribe") {
    if (!settings.voice.whisper_base_url) {
      return jsonRes({
        ok: false,
        configured: false,
        error: "Whisper not configured (Settings → Voice)",
      });
    }
    try {
      const form = await req.formData();
      const file = form.get("file") as Blob | null;
      if (!file) return jsonRes({ ok: false, error: "no audio file" });
      const fwd = new FormData();
      fwd.append("file", file, "audio.webm");
      fwd.append("model", "whisper-1");
      const res = await fetch(
        `${settings.voice.whisper_base_url.replace(/\/$/, "")}/audio/transcriptions`,
        { method: "POST", body: fwd },
      );
      const j: any = await res.json().catch(() => ({}));
      return jsonRes({
        ok: res.ok,
        configured: true,
        text: j.text || "",
        error: j.error?.message || "",
      });
    } catch (e) {
      return jsonRes({ ok: false, error: String(e) });
    }
  }
  let data: any = {};
  try {
    data = await req.json();
  } catch {
    data = {};
  }

  if (path === "/api/event") {
    logEvent(String(data.msg || "").slice(0, 200));
    return jsonRes({ ok: true });
  }

  if (path === "/api/touch") {
    state.last_touch = Math.floor(Date.now() / 1000);
    state.manual_off = false;
    if (PRESENCE_ENABLED && !state.presence) {
      state.presence = true;
      state.presence_since = state.last_touch;
    }
    if (data.intent === "overlay") {
      if (state.mode === "off") setModeLocked("art", "touch wake");
      // First tap on art: activity only (UI shows its overlay; mode stays art).
      logEvent("touch (overlay)");
      publishAllState("touch-overlay");
    } else {
      setModeLocked("dashboard", "touch");
      logEvent("touch -> dashboard");
      publishAllState("touch");
    }
  } else if (path === "/api/presence") {
    if (!PRESENCE_ENABLED)
      return jsonRes({
        ok: false,
        error: "Presence is disabled on this portal",
      });
    applyPresence(Boolean(data.present), "simulator");
  } else if (path === "/api/light") {
    const dev = devices.get(String(data.id || ""));
    const on = Boolean(data.on);
    state.last_touch = Math.floor(Date.now() / 1000);
    if (dev && dev.type !== "climate") clearDeviceTimer(dev.id);
    if (dev && dev.type === "lifx") {
      // Only believe the bulb when it acknowledges: a fire-and-forget toggle
      // made the UI look like it worked while the command went nowhere.
      const ack = await lifxSetPower(dev, on, 400);
      if (ack) {
        dev.on = on;
        state.version++;
      }
      publishAllState("light");
      return jsonRes({
        ok: ack,
        id: dev.id,
        on: dev.on,
        error: ack
          ? ""
          : `no LIFX acknowledgement from ${dev.ip}:56700 — the portal host must be on the same LAN/VLAN as the bulb`,
      });
    }
    if (dev && dev.type === "wfrac") {
      try {
        await wfracApply(dev, { operation: on });
        state.version++;
        logEvent(`wfrac ${dev.name} power -> ${on ? "ON" : "OFF"} (verified)`);
        publishAllState("light");
        return jsonRes({ ok: true, id: dev.id, on: dev.on, via: "wfrac" });
      } catch (e) {
        publishAllState("light");
        return jsonRes({
          ok: false,
          id: dev.id,
          on: dev.on,
          error: `aircon ${dev.name} (${dev.ip}:51443): ${e}`,
        });
      }
    }
    if (dev && dev.type !== "climate") {
      dev.on = on;
      state.version++;
    }
    if (dev && dev.command_topic) {
      const payload = on ? dev.payload_on || "ON" : dev.payload_off || "OFF";
      const sent = publish(dev.command_topic, payload);
      logEvent(`device ${dev.id} command ${payload} -> ${dev.command_topic}`);
      publishAllState("light");
      return jsonRes({ ok: sent, id: dev.id, on: dev.on, via: "mqtt" });
    }
    logEvent(`light ${data.id} -> ${on ? "ON" : "OFF"} (no device config)`);
    publishAllState("light");
    return jsonRes({ ok: false, error: "unknown device (not in portal.json)" });
  } else if (path === "/api/device-timer") {
    const dev = devices.get(String(data.id || ""));
    if (!dev || dev.type === "climate")
      return jsonRes({ ok: false, error: "unknown timer-capable device" });
    const timers = settings.device_timers || (settings.device_timers = {});
    if (data.clear) {
      delete timers[dev.id];
      saveSettings();
      state.version++;
      logEvent(`device timer cleared: ${dev.name}`);
      return jsonRes({ ok: true, id: dev.id, timer: null });
    }
    let ms = 0;
    if (data.at !== undefined) ms = Number(data.at) - Date.now();
    else if (data.seconds !== undefined) ms = Number(data.seconds) * 1000;
    else ms = Number(data.minutes) * 60_000;
    if (!Number.isFinite(ms) || ms <= 0 || ms > 24 * 3600_000)
      return jsonRes({
        ok: false,
        error: "timer must be between 1 minute and 24 hours",
      });
    const on = data.on === true;
    timers[dev.id] = { at: Date.now() + ms, on };
    saveSettings();
    state.version++;
    logEvent(
      `device timer set: ${dev.name} -> ${on ? "ON" : "OFF"} in ${Math.round(ms / 1000)}s`,
    );
    publishAllState("device-timer");
    return jsonRes({
      ok: true,
      id: dev.id,
      timer: timers[dev.id],
      device_timers: timers,
    });
  } else if (path === "/api/lifx") {
    const dev = devices.get(String(data.id || ""));
    const action = String(data.action || "power");
    state.last_touch = Math.floor(Date.now() / 1000);
    if (dev && dev.type === "lifx") {
      let ack = false;
      if (action === "power") {
        clearDeviceTimer(dev.id);
        const on = Boolean(data.on);
        ack = await lifxSetPower(dev, on, 400);
        if (ack) dev.on = on;
      } else if (
        action === "brightness" ||
        action === "temp" ||
        action === "color"
      ) {
        const bright = data.brightness_pct ?? dev.brightness_pct ?? 60;
        const kelvin = data.kelvin ?? dev.kelvin ?? 2700;
        const hue = data.hue ?? dev.hue ?? 0;
        const sat = data.saturation_pct ?? dev.saturation_pct ?? 0;
        ack = await lifxSetColor(dev, hue, sat, bright, kelvin, 400);
        if (ack) {
          dev.on = true;
          dev.brightness_pct = bright;
          dev.kelvin = kelvin;
          dev.hue = hue;
          dev.saturation_pct = sat;
        }
      }
      if (ack) state.version++;
      logEvent(`lifx api ${dev.id} action=${action} (ack=${ack})`);
      publishAllState("lifx");
      return jsonRes({
        ok: ack,
        id: dev.id,
        error: ack
          ? ""
          : `no LIFX acknowledgement from ${dev.ip}:56700 — check LAN/VLAN reachability from this portal host`,
      });
    }
    logEvent(`lifx api: unknown/non-lifx device ${data.id}`);
    return jsonRes({ ok: false, error: "unknown/non-lifx device" });
  } else if (path === "/api/wfrac") {
    const dev = devices.get(String(data.id || ""));
    const action = String(data.action || "set");
    state.last_touch = Math.floor(Date.now() / 1000);
    if (!dev || dev.type !== "wfrac") {
      return jsonRes({ ok: false, error: "unknown/non-wfrac device" });
    }
    const changes: StateChanges = {};
    if (action === "power") {
      changes.operation =
        typeof data.on === "boolean" ? data.on : !(dev.on === true);
    } else if (action === "mode") {
      const mode = String(data.mode || "");
      if (!(WF_MODES as string[]).includes(mode))
        return jsonRes({
          ok: false,
          error: `mode must be one of ${WF_MODES.join("|")}`,
        });
      changes.mode = mode as StateChanges["mode"];
    } else if (action === "temp") {
      const v = Number(data.preset_temp_c ?? data.value);
      if (Number.isNaN(v))
        return jsonRes({ ok: false, error: "preset_temp_c required" });
      changes.presetTempC = Math.round(Math.max(16, Math.min(30, v)) * 2) / 2;
    } else if (action === "fan") {
      const fan = String(data.fan || "");
      if (!WF_FANS.includes(fan))
        return jsonRes({
          ok: false,
          error: `fan must be one of ${WF_FANS.join("|")}`,
        });
      changes.fan = fan;
    } else if (action === "set") {
      if (typeof data.on === "boolean") changes.operation = data.on;
      if (data.mode !== undefined) {
        if (!(WF_MODES as string[]).includes(String(data.mode)))
          return jsonRes({
            ok: false,
            error: `mode must be one of ${WF_MODES.join("|")}`,
          });
        changes.mode = data.mode;
      }
      if (data.preset_temp_c !== undefined || data.value !== undefined) {
        const v = Number(data.preset_temp_c ?? data.value);
        if (Number.isNaN(v))
          return jsonRes({
            ok: false,
            error: "preset_temp_c must be a number",
          });
        changes.presetTempC = Math.round(Math.max(16, Math.min(30, v)) * 2) / 2;
      }
      if (data.fan !== undefined) {
        if (!WF_FANS.includes(String(data.fan)))
          return jsonRes({
            ok: false,
            error: `fan must be one of ${WF_FANS.join("|")}`,
          });
        changes.fan = String(data.fan);
      }
    } else {
      return jsonRes({ ok: false, error: `unknown wfrac action '${action}'` });
    }
    if (!Object.keys(changes).length)
      return jsonRes({ ok: false, error: "nothing to change" });
    if (changes.operation !== undefined) clearDeviceTimer(dev.id);
    try {
      await wfracApply(dev, changes);
      state.version++;
      logEvent(
        `wfrac ${dev.name} ${action} -> ${JSON.stringify(changes)} (verified: ${dev.on ? "ON" : "OFF"} ${dev.ac_mode} set ${dev.preset_temp_c}°C)`,
      );
      publishAllState("wfrac");
      return jsonRes({
        ok: true,
        id: dev.id,
        on: dev.on,
        ac_mode: dev.ac_mode,
        preset_temp_c: dev.preset_temp_c,
        indoor_temp_c: dev.indoor_temp_c,
        outdoor_temp_c: dev.outdoor_temp_c,
        fan: dev.fan,
        available: dev.available,
        via: DEMO ? "virtual" : "wfrac",
      });
    } catch (e) {
      logEvent(`wfrac ${dev.name} ${action} FAILED — ${e}`);
      return jsonRes({
        ok: false,
        id: dev.id,
        error: `aircon ${dev.name} (${dev.ip}:51443): ${e}`,
      });
    }
  } else if (path === "/api/scene") {
    const scene = (CONFIG.scenes || []).find(
      (s) => s.id === String(data.id || ""),
    );
    if (scene?.command_topic) {
      publish(scene.command_topic, "ON");
      logEvent(`scene ${scene.id} fired -> ${scene.command_topic}`);
    }
    state.last_touch = Math.floor(Date.now() / 1000);
  } else if (path === "/api/thermostat") {
    const v = Number(data.value);
    if (!Number.isNaN(v)) {
      const clamped = Math.round(Math.max(12, Math.min(30, v)) * 2) / 2;
      const dev = devices.get("thermostat");
      if (dev) dev.value = clamped;
      state.last_touch = Math.floor(Date.now() / 1000);
      state.version++;
      if (dev?.command_topic) publish(dev.command_topic, String(clamped));
      logEvent(`thermostat -> ${clamped}`);
    }
  } else if (path === "/api/art/favourite") {
    // Double-tap (or the overlay ♥ button) on the current artwork. Keyed by
    // the artlist URL, which is stable per source item; persisted in settings.
    const artUrl = String(data.url || "")
      .trim()
      .slice(0, 2048);
    if (!artUrl) return jsonRes({ ok: false, error: "url required" });
    const isFav = settings.art_favourites.includes(artUrl);
    const on = typeof data.favourite === "boolean" ? data.favourite : !isFav;
    settings.art_favourites = on
      ? [...new Set([...settings.art_favourites, artUrl])].slice(-500)
      : settings.art_favourites.filter((u) => u !== artUrl);
    state.last_touch = Math.floor(Date.now() / 1000);
    state.version++;
    saveSettings();
    logEvent(`art favourite ${on ? "+" : "-"} ${artUrl.slice(0, 80)}`);
    return jsonRes({
      ok: true,
      favourite: on,
      favourites: settings.art_favourites,
    });
  } else if (path === "/api/art/seen") {
    // Client reports each piece it actually displays; the artlist annotates
    // `seen` from this so rotation avoids repeats (favourites exempt).
    const added = markArtSeen(String(data.url || ""));
    return jsonRes({ ok: true, added, seen_count: artHistory.length });
  } else if (path === "/api/art/history/reset") {
    artHistory = [];
    artHistorySet.clear();
    saveArtHistory();
    logEvent("art seen-history cleared");
    return jsonRes({ ok: true, seen_count: 0 });
  } else if (path === "/api/art-interval") {
    const secs = parseInt(String(data.seconds ?? ""), 10);
    if (!Number.isNaN(secs)) {
      artIntervalSeconds = Math.max(3, Math.min(600, secs));
      state.version++;
      saveSettings();
      publish(
        "wallportal/art_interval_seconds",
        String(artIntervalSeconds),
        true,
      );
      logEvent(`art_interval_seconds -> ${artIntervalSeconds}`);
    }
  } else if (path === "/api/settings") {
    const patch =
      data.settings && typeof data.settings === "object" ? data.settings : data;
    mergeSettings(patch);
    state.idle_seconds = settings.idle_seconds;
    artIntervalSeconds = settings.art_interval_seconds;
    state.version++;
    saveSettings();
    publish("wallportal/idle_seconds", String(state.idle_seconds), true);
    publish(
      "wallportal/art_interval_seconds",
      String(artIntervalSeconds),
      true,
    );
    if (patch.news_feeds) void fetchNews();
    if (patch.weather_location) void fetchWeather();
    if (patch.art_online)
      void topUpArtReservoir(RESERVOIR_TARGET_UNSEEN, 2).catch(() => {});
    if (patch.tv) void tvProbeTick();
    if (settings.mqtt_host !== mqttHost || settings.mqtt_port !== mqttPort) {
      mqttHost = settings.mqtt_host;
      mqttPort = settings.mqtt_port;
      mqtt.reconnect();
      logEvent(`MQTT broker -> ${mqttHost}:${mqttPort} (reconnecting)`);
    }
    logEvent(`settings updated: ${Object.keys(patch).join(",")}`);
    return jsonRes(publicState());
  } else if (path === "/api/notes") {
    const now = Math.floor(Date.now() / 1000);
    const id = data.id ? String(data.id) : randomUUID();
    const note: Note = {
      id,
      title: String(data.title || "Untitled").slice(0, 120),
      body: String(data.body || "").slice(0, 10000),
      updated: now,
    };
    const i = notes.findIndex((n) => n.id === id);
    if (i >= 0) notes[i] = note;
    else notes.unshift(note);
    saveNotes();
    state.version++;
    logEvent(`note saved: ${note.title}`);
    return jsonRes({ ok: true, notes });
  } else if (path === "/api/notes/delete") {
    notes = notes.filter((n) => n.id !== String(data.id || ""));
    saveNotes();
    state.version++;
    return jsonRes({ ok: true, notes });
  } else if (path === "/api/chat/telegram") {
    const token = settings.chat.telegram_bot_token,
      chatId = settings.chat.telegram_chat_id;
    if (!token || !chatId)
      return jsonRes({
        ok: false,
        configured: false,
        error: "Telegram not configured (Settings → Chat)",
      });
    try {
      const res = await fetch(
        `https://api.telegram.org/bot${token}/sendMessage`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: chatId,
            text: String(data.text || "").slice(0, 4000),
          }),
        },
      );
      const j: any = await res.json().catch(() => ({}));
      return jsonRes({ ok: Boolean(j.ok), error: j.description || "" });
    } catch (e) {
      return jsonRes({ ok: false, error: String(e) });
    }
  } else if (path === "/api/chat/discord") {
    const text = String(data.text || "").slice(0, 2000);
    try {
      if (settings.chat.discord_bot_token && settings.chat.discord_channel_id) {
        const res = await fetch(
          `https://discord.com/api/v10/channels/${settings.chat.discord_channel_id}/messages`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bot ${settings.chat.discord_bot_token}`,
            },
            body: JSON.stringify({ content: text }),
          },
        );
        return jsonRes({
          ok: res.ok,
          error: res.ok ? "" : `HTTP ${res.status}`,
        });
      }
      if (settings.chat.discord_webhook_url) {
        const res = await fetch(settings.chat.discord_webhook_url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: text }),
        });
        return jsonRes({
          ok: res.ok,
          error: res.ok ? "" : `HTTP ${res.status}`,
        });
      }
      return jsonRes({
        ok: false,
        configured: false,
        error: "Discord not configured (Settings → Chat)",
      });
    } catch (e) {
      return jsonRes({ ok: false, error: String(e) });
    }
  } else if (path === "/api/update/check") {
    await checkForUpdate();
    return jsonRes({ version: VERSION, current: VERSION, update: updateState });
  } else if (path === "/api/update/apply") {
    const gate = remoteGate(req);
    if (gate) return gate;
    if (updateState.applying)
      return jsonRes({ ok: false, error: "update already in progress" });
    if (!updateState.latest) await checkForUpdate();
    const man: any = updateState.latest;
    if (!man?.tarball_url)
      return jsonRes({
        ok: false,
        error: "no update manifest/tarball configured",
      });
    if (IS_BINARY || MANAGED) {
      updateState.applying = true;
      try {
        if (IS_BINARY) return await applyBinaryUpdate(man);
        return await applyKubernetesUpdate(man);
      } catch (e) {
        updateState.error = String(e);
        logEvent(`update failed: ${e}`);
        return jsonRes({
          ok: false,
          error: String(e),
          install_kind: INSTALL_KIND,
        });
      } finally {
        updateState.applying = false;
      }
    }
    updateState.applying = true;
    try {
      const tarballUrl = new URL(
        String(man.tarball_url),
        manifestUrl(),
      ).toString();
      const buf = Buffer.from(await (await fetch(tarballUrl)).arrayBuffer());
      if (man.sha256) {
        const digest = createHash("sha256").update(buf).digest("hex");
        if (digest !== String(man.sha256).toLowerCase())
          throw new Error(`sha256 mismatch (${digest})`);
      }
      const dir = mkdtempSync(nodePath.join(tmpdir(), "wallportal-update-"));
      const tarPath = nodePath.join(dir, "bundle.tar.gz");
      writeFileSync(tarPath, buf);
      await execFileAsync("tar", ["-xzf", tarPath, "-C", dir]);
      const copied: string[] = [],
        skipped: string[] = [],
        errors: string[] = [];
      for (const f of [
        "server.ts",
        "wfrac.ts",
        "weather.ts",
        "index.html",
        "app.ts",
        "imports.d.ts",
        "style.css",
        "portal.json",
        "package.json",
      ]) {
        const src = nodePath.join(dir, "portal", f);
        if (!existsSync(src)) continue;
        const dest = nodePath.join(DISK_PORTAL_DIR, f);
        // Never overwrite the live device registry with the bundle's example.
        if (f === "portal.json" && existsSync(dest)) {
          skipped.push(f);
          continue;
        }
        try {
          cpSync(src, dest);
          copied.push(f);
        } catch (e) {
          errors.push(`${f}: ${e}`);
        }
      }
      const failMsg = copied.length
        ? ""
        : `No files were copied (${errors[0] || "nothing to copy — bundle has no portal/ files?"})`;
      if (copied.length)
        logEvent(
          `update applied (${VERSION} -> ${man.version}): copied ${copied.join(",")}${skipped.length ? `, skipped ${skipped.join(",")}` : ""}`,
        );
      else logEvent(`update FAILED (no files copied): ${errors.join("; ")}`);
      return jsonRes({
        ok: copied.length > 0,
        error: failMsg || undefined,
        copied,
        skipped,
        errors,
        restart_required: true,
        note: copied.length
          ? "Portal files updated (your portal.json registry was preserved). Restart the server/Electron shell to run the new version (cluster: roll the deployment)."
          : "Nothing was updated. See error above (server log has details).",
      });
    } catch (e) {
      updateState.error = String(e);
      return jsonRes({ ok: false, error: String(e) });
    } finally {
      updateState.applying = false;
    }
  } else if (path === "/api/voice/speak") {
    const base = settings.voice.tts_base_url;
    if (!base)
      return jsonRes({
        ok: false,
        error: "TTS not configured (Settings → Voice)",
      });
    try {
      const res = await fetch(`${base.replace(/\/$/, "")}/audio/speech`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "kokoro",
          voice: settings.voice.tts_voice || "af_heart",
          input: String(data.text || "").slice(0, 500),
          response_format: "wav",
        }),
      });
      if (!res.ok)
        return jsonRes({ ok: false, error: `TTS HTTP ${res.status}` });
      return new Response(await res.arrayBuffer(), {
        headers: { "Content-Type": "audio/wav" },
      });
    } catch (e) {
      return jsonRes({ ok: false, error: String(e) });
    }
  } else if (path === "/api/voice/chat") {
    return jsonRes(await voiceChat(String(data.text || "")));
  } else if (path === "/api/auth/login") {
    if (!remotePassword()) return jsonRes({ ok: true, required: false });
    if (!passwordMatches(String(data.password || "")))
      return new Response(
        JSON.stringify({ ok: false, error: "wrong password" }),
        {
          status: 401,
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
          },
        },
      );
    const token = randomUUID() + randomUUID();
    remoteTokens.add(token);
    return new Response(JSON.stringify({ ok: true, required: true }), {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "Set-Cookie": `wall_remote=${token}; HttpOnly; Path=/; Max-Age=2592000; SameSite=Lax`,
      },
    });
  } else if (path === "/api/auth/logout") {
    const t = remoteCookieToken(req);
    if (t) remoteTokens.delete(t);
    return new Response(JSON.stringify({ ok: true }), {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "Set-Cookie": "wall_remote=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax",
      },
    });
  } else if (path === "/api/shell/info") {
    // Panel renderer reports its shell version here (Electron only).
    const v = String(data.version || "")
      .trim()
      .slice(0, 32);
    if (v && v !== "dev") {
      shellUpdateState.reported_version = v;
      shellUpdateState.reported_at = Math.floor(Date.now() / 1000);
    }
    return jsonRes({ ok: true });
  } else if (path === "/api/shell-update/result") {
    shellUpdateState.last_result = String(data.result || "").slice(0, 64);
    shellUpdateState.last_version = String(data.version || "").slice(0, 32);
    shellUpdateState.last_checked_at = Math.floor(Date.now() / 1000);
    if (shellUpdateState.last_result)
      logEvent(
        `shell update check (from panel): ${shellUpdateState.last_result}${shellUpdateState.last_version ? " v" + shellUpdateState.last_version : ""}`,
      );
    return jsonRes({ ok: true });
  } else if (path === "/api/display/info") {
    // Panel renderer reports shell display caps + applied results (merged:
    // caps arrive once at load, applied results on each brightness/power
    // change).
    const str = (k: string, max = 64) =>
      typeof data[k] === "string" ? String(data[k]).slice(0, max) : null;
    const bMethod = str("brightness_method") ?? str("brightnessMethod");
    const pMethod = str("power_method") ?? str("powerMethod");
    const device = str("backlight_device") ?? str("backlightDevice");
    if (bMethod) displayHwState.brightness_method = bMethod;
    if (pMethod) displayHwState.power_method = pMethod;
    if (device !== null) displayHwState.backlight_device = device;
    if (typeof data.method === "string" && "brightness_pct" in data)
      displayHwState.brightness_method = String(data.method).slice(0, 64);
    if (typeof data.method === "string" && "on" in data)
      displayHwState.power_method = String(data.method).slice(0, 64);
    if (Number.isFinite(Number(data.brightness_pct)))
      displayHwState.brightness_pct = Math.max(
        0,
        Math.min(100, Number(data.brightness_pct)),
      );
    if (typeof data.ok === "boolean" && "brightness_pct" in data)
      displayHwState.brightness_applied = data.ok;
    if (typeof data.on === "boolean") displayHwState.power_on = data.on;
    if (typeof data.ok === "boolean" && "on" in data)
      displayHwState.power_applied = data.ok;
    const sMethod = str("suspend_method") ?? str("suspendMethod");
    if (sMethod) displayHwState.suspend_method = sMethod;
    const wolMac = normalizeMac(str("wol_mac") ?? str("wolMac") ?? "");
    if (wolMac) displayHwState.wol_mac = wolMac;
    const panelIp = str("panel_ip") ?? str("panelIp");
    if (panelIp) displayHwState.panel_ip = panelIp.slice(0, 48);
    const gpu = str("gpu_renderer", 160) ?? str("gpuRenderer", 160);
    if (gpu) displayHwState.gpu_renderer = gpu;
    if (typeof data.adblockEnabled === "boolean")
      displayHwState.adblock = data.adblockEnabled;
    if (typeof data.cecAvailable === "boolean")
      displayHwState.cec_available = data.cecAvailable;
    else if (typeof data.adblock === "boolean")
      displayHwState.adblock = data.adblock;
    displayHwState.reported_at = Math.floor(Date.now() / 1000);
    return jsonRes({ ok: true });
  } else if (path === "/api/device/suspend/result") {
    shellUpdateState.suspend_last_result = data.ok
      ? "sent"
      : `failed:${String(data.method || "").slice(0, 32)}`;
    shellUpdateState.suspend_last_at = Math.floor(Date.now() / 1000);
    logEvent(
      `device suspend (from panel): ${shellUpdateState.suspend_last_result}`,
    );
    return jsonRes({ ok: true });
  } else if (path === "/api/remote/device/suspend") {
    const gate = remoteGate(req);
    if (gate) return gate;
    shellUpdateState.suspend_requested_at = Math.floor(Date.now() / 1000);
    state.version++;
    logEvent("device suspend requested (remote console)");
    return jsonRes({ ok: true, shell_update: shellUpdateState });
  } else if (path === "/api/remote/shell-update/check") {
    const gate = remoteGate(req);
    if (gate) return gate;
    shellUpdateState.check_requested_at = Math.floor(Date.now() / 1000);
    state.version++;
    logEvent("shell update check requested (remote console)");
    return jsonRes({ ok: true, shell_update: shellUpdateState });
  } else if (path === "/api/remote/shell-update/apply") {
    const gate = remoteGate(req);
    if (gate) return gate;
    shellUpdateState.apply_requested_at = Math.floor(Date.now() / 1000);
    state.version++;
    logEvent("shell update apply requested (remote console)");
    return jsonRes({ ok: true, shell_update: shellUpdateState });
  } else if (path === "/api/art/top-up") {
    const gate = remoteGate(req);
    if (gate) return gate;
    const unseen = await topUpArtReservoir(RESERVOIR_MIN_UNSEEN, 4);
    void topUpArtReservoir(RESERVOIR_TARGET_UNSEEN, 2);
    return jsonRes({
      ok: true,
      unseen,
      total: artReservoir.length,
      target: RESERVOIR_TARGET_UNSEEN,
    });
  } else if (path === "/api/routine/run") {
    const r = settings.routines.find((x) => x.id === String(data.id || ""));
    if (!r) return jsonRes({ ok: false, error: "unknown routine" });
    const notes = await executeRoutine(r);
    return jsonRes({
      ok: true,
      routine: r.name,
      notes,
      last_run: routinesLastRun,
    });
  } else if (path === "/api/remote/device/wake") {
    const gate = remoteGate(req);
    if (gate) return gate;
    const mac = normalizeMac(
      String(data.mac || "") || settings.panel_mac || displayHwState.wol_mac,
    );
    if (!mac)
      return jsonRes({
        ok: false,
        error:
          "panel MAC unknown — open the panel app once so it reports, or set it in Settings → Display",
      });
    const portNum = Number(data.port);
    const port =
      Number.isInteger(portNum) && portNum > 0 && portNum <= 65535
        ? portNum
        : 9;
    const targets = [{ host: "255.255.255.255", port }];
    const ip = String(data.ip || displayHwState.panel_ip || "");
    if (ip && ip !== "255.255.255.255") targets.push({ host: ip, port });
    const sent = sendMagicPacket(mac, targets);
    logEvent(
      `wake magic packet -> ${mac} (${targets.map((t) => `${t.host}:${t.port}`).join(", ")})`,
    );
    return jsonRes({ ok: sent > 0, mac, sent_to: targets });
  } else if (path === "/api/mode") {
    if (["art", "dashboard", "off"].includes(data.mode)) {
      modeCommand = { sequence: modeCommand.sequence + 1, mode: data.mode };
      state.manual_off = data.mode === "off";
      setModeLocked(data.mode, "api");
      publish("wallportal/mode", state.mode, true);
      logEvent(`mode -> ${state.mode} (api)`);
    }
  } else if (path === "/api/idle") {
    const secs = parseInt(String(data.seconds ?? ""), 10);
    if (!Number.isNaN(secs)) {
      state.idle_seconds = Math.max(5, Math.min(3600, secs));
      state.version++;
      publish("wallportal/idle_seconds", String(state.idle_seconds), true);
      saveSettings();
      logEvent(`idle_seconds -> ${state.idle_seconds}`);
    }
  } else if (path === "/api/night") {
    state.manual_off = Boolean(data.on);
    if (state.manual_off) setModeLocked("off", "manual night/off");
    publish("wallportal/mode", state.mode, true);
    logEvent(`night override -> ${state.manual_off}`);
  } else {
    return new Response("not found", { status: 404 });
  }
  return jsonRes(publicState());
}

const server = Bun.serve({
  port: PORT,
  hostname: "0.0.0.0",
  async fetch(req) {
    try {
      const url = new URL(req.url);
      const p = url.pathname;

      if (req.method === "POST" && p.startsWith("/api/"))
        return await handlePost(p, req);
      if (req.method === "GET" && p === "/api/state")
        return jsonRes(publicState());
      if (req.method === "GET" && p === "/api/auth/status")
        return jsonRes({
          required: Boolean(remotePassword()),
          authed: remoteAuthed(req),
        });
      if (req.method === "GET" && p === "/api/display")
        return jsonRes({
          mode: state.mode,
          display_brightness_pct: displayBrightness(),
        });

      if (req.method === "GET" && p === "/api/notes") return jsonRes(notes);
      if (req.method === "GET" && p === "/api/showflow")
        return jsonRes(await showflowState());

      if (req.method === "GET" && p === "/api/chat/telegram") {
        const token = settings.chat.telegram_bot_token,
          chatId = settings.chat.telegram_chat_id;
        if (!token || !chatId)
          return jsonRes({
            configured: false,
            messages: [],
            error: "Telegram not configured (Settings → Chat)",
          });
        try {
          const j: any = await (
            await fetch(
              `https://api.telegram.org/bot${token}/getUpdates?limit=20&allowed_updates=["message"]`,
            )
          ).json();
          const messages = (j.result || [])
            .map((u: any) => ({
              from: u.message?.from?.first_name || "Telegram",
              text: u.message?.text || "",
              at: u.message?.date
                ? new Date(u.message.date * 1000).toISOString()
                : "",
            }))
            .filter((m: any) => m.text);
          return jsonRes({ configured: true, messages });
        } catch (e) {
          return jsonRes({ configured: true, messages: [], error: String(e) });
        }
      }

      if (req.method === "GET" && p === "/api/chat/discord") {
        if (!(
          settings.chat.discord_bot_token && settings.chat.discord_channel_id
        )) {
          return jsonRes({
            configured: Boolean(settings.chat.discord_webhook_url),
            send_only: Boolean(settings.chat.discord_webhook_url),
            messages: [],
            error: settings.chat.discord_webhook_url
              ? ""
              : "Discord bot not configured (Settings → Chat)",
          });
        }
        try {
          const res = await fetch(
            `https://discord.com/api/v10/channels/${settings.chat.discord_channel_id}/messages?limit=20`,
            {
              headers: {
                Authorization: `Bot ${settings.chat.discord_bot_token}`,
              },
            },
          );
          const arr: any[] = await res.json();
          const messages = (Array.isArray(arr) ? arr : [])
            .reverse()
            .map((m: any) => ({
              from: m.author?.username || "Discord",
              text: m.content || "",
              at: m.timestamp || "",
            }))
            .filter((m: any) => m.text);
          return jsonRes({ configured: true, messages });
        } catch (e) {
          return jsonRes({ configured: true, messages: [], error: String(e) });
        }
      }

      if (req.method === "GET" && p === "/api/update/bundle") {
        const bp = process.env.RELEASE_BUNDLE || "";
        if (bp && existsSync(bp)) return new Response(Bun.file(bp));
        return new Response("no bundle configured (set RELEASE_BUNDLE)", {
          status: 404,
        });
      }

      if (req.method === "GET" && p === "/api/artlist") {
        const items: any[] = [];
        const source =
          settings.art_source === "generated"
            ? "all"
            : settings.art_source || "all";
        // "favourites" draws from the whole pool, then filters to ♥ pieces.
        const pool = source === "favourites" ? "all" : source;
        if (pool === "all" || pool === "local") {
          try {
            for (const f of readdirSync(ART_DIR).sort()) {
              if (/\.(jpe?g|png|webp)$/i.test(f))
                items.push({ url: `/art/${f}`, source: "local", label: f });
            }
          } catch {
            /* no art dir */
          }
        }
        if (pool === "all" || pool === "immich")
          items.push(...(await immichItems()));
        if (pool === "all" || pool === "online") {
          try {
            const fresh = url.searchParams.get("fresh") === "1";
            // Serve from the reservoir (thousands of unseen pieces). On a
            // low reservoir, await a minimum fill so first load isn't
            // empty; the background loop keeps topping up to target.
            if (fresh || reservoirUnseenCount() < RESERVOIR_MIN_UNSEEN)
              await topUpArtReservoir(RESERVOIR_MIN_UNSEEN, 4);
            else
              void topUpArtReservoir(RESERVOIR_TARGET_UNSEEN, 2).catch(
                () => {},
              );
            items.push(...reservoirItems());
          } catch (e) {
            logEvent(`online art failed: ${e}`);
          }
        }
        // Favourited online pieces stay in rotation even when a random
        // batch didn't draw them (a fixed batch used to include them by
        // construction). Their stored URL is already a usable proxy URL.
        if (pool === "all" || pool === "online") {
          const present = new Set(items.map((it: any) => it.url));
          for (const favUrl of settings.art_favourites) {
            if (present.has(favUrl) || !favUrl.startsWith("/art/proxy?u="))
              continue;
            let source = "online";
            let label = "online: favourite";
            try {
              const u = new URL(favUrl, "http://wallportal");
              const host = new URL(u.searchParams.get("u") || "").hostname;
              source = host.includes("picsum")
                ? "picsum"
                : host.includes("wallhaven")
                  ? "wallhaven"
                  : host.includes("wikimedia")
                    ? "wikimedia"
                    : host.includes("openverse") ||
                        host.includes("flickr") ||
                        host.includes("staticflickr")
                      ? "openverse"
                      : host.includes("unsplash")
                        ? "unsplash"
                        : host.includes("pexels")
                          ? "pexels"
                          : host.includes("pixabay")
                            ? "pixabay"
                            : host.includes("wallpaperaccess")
                              ? "wallpaperaccess"
                              : host.includes("wallpaperscom")
                                ? "wallpaperscom"
                                : "online";
              label = `${source}: favourite`;
            } catch {}
            items.push({ url: favUrl, source, label });
          }
        }
        const favSet = new Set(settings.art_favourites);
        const annotated = items.map((it) => ({
          ...it,
          favourite: favSet.has(it.url),
          seen: artHistorySet.has(it.url),
        }));
        return jsonRes(
          source === "favourites"
            ? annotated.filter((it) => it.favourite)
            : annotated,
        );
      }

      if (req.method === "GET" && p === "/art/proxy") {
        const target = url.searchParams.get("u") || "";
        let parsed: URL | null = null;
        try {
          parsed = new URL(target);
        } catch {
          /* invalid below */
        }
        if (
          !parsed ||
          parsed.protocol !== "https:" ||
          isPrivateHost(parsed.hostname)
        ) {
          return new Response("blocked or invalid art URL", { status: 400 });
        }
        const hash = createHash("sha256").update(target).digest("hex");
        const cacheDir = nodePath.join(ART_DIR, ".online-cache");
        const cacheFile = nodePath.join(cacheDir, hash + ".jpg");
        try {
          if (existsSync(cacheFile))
            return new Response(Bun.file(cacheFile), {
              headers: { "Cache-Control": "public, max-age=86400, immutable" },
            });
          const res = await fetch(target, {
            headers: { "User-Agent": "wallportal/1.0" },
            signal: AbortSignal.timeout(20000),
            redirect: "follow",
          });
          if (!res.ok)
            return new Response(`upstream ${res.status}`, { status: 502 });
          const ctype = res.headers.get("content-type") || "";
          if (!ctype.startsWith("image/"))
            return new Response("not an image", { status: 502 });
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length > 15_000_000)
            return new Response(buf, { headers: { "Content-Type": ctype } });
          try {
            const { mkdirSync } = await import("node:fs");
            mkdirSync(cacheDir, { recursive: true });
            writeFileSync(cacheFile, buf);
            // Endless artwork must not grow this cache without bound:
            // every ~50 writes, drop the oldest files back to 200.
            if (++proxyCacheWrites % 50 === 0) {
              const files = readdirSync(cacheDir).filter((f) =>
                f.endsWith(".jpg"),
              );
              if (files.length > 300) {
                const byAge = files
                  .map(
                    (f) =>
                      [
                        f,
                        lstatSync(nodePath.join(cacheDir, f)).mtimeMs,
                      ] as const,
                  )
                  .sort((a, b) => a[1] - b[1]);
                for (const [f] of byAge.slice(0, files.length - 200)) {
                  try {
                    unlinkSync(nodePath.join(cacheDir, f));
                  } catch {}
                }
              }
            }
          } catch {
            /* cache is best-effort */
          }
          return new Response(buf, {
            headers: {
              "Content-Type": ctype,
              "Cache-Control": "public, max-age=86400, immutable",
            },
          });
        } catch (e) {
          return new Response(`proxy fetch failed: ${e}`, { status: 502 });
        }
      }

      if (req.method === "GET" && p.startsWith("/art/immich/")) {
        const cfg = CONFIG.immich || {};
        const key = process.env.IMMICH_API_KEY || "";
        if (!cfg.enabled || !key)
          return new Response("immich proxy disabled", { status: 404 });
        const assetId = nodePath.basename(decodeURIComponent(p));
        try {
          const res = await fetch(
            `${cfg.base_url!.replace(/\/$/, "")}/api/assets/${assetId}/original`,
            { headers: { "x-api-key": key } },
          );
          const buf = await res.arrayBuffer();
          return new Response(buf, {
            headers: { "Content-Type": "image/jpeg" },
          });
        } catch (e) {
          return new Response(`immich proxy error: ${e}`, { status: 502 });
        }
      }

      if (req.method === "GET" && p.startsWith("/art/")) {
        const name = nodePath.basename(decodeURIComponent(p));
        const fp = nodePath.join(ART_DIR, name);
        if (existsSync(fp)) {
          return new Response(Bun.file(fp), {
            headers: { "Cache-Control": "no-store" },
          });
        }
        return new Response("not found", { status: 404 });
      }

      if (req.method === "GET" && p === "/app.js") {
        return new Response(APP_JS, {
          headers: {
            "Content-Type": "text/javascript",
            "Cache-Control": "no-store",
          },
        });
      }

      if (
        req.method === "GET" &&
        (p === "/" || p === "/index.html" || p === "/style.css")
      ) {
        const fp = staticFile(p);
        if (fp)
          return new Response(Bun.file(fp), {
            headers: {
              "Cache-Control": "no-store",
              ...(p !== "/style.css" && url.searchParams.has("preview")
                ? {
                    // allow-same-origin is required when the remote is behind
                    // an auth proxy: an opaque-origin frame sends no session
                    // cookie, so asset requests get redirected to the login
                    // host and blocked. Isolation comes from the fetch
                    // override in preview mode (only the read-only art list
                    // passes through; every mutation stays simulated) and
                    // the sandbox blocking navigation/popups/forms.
                    "Content-Security-Policy": `sandbox allow-scripts allow-same-origin; default-src 'none'; script-src ${url.origin}; style-src ${url.origin} 'unsafe-inline'; img-src data: ${url.origin}; connect-src ${url.origin}; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'`,
                  }
                : {}),
            },
          });
      }
      return new Response("not found", { status: 404 });
    } catch (e) {
      logEvent(`http error: ${e}`);
      return new Response(JSON.stringify({ error: String(e) }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }
  },
});

logEvent(`wall portal started (Bun, no Home Assistant) on :${server.port}`);
void mqtt.runLoop();
void fetchWeather();
void fetchNews();
void lifxPollLoop();
void wfracPollLoop();
setInterval(() => {
  void tvProbeTick();
}, 60_000);
void tvProbeTick();
void checkForUpdate();
setInterval(() => {
  void checkForUpdate();
}, 6 * 3600_000);
// Keep the art reservoir topped up to thousands of unseen pieces: an
// initial fill shortly after boot, then a check every minute (each top-up
// draws only the random batches still needed).
setTimeout(() => {
  void topUpArtReservoir(RESERVOIR_TARGET_UNSEEN, 3).catch(() => {});
}, 1500);
setInterval(() => {
  void topUpArtReservoir(RESERVOIR_TARGET_UNSEEN, 2).catch(() => {});
}, 60_000);
setInterval(routineScheduleTick, 20_000);
setInterval(() => {
  void deviceTimerTick();
}, 5_000);
setTimeout(() => publishAllState("boot"), 500);
