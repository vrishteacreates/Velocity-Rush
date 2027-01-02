/* Velocity Rush — client-side constants, local storage and formatting helpers. */

export const APP_VERSION = "1.0.0";
export const STORAGE_KEYS = {
  settings: "velocity-rush:settings:v1",
  profile: "velocity-rush:profile:v1",
  token: "velocity-rush:token",
};

export const DEFAULT_SETTINGS = {
  sound: true,
  volume: 0.7,
  quality: "high",
  showNames: true,
  shake: true,
  particles: true,
  // Mouse-only driving: hold the on-screen steering circle and drag.
  mouseDrive: true,
};

export const DEFAULT_PROFILE = {
  name: "",
  carId: "vortex-gt",
  colorId: "cryo",
  trackId: "neon-harbor",
  laps: 3,
};

/** Interpolation delay in milliseconds between the newest snapshot and render time. */
export const INTERP_DELAY_MS = 90;
/** How often (ms) the client sends its control frame while racing. */
export const INPUT_SEND_INTERVAL_MS = 33;
/** Client ping cadence. */
export const PING_INTERVAL_MS = 2000;

export function normalizeRoomCode(raw) {
  return String(raw || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 6);
}

/** Accepts a bare room code or a pasted invite link (`...?room=CODE`). */
export function extractRoomCode(raw) {
  const text = String(raw ?? "").trim();
  const match = text.match(/[?&#]room=([A-Za-z0-9]{1,12})/i);
  if (match) return normalizeRoomCode(match[1]);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) || text.includes("/")) return "";
  return normalizeRoomCode(text);
}

export function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return { ...fallback, ...parsed };
  } catch (_) {
    /* ignore corrupt storage */
  }
  return fallback;
}

export function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (_) {
    /* storage may be unavailable in private mode */
  }
}

export function loadSettings() {
  const s = readJSON(STORAGE_KEYS.settings, DEFAULT_SETTINGS);
  s.sound = Boolean(s.sound);
  s.volume = Math.max(0, Math.min(1, Number(s.volume)));
  if (!Number.isFinite(s.volume)) s.volume = 0.7;
  if (!["high", "balanced", "performance"].includes(s.quality)) s.quality = "high";
  s.showNames = Boolean(s.showNames);
  s.shake = Boolean(s.shake);
  s.particles = Boolean(s.particles);
  s.mouseDrive = s.mouseDrive !== false;
  return s;
}

export function saveSettings(settings) {
  writeJSON(STORAGE_KEYS.settings, settings);
}

export function loadProfile() {
  const p = readJSON(STORAGE_KEYS.profile, DEFAULT_PROFILE);
  p.name = typeof p.name === "string" ? p.name.slice(0, 16) : "";
  p.laps = Math.max(1, Math.min(5, Number(p.laps) || 3));
  return p;
}

export function saveProfile(profile) {
  writeJSON(STORAGE_KEYS.profile, {
    name: profile.name || "",
    carId: profile.carId,
    colorId: profile.colorId,
    trackId: profile.trackId,
    laps: profile.laps,
  });
}

export function getStoredToken() {
  try {
    return sessionStorage.getItem(STORAGE_KEYS.token) || "";
  } catch (_) {
    return "";
  }
}

export function storeToken(token) {
  try {
    if (token) sessionStorage.setItem(STORAGE_KEYS.token, token);
    else sessionStorage.removeItem(STORAGE_KEYS.token);
  } catch (_) {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* Name helpers                                                        */
/* ------------------------------------------------------------------ */

const NAME_CLEAN_RE = /[^\p{L}\p{N}_ .\-]/gu;

export function sanitizeName(raw) {
  let cleaned = String(raw ?? "").replace(NAME_CLEAN_RE, "");
  cleaned = cleaned.replace(/\s+/g, " ").replace(/^[ .\-_]+|[ .\-_]+$/g, "");
  return Array.from(cleaned).slice(0, 16).join("").trim();
}

const NAME_ADJECTIVES = ["Nitro", "Turbo", "Apex", "Drift", "Neon", "Ghost", "Blaze", "Vortex", "Solar", "Prime", "Hyper", "Frost"];
const NAME_NOUNS = ["Fox", "Hawk", "Wolf", "Comet", "Rider", "Falcon", "Tiger", "Cobra", "Pulse", "Ace", "Bolt", "Phantom"];

export function randomDriverName() {
  const a = NAME_ADJECTIVES[Math.floor(Math.random() * NAME_ADJECTIVES.length)];
  const n = NAME_NOUNS[Math.floor(Math.random() * NAME_NOUNS.length)];
  const num = Math.floor(10 + Math.random() * 89);
  return `${a}${n}${num}`;
}

/** Generates a random display name when the player hasn't chosen one yet. */
export function ensurePlayerName(profile) {
  if (!sanitizeName(profile.name) || sanitizeName(profile.name).length < 2) {
    profile.name = randomDriverName();
  } else {
    profile.name = sanitizeName(profile.name);
  }
  return profile.name;
}

/* ------------------------------------------------------------------ */
/* Catalogue lookups                                                   */
/* ------------------------------------------------------------------ */

export function carById(config, id) {
  return config?.cars?.find((c) => c.id === id) || config?.cars?.[0] || null;
}

export function colorById(config, id) {
  return config?.colors?.find((c) => c.id === id) || config?.colors?.[0] || null;
}

export function trackById(config, id) {
  return config?.tracks?.find((t) => t.id === id) || config?.tracks?.[0] || null;
}

/* ------------------------------------------------------------------ */
/* Formatting / small utilities                                        */
/* ------------------------------------------------------------------ */

export function formatTime(seconds, decimals = 3) {
  if (seconds === null || seconds === undefined || !Number.isFinite(Number(seconds)) || Number(seconds) < 0) return "—";
  const s = Number(seconds);
  const mins = Math.floor(s / 60);
  const secs = s - mins * 60;
  const secStr = secs.toFixed(decimals);
  return `${mins}:${secs < 10 ? "0" : ""}${secStr}`;
}

export function formatGap(seconds) {
  if (seconds === null || seconds === undefined) return "—";
  return `+${Number(seconds).toFixed(3)}s`;
}

export function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function hexToRgb(hex) {
  let h = String(hex || "#18d8ff").replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const num = parseInt(h, 16);
  if (!Number.isFinite(num)) return { r: 24, g: 216, b: 255 };
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

export function rgba(hex, alpha) {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r},${g},${b},${alpha})`;
}

export function shade(hex, amount) {
  const { r, g, b } = hexToRgb(hex);
  const mix = (c) => (amount >= 0 ? Math.round(c + (255 - c) * amount) : Math.round(c * (1 + amount)));
  const toHex = (c) => Math.max(0, Math.min(255, mix(c))).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function ordinal(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "—";
  const s = ["th", "st", "nd", "rd"];
  const v100 = Math.abs(v) % 100;
  const v10 = v100 % 10;
  return v + (s[(v10 - 20) % 10] || s[v100] || s[0]);
}

export function prefersReducedMotion() {
  return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function isEmbedded() {
  try {
    return window.parent && window.parent !== window;
  } catch (_) {
    return true;
  }
}

export function isTouchDevice() {
  return (
    (navigator.maxTouchPoints || 0) > 0 ||
    ("ontouchstart" in window) ||
    (window.matchMedia && window.matchMedia("(pointer: coarse)").matches)
  );
}

/** Computes the API base URL for standalone or Streamlit-embedded operation. */
export function resolveApiBase(queryBase, streamlitBase) {
  const explicit = queryBase || streamlitBase || "";
  if (explicit) return normalizeHttpBase(explicit);
  return window.location.origin;
}

export function normalizeHttpBase(value) {
  let v = String(value || "").trim();
  if (!v) return window.location.origin;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) v = "https://" + v;
  try {
    const u = new URL(v);
    const proto = u.protocol === "wss:" ? "https:" : u.protocol === "ws:" ? "http:" : u.protocol;
    return `${proto}//${u.host}${u.pathname.replace(/\/+$/, "")}`;
  } catch (_) {
    return window.location.origin;
  }
}

export function toWsUrl(apiBase, token) {
  const base = normalizeHttpBase(apiBase);
  const wsBase = base.replace(/^http/i, "ws");
  const url = new URL(wsBase + "/ws");
  if (token) url.searchParams.set("token", token);
  return url.toString();
}

export function toApiUrl(apiBase, path) {
  const base = normalizeHttpBase(apiBase);
  return base + (path.startsWith("/") ? path : `/${path}`);
}
