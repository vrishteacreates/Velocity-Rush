/* Velocity Rush — real-time race controller.
 *
 * Responsibilities:
 *  - turns the room_state / snapshot / event stream into an interpolated 60+ FPS view
 *  - samples keyboard + touch controls and sends tiny 5-boolean input frames at ~30 Hz
 *  - drives HUD, minimap, countdown, live standings, results overlay and reconnection UI
 */

import {
  INTERP_DELAY_MS,
  INPUT_SEND_INTERVAL_MS,
  carById,
  clamp,
  colorById,
  formatTime,
  isTouchDevice,
  ordinal,
  trackById,
} from "./config.js";
import { RaceRenderer } from "./race-view.js";

const POINTS_BY_POSITION = { 1: 10, 2: 7, 3: 5, 4: 3, 5: 2, 6: 1 };
const $ = (id) => document.getElementById(id);

const KEY_MAP = {
  KeyW: "up",
  ArrowUp: "up",
  KeyS: "down",
  ArrowDown: "down",
  KeyA: "left",
  ArrowLeft: "left",
  KeyD: "right",
  ArrowRight: "right",
  Space: "nitro",
};

const EMPTY_INPUT = { up: false, down: false, left: false, right: false, nitro: false };

export class RaceController {
  constructor(app) {
    this.app = app;
    this.active = false;
    this.phase = "idle"; // idle | countdown | racing | finished
    this.room = null;
    this.roomCode = "";
    this.mode = "multi";
    this.laps = 3;
    this.track = null;
    this.players = [];
    this.localSlot = 0;
    this.metaBySlot = {};

    this.cycleKey = "";
    this.countdownStartMs = 0;
    this.countdownDurationMs = 3000;
    this.countdownExpired = false;
    this.goPlayed = false;
    this.goUntil = 0;
    this.lastBeep = null;

    this.snapshots = [];
    this.states = [];
    this.statesBySlot = new Map();
    this.latestBySlot = new Map();
    this.raceTime = 0;
    this.results = null;

    this.finishWindowUntil = 0;
    this.bannerText = "";
    this.bannerUntil = 0;
    this._lastBannerText = "";
    this._localFinished = false;
    this._resultsKey = "";

    this.keyboard = { ...EMPTY_INPUT };
    this.touch = { ...EMPTY_INPUT };
    // Mouse steering circle: active while the pointer is held down on the pad.
    this.mouse = { ...EMPTY_INPUT, active: false, ptrId: null, nx: 0, ny: 0 };
    this.inputDirty = false;
    this.lastInputSent = 0;

    this.raf = 0;
    this._loopBound = this._loop.bind(this);
    this.lastFrame = 0;
    this._hud = {};
    this._standingsKey = "";
    this._standingsAt = 0;
    this._speedoLen = 326.7;
    this._isTouch = isTouchDevice();

    this.dom = {
      root: $("race-root"),
      canvas: $("race-canvas"),
      hud: $("race-hud"),
      exitBtn: $("race-exit-btn"),
      countdown: $("countdown-overlay"),
      countdownNumber: $("countdown-number"),
      countdownSub: $("countdown-sub"),
      startLights: $("start-lights"),
      reconnect: $("reconnect-overlay"),
      results: $("results-overlay"),
      resultsKicker: $("results-kicker"),
      resultsTitle: $("results-title"),
      resultsSubtitle: $("results-subtitle"),
      resultsPlace: $("results-my-place"),
      resultsTbody: $("results-tbody"),
      resultsHint: $("results-hint"),
      resultsLeave: $("results-leave-btn"),
      resultsLobby: $("results-lobby-btn"),
      raceAgain: $("race-again-btn"),
      pos: $("hud-pos"),
      posTotal: $("hud-pos-total"),
      lap: $("hud-lap"),
      lapTotal: $("hud-lap-total"),
      time: $("hud-time"),
      lastLap: $("hud-last-lap"),
      bestLap: $("hud-best-lap"),
      standings: $("hud-standings"),
      speed: $("hud-speed"),
      speedoFill: $("speedo-fill"),
      speedoTrack: document.querySelector(".speedo-track"),
      nitroPct: $("hud-nitro-pct"),
      nitroFill: $("hud-nitro-fill"),
      nitroBar: document.querySelector(".nitro-bar"),
      boostLabel: $("hud-boost-label"),
      trackName: $("hud-track-name"),
      minimapLabel: $("minimap-track-name"),
      modeTag: $("hud-mode-tag"),
      wrongWay: $("wrong-way"),
      banner: $("race-banner"),
      minimap: $("minimap-canvas"),
      mousePad: $("mouse-pad"),
      mouseKnob: $("mouse-pad-knob"),
    };

    this.renderer = new RaceRenderer(this.dom.canvas, this.dom.minimap);
    this._initSpeedo();
    this._bindEvents();
  }

  get settings() {
    return this.app.settings;
  }

  _initSpeedo() {
    // 260-degree gauge arc: radius 72 around (100, 96).
    const d = "M 44.8 142.3 A 72 72 0 1 1 155.2 142.3";
    if (this.dom.speedoTrack) this.dom.speedoTrack.setAttribute("d", d);
    if (this.dom.speedoFill) {
      this.dom.speedoFill.setAttribute("d", d);
      try {
        const len = this.dom.speedoFill.getTotalLength();
        if (len > 0) this._speedoLen = len;
      } catch (_) {
        /* keep estimated length */
      }
      this.dom.speedoFill.style.strokeDasharray = `${this._speedoLen}`;
      this.dom.speedoFill.style.strokeDashoffset = `${this._speedoLen}`;
    }
  }

  _bindEvents() {
    // Keyboard controls (always listening; only react while racing).
    window.addEventListener("keydown", (e) => {
      if (!this.active) return;
      const action = KEY_MAP[e.code];
      if (!action) {
        if (e.code === "Escape" && this.phase !== "finished" && !e.repeat) {
          this.app.requestLeaveRace();
        }
        return;
      }
      e.preventDefault();
      this.app.audio.unlock();
      if (e.repeat) return;
      if (!this.keyboard[action]) {
        this.keyboard[action] = true;
        this.inputDirty = true;
      }
    });
    window.addEventListener("keyup", (e) => {
      const action = KEY_MAP[e.code];
      if (!action) return;
      if (this.active) e.preventDefault();
      if (this.keyboard[action]) {
        this.keyboard[action] = false;
        this.inputDirty = true;
      }
    });

    const releaseAll = () => {
      if (!this.active) return;
      this._clearInputs();
      this._sendInputs(true);
    };
    window.addEventListener("blur", releaseAll);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) releaseAll();
    });

    // Touch controls.
    const buttons = this.dom.root.querySelectorAll("[data-ctrl]");
    buttons.forEach((btn) => {
      const ctrl = btn.dataset.ctrl;
      const press = (e) => {
        e.preventDefault();
        this.app.audio.unlock();
        try {
          btn.setPointerCapture(e.pointerId);
        } catch (_) {
          /* ignore */
        }
        btn.classList.add("pressed");
        if (!this.touch[ctrl]) {
          this.touch[ctrl] = true;
          this.inputDirty = true;
        }
      };
      const release = (e) => {
        e.preventDefault();
        btn.classList.remove("pressed");
        if (this.touch[ctrl]) {
          this.touch[ctrl] = false;
          this.inputDirty = true;
        }
      };
      btn.addEventListener("pointerdown", press);
      btn.addEventListener("pointerup", release);
      btn.addEventListener("pointercancel", release);
      btn.addEventListener("lostpointercapture", release);
      btn.addEventListener("contextmenu", (e) => e.preventDefault());
    });

    // Mouse steering circle (hold + drag; pointer capture keeps tracking outside the pad).
    this._bindMousePad();

    this.dom.exitBtn.addEventListener("click", () => {
      this.app.audio.unlock();
      this.app.audio.click();
      this.app.requestLeaveRace();
    });
    this.dom.raceAgain.addEventListener("click", () => {
      if (this.dom.raceAgain.disabled) return;
      this.app.audio.click();
      this.dom.raceAgain.classList.add("is-loading");
      this.app.net.send({ type: "race_again" });
      setTimeout(() => this.dom.raceAgain.classList.remove("is-loading"), 1500);
    });
    this.dom.resultsLobby.addEventListener("click", () => {
      if (this.dom.resultsLobby.disabled) return;
      this.app.audio.click();
      this.app.net.send({ type: "return_to_lobby" });
    });
    this.dom.resultsLeave.addEventListener("click", () => {
      this.app.audio.click();
      this.app.requestLeaveRace();
    });

    window.addEventListener("resize", () => {
      if (this.active) this.renderer.resize();
    });
  }

  /* ------------------------------------------------------------------ */
  /* Input handling                                                      */
  /* ------------------------------------------------------------------ */

  _currentInput() {
    const m = this.mouse;
    return {
      up: this.keyboard.up || this.touch.up || m.up,
      down: this.keyboard.down || this.touch.down || m.down,
      left: this.keyboard.left || this.touch.left || m.left,
      right: this.keyboard.right || this.touch.right || m.right,
      nitro: this.keyboard.nitro || this.touch.nitro || m.nitro,
    };
  }

  _clearInputs() {
    for (const k of Object.keys(EMPTY_INPUT)) {
      this.keyboard[k] = false;
      this.touch[k] = false;
    }
    this._releaseMouse();
    this.inputDirty = true;
    this.dom.root.querySelectorAll(".touch-ctl.pressed").forEach((b) => b.classList.remove("pressed"));
  }

  /* ---- Mouse steering circle ---------------------------------------- */

  _mouseEnabled() {
    return Boolean(this.settings.mouseDrive) && !this._isTouch;
  }

  /** Shows/hides the circle for the current settings + input device. */
  syncMouseMode() {
    const on = this.active && this._mouseEnabled();
    this.dom.root.classList.toggle("mouse-on", on);
    if (!on) this._releaseMouse();
  }

  _bindMousePad() {
    const pad = this.dom.mousePad;
    if (!pad) return;
    const down = (e) => {
      if (!this.active || !this._mouseEnabled()) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      if (this.phase !== "countdown" && this.phase !== "racing") return;
      e.preventDefault();
      this.app.audio.unlock();
      this.mouse.active = true;
      this.mouse.ptrId = e.pointerId;
      try {
        pad.setPointerCapture(e.pointerId);
      } catch (_) {
        /* synthetic events / pointer capture unavailable */
      }
      pad.classList.add("is-active");
      this.inputDirty = true;
      this._updateMouseFromEvent(e);
    };
    const move = (e) => {
      if (!this.mouse.active || e.pointerId !== this.mouse.ptrId) return;
      e.preventDefault();
      this._updateMouseFromEvent(e);
    };
    const up = () => {
      if (!this.mouse.active) return;
      this._releaseMouse();
    };
    pad.addEventListener("pointerdown", down);
    pad.addEventListener("pointermove", move);
    pad.addEventListener("pointerup", up);
    pad.addEventListener("pointercancel", up);
    pad.addEventListener("lostpointercapture", up);
    pad.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  _updateMouseFromEvent(e) {
    const pad = this.dom.mousePad;
    if (!pad) return;
    const rect = pad.getBoundingClientRect();
    if (rect.width < 4) return;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const radius = rect.width / 2;
    let nx = (e.clientX - cx) / radius;
    let ny = (e.clientY - cy) / radius;
    const mag = Math.hypot(nx, ny);
    if (mag > 1) {
      nx /= mag;
      ny /= mag;
    }
    const left = nx < -0.24;
    const right = nx > 0.24;
    const down = ny > 0.36;
    const nitro = ny < -0.44;
    const up = !down; // auto-throttle while the circle is held
    const m = this.mouse;
    const changed = m.up !== up || m.down !== down || m.left !== left || m.right !== right || m.nitro !== nitro;
    m.up = up;
    m.down = down;
    m.left = left;
    m.right = right;
    m.nitro = nitro;
    m.nx = nx;
    m.ny = ny;
    if (changed) this.inputDirty = true;
    if (this.dom.mouseKnob) {
      this.dom.mouseKnob.style.left = `${50 + nx * 30}%`;
      this.dom.mouseKnob.style.top = `${50 + ny * 30}%`;
    }
    const cl = pad.classList;
    cl.toggle("is-gas", up && !nitro);
    cl.toggle("is-brake", down);
    cl.toggle("is-nitro", nitro);
    cl.toggle("is-left", left);
    cl.toggle("is-right", right);
  }

  _releaseMouse() {
    const m = this.mouse;
    if (!m) return;
    const pad = this.dom.mousePad;
    const pid = m.ptrId;
    const had = m.active || m.up || m.down || m.left || m.right || m.nitro;
    m.active = false;
    m.ptrId = null;
    m.up = m.down = m.left = m.right = m.nitro = false;
    m.nx = 0;
    m.ny = 0;
    if (pad) {
      if (pid !== null) {
        try {
          pad.releasePointerCapture(pid);
        } catch (_) {
          /* ignore */
        }
      }
      pad.classList.remove("is-active", "is-gas", "is-brake", "is-nitro", "is-left", "is-right");
    }
    if (this.dom.mouseKnob) {
      this.dom.mouseKnob.style.left = "50%";
      this.dom.mouseKnob.style.top = "50%";
    }
    if (had) this.inputDirty = true;
  }

  _sendInputs(force = false) {
    if (!force && !this.active) return;
    const inp = this._currentInput();
    this.app.net.send({ type: "input", ...inp }, { queue: false });
    this.lastInputSent = performance.now();
  }

  _controlsLive() {
    return this.phase === "racing" || (this.phase === "countdown" && this.countdownExpired);
  }

  _tickInputs(nowPerf) {
    if (!this._controlsLive()) {
      this.inputDirty = false;
      return;
    }
    if (this.inputDirty || nowPerf - this.lastInputSent >= INPUT_SEND_INTERVAL_MS) {
      if (this.app.net.isOpen) this._sendInputs();
      this.inputDirty = false;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Room / race lifecycle                                               */
  /* ------------------------------------------------------------------ */

  _overlayOpen() {
    this.dom.root.classList.remove("hidden");
  }

  _overlayClose() {
    this.dom.root.classList.add("hidden");
  }

  _buildMeta(players) {
    const meta = {};
    const myId = this.app.net.playerId;
    for (const p of players || []) {
      const car = carById(this.app.config, p.car_id);
      const col = colorById(this.app.config, p.color);
      meta[p.slot] = {
        car,
        colorHex: col?.hex || "#18d8ff",
        colorName: col?.name || "",
        name: p.name || "Racer",
        isLocal: p.player_id === myId,
        isBot: Boolean(p.is_bot),
        playerId: p.player_id,
      };
    }
    this.metaBySlot = meta;
    if (this.app.net.playerId) {
      const me = (players || []).find((p) => p.player_id === this.app.net.playerId);
      if (me) this.localSlot = me.slot;
    }
    return meta;
  }

  _applyContext(room, players) {
    this.room = room;
    this.roomCode = room.code;
    this.mode = room.mode;
    this.laps = room.laps;
    this.players = players || [];
    this.track = trackById(this.app.config, room.track_id);
    this._buildMeta(this.players);
    const total = this.players.length || (room.mode === "solo" ? 6 : 2);
    this._setText(this.dom.trackName, this.track?.name?.toUpperCase() || "CIRCUIT");
    this._setText(this.dom.minimapLabel, this.track?.name?.toUpperCase() || "CIRCUIT");
    this._setText(this.dom.modeTag, room.mode === "solo" ? "PRACTICE" : "MULTIPLAYER");
    this._setText(this.dom.lapTotal, String(this.laps));
    this._setText(this.dom.posTotal, String(total));
  }

  _resetRaceData() {
    this.snapshots = [];
    this.states = [];
    this.statesBySlot = new Map();
    this.latestBySlot = new Map();
    this.raceTime = 0;
    this.results = null;
    this.finishWindowUntil = 0;
    this.bannerText = "";
    this.bannerUntil = 0;
    this._lastBannerText = "";
    this._localFinished = false;
    this._localFinishShown = false;
    this._standingsKey = "";
    this._standingsAt = 0;
    this._hud = {};
    this._resultsKey = "";
    this.goPlayed = false;
    this.goUntil = 0;
    this.countdownExpired = false;
    this.lastBeep = null;
    this.lastInputSent = 0;
    this.inputDirty = true;
  }

  _openRaceOverlay() {
    if (!this.active) {
      this.active = true;
      this._isTouch = isTouchDevice();
      this.dom.root.classList.toggle("touch-mode", this._isTouch);
      this.dom.root.classList.remove("results-open");
      this._releaseMouse();
      this.dom.root.classList.toggle("mouse-on", this._mouseEnabled());
      this._overlayOpen();
      this.renderer.resize();
      this.app.audio.startEngine();
      this.lastFrame = performance.now();
      cancelAnimationFrame(this.raf);
      this.raf = requestAnimationFrame(this._loopBound);
    }
    this.dom.reconnect.classList.add("hidden");
    this.app.onRaceOpened();
  }

  close() {
    if (!this.active) {
      this._overlayClose();
      return;
    }
    this.active = false;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this._clearInputs();
    this.app.audio.stopEngine();
    this.dom.root.classList.add("hidden");
    this.dom.root.classList.remove("results-open", "touch-mode", "mouse-on");
    this.dom.results.classList.add("hidden");
    this.dom.countdown.classList.add("hidden");
    this.dom.reconnect.classList.add("hidden");
    this._overlayClose();
    this.phase = "idle";
    this.cycleKey = "";
    this.room = null;
    this.snapshots = [];
    this.states = [];
    this.statesBySlot = new Map();
    this.latestBySlot = new Map();
    this.results = null;
    this.metaBySlot = {};
    this.app.onRaceClosed();
  }

  _startCountdown(room, players, msg) {
    const wasActive = this.active;
    this._applyContext(room, players);
    if (!wasActive) this._openRaceOverlay();
    this._overlayOpen();
    this.phase = "countdown";
    this.cycleKey = `${room.code}:${room.countdown?.start_ms ?? Date.now()}`;
    this._resetRaceData();
    this.renderer.setTrack(this.track);
    this.renderer.setQuality(this.settings.quality);
    this.renderer.resize();
    this.countdownStartMs = room.countdown?.start_ms ?? this.app.net.serverNow();
    this.countdownDurationMs = room.countdown?.duration_ms ?? 3000;

    this.dom.results.classList.add("hidden");
    this.dom.root.classList.remove("results-open");
    this.dom.countdown.classList.remove("hidden");
    this.dom.countdownNumber.classList.remove("go");
    this.dom.countdownNumber.textContent = "3";
    this.dom.startLights.classList.remove("go");
    this.dom.startLights.querySelectorAll("span").forEach((s) => s.classList.remove("on"));
    const humans = players.filter((p) => !p.is_bot).length;
    this.dom.countdownSub.textContent =
      room.mode === "solo" ? `PRACTICE RUN · ${this.laps} LAP${this.laps > 1 ? "S" : ""}` : `${humans} DRIVERS · ${this.laps} LAP${this.laps > 1 ? "S" : ""}`;
    this.dom.banner.classList.add("hidden");
    this.dom.wrongWay.classList.add("hidden");
    this.dom.reconnect.classList.add("hidden");
    this._clearInputs();
    this._tickCountdown(performance.now());
  }

  onRoomState(msg) {
    const room = msg.room;
    const players = msg.players || [];
    if (!room) return;
    this.app.net.playerId = this.app.net.playerId || "";

    if (this.active && this.roomCode && room.code !== this.roomCode) {
      this.close();
    }

    if (room.status === "lobby") {
      if (this.active) this.close();
      return;
    }

    if (room.status === "countdown") {
      const key = `${room.code}:${room.countdown?.start_ms ?? 0}`;
      if (this.active && this.phase === "countdown" && this.cycleKey === key) {
        // Same countdown, just refresh roster (names / ready states etc.).
        this._applyContext(room, players);
        return;
      }
      this._startCountdown(room, players, msg);
      return;
    }

    if (room.status === "racing") {
      if (!this.active) {
        this._applyContext(room, players);
        this._resetRaceData();
        this._overlayOpen();
        this._openRaceOverlay();
        this.phase = "racing";
        this.cycleKey = `${room.code}:racing`;
        this.goPlayed = true;
        this.countdownExpired = true;
        this.renderer.setTrack(this.track);
        this.renderer.setQuality(this.settings.quality);
        this.renderer.resize();
        this.dom.results.classList.add("hidden");
        this.dom.countdown.classList.add("hidden");
        this.dom.root.classList.remove("results-open");
        this.dom.banner.classList.add("hidden");
        this.app.audio.startEngine();
        this.inputDirty = true;
        return;
      }
      this._applyContext(room, players);
      this.dom.reconnect.classList.add("hidden");
      if (this.phase === "countdown") this._onRaceStarted();
      return;
    }

    if (room.status === "finished") {
      if (!this.active) {
        this._applyContext(room, players);
        this._resetRaceData();
        this._overlayOpen();
        this._openRaceOverlay();
        this.cycleKey = `${room.code}:finished`;
        this.renderer.setTrack(this.track);
        this.renderer.setQuality(this.settings.quality);
        this.renderer.resize();
        this.dom.countdown.classList.add("hidden");
        this.phase = "finished";
        this.app.audio.stopEngine();
        this._showResultsWaiting();
        return;
      }
      if (this.phase !== "finished") {
        this._applyContext(room, players);
        this.phase = "finished";
        this.dom.countdown.classList.add("hidden");
        this.app.audio.stopEngine();
        if (!this.results) this._showResultsWaiting();
      } else {
        this._applyContext(room, players);
        if (this.results) this._updateResultsControls();
      }
    }
  }

  _onRaceStarted() {
    if (!this.active) return;
    this.phase = "racing";
    this.dom.reconnect.classList.add("hidden");
    const perf = performance.now();
    if (!this.goPlayed) {
      this.goPlayed = true;
      this.app.audio.go();
      this._showGoVisual();
      this.goUntil = perf + 850;
    } else {
      this.goUntil = Math.max(this.goUntil || 0, perf + 380);
    }
    this.inputDirty = true;
    if (this.app.net.isOpen) this._sendInputs();
  }

  onRaceStarted() {
    this._onRaceStarted();
  }

  _showGoVisual() {
    this.dom.countdown.classList.remove("hidden");
    this.dom.countdownNumber.classList.add("go");
    this.dom.countdownNumber.textContent = "GO!";
    this.dom.startLights.classList.add("go");
    this.dom.startLights.querySelectorAll("span").forEach((s) => s.classList.add("on"));
    this.dom.countdownSub.textContent = "LIGHTS OUT — GO GO GO";
  }

  _hideCountdown() {
    this.dom.countdown.classList.add("hidden");
  }

  _tickCountdown(nowPerf) {
    if (this.phase !== "countdown" && !(this.phase === "racing" && this.goUntil)) return;
    if (this.phase === "racing") {
      if (this.goUntil && nowPerf >= this.goUntil) {
        this._hideCountdown();
        this.goUntil = 0;
      }
      return;
    }
    const remMs = this.countdownStartMs + this.countdownDurationMs - this.app.net.serverNow();
    if (remMs > 0) {
      this.countdownExpired = false;
      const num = clamp(Math.ceil(remMs / 1000), 1, Math.max(1, Math.round(this.countdownDurationMs / 1000)));
      if (this.lastBeep !== num) {
        this.lastBeep = num;
        this.app.audio.countdownBeep(num === 1);
        this.dom.countdownNumber.classList.remove("go");
        this.dom.countdownNumber.textContent = String(num);
        // Restart the pop animation.
        this.dom.countdownNumber.style.animation = "none";
        void this.dom.countdownNumber.offsetWidth;
        this.dom.countdownNumber.style.animation = "";
        this.dom.startLights.classList.remove("go");
        const lit = num >= 3 ? 0 : num === 2 ? 1 : 2;
        this.dom.startLights.querySelectorAll("span").forEach((s, i) => s.classList.toggle("on", i < lit));
        this.dom.countdownSub.textContent =
          this.mode === "solo"
            ? `PRACTICE RUN · ${this.laps} LAP${this.laps > 1 ? "S" : ""}`
            : "HOLD YOUR LINE · READY TO LAUNCH";
      }
      return;
    }
    // Countdown reached zero locally; show GO immediately (server event follows).
    if (!this.countdownExpired) {
      this.countdownExpired = true;
      this.inputDirty = true;
    }
    if (!this.goPlayed) {
      this.goPlayed = true;
      this.app.audio.go();
      this._showGoVisual();
      this.goUntil = nowPerf + 1500;
    }
    if (this.goUntil && nowPerf >= this.goUntil) this._hideCountdown();
  }

  onConnectionLost() {
    if (!this.active) return;
    this._clearInputs();
    this.snapshots = [];
    this.dom.reconnect.classList.remove("hidden");
  }

  /* ------------------------------------------------------------------ */
  /* Snapshot stream + interpolation                                     */
  /* ------------------------------------------------------------------ */

  onSnapshot(msg) {
    if (!this.active) return;
    if (this.phase === "finished" || this.phase === "idle") return;
    if (!Array.isArray(msg.c)) return;
    const snap = { ts: Number(msg.ts) || 0, rt: Number(msg.rt) || 0, c: msg.c };
    const last = this.snapshots[this.snapshots.length - 1];
    if (last && snap.ts < last.ts) {
      // Out-of-order snapshot (rare); keep list sorted.
      this.snapshots.push(snap);
      this.snapshots.sort((a, b) => a.ts - b.ts);
    } else {
      this.snapshots.push(snap);
    }
    const cutoff = snap.ts - 1800;
    while (this.snapshots.length > 24 || (this.snapshots.length > 2 && this.snapshots[0].ts < cutoff)) {
      this.snapshots.shift();
    }
    const map = new Map();
    for (const row of msg.c) map.set(row[0], row);
    this.latestBySlot = map;
    this.dom.reconnect.classList.add("hidden");
  }

  _rowState(row) {
    const flags = row[8] | 0;
    return {
      slot: row[0],
      x: row[1],
      y: row[2],
      angle: row[3],
      speed: row[4],
      lap: row[5],
      nitro: row[6],
      position: row[7],
      flags,
      lastLap: row[9] || 0,
      bestLap: row[10] || 0,
      offroad: (flags & 1) !== 0,
      boosting: (flags & 2) !== 0,
      wrongWay: (flags & 4) !== 0,
      finished: (flags & 8) !== 0,
    };
  }

  _sample(targetTs) {
    const snaps = this.snapshots;
    if (!snaps.length) return { states: [], rt: this.raceTime };
    let a = snaps[0];
    let b = null;
    let alpha = 0;
    let extrap = 0;
    const last = snaps[snaps.length - 1];
    if (targetTs >= last.ts) {
      a = last;
      extrap = clamp((targetTs - last.ts) / 1000, 0, 0.06);
    } else if (targetTs <= snaps[0].ts) {
      a = snaps[0];
    } else {
      for (let i = 0; i < snaps.length - 1; i += 1) {
        if (snaps[i].ts <= targetTs && targetTs < snaps[i + 1].ts) {
          a = snaps[i];
          b = snaps[i + 1];
          alpha = (targetTs - a.ts) / Math.max(0.001, b.ts - a.ts);
          break;
        }
      }
    }

    let rt;
    const states = [];
    if (!b) {
      rt = a.rt + extrap;
      for (const row of a.c) {
        const st = this._rowState(row);
        if (extrap > 0 && !st.finished && Math.abs(st.speed) > 1) {
          st.x += Math.cos(st.angle) * st.speed * extrap;
          st.y += Math.sin(st.angle) * st.speed * extrap;
        }
        states.push(st);
      }
    } else {
      rt = a.rt + (b.rt - a.rt) * alpha;
      const mapB = new Map();
      for (const row of b.c) mapB.set(row[0], row);
      for (const ra of a.c) {
        const rb = mapB.get(ra[0]) || ra;
        const sa = this._rowState(ra);
        const sb = this._rowState(rb);
        const useB = alpha >= 0.5;
        const near = useB ? sb : sa;
        let dAngle = sb.angle - sa.angle;
        dAngle = Math.atan2(Math.sin(dAngle), Math.cos(dAngle));
        states.push({
          slot: sa.slot,
          x: sa.x + (sb.x - sa.x) * alpha,
          y: sa.y + (sb.y - sa.y) * alpha,
          angle: sa.angle + dAngle * alpha,
          speed: sa.speed + (sb.speed - sa.speed) * alpha,
          nitro: sa.nitro + (sb.nitro - sa.nitro) * alpha,
          lap: near.lap,
          position: near.position,
          flags: near.flags,
          lastLap: near.lastLap,
          bestLap: near.bestLap,
          offroad: near.offroad,
          boosting: near.boosting,
          wrongWay: near.wrongWay,
          finished: near.finished,
        });
      }
    }
    return { states, rt };
  }

  /* ------------------------------------------------------------------ */
  /* Server events                                                       */
  /* ------------------------------------------------------------------ */

  onEvent(msg) {
    if (!this.active || !Array.isArray(msg.e)) return;
    const settings = this.settings;
    for (const item of msg.e) {
      if (!Array.isArray(item) || item.length < 2) continue;
      const slot = item[0];
      const name = item[1];
      const meta = this.metaBySlot[slot];
      if (!meta) continue;
      const row = this.latestBySlot.get(slot);
      const st = row
        ? { x: row[1], y: row[2], angle: row[3] }
        : this.statesBySlot.get(slot);
      if (!st) continue;
      const local = slot === this.localSlot;
      if (name === "car_wall") {
        this.renderer.spawnWall(st.x, st.y, st.angle, meta.colorHex);
        if (local) {
          this.app.audio.wall();
          this.renderer.addShake(8, settings.shake);
        }
      } else if (name === "bump") {
        this.renderer.spawnBump(st.x, st.y, meta.colorHex);
        if (local) {
          this.app.audio.bump();
          this.renderer.addShake(4.5, settings.shake);
        }
      } else if (name === "car_nitro") {
        this.renderer.spawnNitro(st.x, st.y, st.angle, meta.colorHex);
        if (local) {
          this.app.audio.nitro();
          this.renderer.addShake(2.5, settings.shake);
        }
      } else if (name === "lap") {
        if (local) {
          this.app.audio.lap();
          this.showBanner(`LAP ${clamp((this.statesBySlot.get(slot)?.lap ?? 1), 1, this.laps)} OF ${this.laps}`, 1700);
        }
      } else if (name === "finish") {
        if (local) {
          this.app.audio.finish();
          this.renderer.addShake(5, settings.shake);
        }
      }
    }
  }

  onFinishWindow(msg) {
    if (!this.active) return;
    const until = Number(msg.until_ms);
    if (Number.isFinite(until)) this.finishWindowUntil = until;
  }

  showBanner(text, duration = 2200) {
    this.bannerText = text;
    this.bannerUntil = performance.now() + duration;
  }

  /* ------------------------------------------------------------------ */
  /* Results                                                             */
  /* ------------------------------------------------------------------ */

  _pointsFor(r) {
    if (r.is_bot || !r.finished) return 0;
    return POINTS_BY_POSITION[r.position] || 0;
  }

  _showResultsWaiting() {
    this.dom.results.classList.remove("hidden");
    this.dom.root.classList.add("results-open");
    this.dom.resultsKicker.textContent = "RACE COMPLETE";
    this.dom.resultsTitle.textContent = "FINAL CLASSIFICATION";
    this.dom.resultsSubtitle.textContent = `${this.track?.name || "Circuit"} · ${this.laps} Lap${this.laps > 1 ? "s" : ""}`;
    this.dom.resultsPlace.querySelector("strong").textContent = "—";
    this.dom.resultsTbody.innerHTML = '<tr><td colspan="5" class="table-empty">Calculating final standings…</td></tr>';
    this.dom.resultsHint.textContent = "Waiting for the official result…";
    this.dom.raceAgain.disabled = true;
    this.dom.resultsLobby.style.display = this.mode === "multi" ? "" : "none";
    this.dom.resultsLobby.disabled = true;
  }

  onResults(msg) {
    if (!this.active) return;
    this.results = Array.isArray(msg.results) ? msg.results : [];
    this.resultsMessage = msg;
    this.phase = "finished";
    this.app.audio.stopEngine();
    this._clearInputs();
    this.dom.countdown.classList.add("hidden");
    this.dom.reconnect.classList.add("hidden");
    this.dom.root.classList.add("results-open");
    this.dom.results.classList.remove("hidden");
    this._renderResults();
  }

  _trackNameById(id) {
    return trackById(this.app.config, id)?.name || "Circuit";
  }

  _renderResults() {
    const msg = this.resultsMessage || {};
    const results = this.results || [];
    const myId = this.app.net.playerId;
    const mySlot = this.localSlot;
    const mode = msg.mode || this.mode;
    const laps = msg.laps || this.laps;
    const trackName = this._trackNameById(msg.track_id || this.track?.id);
    const me = results.find((r) => r.player_id === myId) || results.find((r) => r.slot === mySlot);
    this._resultsKey = results.map((r) => `${r.player_id}:${r.position}:${r.finished}`).join("|") + `:${this.room?.host_id || ""}`;

    const reasonText =
      msg.reason === "finish_window"
        ? " · Finish window closed"
        : msg.reason === "time_up"
        ? " · Time expired"
        : msg.reason === "no_drivers"
        ? " · Race ended early"
        : "";
    this.dom.resultsSubtitle.textContent = `${trackName} · ${laps} Lap${laps > 1 ? "s" : ""}${reasonText}`;

    const finished = Boolean(me?.finished);
    const pos = me?.position || 0;
    if (!me) {
      this.dom.resultsKicker.textContent = "RACE COMPLETE";
      this.dom.resultsTitle.textContent = "CHECKERED FLAG";
      this.dom.resultsPlace.querySelector("strong").textContent = "—";
    } else if (!finished) {
      this.dom.resultsKicker.textContent = "RACE COMPLETE";
      this.dom.resultsTitle.textContent = "DID NOT FINISH";
      this.dom.resultsPlace.querySelector("strong").textContent = "DNF";
    } else if (pos === 1) {
      this.dom.resultsKicker.textContent = "CHECKERED FLAG · WINNER";
      this.dom.resultsTitle.textContent = "VICTORY!";
      this.dom.resultsPlace.querySelector("strong").textContent = "P1";
    } else if (pos <= 3) {
      this.dom.resultsKicker.textContent = "CHECKERED FLAG · PODIUM";
      this.dom.resultsTitle.textContent = `${ordinal(pos).toUpperCase()} PLACE FINISH`;
      this.dom.resultsPlace.querySelector("strong").textContent = `P${pos}`;
    } else {
      this.dom.resultsKicker.textContent = "CHECKERED FLAG";
      this.dom.resultsTitle.textContent = "RACE COMPLETE";
      this.dom.resultsPlace.querySelector("strong").textContent = pos ? `P${pos}` : "—";
    }

    const tbody = this.dom.resultsTbody;
    tbody.textContent = "";
    const frag = document.createDocumentFragment();
    for (const r of results) {
      const isLocal = r.player_id === myId || (r.slot === mySlot && !results.some((x) => x.player_id === myId));
      const tr = document.createElement("tr");
      if (isLocal) tr.className = "is-local";

      const tdPos = document.createElement("td");
      tdPos.className = "res-pos";
      tdPos.textContent = `P${r.position}`;
      tr.appendChild(tdPos);

      const tdDriver = document.createElement("td");
      const wrap = document.createElement("span");
      wrap.className = "results-driver";
      const dot = document.createElement("i");
      dot.className = "car-dot";
      dot.style.color = colorById(this.app.config, r.color)?.hex || "#18d8ff";
      wrap.appendChild(dot);
      const nameSpan = document.createElement("span");
      nameSpan.textContent = r.name || "Racer";
      wrap.appendChild(nameSpan);
      if (isLocal) {
        const tag = document.createElement("span");
        tag.className = "you-tag";
        tag.textContent = "YOU";
        wrap.appendChild(tag);
      } else if (r.is_bot) {
        const tag = document.createElement("span");
        tag.className = "bot-tag";
        tag.textContent = "AI";
        wrap.appendChild(tag);
      }
      tdDriver.appendChild(wrap);
      tr.appendChild(tdDriver);

      const tdTime = document.createElement("td");
      if (r.finished) {
        tdTime.textContent = formatTime(r.total_time, 3);
      } else {
        tdTime.textContent = `DNF · ${r.laps_completed ?? 0}/${laps} laps`;
        tdTime.className = "muted-cell";
      }
      tr.appendChild(tdTime);

      const tdBest = document.createElement("td");
      tdBest.textContent = r.best_lap ? formatTime(r.best_lap, 3) : "—";
      if (!r.best_lap) tdBest.className = "muted-cell";
      tr.appendChild(tdBest);

      const tdPts = document.createElement("td");
      const pts = this._pointsFor(r);
      tdPts.textContent = pts > 0 ? `+${pts}` : "—";
      tdPts.className = `res-points${pts > 0 ? "" : " zero"}`;
      tr.appendChild(tdPts);

      frag.appendChild(tr);
    }
    if (!results.length) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 5;
      td.className = "table-empty";
      td.textContent = "No classification available.";
      tr.appendChild(td);
      frag.appendChild(tr);
    }
    tbody.appendChild(frag);

    this._updateResultsControls();
  }

  _updateResultsControls() {
    const isHost = Boolean(this.room && this.room.host_id === this.app.net.playerId);
    const mode = this.mode;
    this.dom.raceAgain.disabled = !isHost;
    this.dom.resultsLobby.style.display = mode === "multi" ? "" : "none";
    this.dom.resultsLobby.disabled = !isHost;
    this.dom.resultsLeave.textContent = mode === "multi" ? "LEAVE ROOM" : "BACK TO HOME";

    let hint;
    if (mode === "solo") {
      hint = isHost
        ? "Practice complete. Your result has been added to the leaderboard — go again or head back to the garage."
        : "Waiting for the host…";
    } else if (isHost) {
      hint = "You're the host. Hit Race Again for a fresh countdown, or return everyone to the lobby to change settings or invite more drivers.";
    } else {
      hint = `Waiting for host ${this._hostName()} to start the next race or return to the lobby.`;
    }
    this.dom.resultsHint.textContent = hint;
  }

  _hostName() {
    const host = this.players.find((p) => p.player_id === this.room?.host_id);
    return host?.name || "the host";
  }

  /* ------------------------------------------------------------------ */
  /* Frame loop                                                          */
  /* ------------------------------------------------------------------ */

  _setText(el, text) {
    if (!el) return;
    if (el.textContent !== text) el.textContent = text;
  }

  _loop(now) {
    if (!this.active) return;
    this.raf = requestAnimationFrame(this._loopBound);
    const dt = clamp((now - this.lastFrame) / 1000, 0, 0.05);
    this.lastFrame = now;

    if (this.phase === "countdown" || (this.phase === "racing" && this.goUntil)) {
      this._tickCountdown(now);
    } else if (this.phase === "racing" && this.goUntil && now >= this.goUntil) {
      this._hideCountdown();
      this.goUntil = 0;
    }

    this._tickInputs(now);

    const targetTs = this.app.net.serverNow() - INTERP_DELAY_MS;
    const sample = this._sample(targetTs);
    this.states = sample.states;
    this.raceTime = sample.rt;
    const bySlot = new Map();
    for (const st of sample.states) bySlot.set(st.slot, st);
    this.statesBySlot = bySlot;
    const localState = bySlot.get(this.localSlot) || null;

    this._updateHud(localState, now);
    this._updateBanner(now);

    this.renderer.render(sample.states, this.localSlot, this.metaBySlot, dt, this.settings, this.phase === "racing");

    // Engine sound follows the player's car.
    if (this.phase === "racing" || this.phase === "countdown") {
      const carDef = this.metaBySlot[this.localSlot]?.car;
      const maxSpeed = carDef?.max_speed || 290;
      const inp = this._currentInput();
      const speedRatio = localState ? Math.abs(localState.speed) / maxSpeed : inp.up ? 0.22 : 0;
      this.app.audio.updateEngine({
        speedRatio,
        throttle: inp.up ? 1 : 0,
        boosting: Boolean(localState?.boosting),
        offroad: Boolean(localState?.offroad),
        active: this.phase === "racing" || this.phase === "countdown",
      });
    }
  }

  _updateHud(localState, now) {
    const hud = this._hud;
    const total = this.states.length;
    const carDef = this.metaBySlot[this.localSlot]?.car;
    this._setText(this.dom.posTotal, String(total || this.players.length || 2));
    this._setText(this.dom.pos, localState ? `P${localState.position}` : "P—");

    const lapNum = localState ? clamp(localState.finished ? this.laps : localState.lap, 1, this.laps) : 1;
    this._setText(this.dom.lap, String(lapNum));
    this._setText(this.dom.lapTotal, String(this.laps));

    const timeStr = formatTime(Math.max(0, this.raceTime), 2);
    if (hud.time !== timeStr) {
      hud.time = timeStr;
      this.dom.time.textContent = timeStr;
    }
    const lastStr = localState && localState.lastLap > 0 ? formatTime(localState.lastLap, 3) : "—";
    const bestStr = localState && localState.bestLap > 0 ? formatTime(localState.bestLap, 3) : "—";
    if (hud.last !== lastStr) {
      hud.last = lastStr;
      this.dom.lastLap.textContent = lastStr;
    }
    if (hud.best !== bestStr) {
      hud.best = bestStr;
      this.dom.bestLap.textContent = bestStr;
    }

    const kmh = localState ? Math.round(Math.abs(localState.speed)) : 0;
    if (hud.speed !== kmh) {
      hud.speed = kmh;
      this.dom.speed.textContent = String(kmh);
    }
    const gaugeMax = (carDef?.max_speed || 276) * 1.56;
    const ratio = clamp(kmh / gaugeMax, 0, 1);
    if (hud.gauge === undefined || Math.abs(hud.gauge - ratio) > 0.004) {
      hud.gauge = ratio;
      const off = this._speedoLen * (1 - ratio);
      this.dom.speedoFill.style.strokeDashoffset = `${off}`;
    }

    const nitro = localState ? clamp(localState.nitro, 0, 100) : 0;
    const nitroPct = Math.round(nitro);
    if (hud.nitroPct !== nitroPct) {
      hud.nitroPct = nitroPct;
      this.dom.nitroPct.textContent = `${nitroPct}%`;
      this.dom.nitroFill.style.width = `${nitro}%`;
    }
    const boosting = Boolean(localState?.boosting);
    if (hud.boosting !== boosting) {
      hud.boosting = boosting;
      this.dom.nitroBar?.classList.toggle("is-boosting", boosting);
    }
    const boostLabel = boosting ? "NITRO ENGAGED" : nitro >= 99 ? "NITRO READY" : nitro >= 25 ? "NITRO CHARGING" : "NITRO LOW";
    if (hud.boostLabel !== boostLabel) {
      hud.boostLabel = boostLabel;
      this.dom.boostLabel.textContent = boostLabel;
    }

    const wrong = Boolean(localState?.wrongWay && !localState.finished && this.phase === "racing");
    if (hud.wrong !== wrong) {
      hud.wrong = wrong;
      this.dom.wrongWay.classList.toggle("hidden", !wrong);
    }

    // Local finish banner (shown once).
    if (localState?.finished && !this._localFinishShown && this.phase === "racing") {
      this._localFinishShown = true;
      this._localFinished = true;
      const text =
        this.mode === "solo"
          ? `FINISHED · P${localState.position}`
          : `FINISHED · P${localState.position} — WAITING FOR RIVALS`;
      this.showBanner(text, 2600);
    }

    // Live standings list (rebuilt at most a few times a second).
    if (now - this._standingsAt > 180) {
      this._standingsAt = now;
      const sorted = [...this.states].sort((a, b) => a.position - b.position || a.slot - b.slot);
      const key = sorted
        .map((s) => `${s.slot}:${s.position}:${s.lap}:${s.flags & 8 ? 1 : 0}`)
        .join("|");
      if (key !== this._standingsKey && sorted.length) {
        this._standingsKey = key;
        const frag = document.createDocumentFragment();
        for (const st of sorted) {
          const meta = this.metaBySlot[st.slot];
          if (!meta) continue;
          const li = document.createElement("li");
          if (st.slot === this.localSlot) li.classList.add("is-local");
          if (st.finished) li.classList.add("is-finished");
          const bpos = document.createElement("span");
          bpos.className = "bpos";
          bpos.textContent = `P${st.position}`;
          const bdot = document.createElement("span");
          bdot.className = "bdot";
          bdot.style.color = meta.colorHex;
          const bname = document.createElement("span");
          bname.className = "bname";
          bname.textContent = meta.name;
          const blap = document.createElement("span");
          blap.className = "blap";
          blap.textContent = st.finished ? "FIN" : `L${clamp(st.lap, 1, this.laps)}/${this.laps}`;
          li.append(bpos, bdot, bname, blap);
          frag.appendChild(li);
        }
        this.dom.standings.textContent = "";
        this.dom.standings.appendChild(frag);
      }
    }
  }

  _updateBanner(nowPerf) {
    let text = "";
    if (this.phase === "racing" && this.bannerUntil > nowPerf) {
      text = this.bannerText;
    } else if (this.phase === "racing" && this.finishWindowUntil) {
      const remainMs = this.finishWindowUntil - this.app.net.serverNow();
      if (remainMs > 0) {
        text = `FINISH WINDOW OPEN · ${Math.ceil(remainMs / 1000)}s LEFT FOR REMAINING DRIVERS`;
      } else {
        this.finishWindowUntil = 0;
      }
    }
    if (text !== this._lastBannerText) {
      this._lastBannerText = text;
      if (text) {
        this.dom.banner.textContent = text;
        this.dom.banner.classList.remove("hidden");
      } else {
        this.dom.banner.classList.add("hidden");
      }
    }
  }
}
