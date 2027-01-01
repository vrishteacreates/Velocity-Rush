/* Velocity Rush — application shell: boot, networking, profile/settings, room actions. */

import {
  STORAGE_KEYS,
  carById,
  clamp,
  colorById,
  ensurePlayerName,
  loadProfile,
  loadSettings,
  normalizeHttpBase,
  randomDriverName,
  sanitizeName,
  saveProfile as persistProfile,
  saveSettings as persistSettings,
  toApiUrl,
  trackById,
} from "./config.js";
import { Net } from "./net.js";
import { GameAudio } from "./audio.js";
import { RaceController } from "./game.js";
import { UI } from "./ui.js";
import { initStreamlitBridge } from "./streamlit.js";

const $ = (id) => document.getElementById(id);

function normalizeRoomCode(raw) {
  return String(raw || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 6);
}

async function fetchWithTimeout(url, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: ctrl.signal, headers: { Accept: "application/json" }, cache: "no-store" });
  } finally {
    clearTimeout(timer);
  }
}

class App {
  constructor() {
    this.query = new URLSearchParams(window.location.search);
    this.config = null;
    this.settings = loadSettings();
    this.profile = loadProfile();
    this.audio = new GameAudio(this.settings);

    this.apiBase = window.location.origin;
    this.net = null;
    this.netStatus = "idle";
    this.latency = null;

    this.ui = null;
    this.race = null;
    this.view = "home";
    this.room = null;
    this.players = [];
    this.hasRoom = false;

    this.streamlitArgs = null;
    this._lastArgsKey = "";
    this._inviteArgSeen = "";
    this.inviteCode = normalizeRoomCode(this.query.get("room") || "");
    this._inviteAutoDone = false;
    this._inviteAutoRetry = false;
    this._inviteAutoActive = false;
    this._applyPrefsOnCreate = false;
    this._configuredRoomCode = "";
    this._nameTimer = 0;
    this._booting = false;
    this._booted = false;
    this._bootTimer = 0;
    this._practiceLockUntil = 0;

    this.bridge = initStreamlitBridge({ onArgs: (args) => this.onStreamlitArgs(args) });

    // The retry button must work even when the first boot fails before UI exists.
    $("boot-retry-btn")?.addEventListener("click", () => this.retryBoot());

    // Browsers only allow audio after a user gesture; unlock on first interaction.
    const unlock = () => this.audio.unlock();
    window.addEventListener("pointerdown", unlock, { passive: true });
    window.addEventListener("keydown", unlock);
  }

  /* ------------------------------------------------------------------ */
  /* Boot                                                                */
  /* ------------------------------------------------------------------ */

  async boot() {
    if (this._booting) return;
    this._booting = true;
    this._booted = false;
    this._setBootText("WARMING UP THE GRID…");
    this._hideBootError();

    try {
      let args = null;
      if (this.bridge.embedded) args = await this.bridge.waitForArgs(1700);
      if (args) this.streamlitArgs = args;
      if (this.streamlitArgs) {
        this._applyBootstrapArgs(this.streamlitArgs);
        this._applyInviteArg(this.streamlitArgs);
        this._lastArgsKey = JSON.stringify(this.streamlitArgs);
      }
      const candidateBase = this.resolveApiBase();
      this.apiBase = candidateBase;

      this._setBootText("SYNCING CIRCUITS…");
      const res = await fetchWithTimeout(toApiUrl(this.apiBase, "/api/config"), 12000);
      if (!res.ok) throw new Error(`Config request failed (${res.status})`);
      const cfg = await res.json();
      if (!cfg || !Array.isArray(cfg.cars) || !Array.isArray(cfg.tracks)) throw new Error("Malformed config payload");
      this.config = cfg;
      this._normalizeProfile();
      this.audio.applySettings(this.settings);

      if (!this.ui) {
        this.ui = new UI(this);
        this.ui.init();
        this.race = new RaceController(this);
      } else {
        this.ui.syncSettingsForm();
        this.ui.refreshProfile();
      }

      this._setBootText("LINKING TO RACE SERVER…");
      if (!this.net) {
        this.net = new Net({
          apiBase: this.apiBase,
          onMessage: (msg) => this.onMessage(msg),
          onStatus: (status) => this.onStatus(status),
          onWelcome: (msg) => this.onWelcome(msg),
          onLatency: (ms) => this.onLatency(ms),
        });
      } else {
        this.net.setApiBase(this.apiBase);
      }
      this.net.connect();
      this._booting = false;

      // If the WebSocket never greets us, surface a retry affordance.
      clearTimeout(this._bootTimer);
      const pendingNet = this.net;
      this._bootTimer = setTimeout(() => {
        if (!this._booted && this.net === pendingNet) {
          this._bootShowError("CAN'T REACH THE RACE SERVER — IS IT RUNNING?");
        }
      }, 9000);

      window.__velocityRush = this;
      document.dispatchEvent(new CustomEvent("velocityrush:ready", { detail: { app: this } }));
    } catch (err) {
      this._booting = false;
      console.error("[Velocity Rush] boot failed:", err);
      this._bootShowError("CAN'T REACH THE GAME SERVER — CHECK THE LINK AND RETRY");
    }
  }

  retryBoot() {
    if (this._booting) return;
    this._hideBootError();
    if (this._booted && this.net) {
      this._setBootText("RECONNECTING TO THE RACE SERVER…");
      this.net.reconnectNow();
      return;
    }
    this.boot();
  }

  resolveApiBase() {
    const args = this.streamlitArgs || {};
    const explicit = this.query.get("api") || args.apiBase || args.api_base || window.VELOCITY_API_BASE || "";
    if (explicit) return normalizeHttpBase(explicit);
    if (this.bridge.embedded) {
      const host = window.location.hostname || "localhost";
      const proto = window.location.protocol === "https:" ? "https:" : "http:";
      if (host === "localhost" || host === "127.0.0.1") return `${proto}//${host}:8000`;
      return `${proto}//${host}`;
    }
    return window.location.origin;
  }

  _setBootText(text) {
    if (this.ui) this.ui.setBootText(text);
    else {
      const node = $("boot-text");
      if (node) node.textContent = text;
    }
  }

  _hideBootError() {
    const boot = $("boot-screen");
    if (boot && !this._booted) boot.classList.remove("is-done");
    const retry = $("boot-retry-btn");
    if (retry) retry.classList.add("hidden");
  }

  _bootShowError(message) {
    const boot = $("boot-screen");
    if (boot) boot.classList.remove("is-done");
    const text = $("boot-text");
    if (text) text.textContent = message;
    const retry = $("boot-retry-btn");
    if (retry) retry.classList.remove("hidden");
  }

  _normalizeProfile() {
    const cfg = this.config;
    if (!cfg.cars.some((c) => c.id === this.profile.carId)) {
      this.profile.carId = cfg.defaults?.car_id || cfg.cars[0].id;
    }
    if (!cfg.colors.some((c) => c.id === this.profile.colorId)) {
      this.profile.colorId = cfg.defaults?.color_id || cfg.colors[0].id;
    }
    if (!cfg.tracks.some((t) => t.id === this.profile.trackId)) {
      this.profile.trackId = cfg.defaults?.track_id || cfg.tracks[0].id;
    }
    const lim = cfg.limits || {};
    this.profile.laps = clamp(Number(this.profile.laps) || 3, Number(lim.min_laps) || 1, Number(lim.max_laps) || 5);
    this.profile.name = sanitizeName(this.profile.name);
  }

  /* ------------------------------------------------------------------ */
  /* Streamlit args                                                      */
  /* ------------------------------------------------------------------ */

  /** Accept an invitation code forwarded by the Streamlit host (`?room=CODE`). */
  _applyInviteArg(args) {
    if (!args || typeof args !== "object") return;
    const raw = args.inviteCode ?? args.invite_code ?? args.room;
    if (typeof raw !== "string") return;
    const code = normalizeRoomCode(raw);
    if (!code || code === this._inviteArgSeen) return;
    this._inviteArgSeen = code;
    if (this.room || code.length !== 6) return;
    this.inviteCode = code;
    this._inviteAutoDone = false;
    this._inviteAutoRetry = false;
    if (this._booted && this.net && this.net.status === "online") {
      setTimeout(() => this._maybeAutoJoin(), 60);
    } else if (!this.net) {
      // Boot in progress: onWelcome() triggers the auto-join once linked.
      this._inviteAutoDone = false;
    }
  }

  _applyBootstrapArgs(args) {
    if (!args || typeof args !== "object") return;
    const patch = {};
    if (args.sound !== undefined) patch.sound = Boolean(args.sound);
    if (args.volume !== undefined) {
      let v = Number(args.volume);
      if (Number.isFinite(v)) {
        if (v > 1) v /= 100;
        patch.volume = clamp(v, 0, 1);
      }
    }
    if (Object.keys(patch).length) {
      Object.assign(this.settings, patch);
      persistSettings(this.settings);
      this.audio.applySettings(this.settings);
    }
  }

  onStreamlitArgs(args) {
    this.streamlitArgs = args || {};
    const key = JSON.stringify(this.streamlitArgs);
    if (key === this._lastArgsKey) return;
    this._lastArgsKey = key;
    if (!this.config || !this.ui) return; // applied by boot()
    this._applyBootstrapArgs(this.streamlitArgs);
    this._applyInviteArg(this.streamlitArgs);
    const nextBase = this.resolveApiBase();
    if (nextBase !== this.apiBase) {
      this.apiBase = nextBase;
      this.net.setApiBase(nextBase);
      this.net.reconnectNow();
      this.ui.updateDiagnostics();
    }
    this.ui.syncSettingsForm();
    this.ui.setSoundUI();
    this.ui.applyStreamlitProfile(this.streamlitArgs, { initial: false });
  }

  /* ------------------------------------------------------------------ */
  /* Net callbacks                                                       */
  /* ------------------------------------------------------------------ */

  onStatus(status) {
    this.netStatus = status;
    this.ui?.setServerStatus(status, this.latency);
    if (status === "online") {
      document.body.classList.remove("net-down");
    } else {
      document.body.classList.add("net-down");
      if (this.race?.active) this.race.onConnectionLost();
      if (this._booted && this.ui) {
        if (status === "offline") this.ui.toast("warning", "Connection to the race server was closed.");
      }
    }
  }

  onLatency(ms) {
    this.latency = ms;
    this.ui?.setLatency(ms);
  }

  onWelcome(msg) {
    this._booted = true;
    clearTimeout(this._bootTimer);
    this._hideBootError();
    this.ui?.hideBoot();
    this.ui?.updateDiagnostics();

    if (!msg.resumed) {
      const hadRoom = Boolean(this.room);
      this.room = null;
      this.players = [];
      this.hasRoom = false;
      this._inviteAutoActive = false;
      this._applyPrefsOnCreate = false;
      if (hadRoom && this.race) this.race.close();
      this.ui?.onRoomCleared();
      if (this.inviteCode && !this._inviteAutoDone) {
        setTimeout(() => this._maybeAutoJoin(), 60);
      }
    } else if (this.inviteCode) {
      this.inviteCode = "";
      this.ui?.hideInvite();
    }
  }

  onMessage(msg) {
    switch (msg.t) {
      case "room_state":
        this.onRoomState(msg);
        break;
      case "s":
      case "snapshot":
        this.race?.onSnapshot(msg);
        break;
      case "ev":
      case "events":
        this.race?.onEvent(msg);
        break;
      case "race_started":
        this.race?.onRaceStarted();
        this.ui?.updateDiagnostics();
        break;
      case "finish_window":
        this.race?.onFinishWindow(msg);
        break;
      case "results":
        this.onResults(msg);
        break;
      case "left":
        this.onLeft();
        break;
      case "kicked":
        this.onKicked(msg);
        break;
      case "error":
        this.onError(msg);
        break;
      default:
        break;
    }
  }

  onRoomState(msg) {
    const room = msg.room;
    if (!room) return;
    const players = Array.isArray(msg.players) ? msg.players : [];
    const prevRoom = this.room;
    const sameRoom = Boolean(prevRoom && prevRoom.code === room.code);
    const prevStatus = sameRoom ? prevRoom.status : null;

    this.room = room;
    this.players = players;
    this.hasRoom = true;
    this._inviteAutoActive = false;
    if (room.mode === "multi") {
      this.inviteCode = "";
      this._inviteAutoDone = true;
      this._practiceLockUntil = 0;
    }
    this.ui?.clearLoading();

    // The race controller manages countdown / racing / finished overlays and
    // closes itself when the room returns to the lobby.
    this.race?.onRoomState(msg);

    const isMultiLobby = room.mode === "multi" && room.status === "lobby";
    if (isMultiLobby) {
      const isHost = room.host_id === this.net.playerId;
      if (isHost && this._applyPrefsOnCreate) {
        this._applyPrefsOnCreate = false;
        const patch = {};
        const prefTrack = trackById(this.config, this.profile.trackId)?.id;
        if (prefTrack && room.track_id !== prefTrack) patch.track_id = prefTrack;
        const lim = this.config.limits || {};
        const prefLaps = clamp(Number(this.profile.laps) || 3, Number(lim.min_laps) || 1, Number(lim.max_laps) || 5);
        if (room.laps !== prefLaps) patch.laps = prefLaps;
        if (Object.keys(patch).length) this.net.send({ type: "set_config", ...patch });
      }
      this.ui?.refreshLobby();
      if (!sameRoom || prevStatus !== "lobby") this.ui?.navigate("lobby");
    } else {
      this.ui?.refreshLobby();
    }
    this.ui?.updateDiagnostics();
  }

  onResults(msg) {
    this.race?.onResults(msg);
    this.ui?.updateDiagnostics();
  }

  onLeft() {
    const wasSolo = this.room?.mode === "solo";
    this.room = null;
    this.players = [];
    this.hasRoom = false;
    this._applyPrefsOnCreate = false;
    this.race?.close();
    this.ui?.onRoomCleared();
    this.ui?.navigate(wasSolo ? "home" : "lobby");
  }

  onKicked(msg) {
    const wasSolo = this.room?.mode === "solo";
    this.room = null;
    this.players = [];
    this.hasRoom = false;
    this.inviteCode = "";
    this._inviteAutoDone = true;
    this._applyPrefsOnCreate = false;
    this.race?.close();
    this.ui?.onRoomCleared();
    this.ui?.navigate(wasSolo ? "home" : "lobby");
    this.ui?.toast("warning", msg.message || "You were removed from the room by the host.");
  }

  onError(msg) {
    const code = msg.code || "error";
    this.ui?.clearLoading();
    this._practiceLockUntil = 0;

    if (code === "name_taken") {
      if (this._inviteAutoActive && !this._inviteAutoRetry) {
        this._inviteAutoRetry = true;
        this.profile.name = randomDriverName();
        persistProfile(this.profile);
        this.ui?.refreshProfile();
        this.ui?.syncNameInputs(true);
        this.ui?.setLoading("join", true);
        this.net.send({
          type: "join_room",
          code: this.inviteCode,
          name: this.profile.name,
          car_id: this.profile.carId,
          color: this.profile.colorId,
        });
        return;
      }
      this._inviteAutoActive = false;
      const me = this.players.find((p) => p.player_id === this.net.playerId);
      if (this.room && me) {
        this.profile.name = me.name;
        persistProfile(this.profile);
        this.ui?.refreshProfile();
        this.ui?.syncNameInputs(true);
        this.ui?.toast("error", "That name is already taken in this room — keeping your previous name.");
        return;
      }
      this.inviteCode = "";
      this.ui?.onRoomCleared();
    }

    if (
      this._inviteAutoActive &&
      ["room_not_found", "race_in_progress", "race_finished", "room_full", "room_unavailable"].includes(code)
    ) {
      this._inviteAutoActive = false;
    }
    if (code === "host_only" || code === "not_ready" || code === "need_players" || code === "invalid_state") {
      this._applyPrefsOnCreate = false;
    }
    this.ui?.toast("error", msg.message || "Something went wrong.");
  }

  /* ------------------------------------------------------------------ */
  /* Navigation + identity                                               */
  /* ------------------------------------------------------------------ */

  navigate(view) {
    if (this.race?.active) return;
    if (this.room && this.room.mode === "multi" && this.room.status !== "lobby" && view !== "lobby" && view !== "home") {
      // While a multiplayer race/results are running, the overlay owns the screen.
      return;
    }
    this.ui?.navigate(view);
  }

  persistView() {
    /* view persistence is intentionally session-only */
  }

  refreshTopbar() {
    this.ui?.refreshIdentity();
  }

  onNameInput(raw, source) {
    this.profile.name = sanitizeName(raw);
    persistProfile(this.profile);
    this.ui?.refreshIdentity();
    clearTimeout(this._nameTimer);
    this._nameTimer = setTimeout(() => this._syncNameNow(), 600);
  }

  onNameCommit(source) {
    clearTimeout(this._nameTimer);
    let name = sanitizeName(this.profile.name);
    if (name.length < 2) {
      this.profile.name = name;
      ensurePlayerName(this.profile);
      name = this.profile.name;
    } else {
      this.profile.name = name;
    }
    persistProfile(this.profile);
    this.ui?.refreshProfile();
    this.ui?.syncNameInputs(true);
    this._syncNameNow();
  }

  _syncNameNow() {
    clearTimeout(this._nameTimer);
    if (!this._canSyncRoom()) return;
    const me = this.players.find((p) => p.player_id === this.net.playerId);
    if (!me) return;
    const name = sanitizeName(this.profile.name);
    if (name.length >= 2 && name.toLowerCase() !== String(me.name || "").toLowerCase()) {
      this.net.send({ type: "update_player", name });
    }
  }

  _canSyncRoom() {
    return Boolean(
      this.room &&
        this.room.mode === "multi" &&
        (this.room.status === "lobby" || this.room.status === "finished") &&
        this.net &&
        this.net.isOpen
    );
  }

  syncPlayerToRoom() {
    if (!this._canSyncRoom()) return;
    const me = this.players.find((p) => p.player_id === this.net.playerId);
    if (!me) return;
    if (me.car_id === this.profile.carId && me.color === this.profile.colorId) return;
    this.net.send({ type: "update_player", car_id: this.profile.carId, color: this.profile.colorId });
  }

  /* ------------------------------------------------------------------ */
  /* Profile + settings actions                                          */
  /* ------------------------------------------------------------------ */

  chooseCar(id) {
    if (!this.config.cars.some((c) => c.id === id) || this.profile.carId === id) return;
    this.setProfile({ carId: id });
  }

  chooseColor(id) {
    if (!this.config.colors.some((c) => c.id === id) || this.profile.colorId === id) return;
    this.setProfile({ colorId: id });
  }

  chooseTrack(id) {
    if (!this.config.tracks.some((t) => t.id === id)) return;
    if (this.profile.trackId !== id) this.setProfile({ trackId: id });
    else this._onTrackChosen();
  }

  _onTrackChosen() {
    if (!this.room || this.room.mode !== "multi" || this.room.status !== "lobby") return;
    if (this.room.host_id !== this.net.playerId) return;
    if (this.room.track_id !== this.profile.trackId) this.updateConfig({ track_id: this.profile.trackId });
  }

  setProfile(patch, { sync = true, save = true, quiet = false } = {}) {
    let trackChanged = false;
    for (const [k, v] of Object.entries(patch)) {
      if (this.profile[k] !== v) {
        if (k === "trackId") trackChanged = true;
        this.profile[k] = v;
      }
    }
    if (save) persistProfile(this.profile);
    this.ui?.refreshProfile();
    if (trackChanged) this._onTrackChosen();
    if (sync) this.syncPlayerToRoom();
    if (!quiet) this.ui?.updateDiagnostics();
  }

  saveSettings(patch, { quiet = false } = {}) {
    Object.assign(this.settings, patch);
    persistSettings(this.settings);
    this.audio.applySettings(this.settings);
    if (this.ui) {
      this.ui.setSoundUI();
      if (patch.quality !== undefined) {
        this.race?.renderer.setQuality(this.settings.quality);
        this.ui.refreshProfile();
        this.ui.redrawCurrentView();
      }
      if (patch.mouseDrive !== undefined) this.race?.syncMouseMode();
      if (!quiet) this.ui.syncSettingsForm();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Room actions                                                        */
  /* ------------------------------------------------------------------ */

  _guardOnline() {
    if (!this.net || this.net.status !== "online") {
      this.ui?.toast("warning", "Not connected to the race server yet — hang tight or reconnect from Settings.");
      return true;
    }
    return false;
  }

  _preparedName() {
    let name = sanitizeName(this.profile.name);
    if (name.length < 2) {
      ensurePlayerName(this.profile);
      name = this.profile.name;
    } else if (name !== this.profile.name) {
      this.profile.name = name;
    }
    persistProfile(this.profile);
    this.ui?.syncNameInputs(true);
    return name;
  }

  quickPractice(trackId) {
    if (this._guardOnline()) return;
    const now = performance.now();
    if (now < this._practiceLockUntil) return;
    this._practiceLockUntil = now + 1800;
    const cfg = this.config;
    const lim = cfg.limits || {};
    const chosen =
      (trackId && cfg.tracks.some((t) => t.id === trackId) && trackId) ||
      trackById(cfg, this.profile.trackId)?.id ||
      cfg.defaults?.track_id;
    if (chosen !== this.profile.trackId) this.setProfile({ trackId: chosen }, { sync: false });
    const name = this._preparedName();
    const laps = clamp(Number(this.profile.laps) || 3, Number(lim.min_laps) || 1, Number(lim.max_laps) || 5);
    this.ui?.refreshIdentity();
    this.net.send({
      type: "create_solo",
      name,
      car_id: this.profile.carId,
      color: this.profile.colorId,
      track_id: chosen,
      laps,
    });
  }

  createRoom() {
    if (this._guardOnline()) return;
    clearTimeout(this._nameTimer);
    const name = this._preparedName();
    this._applyPrefsOnCreate = true;
    this.ui?.refreshProfile();
    this.ui?.setLoading("create", true);
    this.net.send({ type: "create_room", name, car_id: this.profile.carId, color: this.profile.colorId });
    setTimeout(() => this.ui?.setLoading("create", false), 6500);
  }

  joinRoom(rawCode, { auto = false } = {}) {
    if (this._guardOnline()) return;
    const code = normalizeRoomCode(rawCode);
    if (code.length !== 6) {
      this.ui?.toast("warning", "Enter the 6-character room code from your invite.");
      return;
    }
    if (this.room) {
      this.ui?.toast("warning", "Leave your current room before joining another one.");
      return;
    }
    clearTimeout(this._nameTimer);
    const name = this._preparedName();
    this.ui?.syncNameInputs(true);
    this.ui?.setLoading("join", true);
    this.net.send({ type: "join_room", code, name, car_id: this.profile.carId, color: this.profile.colorId });
    setTimeout(() => this.ui?.setLoading("join", false), 6500);
  }

  _maybeAutoJoin() {
    if (this._inviteAutoDone || !this.inviteCode || this.room) return;
    if (!this.net || this.net.status !== "online" || !this.net.welcome) return;
    if (this.inviteCode.length !== 6) {
      this.ui?.toast("warning", "That invite code looks incomplete.");
      this.ui?.navigate("lobby");
      return;
    }
    this._inviteAutoDone = true;
    this._inviteAutoActive = true;
    this.ui?.navigate("lobby");
    this.joinRoom(this.inviteCode, { auto: true });
  }

  leaveRoom() {
    if (!this.room) return;
    clearTimeout(this._nameTimer);
    if (this.net?.isOpen) this.net.send({ type: "leave_room" });
  }

  toggleReady() {
    if (!this.room || this.room.mode !== "multi" || this.room.status !== "lobby" || !this.net?.isOpen) return;
    const me = this.players.find((p) => p.player_id === this.net.playerId);
    const next = !me?.ready;
    this.net.send({ type: "set_ready", ready: next });
    if (next) this.audio.ready();
    else this.audio.unready();
    if (this.ui) {
      const btn = $("ready-btn");
      btn?.classList.toggle("is-loading", true);
      setTimeout(() => btn?.classList.remove("is-loading"), 1200);
    }
  }

  updateConfig(patch) {
    if (!this.room || this.room.status !== "lobby" || this.room.host_id !== this.net.playerId) return;
    if (!this.net?.isOpen) return;
    this.net.send({ type: "set_config", ...patch });
  }

  startRace() {
    if (!this.room || this.room.status !== "lobby" || this.room.host_id !== this.net.playerId) return;
    if (!this.net?.isOpen) return;
    this.ui?.setLoading("start", true);
    this.net.send({ type: "start_race" });
    setTimeout(() => this.ui?.setLoading("start", false), 4000);
  }

  confirmKick(playerId) {
    const target = this.players.find((p) => p.player_id === playerId);
    if (!target) return;
    this.ui?.showModal({
      title: "Remove driver?",
      message: `${target.name} will be removed from the room. They can rejoin with the invite link if a seat is still open.`,
      confirmLabel: "REMOVE DRIVER",
      cancelLabel: "KEEP",
      danger: true,
      onConfirm: () => {
        this.net?.send({ type: "kick_player", player_id: playerId });
      },
    });
  }

  requestLeaveRace() {
    if (!this.race?.active || !this.room) return;
    const solo = this.room.mode === "solo";
    const finished = this.race.phase === "finished";
    const doLeave = () => {
      this.audio.click();
      this.leaveRoom();
    };
    if (finished) {
      doLeave();
      return;
    }
    this.ui?.showModal({
      title: solo ? "End practice run?" : "Leave the race?",
      message: solo
        ? "Your current practice run will be abandoned and won't be scored."
        : "Your car will retire and you'll leave the room. You can rejoin with the invite code once the room is back in the lobby.",
      confirmLabel: solo ? "END RUN" : "LEAVE RACE",
      cancelLabel: "KEEP RACING",
      danger: true,
      onConfirm: doLeave,
    });
  }

  reconnect() {
    if (!this.net) return;
    this.audio.click();
    this.net.reconnectNow();
    this.ui?.toast("info", "Reconnecting to the race server…");
  }

  confirmResetData() {
    this.audio.click();
    this.ui?.showModal({
      title: "Reset local data?",
      message: "This clears your saved driver name, car, paint and settings on this device. Any open room will be left.",
      confirmLabel: "RESET DATA",
      cancelLabel: "CANCEL",
      danger: true,
      onConfirm: () => {
        try {
          localStorage.removeItem(STORAGE_KEYS.settings);
          localStorage.removeItem(STORAGE_KEYS.profile);
          sessionStorage.removeItem(STORAGE_KEYS.token);
        } catch (_) {
          /* ignore */
        }
        try {
          this.net?.disconnect();
        } catch (_) {
          /* ignore */
        }
        window.location.reload();
      },
    });
  }

  /* ------------------------------------------------------------------ */
  /* Hooks called by RaceController                                      */
  /* ------------------------------------------------------------------ */

  onRaceOpened() {
    document.body.classList.add("in-race");
    this.ui?.closeModal();
  }

  onRaceClosed() {
    document.body.classList.remove("in-race");
  }
}

const app = new App();
window.addEventListener("beforeunload", () => {
  try {
    app.net?.disconnect();
  } catch (_) {
    /* ignore */
  }
});
app.boot();

export default app;
