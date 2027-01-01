/* Velocity Rush — animated hero stage (home screen showcase). */

import { clamp, rgba } from "../config.js";
import { fitCanvas, glowOrb } from "./canvas.js";
import { drawCar } from "./cars.js";

export function drawHero(canvas, car, colorHex, time, opts = {}) {
  const f = fitCanvas(canvas, 2);
  if (!f) return;
  const { ctx, w, h } = f;
  const quality = opts.quality || "high";
  const heavy = quality !== "performance";
  const t = time || 0;
  const color = colorHex || "#18d8ff";

  ctx.clearRect(0, 0, w, h);

  // Backdrop glow.
  const bg = ctx.createRadialGradient(w * 0.5, h * 0.47, 6, w * 0.5, h * 0.5, Math.max(w, h) * 0.68);
  bg.addColorStop(0, rgba(color, 0.22));
  bg.addColorStop(0.42, "rgba(32, 62, 150, 0.16)");
  bg.addColorStop(1, "rgba(4, 6, 14, 0)");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // --- Perspective floor grid ------------------------------------------
  const horizon = h * 0.6;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, horizon, w, h - horizon);
  ctx.clip();
  ctx.strokeStyle = "rgba(87, 160, 255, 0.18)";
  ctx.lineWidth = 1;
  const vx = w * 0.5;
  for (let i = -8; i <= 8; i += 1) {
    ctx.beginPath();
    ctx.moveTo(vx + i * w * 0.035, horizon);
    ctx.lineTo(vx + i * w * 0.19, h);
    ctx.stroke();
  }
  const shift = (t * 0.35) % 1;
  for (let i = 0; i < 9; i += 1) {
    const p = (i + shift) / 9;
    const y = horizon + Math.pow(p, 2.1) * (h - horizon);
    ctx.globalAlpha = 0.25 + p * 0.75;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
  ctx.restore();

  // Horizon light line.
  const hg = ctx.createLinearGradient(0, 0, w, 0);
  hg.addColorStop(0, "rgba(39,230,255,0)");
  hg.addColorStop(0.3, "rgba(39,230,255,0.5)");
  hg.addColorStop(0.5, "rgba(180,235,255,0.85)");
  hg.addColorStop(0.7, "rgba(255,122,26,0.5)");
  hg.addColorStop(1, "rgba(255,122,26,0)");
  ctx.fillStyle = hg;
  ctx.fillRect(w * 0.08, horizon - 1, w * 0.84, 1.6);

  // --- Holographic rings ------------------------------------------------
  const cx = w * 0.5;
  const cy = h * 0.47;
  const base = Math.min(w, h);

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-0.2);
  for (let i = 0; i < 3; i += 1) {
    const rx = base * (0.34 + i * 0.085);
    const ry = rx * 0.52;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.strokeStyle = i === 1 ? "rgba(142, 92, 255, 0.26)" : rgba(color, i === 0 ? 0.24 : 0.14);
    ctx.lineWidth = i === 1 ? 1.2 : 1.7;
    if (i === 1) ctx.setLineDash([6, 11]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // Rotating scanner arc.
  const rr = base * 0.34;
  ctx.beginPath();
  ctx.ellipse(0, 0, rr, rr * 0.52, 0, t * 0.8, t * 0.8 + 0.95);
  ctx.strokeStyle = rgba(color, 0.85);
  ctx.lineWidth = 2.6;
  if (heavy) {
    ctx.shadowColor = color;
    ctx.shadowBlur = 14;
  }
  ctx.stroke();
  ctx.restore();

  // Rotating outer tick ring (screen space).
  ctx.save();
  ctx.translate(cx, cy);
  ctx.beginPath();
  ctx.arc(0, 0, base * 0.46, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(140, 175, 255, 0.1)";
  ctx.lineWidth = 1.2;
  ctx.setLineDash([2, 13]);
  ctx.lineDashOffset = -t * 8;
  ctx.stroke();
  ctx.restore();

  // --- Speed streaks ----------------------------------------------------
  if (heavy) {
    ctx.save();
    for (let i = 0; i < 9; i += 1) {
      const py = h * (0.14 + (i / 9) * 0.72);
      const span = w * (0.26 + (i % 3) * 0.1);
      const p = ((t * (0.24 + (i % 4) * 0.05) + i * 0.37) % 1 + 1) % 1;
      const x = -span + p * (w + span * 2);
      const alpha = Math.sin(p * Math.PI) * 0.24;
      const grad = ctx.createLinearGradient(x, py, x + span, py);
      grad.addColorStop(0, "rgba(39,230,255,0)");
      grad.addColorStop(0.5, i % 3 === 0 ? `rgba(255,150,60,${alpha})` : `rgba(100,215,255,${alpha})`);
      grad.addColorStop(1, "rgba(39,230,255,0)");
      ctx.strokeStyle = grad;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x, py);
      ctx.lineTo(x + span, py);
      ctx.stroke();
    }
    ctx.restore();
  }

  // --- Stage platform ---------------------------------------------------
  ctx.save();
  ctx.translate(cx, h * 0.78);
  ctx.scale(1, 0.26);
  const plat = ctx.createRadialGradient(0, 0, 10, 0, 0, w * 0.38);
  plat.addColorStop(0, rgba(color, 0.5));
  plat.addColorStop(0.5, rgba(color, 0.16));
  plat.addColorStop(1, "rgba(6, 10, 22, 0)");
  ctx.fillStyle = plat;
  ctx.beginPath();
  ctx.arc(0, 0, w * 0.38, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = rgba(color, 0.55);
  ctx.lineWidth = 3;
  if (heavy) {
    ctx.shadowColor = color;
    ctx.shadowBlur = 18;
  }
  ctx.beginPath();
  ctx.arc(0, 0, w * 0.3, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Floating soft particles.
  if (heavy) {
    for (let i = 0; i < 10; i += 1) {
      const px = cx + Math.sin(t * 0.3 + i * 1.7) * w * (0.28 + (i % 3) * 0.06);
      const py = h * (0.24 + ((i * 0.137) % 0.56)) - ((t * 10 + i * 13) % 30);
      const a = 0.12 + 0.12 * Math.sin(t * 1.3 + i);
      glowOrb(ctx, px, py, 12 + (i % 4) * 5, i % 2 === 0 ? color : "#ff9a4a", Math.max(0.04, a));
    }
  }

  // --- Car --------------------------------------------------------------
  const angle = -0.34 + Math.sin(t * 0.48) * 0.065;
  const hover = Math.sin(t * 1.15) * 3.4;
  const scale = Math.min((w * 0.72) / 46, (h * 0.82) / 39.5);
  glowOrb(ctx, cx, cy + 8, base * 0.3, color, 0.22);

  drawCar(ctx, car, color, cx, cy + hover, angle, {
    scale,
    quality,
    boosting: opts.boosting !== false,
    time: t,
  });

  // Foreground scanner line sweeping across the car.
  if (heavy) {
    const sweep = ((t * 0.22) % 1 + 1) % 1;
    const sx = cx - base * 0.42 + sweep * base * 0.84;
    const grad = ctx.createLinearGradient(sx - 30, 0, sx + 30, 0);
    grad.addColorStop(0, "rgba(39,230,255,0)");
    grad.addColorStop(0.5, "rgba(140,240,255,0.16)");
    grad.addColorStop(1, "rgba(39,230,255,0)");
    ctx.save();
    ctx.beginPath();
    ctx.rect(cx - base * 0.42, cy - base * 0.3, base * 0.84, base * 0.6);
    ctx.clip();
    ctx.fillStyle = grad;
    ctx.fillRect(sx - 30, cy - base * 0.3, 60, base * 0.6);
    ctx.restore();
  }

  // Corner brackets for a HUD feel.
  ctx.save();
  ctx.strokeStyle = rgba(color, 0.38);
  ctx.lineWidth = 1.6;
  const pad = clamp(base * 0.045, 12, 26);
  const len = clamp(base * 0.055, 14, 28);
  const corners = [
    [pad, pad, 1, 1],
    [w - pad, pad, -1, 1],
    [pad, h - pad, 1, -1],
    [w - pad, h - pad, -1, -1],
  ];
  for (const [x, y, dx, dy] of corners) {
    ctx.beginPath();
    ctx.moveTo(x + dx * len, y);
    ctx.lineTo(x, y);
    ctx.lineTo(x, y + dy * len);
    ctx.stroke();
  }
  ctx.restore();
}
