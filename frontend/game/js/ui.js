/* Velocity Rush — DOM shell: navigation, lobby, home stage, settings, toasts, modals. */

import {
  carById,
  colorById,
  extractRoomCode,
  hexToRgb,
  isTouchDevice,
  rgba,
  shade,
  trackById,
} from "./config.js";
import { drawCarPreview, drawTrackPreview } from "./render/index.js";
import { drawHero } from "./hero-stage.js";
import { GaragePanel, LeaderboardPanel, TracksPanel } from "./panels.js";

const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

const VIEWS = ["home", "lobby", "garage", "tracks", "leaderboard", "howto", "settings"];
const STATUS_TEXT = {
  connecting: "CONNECTING",
  reconnecting: "RECONNECTING",
  offline: "OFFLINE",
},
  STATUS_DIAG = {
    connecting: "Connecting…",
    reconnecting: "Reconnecting…",
    offline: "Offline",
    online: "Online",
  };

export class UI {
  constructor(app) {
    this.app = app;
    this.audio = app.audio;
    this.el = {
      boot: $("boot-screen"),
      bootText: $("boot-text"),
      bootRetry: $("boot-retry-btn"),
      screens: $("screens"),
      nav: $("main-nav"),
      serverPill: $("server-pill"),
      serverPillText: $("server-pill-text"),
      soundToggle: $("sound-toggle"),
      driverDot: $("driver-dot"),
      driverChipName: $("driver-chip-name"),
      navRoomDot: $("nav-room-dot"),
      heroCanvas: $("hero-canvas"),
      heroCarName: $("hero-car-name"),
      heroCarSpeed: $("hero-car-speed"),
      homePing: $("home-ping"),
      homeTrackCanvas: $("home-track-canvas"),
      featuredName: $("featured-track-name"),
      featuredTagline: $("featured-track-tagline"),
      featuredLength: $("featured-track-length"),
      featuredDiff: $("featured-track-diff"),
      lobbyEntry: $("lobby-entry"),
      lobbyRoom: $("lobby-room"),
      inviteBanner: $("invite-banner"),
      inviteBannerCode: $("invite-banner-code"),
      createCanvas: $("create-car-canvas"),
      joinCanvas: $("join-car-canvas"),
      lobbyNameInput: $("lobby-name-input"),
      createLoadout: $("create-loadout"),
      joinDriverName: $("join-driver-name"),
      joinCodeInput: $("join-code-input"),
      createRoomBtn: $("create-room-btn"),
      joinRoomBtn: $("join-room-btn"),
      roomCode: $("room-code-display"),
      roomRole: $("room-role-label"),
      copyCodeBtn: $("copy-code-btn"),
      inviteInput: $("invite-link-input"),
      inviteLink: $("invite-link"),
      copyInviteBtn: $("copy-invite-btn"),
      shareInviteBtn: $("share-invite-btn"),
      trackSelect: $("lobby-track-select"),
      lapsSelect: $("lobby-laps-select"),
      lobbyPreview: $("lobby-track-preview"),
      configNote: $("lobby-config-note"),
      playerCount: $("lobby-player-count"),
      lobbyHint: $("lobby-hint"),
      playersGrid: $("lobby-players"),
      leaveRoomBtn: $("leave-room-btn"),
      readyBtn: $("ready-btn"),
      readyLabel: $("ready-btn-label"),
      startBtn: $("start-race-btn"),
      statusLine: $("lobby-status-line"),
      setSound: $("set-sound"),
      setVolume: $("set-volume"),
      setVolumeLabel: $("set-volume-label"),
      setMouse: $("set-mouse"),
      quitAppBtn: $("quit-app-btn"),
      setQuality: $("set-quality"),
      setNames: $("set-names"),
      setShake: $("set-shake"),
      setParticles: $("set-particles"),
      diagServer: $("diag-server"),
      diagWs: $("diag-ws"),
      diagPing: $("diag-ping"),
      diagMode: $("diag-mode"),
      reconnectBtn: $("reconnect-btn"),
      resetDataBtn: $("reset-data-btn"),
      toastStack: $("toast-stack"),
      modalRoot: $("modal-root"),
    };
    this.modal = null;
    this.view = "home";
    this.lastPreviewTrack = "";
    this._ready = false;
    this._raf = 0;
    this._lastAnim = 0;
    this._resizeTimer = 0;
    this._loopBound = this._loop.bind(this);
  }

  /* ------------------------------------------------------------------ */
  /* Initialisation                                                      */
  /* ------------------------------------------------------------------ */

  init() {
    const app = this.app;
    this.view = app.view;

    // Panel modules.
    this.garage = new GaragePanel(app, this);
    this.tracks = new TracksPanel(app, this);
    this.leaderboard = new LeaderboardPanel(app, this);
    this.garage.build();
    this.tracks.build();
    this.leaderboard.build();

    // Lobby selects.
    const limits = app.config.limits || {};
    const maxLaps = Math.max(1, Number(limits.max_laps) || 5);
    this.el.trackSelect.textContent = "";
    for (const track of app.config.tracks) {
      const opt = el("option", null, `${track.name.toUpperCase()} · ${track.difficulty.toUpperCase()}`);
      opt.value = track.id;
      this.el.trackSelect.appendChild(opt);
    }
    this.el.lapsSelect.textContent = "";
    for (let i = 1; i <= maxLaps; i += 1) {
      const opt = el("option", null, String(i));
      opt.value = String(i);
      this.el.lapsSelect.appendChild(opt);
    }

    this.el.shareInviteBtn.classList.toggle("hidden", typeof navigator.share !== "function");
    if (isTouchDevice()) document.body.classList.add("has-touch");

    this._bind();
    this.syncSettingsForm();
    this.setSoundUI();
    this.setServerStatus(app.netStatus || "connecting", app.latency);
    this.leaderboard.build();

    // Initial paint.
    this.refreshProfile();
    this.showView(this.view, { silent: true });
    if (app.room && app.room.mode === "multi") this.refreshLobby();
    else this.onRoomCleared();
    if (app.inviteCode) this.showInvite(app.inviteCode);
    if (app.streamlitArgs) this.applyStreamlitProfile(app.streamlitArgs, { initial: true });

    this._ready = true;
    cancelAnimationFrame(this._raf);
    this._raf = requestAnimationFrame(this._loopBound);
  }

  /* ------------------------------------------------------------------ */
  /* Event wiring                                                        */
  /* ------------------------------------------------------------------ */

  _bind() {
    document.addEventListener("click", (e) => this._onClick(e));
    document.addEventListener("change", (e) => this._onChange(e));
    document.addEventListener("input", (e) => this._onInput(e));
    document.addEventListener("keydown", (e) => this._onKeydown(e));
    document.addEventListener("pointerdown", () => this.audio.unlock(), { passive: true });
    window.addEventListener("resize", () => this._onResize());

    this.el.trackSelect.addEventListener("change", () => this._onConfigChange());
    this.el.lapsSelect.addEventListener("change", () => this._onConfigChange());
    this.el.setVolume.addEventListener("input", () => {
      const pct = Number(this.el.setVolume.value);
      this.el.setVolumeLabel.textContent = `${pct}%`;
      this.app.saveSettings({ volume: pct / 100 }, { quiet: true });
    });
    this.el.reconnectBtn.addEventListener("click", () => this.app.reconnect());
    this.el.resetDataBtn.addEventListener("click", () => this.app.confirmResetData());
    this.el.bootRetry.addEventListener("click", () => this.app.retryBoot());
    if (this.el.inviteLink) {
      this.el.inviteLink.addEventListener("click", (e) => {
        const href = this.el.inviteLink.getAttribute("href") || "";
        if (!href || href === "#") {
          e.preventDefault();
          return;
        }
        this.audio.click();
        // Clicking your own invite link inside the room would reload the game on
        // the LAN origin, losing this tab's session token and leaving a ghost
        // seat behind. Guests open the link from outside; hosts share/copy it.
        if (this.app.room && this.app.room.code) {
          e.preventDefault();
          this.toast("info", "You're already in this room — copy or share the link to invite friends.");
        }
      });
    }

    // Desktop shell (pywebview) bridge: expose a Quit button once the API is injected.
    const showDesktopQuit = () => {
      const api = window.pywebview && window.pywebview.api;
      this.el.quitAppBtn.classList.toggle("hidden", !(api && typeof api.close_app === "function"));
    };
    window.addEventListener("pywebviewready", showDesktopQuit);
    showDesktopQuit();
    this.el.quitAppBtn.addEventListener("click", () => {
      this.audio.click();
      try {
        window.pywebview.api.close_app();
      } catch (_) {
        /* ignore */
      }
    });
  }

  _clickTarget(node) {
    return node.closest(
      "[data-practice-track],[data-kick],[data-action],[data-mode],[data-car-id],[data-color-id],[data-track-id],[data-nav],#lb-refresh-btn,#copy-code-btn,#copy-invite-btn,#share-invite-btn"
    );
  }

  _onClick(e) {
    const modalRoot = this.el.modalRoot;
    if (modalRoot.contains(e.target)) return;
    if (this.modal && e.target.classList && e.target.classList.contains("modal-overlay")) {
      this.closeModal();
      return;
    }
    const target = this._clickTarget(e.target);
    this.audio.unlock();
    if (!target) return;
    const app = this.app;

    if (target.dataset.practiceTrack) {
      this.audio.click();
      app.quickPractice(target.dataset.practiceTrack);
      return;
    }
    if (target.dataset.kick) {
      this.audio.click();
      app.confirmKick(target.dataset.kick);
      return;
    }
    if (target.id === "lb-refresh-btn") {
      this.audio.click();
      this.leaderboard.refresh();
      return;
    }
    if (target.id === "copy-code-btn") {
      this._copy(app.room?.code || "", "Room code copied");
      return;
    }
    if (target.id === "copy-invite-btn") {
      this._copy(this.el.inviteInput.value || this.el.inviteLink?.getAttribute("href") || "", "Invite link copied");
      return;
    }
    if (target.id === "share-invite-btn") {
      const url = this.el.inviteInput.value || this.el.inviteLink?.getAttribute("href") || "";
      if (url && navigator.share) {
        this.audio.click();
        navigator
          .share({ title: "Velocity Rush", text: `Join my Velocity Rush race — room ${app.room?.code || ""}`, url })
          .catch(() => {});
      }
      return;
    }
    if (target.dataset.mode !== undefined) {
      this.audio.click();
      this.leaderboard.setMode(target.dataset.mode || "");
      return;
    }
    if (target.dataset.carId) {
      this.audio.click();
      app.chooseCar(target.dataset.carId);
      return;
    }
    if (target.dataset.colorId) {
      this.audio.click();
      app.chooseColor(target.dataset.colorId);
      return;
    }
    if (target.dataset.trackId) {
      this.audio.click();
      app.chooseTrack(target.dataset.trackId);
      return;
    }
    if (target.dataset.action) {
      this._handleAction(target.dataset.action, target);
      return;
    }
    if (target.dataset.nav) {
      this.audio.click();
      app.navigate(target.dataset.nav);
    }
  }

  _handleAction(action, target) {
    const app = this.app;
    switch (action) {
      case "quick-practice":
        this.audio.click();
        app.quickPractice();
        break;
      case "create-room":
        this.audio.click();
        app.createRoom();
        break;
      case "join-room":
        this.audio.click();
        app.joinRoom(this.el.joinCodeInput.value);
        break;
      case "leave-room":
        this.audio.click();
        app.leaveRoom();
        break;
      case "toggle-ready":
        this.audio.click();
        app.toggleReady();
        break;
      case "start-race":
        if (target.disabled) return;
        this.audio.click();
        app.startRace();
        break;
      case "toggle-sound": {
        const next = !app.settings.sound;
        app.saveSettings({ sound: next });
        if (next) {
          this.audio.unlock();
          this.audio.click();
        }
        break;
      }
      default:
        break;
    }
  }

  _onChange(e) {
    const t = e.target;
    const app = this.app;
    if (t === this.el.lobbyNameInput) app.onNameCommit("lobby");
    else if (t === $("garage-name-input")) app.onNameCommit("garage");
    else if (t.id === "lb-track-filter") {
      this.audio.click();
      this.leaderboard.setTrack(t.value);
    } else if (t === this.el.setSound) app.saveSettings({ sound: t.checked });
    else if (t === this.el.setMouse) app.saveSettings({ mouseDrive: t.checked });
    else if (t === this.el.setQuality) app.saveSettings({ quality: t.value });
    else if (t === this.el.setNames) app.saveSettings({ showNames: t.checked });
    else if (t === this.el.setShake) app.saveSettings({ shake: t.checked });
    else if (t === this.el.setParticles) app.saveSettings({ particles: t.checked });
    else if (t === this.el.joinCodeInput) {
      t.value = extractRoomCode(t.value);
    }
  }

  _onInput(e) {
    const t = e.target;
    const app = this.app;
    if (t === this.el.lobbyNameInput) {
      app.onNameInput(t.value, "lobby");
    } else if (t.id === "garage-name-input") {
      app.onNameInput(t.value, "garage");
    } else if (t === this.el.joinCodeInput) {
      const raw = t.value;
      const linkLike = /[?&#]room=/i.test(raw) || /^[a-z][a-z0-9+.-]*:\/\//i.test(raw.trim());
      const pos = t.selectionStart;
      t.value = linkLike
        ? extractRoomCode(raw)
        : raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
      if (!linkLike) {
        try {
          t.setSelectionRange(Math.min(pos, t.value.length), Math.min(pos, t.value.length));
        } catch (_) {
          /* ignore */
        }
      }
    }
  }

  _onKeydown(e) {
    const app = this.app;
    if (this.modal) {
      if (e.key === "Escape") {
        e.preventDefault();
        this.closeModal();
      } else if (e.key === "Enter" && !(e.target && e.target.tagName === "BUTTON")) {
        e.preventDefault();
        this.confirmModal();
      }
      return;
    }
    const t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA")) {
      if (e.key === "Enter") {
        if (t === this.el.joinCodeInput) {
          e.preventDefault();
          app.joinRoom(t.value);
        } else if (t === this.el.lobbyNameInput) {
          e.preventDefault();
          app.onNameCommit("lobby");
          app.createRoom();
        } else if (t.id === "garage-name-input") {
          t.blur();
        }
      }
      return;
    }
    if ((e.key === "Enter" || e.key === " ") && t && t.matches && t.matches(".car-card,.track-card")) {
      e.preventDefault();
      t.click();
    }
  }

  _onResize() {
    clearTimeout(this._resizeTimer);
    this._resizeTimer = setTimeout(() => {
      this.redrawCurrentView();
      if (this.app.race?.active) this.app.race.renderer.resize();
    }, 120);
  }

  _loop(now) {
    this._raf = requestAnimationFrame(this._loopBound);
    if (!this._ready || document.hidden) return;
    if (this.app.race && this.app.race.active) return;
    const quality = this.app.settings.quality;
    if (quality === "performance" && now - this._lastAnim < 30) return;
    this._lastAnim = now;
    const t = now / 1000;
    if (this.view === "home") this.drawHome();
    else if (this.view === "garage") this.garage.drawShowcase(t);
  }

  /* ------------------------------------------------------------------ */
  /* Navigation + canvas drawing                                         */
  /* ------------------------------------------------------------------ */

  navigate(view) {
    if (!VIEWS.includes(view)) return;
    if (view === this.view) {
      if (view === "leaderboard") this.leaderboard.refresh();
      return;
    }
    if (this.app.race?.active) return;
    this.showView(view);
  }

  showView(view, { silent = false } = {}) {
    this.view = view;
    this.app.view = view;
    for (const section of document.querySelectorAll(".view")) {
      section.classList.toggle("active", section.dataset.view === view);
    }
    for (const btn of document.querySelectorAll("[data-nav]")) {
      if (btn.classList.contains("nav-btn")) btn.classList.toggle("active", btn.dataset.nav === view);
    }
    if (this.el.screens) this.el.screens.scrollTop = 0;
    if (silent) {
      this.redrawCurrentView();
      return;
    }
    if (view === "home") this.drawHome(true);
    else if (view === "lobby") {
      this.drawEntries();
      if (this.app.room && this.app.room.mode === "multi") this.drawLobbyPreview(true);
      if (this.app.room && this.app.room.status === "finished") this.leaderboardBuild();
    } else if (view === "garage") {
      this.garage.refresh();
    } else if (view === "tracks") {
      this.tracks.refresh();
    } else if (view === "leaderboard") {
      this.leaderboard.refresh();
    } else if (view === "settings") {
      this.syncSettingsForm();
      this.updateDiagnostics();
    }
    this.app.persistView(view);
  }

  leaderboardBuild() {
    /* placeholder hook for views that need the leaderboard panel ready */
  }

  redrawCurrentView() {
    if (!this._ready) return;
    const v = this.view;
    if (v === "home") this.drawHome(true);
    else if (v === "garage") this.garage.drawCards(true);
    else if (v === "tracks") this.tracks.draw();
    else if (v === "lobby") {
      this.drawEntries();
      this.drawLobbyPreview(true);
    }
  }

  drawHome(force = false) {
    const app = this.app;
    if (app.view !== "home" && this.view !== "home") return;
    if (this.view !== "home") return;
    const car = carById(app.config, app.profile.carId);
    const col = colorById(app.config, app.profile.colorId);
    if (car && col) {
      drawHero(this.el.heroCanvas, car, col.hex, performance.now() / 1000, { quality: app.settings.quality });
    }
    const track = trackById(app.config, app.profile.trackId);
    const key = `${track?.id}:${app.settings.quality}`;
    if (track && (force || key !== this.lastPreviewTrack)) {
      this.lastPreviewTrack = key;
      drawTrackPreview(this.el.homeTrackCanvas, track, { quality: app.settings.quality, roadFactor: 0.06 });
    }
  }

  drawEntries() {
    const app = this.app;
    const car = carById(app.config, app.profile.carId);
    const col = colorById(app.config, app.profile.colorId);
    if (!car || !col) return;
    drawCarPreview(this.el.createCanvas, car, col.hex, { quality: app.settings.quality, angle: -0.3 });
    drawCarPreview(this.el.joinCanvas, car, col.hex, { quality: app.settings.quality, angle: -0.3 });
  }

  /* ------------------------------------------------------------------ */
  /* Profile + settings sync                                             */
  /* ------------------------------------------------------------------ */

  refreshProfile() {
    const app = this.app;
    const car = carById(app.config, app.profile.carId);
    const col = colorById(app.config, app.profile.colorId);
    const track = trackById(app.config, app.profile.trackId);
    if (!car || !col || !track) return;
    const name = app.profile.name || "Racer";

    // Topbar chip.
    this.el.driverChipName.textContent = name.toUpperCase();
    const light = shade(col.hex, 0.55);
    const dark = shade(col.hex, -0.55);
    this.el.driverDot.style.background = `radial-gradient(circle at 35% 30%, ${light}, ${col.hex} 45%, ${dark})`;
    this.el.driverDot.style.boxShadow = `0 0 10px ${rgba(col.hex, 0.65)}, inset 0 0 0 2px rgba(255,255,255,0.25)`;

    // Home hero.
    this.el.heroCarName.textContent = car.name;
    this.el.heroCarSpeed.textContent = String(Math.round(car.max_speed));
    this.el.featuredName.textContent = track.name.toUpperCase();
    this.el.featuredTagline.textContent = track.tagline;
    this.el.featuredLength.textContent = `${Number(track.length_km || 0).toFixed(2)} KM`;
    this.el.featuredDiff.textContent = String(track.difficulty || "Easy").toUpperCase();
    const quality = app.settings.quality;
    this.lastPreviewTrack = `${track.id}:${quality}`;
    drawTrackPreview(this.el.homeTrackCanvas, track, { quality, roadFactor: 0.06 });

    // Lobby entry.
    if (document.activeElement !== this.el.lobbyNameInput) this.el.lobbyNameInput.value = app.profile.name;
    this.el.createLoadout.textContent = `${car.name} · ${col.name}`;
    this.el.joinDriverName.textContent = name;
    drawCarPreview(this.el.createCanvas, car, col.hex, { quality, angle: -0.3 });
    drawCarPreview(this.el.joinCanvas, car, col.hex, { quality, angle: -0.3 });

    this.garage.refresh();
    this.tracks.refresh();
    this.updateDiagnostics();
  }

  /** Cheap identity-only refresh, safe to call on every keystroke in a name field. */
  refreshIdentity() {
    const app = this.app;
    const name = app.profile.name || "Racer";
    this.el.driverChipName.textContent = name.toUpperCase();
    this.el.joinDriverName.textContent = name;
    this.syncNameInputs();
  }

  syncNameInputs(force = false) {
    const app = this.app;
    if (force || document.activeElement !== this.el.lobbyNameInput) this.el.lobbyNameInput.value = app.profile.name;
    const garageInput = $("garage-name-input");
    if (garageInput && (force || document.activeElement !== garageInput)) garageInput.value = app.profile.name;
  }

  syncSettingsForm() {
    const s = this.app.settings;
    this.el.setSound.checked = Boolean(s.sound);
    this.el.setVolume.value = String(Math.round(s.volume * 100));
    this.el.setVolumeLabel.textContent = `${Math.round(s.volume * 100)}%`;
    this.el.setMouse.checked = Boolean(s.mouseDrive);
    this.el.setQuality.value = s.quality;
    this.el.setNames.checked = Boolean(s.showNames);
    this.el.setShake.checked = Boolean(s.shake);
    this.el.setParticles.checked = Boolean(s.particles);
  }

  setSoundUI() {
    const s = this.app.settings;
    this.el.soundToggle.classList.toggle("muted", !s.sound || s.volume <= 0);
    this.el.soundToggle.title = s.sound ? "Mute sound" : "Unmute sound";
    if (this._ready) {
      this.el.setSound.checked = Boolean(s.sound);
      this.el.setVolume.value = String(Math.round(s.volume * 100));
      this.el.setVolumeLabel.textContent = `${Math.round(s.volume * 100)}%`;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Connection status + diagnostics                                     */
  /* ------------------------------------------------------------------ */

  setServerStatus(status, latency) {
    const pill = this.el.serverPill;
    pill.classList.remove("is-online", "is-offline", "is-reconnecting", "is-connecting");
    if (status === "online") pill.classList.add("is-online");
    else if (status === "connecting") pill.classList.add("is-connecting");
    else pill.classList.add(`is-${status}`);
    const lat = latency === null || latency === undefined ? null : Math.round(latency);
    this.el.serverPillText.textContent = status === "online" ? (lat !== null ? `ONLINE · ${lat} MS` : "ONLINE") : STATUS_TEXT[status] || "OFFLINE";
    this.el.diagWs.textContent = STATUS_DIAG[status] || "—";
    this.updateDiagnostics();
  }

  setLatency(latency) {
    const lat = latency === null || latency === undefined ? null : Math.round(latency);
    this.el.homePing.textContent = lat !== null ? `${lat} ms` : "— ms";
    this.el.diagPing.textContent = lat !== null ? `${lat} ms` : "—";
    if (this.app.netStatus === "online") {
      this.el.serverPillText.textContent = lat !== null ? `ONLINE · ${lat} MS` : "ONLINE";
    }
  }

  updateDiagnostics() {
    const app = this.app;
    let host = app.apiBase || "—";
    try {
      host = new URL(app.apiBase).host;
    } catch (_) {
      /* keep raw */
    }
    this.el.diagServer.textContent = host;
    this.el.homePing.textContent = app.latency !== null && app.latency !== undefined ? `${Math.round(app.latency)} ms` : "— ms";
    this.el.diagPing.textContent = app.latency !== null && app.latency !== undefined ? `${Math.round(app.latency)} ms` : "—";
    if (app.room) {
      const mode = app.room.mode === "solo" ? "Practice" : "Multiplayer lobby";
      this.el.diagMode.textContent = `${mode} · ${app.room.code}`;
    } else {
      this.el.diagMode.textContent = "Idle";
    }
  }

  /* ------------------------------------------------------------------ */
  /* Lobby                                                               */
  /* ------------------------------------------------------------------ */

  showInvite(code) {
    if (!code) {
      this.el.inviteBanner.classList.add("hidden");
      return;
    }
    this.el.inviteBannerCode.textContent = code;
    this.el.inviteBanner.classList.remove("hidden");
    if (document.activeElement !== this.el.joinCodeInput) this.el.joinCodeInput.value = code;
  }

  hideInvite() {
    this.el.inviteBanner.classList.add("hidden");
  }

  onRoomCleared() {
    this.el.lobbyEntry.classList.remove("hidden");
    this.el.lobbyRoom.classList.add("hidden");
    this.el.navRoomDot.classList.add("hidden");
    this.el.inviteInput.value = "";
    if (this.el.inviteLink) {
      this.el.inviteLink.setAttribute("href", "#");
      this.el.inviteLink.textContent = "";
    }
    this.clearLoading();
    if (this.app.inviteCode) this.showInvite(this.app.inviteCode);
    else this.hideInvite();
    this.updateDiagnostics();
    if (this._ready) {
      this.garage.refresh();
      this.refreshProfile();
    }
  }

  refreshLobby() {
    const app = this.app;
    const room = app.room;
    if (!room || room.mode === "solo") {
      this.el.navRoomDot.classList.toggle("hidden", !room);
      this.updateDiagnostics();
      return;
    }
    this.el.lobbyEntry.classList.add("hidden");
    this.el.lobbyRoom.classList.remove("hidden");
    this.hideInvite();
    this.el.navRoomDot.classList.remove("hidden");
    this.renderRoom();
    this.updateDiagnostics();
  }

  renderRoom() {
    const app = this.app;
    const room = app.room;
    const players = app.players || [];
    if (!room) return;
    const myId = app.net.playerId;
    const isHost = Boolean(room.host_id) && room.host_id === myId;
    const canConfig = isHost && room.status === "lobby";

    this.el.roomCode.textContent = room.code;
    this.el.roomRole.textContent = isHost ? "YOU ARE THE HOST" : room.host_id ? "GUEST DRIVER" : "WAITING FOR HOST";
    const fallbackLink = `${window.location.origin}${window.location.pathname}?room=${room.code}`;
    const link = room.invite_link || fallbackLink;
    if (this.el.inviteInput.value !== link) this.el.inviteInput.value = link;
    if (this.el.inviteLink) {
      if (this.el.inviteLink.getAttribute("href") !== link) this.el.inviteLink.setAttribute("href", link);
      if (this.el.inviteLink.textContent !== link) this.el.inviteLink.textContent = link;
      this.el.inviteLink.title = `Open the invite link for room ${room.code}`;
    }

    if (this.el.trackSelect.value !== room.track_id) this.el.trackSelect.value = room.track_id;
    if (this.el.lapsSelect.value !== String(room.laps)) this.el.lapsSelect.value = String(room.laps);
    this.el.trackSelect.disabled = !canConfig;
    this.el.lapsSelect.disabled = !canConfig;
    this.el.configNote.textContent = canConfig
      ? "You're the host — circuit and lap changes apply instantly for every driver."
      : isHost
      ? "Settings lock while the race is running."
      : "Only the host can change circuit and lap settings.";
    this.drawLobbyPreview(true);

    // Player grid.
    const maxPlayers = Number(room.max_players) || 8;
    const bySlot = new Map();
    for (const p of players) bySlot.set(p.slot, p);
    const grid = this.el.playersGrid;
    grid.textContent = "";
    const frag = document.createDocumentFragment();
    for (let slot = 0; slot < maxPlayers; slot += 1) {
      const p = bySlot.get(slot);
      if (!p) {
        const empty = el("div", "player-slot is-empty");
        empty.append(el("span", "empty-slot-icon", "+"), el("span", null, "OPEN SEAT"));
        frag.appendChild(empty);
        continue;
      }
      frag.appendChild(this._buildPlayerSlot(p, isHost, room, myId));
    }
    grid.appendChild(frag);

    const humans = players.filter((p) => !p.is_bot);
    const connected = humans.filter((p) => p.connected);
    const allReady = connected.length > 0 && connected.every((p) => p.ready);
    const me = players.find((p) => p.player_id === myId);

    this.el.playerCount.textContent = String(connected.length);
    this.el.lobbyHint.textContent =
      connected.length < 2 ? "Invite a friend to fill the grid." : allReady ? "Grid locked and loaded." : "Everyone needs to hit ready.";

    // Ready button.
    const ready = Boolean(me?.ready);
    this.el.readyBtn.classList.toggle("is-ready", ready);
    this.el.readyLabel.textContent = ready ? "CANCEL READY" : "I'M READY";
    this.el.readyBtn.disabled = room.status !== "lobby";

    // Start button.
    let canStart = false;
    let reason = "";
    if (!isHost) reason = "Only the host can launch the race.";
    else if (connected.length < 2) reason = "At least 2 connected drivers are required.";
    else if (!allReady) reason = "Every connected driver must be ready first.";
    else canStart = room.status === "lobby";
    this.el.startBtn.disabled = !canStart;
    this.el.startBtn.classList.toggle("is-loading", false);
    this.el.startBtn.title = canStart ? "Start the race" : reason;

    // Status line.
    let status = "";
    if (connected.length < 2) {
      status = "Waiting for another driver — share the invite link above.";
    } else if (!allReady) {
      const waiting = connected.filter((p) => !p.ready).map((p) => p.name);
      status = `Waiting for ${waiting.join(", ")} to ready up.`;
    } else if (isHost) {
      status = "All drivers ready — launch the race when you are.";
    } else {
      const host = players.find((p) => p.player_id === room.host_id);
      status = `All drivers ready — waiting for ${host?.name || "the host"} to start the race.`;
    }
    this.el.statusLine.textContent = status;
    this.clearLoading();
  }

  _buildPlayerSlot(p, isHost, room, myId) {
    const app = this.app;
    const car = carById(app.config, p.car_id);
    const col = colorById(app.config, p.color);
    const isSelf = p.player_id === myId;
    const offline = !p.connected && !p.is_bot;
    const slot = el("div", "player-slot");
    if (isSelf) slot.classList.add("is-self");
    if (offline) slot.classList.add("is-disconnected");
    slot.style.setProperty("--slot-color", col?.hex || "#18d8ff");

    slot.appendChild(el("span", "slot-num", String(p.slot + 1).padStart(2, "0")));

    const canvas = el("canvas", "slot-car");
    canvas.setAttribute("aria-hidden", "true");
    slot.appendChild(canvas);

    const info = el("div", "slot-info");
    const nameRow = el("div", "slot-name");
    if (p.is_host) {
      const crown = el("span", "crown", "♛");
      crown.title = "Room host";
      nameRow.appendChild(crown);
    }
    nameRow.appendChild(el("span", null, p.name || "Driver"));
    if (isSelf) nameRow.appendChild(el("span", "slot-you", "YOU"));
    else if (p.is_bot) nameRow.appendChild(el("span", "slot-you", "AI"));
    info.appendChild(nameRow);
    info.appendChild(el("div", "slot-car-name", `${car?.name || "Car"} · ${col?.name || "Paint"}`));
    slot.appendChild(info);

    const side = el("div", "slot-side");
    const pill = el("span", "ready-pill");
    if (offline) {
      pill.classList.add("offline");
      pill.textContent = "OFFLINE";
    } else if (p.ready) {
      pill.classList.add("ready");
      pill.textContent = "READY ✓";
    } else {
      pill.textContent = "NOT READY";
    }
    side.appendChild(pill);
    if (isHost && !isSelf && !p.is_bot && room.status === "lobby") {
      const kick = el("button", "kick-btn", "✕");
      kick.type = "button";
      kick.dataset.kick = p.player_id;
      kick.title = `Remove ${p.name}`;
      kick.setAttribute("aria-label", `Remove ${p.name} from the room`);
      side.appendChild(kick);
    }
    slot.appendChild(side);

    // Draw the mini car after insertion so the canvas has layout metrics.
    requestAnimationFrame(() => {
      if (!canvas.isConnected) return;
      drawCarPreview(canvas, car, col?.hex || "#18d8ff", {
        quality: "balanced",
        angle: -0.3,
        dprCap: 1.5,
        scale: 1.95,
      });
    });
    return slot;
  }

  drawLobbyPreview(force = false) {
    const app = this.app;
    const room = app.room;
    if (!room) return;
    const key = `${room.track_id}:${app.settings.quality}:${this.view}`;
    if (!force && key === this._lobbyPreviewKey) return;
    this._lobbyPreviewKey = key;
    const track = trackById(app.config, room.track_id);
    if (track) drawTrackPreview(this.el.lobbyPreview, track, { quality: app.settings.quality, roadFactor: 0.085 });
  }

  _onConfigChange() {
    const app = this.app;
    const room = app.room;
    if (!room || room.mode !== "multi") return;
    if (room.host_id !== app.net.playerId || room.status !== "lobby") return;
    const patch = {};
    if (this.el.trackSelect.value !== room.track_id) patch.track_id = this.el.trackSelect.value;
    const laps = Number(this.el.lapsSelect.value);
    if (laps !== room.laps) patch.laps = laps;
    if (Object.keys(patch).length) {
      this.audio.click();
      app.updateConfig(patch);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Modal, toasts, loading, boot                                        */
  /* ------------------------------------------------------------------ */

  toast(type, message, duration = 3800) {
    const stack = this.el.toastStack;
    if (!stack) return;
    while (stack.children.length >= 4) stack.firstElementChild.remove();
    const node = el("div", `toast ${type || ""}`);
    node.appendChild(el("span", null, message));
    stack.appendChild(node);
    setTimeout(() => {
      node.classList.add("out");
      setTimeout(() => node.remove(), 260);
    }, duration);
  }

  showModal({ title, message, confirmLabel = "CONFIRM", cancelLabel = "CANCEL", danger = false, onConfirm, hideCancel = false }) {
    this.closeModal();
    const overlay = el("div", "modal-overlay");
    const card = el("div", "modal-card");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.append(el("h3", null, title), el("p", null, message));
    const actions = el("div", "modal-actions");
    let cancelBtn = null;
    let confirmBtn = null;
    if (!hideCancel) {
      cancelBtn = el("button", "btn btn-ghost btn-sm", cancelLabel);
      cancelBtn.type = "button";
      cancelBtn.addEventListener("click", () => this.closeModal());
      actions.appendChild(cancelBtn);
    }
    confirmBtn = el("button", `btn btn-sm ${danger ? "btn-primary btn-danger" : "btn-blue"}`, confirmLabel);
    confirmBtn.type = "button";
    confirmBtn.addEventListener("click", () => {
      this.closeModal();
      if (onConfirm) onConfirm();
    });
    actions.appendChild(confirmBtn);
    card.appendChild(actions);
    overlay.appendChild(card);
    overlay.addEventListener("pointerdown", (e) => {
      if (e.target === overlay) this.closeModal();
    });
    this.el.modalRoot.appendChild(overlay);
    this.modal = { overlay, onConfirm };
    setTimeout(() => (cancelBtn || confirmBtn).focus(), 40);
  }

  confirmModal() {
    if (!this.modal) return;
    const { onConfirm } = this.modal;
    this.closeModal();
    if (onConfirm) onConfirm();
  }

  closeModal() {
    if (!this.modal) return;
    this.el.modalRoot.textContent = "";
    this.modal = null;
  }

  setLoading(key, on) {
    const map = { create: this.el.createRoomBtn, join: this.el.joinRoomBtn, start: this.el.startBtn };
    const btn = map[key];
    if (btn) btn.classList.toggle("is-loading", Boolean(on));
  }

  clearLoading() {
    this.setLoading("create", false);
    this.setLoading("join", false);
    this.setLoading("start", false);
  }

  showBoot() {
    this.el.boot.classList.remove("is-done");
    this.el.bootRetry.classList.add("hidden");
    this.el.bootText.textContent = "WARMING UP THE GRID…";
  }

  setBootText(text) {
    if (this.el.bootText) this.el.bootText.textContent = text;
  }

  showBootError(message) {
    this.el.boot.classList.remove("is-done");
    this.el.bootText.textContent = message;
    this.el.bootRetry.classList.remove("hidden");
  }

  hideBoot() {
    this.el.boot.classList.add("is-done");
  }

  /* ------------------------------------------------------------------ */
  /* Streamlit bridge helpers                                            */
  /* ------------------------------------------------------------------ */

  applyStreamlitProfile(args, { initial = false } = {}) {
    const app = this.app;
    if (!args || !args.profile || typeof args.profile !== "object") return;
    const raw = args.profile;
    const carId = raw.carId ?? raw.car_id;
    const colorId = raw.colorId ?? raw.color_id;
    const trackId = raw.trackId ?? raw.track_id;
    const patch = {};
    if (typeof raw.name === "string" && raw.name) patch.name = raw.name;
    if (carId && carById(app.config, carId)?.id === carId) patch.carId = carId;
    if (colorId && colorById(app.config, colorId)?.id === colorId) patch.colorId = colorId;
    if (trackId && trackById(app.config, trackId)?.id === trackId) patch.trackId = trackId;
    if (raw.laps !== undefined) {
      const lim = app.config.limits || {};
      const laps = Math.max(Number(lim.min_laps) || 1, Math.min(Number(lim.max_laps) || 5, Number(raw.laps) || 3));
      patch.laps = laps;
    }
    const chosen = {};
    for (const [k, v] of Object.entries(patch)) {
      if (app.profile[k] !== v) chosen[k] = v;
    }
    if (Object.keys(chosen).length) {
      app.setProfile(chosen, { sync: !initial, save: true, quiet: true });
    }
  }

  async _copy(text, okMessage) {
    if (!text) return;
    this.audio.click();
    let ok = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch (_) {
      ok = false;
    }
    if (!ok) {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.top = "-1000px";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand("copy");
        ta.remove();
      } catch (_) {
        ok = false;
      }
    }
    this.toast(ok ? "success" : "error", ok ? okMessage : "Copy failed — select the link and copy it manually.");
  }
}
