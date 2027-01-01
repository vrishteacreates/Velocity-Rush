/* Velocity Rush — classic top-down 2D race renderer: camera, world blitting, cars, particles, minimap.
 * Kept as the always-available fallback (and for browsers without WebGL); the
 * default 3D chase-camera renderer lives in render3d/race-renderer3d.js and is
 * selected through race-view.js. */

import { clamp, prefersReducedMotion, rgba } from "./config.js";
import {
  drawCar,
  drawMinimapBase,
  fitCanvas,
  getTheme,
  getWorldCanvas,
  glowOrb,
  roundRect,
} from "./render/index.js";

const MAX_PARTICLES = 380;

export class RaceRenderer2D {
  constructor(canvas, minimapCanvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.minimap = minimapCanvas;
    this.mctx = minimapCanvas.getContext("2d");

    this.track = null;
    this.trackKey = "";
    this.theme = getTheme(null);
    this.world = null;
    this.quality = "high";

    this.w = 0;
    this.h = 0;
    this.dpr = 1;
    this.baseZoom = 0.85;
    this.zoom = 0.85;
    this.camX = 1300;
    this.camY = 750;
    this.camReady = false;
    this.shake = 0;
    this.time = 0;

    this.particles = [];
    this._reducedMotion = prefersReducedMotion();

    this.miniCssW = 200;
    this.miniCssH = 124;
    this.miniDpr = 1;
    this.miniBase = null;
    this.mapper = null;
    this.miniTmp = document.createElement("canvas");
  }

  setTrack(track) {
    const key = track?.id || "";
    if (this.trackKey === key && this.world) return;
    this.track = track;
    this.trackKey = key;
    this.theme = getTheme(track);
    this.world = null;
    this.camReady = false;
    this.particles = [];
    this.shake = 0;
    this._initMinimap();
    this.resize();
  }

  setQuality(quality) {
    if (this.quality === quality) return;
    this.quality = quality;
    this.world = null;
    this._initMinimap();
    if (this.track) this.resize();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.floor(rect.width);
    const h = Math.floor(rect.height);
    if (w < 10 || h < 10) return;
    const dpr = Math.min(window.devicePixelRatio || 1, this.quality === "performance" ? 1 : 2);
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    this.baseZoom =
      w < 760
        ? clamp(w / 740, 0.42, 1.0)
        : clamp(Math.min(w / 1650, h / 960), 0.5, 1.25);
    if (!this.camReady) {
      this.zoom = this.baseZoom;
      if (this.track) {
        const bounds = this._trackBounds();
        this.camX = bounds ? bounds.cx : 1300;
        this.camY = bounds ? bounds.cy : 750;
      }
    }
    this._initMinimap();
  }

  _trackBounds() {
    if (!this.track?.points?.length) return null;
    let minx = Infinity;
    let miny = Infinity;
    let maxx = -Infinity;
    let maxy = -Infinity;
    for (const [x, y] of this.track.points) {
      if (x < minx) minx = x;
      if (x > maxx) maxx = x;
      if (y < miny) miny = y;
      if (y > maxy) maxy = y;
    }
    return { cx: (minx + maxx) / 2, cy: (miny + maxy) / 2 };
  }

  _initMinimap() {
    if (!this.track) return;
    if (!this.miniBase) this.miniBase = document.createElement("canvas");
    const cssW = this.minimap.clientWidth || 200;
    const cssH = this.minimap.clientHeight || 124;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.max(40, Math.round(cssW * dpr));
    const ph = Math.max(30, Math.round(cssH * dpr));
    this.miniCssW = cssW;
    this.miniCssH = cssH;
    this.miniDpr = dpr;
    if (this.miniBase.width !== pw || this.miniBase.height !== ph) {
      this.miniBase.width = pw;
      this.miniBase.height = ph;
      this.mapper = drawMinimapBase(this.miniBase, this.track, this.quality);
    }
    if (this.minimap.width !== pw || this.minimap.height !== ph) {
      this.minimap.width = pw;
      this.minimap.height = ph;
    }
  }

  ensureWorld() {
    if (!this.world && this.track) {
      this.world = getWorldCanvas(this.track, this.quality);
    }
    if (!this.miniBase && this.track) this._initMinimap();
  }

  /* ------------------------------------------------------------------ */
  /* Particles                                                           */
  /* ------------------------------------------------------------------ */

  addParticle(p) {
    if (this.particles.length >= MAX_PARTICLES) this.particles.splice(0, this.particles.length - MAX_PARTICLES + 1);
    this.particles.push(p);
  }

  spawnWall(x, y, angle, color = "#ffb15c") {
    for (let i = 0; i < 15; i += 1) {
      const a = angle + Math.PI + (Math.random() - 0.5) * 2.6;
      const sp = 70 + Math.random() * 230;
      this.addParticle({
        type: "spark",
        layer: "over",
        x: x + (Math.random() - 0.5) * 10,
        y: y + (Math.random() - 0.5) * 10,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: 0.24 + Math.random() * 0.32,
        maxLife: 0.56,
        size: 1.6 + Math.random() * 1.8,
        color: i % 3 === 0 ? "#ffffff" : i % 3 === 1 ? "#ffd27a" : color,
        drag: 3.2,
      });
    }
    for (let i = 0; i < 4; i += 1) {
      this.addParticle({
        type: "smoke",
        layer: "under",
        x,
        y,
        vx: (Math.random() - 0.5) * 70,
        vy: (Math.random() - 0.5) * 70,
        life: 0.5 + Math.random() * 0.3,
        maxLife: 0.8,
        size: 7 + Math.random() * 6,
        color: "#aab4c8",
        alpha: 0.3,
        drag: 2.2,
      });
    }
  }

  spawnBump(x, y, color = "#ffb15c") {
    for (let i = 0; i < 9; i += 1) {
      const a = Math.random() * Math.PI * 2;
      const sp = 50 + Math.random() * 170;
      this.addParticle({
        type: "spark",
        layer: "over",
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: 0.2 + Math.random() * 0.25,
        maxLife: 0.45,
        size: 1.4 + Math.random() * 1.6,
        color: i % 3 === 0 ? "#ffffff" : i % 3 === 1 ? color : "#ffd27a",
        drag: 3.4,
      });
    }
  }

  spawnNitro(x, y, angle, color = "#27e6ff") {
    for (let i = 0; i < 14; i += 1) {
      const spread = (Math.random() - 0.5) * 0.7;
      const a = angle + Math.PI + spread;
      const sp = 70 + Math.random() * 190;
      this.addParticle({
        type: "glow",
        layer: "under",
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: 0.28 + Math.random() * 0.3,
        maxLife: 0.58,
        size: 4 + Math.random() * 5,
        color: i % 3 === 0 ? "#ffffff" : i % 3 === 1 ? "#6fe6ff" : color,
        drag: 2.8,
      });
    }
  }

  _emitAmbient(states, metaBySlot, dt, settings) {
    if (!settings.particles || dt <= 0) return;
    for (const st of states) {
      const meta = metaBySlot[st.slot];
      if (!meta) continue;
      const cos = Math.cos(st.angle);
      const sin = Math.sin(st.angle);
      const rearX = st.x - cos * 21;
      const rearY = st.y - sin * 21;
      if (st.boosting && !st.finished && Math.random() < dt * 46) {
        const a = st.angle + Math.PI + (Math.random() - 0.5) * 0.5;
        const sp = 60 + Math.random() * 150;
        this.addParticle({
          type: "glow",
          layer: "under",
          x: rearX + (Math.random() - 0.5) * 8 * -sin,
          y: rearY + (Math.random() - 0.5) * 8 * cos,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp,
          life: 0.22 + Math.random() * 0.22,
          maxLife: 0.44,
          size: 4.5 + Math.random() * 5.5,
          color: Math.random() < 0.4 ? "#ffd08a" : Math.random() < 0.6 ? "#6fe6ff" : "#b98cff",
          drag: 2.4,
        });
      }
      if (st.offroad && Math.abs(st.speed) > 46 && Math.random() < dt * 28) {
        const dustColor = this.track?.theme === "canyon" ? "#e0a26a" : this.track?.theme === "midnight" ? "#9f8be0" : "#8fa6c9";
        this.addParticle({
          type: "smoke",
          layer: "under",
          x: rearX + (Math.random() - 0.5) * 16,
          y: rearY + (Math.random() - 0.5) * 16,
          vx: -cos * 28 + (Math.random() - 0.5) * 36,
          vy: -sin * 28 + (Math.random() - 0.5) * 36,
          life: 0.42 + Math.random() * 0.34,
          maxLife: 0.76,
          size: 6 + Math.random() * 5,
          color: dustColor,
          alpha: 0.28,
          drag: 1.8,
        });
      }
    }
  }

  _updateParticles(dt) {
    const list = this.particles;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const p = list[i];
      p.life -= dt;
      if (p.life <= 0) {
        list.splice(i, 1);
        continue;
      }
      const drag = Math.exp(-(p.drag || 2) * dt);
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= drag;
      p.vy *= drag;
    }
  }

  _drawParticles(ctx, layer) {
    const list = this.particles;
    if (!list.length) return;
    ctx.save();
    for (let i = 0; i < list.length; i += 1) {
      const p = list[i];
      if (p.layer !== layer) continue;
      const age = clamp(p.life / p.maxLife, 0, 1);
      if (p.type === "spark") {
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = age;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.size;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.vx * 0.022, p.y - p.vy * 0.022);
        ctx.stroke();
      } else if (p.type === "glow") {
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = age * 0.72;
        ctx.fillStyle = p.color;
        const r = p.size * (0.6 + (1 - age) * 1.1);
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.globalCompositeOperation = "source-over";
        ctx.globalAlpha = age * (p.alpha ?? 0.3);
        ctx.fillStyle = p.color;
        const r = p.size * (1 + (1 - age) * 1.7);
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  /* ------------------------------------------------------------------ */
  /* Camera + main render                                                */
  /* ------------------------------------------------------------------ */

  addShake(amount, settingsShake) {
    if (!settingsShake || this._reducedMotion) return;
    this.shake = Math.min(15, Math.max(this.shake, amount));
  }

  resetCameraFor(states, localSlot) {
    if (this.camReady) return;
    const local = states.find((s) => s.slot === localSlot);
    if (local) {
      this.camX = local.x;
      this.camY = local.y;
      this.zoom = this.baseZoom;
      this.camReady = true;
    }
  }

  render(states, localSlot, metaBySlot, dt, settings, racing) {
    if (!this.track) return;
    this.ensureWorld();
    if (!this.world) return;
    const ctx = this.ctx;
    const w = this.w;
    const h = this.h;
    if (w < 10 || h < 10) return;

    this.time += dt;
    const local = states.find((s) => s.slot === localSlot) || null;
    if (local) {
      if (!this.camReady) this.resetCameraFor(states, localSlot);
      const maxSpeed = metaBySlot[localSlot]?.car?.max_speed || 290;
      const ratio = clamp(Math.max(0, local.speed) / maxSpeed, 0, 1.45);
      const look = clamp(local.speed, -70, 330) * 0.24;
      const tx = local.x + Math.cos(local.angle) * look;
      const ty = local.y + Math.sin(local.angle) * look;
      const k = 1 - Math.exp(-dt * 6.2);
      this.camX += (tx - this.camX) * k;
      this.camY += (ty - this.camY) * k;
      const zoomTarget = this.baseZoom * (1 - ratio * 0.085 - (local.boosting ? 0.022 : 0));
      this.zoom += (zoomTarget - this.zoom) * (1 - Math.exp(-dt * 2.6));
    }

    this._emitAmbient(states, metaBySlot, dt, settings);
    this._updateParticles(dt);
    this.shake *= Math.exp(-dt * 8.5);
    if (this.shake < 0.05) this.shake = 0;

    // --- Clear + camera transform -------------------------------------
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#04060d";
    ctx.fillRect(0, 0, w, h);

    const zoom = this.zoom;
    const sx = this.shake ? (Math.random() - 0.5) * 2 * this.shake : 0;
    const sy = this.shake ? (Math.random() - 0.5) * 2 * this.shake : 0;

    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(zoom, zoom);
    ctx.translate(-this.camX + sx / zoom, -this.camY + sy / zoom);

    const W = this.track.world?.width || 2600;
    const H = this.track.world?.height || 1500;
    // NOTE: zooming out far enough can reveal beyond the world bounds.
    ctx.drawImage(this.world, 0, 0, W, H);

    this._drawParticles(ctx, "under");

    // Sort cars by Y so cars further down overlap those behind them.
    const ordered = [...states].sort((a, b) => a.y - b.y);
    for (const st of ordered) {
      const meta = metaBySlot[st.slot];
      if (!meta) continue;
      const isLocal = st.slot === localSlot;
      if (isLocal) {
        // Soft ground ring under the player's car.
        ctx.save();
        ctx.strokeStyle = rgba(meta.colorHex, 0.42);
        ctx.lineWidth = 1.6 / Math.max(zoom, 0.45);
        ctx.beginPath();
        ctx.ellipse(st.x, st.y + 2, 21, 15, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      drawCar(ctx, meta.car, meta.colorHex, st.x, st.y, st.angle, {
        boosting: st.boosting && !st.finished,
        offroad: st.offroad,
        finished: st.finished,
        quality: this.quality,
        time: this.time,
        seed: st.slot * 1.7 + 0.3,
      });
    }

    this._drawParticles(ctx, "over");

    // Player marker chevron above own car.
    if (local) {
      const bounce = Math.sin(this.time * 4.4) * 2.2;
      const my = local.y - 29 / zoom - 6 + bounce;
      ctx.save();
      ctx.translate(local.x, my);
      ctx.fillStyle = "#5cecff";
      ctx.strokeStyle = "rgba(4, 10, 22, 0.85)";
      ctx.lineWidth = 1.4 / zoom;
      ctx.beginPath();
      ctx.moveTo(0, 7 / zoom);
      ctx.lineTo(-6 / zoom, -4 / zoom);
      ctx.lineTo(6 / zoom, -4 / zoom);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Driver name tags, kept at constant screen size by dividing by zoom.
    if (settings.showNames) {
      for (const st of ordered) {
        const meta = metaBySlot[st.slot];
        if (!meta || st.slot === localSlot) continue;
        this._drawNameTag(ctx, meta.name, meta.colorHex, st.x, st.y, zoom);
      }
    }

    ctx.restore();

    // Nitro speed vignette.
    if (local && local.boosting && !local.finished && this.quality !== "performance") {
      const vg = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.68);
      vg.addColorStop(0, "rgba(0,0,0,0)");
      vg.addColorStop(1, "rgba(64,170,255,0.19)");
      ctx.fillStyle = vg;
      ctx.fillRect(0, 0, w, h);
    }

    this._renderMinimap(states, localSlot, metaBySlot);
  }

  _drawNameTag(ctx, name, colorHex, x, y, zoom) {
    if (!name) return;
    const inv = 1 / zoom;
    const fs = 12.5 * inv;
    const padX = 8 * inv;
    const h = 21 * inv;
    ctx.save();
    ctx.font = `700 ${fs}px Rajdhani, "Segoe UI", sans-serif`;
    const textW = Math.min(ctx.measureText(name).width, 118 * inv);
    const w = textW + padX * 2 + 11 * inv;
    const px = x - w / 2;
    const py = y - 31 * inv - h;
    roundRect(ctx, px, py, w, h, 7 * inv);
    ctx.fillStyle = "rgba(5, 9, 20, 0.8)";
    ctx.fill();
    ctx.strokeStyle = rgba(colorHex, 0.55);
    ctx.lineWidth = 1.1 * inv;
    ctx.stroke();
    ctx.fillStyle = colorHex;
    ctx.beginPath();
    ctx.arc(px + padX + 3 * inv, py + h / 2, 3.2 * inv, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#eef5ff";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(name, px + padX + 11 * inv, py + h / 2 + 0.8 * inv, 118 * inv);
    ctx.restore();
  }

  _renderMinimap(states, localSlot, metaBySlot) {
    if (!this.miniBase || !this.mapper || !this.mctx) return;
    const base = this.miniBase;
    const mctx = this.mctx;
    mctx.setTransform(1, 0, 0, 1, 0, 0);
    mctx.clearRect(0, 0, this.minimap.width, this.minimap.height);
    mctx.drawImage(base, 0, 0);
    const dpr = this.miniDpr;
    for (const st of states) {
      const meta = metaBySlot[st.slot];
      if (!meta) continue;
      const [px, py] = this.mapper.project(st.x, st.y);
      const isLocal = st.slot === localSlot;
      const r = (isLocal ? 4.2 : 3.1) * dpr;
      mctx.beginPath();
      mctx.arc(px, py, r, 0, Math.PI * 2);
      mctx.fillStyle = meta.colorHex;
      mctx.fill();
      mctx.lineWidth = (isLocal ? 1.9 : 1.2) * dpr;
      mctx.strokeStyle = isLocal ? "#ffffff" : "rgba(4, 7, 16, 0.88)";
      mctx.stroke();
      if (isLocal) {
        mctx.beginPath();
        mctx.arc(px, py, r + 3.4 * dpr, 0, Math.PI * 2);
        mctx.strokeStyle = "rgba(92, 236, 255, 0.55)";
        mctx.lineWidth = 1.2 * dpr;
        mctx.stroke();
      }
    }
  }

  /** Draws one frame during countdown when no interpolated states may exist yet. */
  renderIdle(states, localSlot, metaBySlot, dt, settings) {
    this.render(states || [], localSlot, metaBySlot || {}, dt, settings, false);
  }
}
