/* Velocity Rush — procedural top-down car artwork.
 *
 * Cars are drawn facing +X in a canonical 46 × 24 unit box centred on (0, 0).
 * The same routine renders menu previews, garage showcases and the live race.
 */

import { clamp, rgba, shade } from "../config.js";
import { fitCanvas, glowOrb, roundRect, traceOffset } from "./canvas.js";

/* ---------------------------------------------------------------------- */
/* Silhouettes                                                             */
/* ---------------------------------------------------------------------- */

function traceBody(ctx, style) {
  ctx.beginPath();
  if (style === "muscle") {
    ctx.moveTo(22.8, -7.7);
    ctx.quadraticCurveTo(23.0, -9.1, 21.4, -9.3);
    ctx.lineTo(10.4, -9.1);
    ctx.quadraticCurveTo(6.4, -9.2, 3.4, -10.0);
    ctx.quadraticCurveTo(-7.4, -10.9, -19.0, -10.9);
    ctx.quadraticCurveTo(-22.7, -10.9, -23.0, -8.0);
    ctx.lineTo(-23.0, 8.0);
    ctx.quadraticCurveTo(-22.7, 10.9, -19.0, 10.9);
    ctx.quadraticCurveTo(-7.4, 10.9, 3.4, 10.0);
    ctx.quadraticCurveTo(6.4, 9.2, 10.4, 9.1);
    ctx.lineTo(21.4, 9.3);
    ctx.quadraticCurveTo(23.0, 9.1, 22.8, 7.7);
    ctx.quadraticCurveTo(23.5, 0, 22.8, -7.7);
    ctx.closePath();
  } else if (style === "hyper") {
    ctx.moveTo(23.6, 0);
    ctx.quadraticCurveTo(23.0, -4.2, 20.2, -5.8);
    ctx.lineTo(10.0, -8.3);
    ctx.quadraticCurveTo(4.6, -10.2, -2.0, -10.9);
    ctx.lineTo(-16.0, -11.1);
    ctx.quadraticCurveTo(-22.2, -10.9, -23.1, -6.8);
    ctx.lineTo(-23.1, 6.8);
    ctx.quadraticCurveTo(-22.2, 10.9, -16.0, 11.1);
    ctx.lineTo(-2.0, 10.9);
    ctx.quadraticCurveTo(4.6, 10.2, 10.0, 8.3);
    ctx.lineTo(20.2, 5.8);
    ctx.quadraticCurveTo(23.0, 4.2, 23.6, 0);
    ctx.closePath();
  } else if (style === "ev") {
    ctx.moveTo(22.8, 0);
    ctx.bezierCurveTo(22.8, -4.1, 20.5, -6.2, 16.3, -7.0);
    ctx.bezierCurveTo(11.0, -8.1, 7.6, -10.6, 0.4, -10.6);
    ctx.bezierCurveTo(-7.6, -10.6, -13.4, -10.3, -18.2, -9.2);
    ctx.bezierCurveTo(-21.5, -8.3, -23.0, -5.4, -23.0, 0);
    ctx.bezierCurveTo(-23.0, 5.4, -21.5, 8.3, -18.2, 9.2);
    ctx.bezierCurveTo(-13.4, 10.3, -7.6, 10.6, 0.4, 10.6);
    ctx.bezierCurveTo(7.6, 10.6, 11.0, 8.1, 16.3, 7.0);
    ctx.bezierCurveTo(20.5, 6.2, 22.8, 4.1, 22.8, 0);
    ctx.closePath();
  } else {
    // "gt"
    ctx.moveTo(23.0, 0);
    ctx.bezierCurveTo(23.0, -3.9, 20.8, -6.2, 16.5, -7.0);
    ctx.bezierCurveTo(11.0, -8.0, 6.8, -10.2, 1.0, -10.5);
    ctx.lineTo(-13.2, -10.7);
    ctx.bezierCurveTo(-19.0, -10.7, -22.4, -8.9, -22.8, -5.0);
    ctx.lineTo(-22.8, 5.0);
    ctx.bezierCurveTo(-22.4, 8.9, -19.0, 10.7, -13.2, 10.7);
    ctx.lineTo(1.0, 10.5);
    ctx.bezierCurveTo(6.8, 10.2, 11.0, 8.0, 16.5, 7.0);
    ctx.bezierCurveTo(20.8, 6.2, 23.0, 3.9, 23.0, 0);
    ctx.closePath();
  }
}

const WHEEL_LAYOUT = {
  gt: { fx: 14.0, rx: -14.0, fy: 9.6, ry: 10.0, w: 8.8, h: 4.0 },
  muscle: { fx: 13.8, rx: -14.1, fy: 9.9, ry: 10.2, w: 9.2, h: 4.3 },
  hyper: { fx: 14.4, rx: -13.7, fy: 9.7, ry: 10.1, w: 8.6, h: 4.1 },
  ev: { fx: 13.9, rx: -13.9, fy: 9.6, ry: 9.8, w: 8.5, h: 3.9 },
};

/* ---------------------------------------------------------------------- */
/* Effects drawn in car-local space                                        */
/* ---------------------------------------------------------------------- */

function flameTongue(ctx, x, y, len, width, stops) {
  const g = ctx.createLinearGradient(x, y, x - len, y);
  stops.forEach(([pos, col]) => g.addColorStop(pos, col));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(x + 1.5, y - width);
  ctx.quadraticCurveTo(x - len * 0.42, y - width * 0.95, x - len, y);
  ctx.quadraticCurveTo(x - len * 0.42, y + width * 0.95, x + 1.5, y + width);
  ctx.closePath();
  ctx.fill();
}

function drawFlames(ctx, time, seed) {
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const wobble = Math.sin(time * 43 + seed * 2.1) * 0.12 + Math.sin(time * 71 + seed) * 0.08;
  for (const side of [-3.3, 3.3]) {
    const flick = 0.86 + wobble + (Math.sin(time * 57 + side * 2.3 + seed) > 0.3 ? 0.14 : 0);
    const len = 21 * flick;
    glowOrb(ctx, -23, side, 8, "#4bdcff", 0.55);
    flameTongue(ctx, -22.6, side, len, 4.0, [
      [0, "rgba(150,240,255,0.95)"],
      [0.38, "rgba(112,124,255,0.72)"],
      [0.75, "rgba(255,90,200,0.3)"],
      [1, "rgba(255,60,160,0)"],
    ]);
    flameTongue(ctx, -22.8, side, len * 0.62, 2.3, [
      [0, "rgba(255,255,255,0.98)"],
      [0.45, "rgba(255,208,120,0.88)"],
      [1, "rgba(255,122,26,0)"],
    ]);
  }
  ctx.restore();
}

/* ---------------------------------------------------------------------- */
/* Car renderer                                                            */
/* ---------------------------------------------------------------------- */

export function drawCar(ctx, car, colorHex, x = 0, y = 0, angle = 0, opts = {}) {
  const style = car?.style && WHEEL_LAYOUT[car.style] ? car.style : "gt";
  const accent = car?.accent || "#f4f8ff";
  const color = colorHex || "#18d8ff";
  const quality = opts.quality || "high";
  const scale = opts.scale ?? 1;
  const t = opts.time || 0;
  const boosting = Boolean(opts.boosting);
  const finished = Boolean(opts.finished);
  const offroad = Boolean(opts.offroad);
  const useGlow = quality !== "performance";
  const wheels = WHEEL_LAYOUT[style];

  // Soft drop shadow, offset in world axes.
  ctx.save();
  ctx.translate(x + 2.2 * scale, y + 3.4 * scale);
  ctx.rotate(angle);
  ctx.scale(scale, scale);
  traceBody(ctx, style);
  ctx.fillStyle = "rgba(0, 0, 0, 0.46)";
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(scale, scale);
  if (opts.globalAlpha !== undefined) ctx.globalAlpha *= opts.globalAlpha;

  // Neon underglow halo.
  if (useGlow) {
    ctx.save();
    ctx.shadowColor = rgba(color, 0.95);
    ctx.shadowBlur = 17;
    ctx.fillStyle = rgba(color, 0.55);
    traceBody(ctx, style);
    ctx.fill();
    ctx.restore();
  }

  // Nitro flames sit behind the body.
  if (boosting) drawFlames(ctx, t, opts.seed ?? 0);

  // Tyres.
  for (const side of [-1, 1]) {
    for (const [wx, wy] of [
      [wheels.fx, side * wheels.fy],
      [wheels.rx, side * wheels.ry],
    ]) {
      roundRect(ctx, wx - wheels.w / 2, wy - wheels.h / 2, wheels.w, wheels.h, 1.4);
      ctx.fillStyle = "#070a12";
      ctx.fill();
      ctx.lineWidth = 0.55;
      ctx.strokeStyle = "rgba(160, 185, 230, 0.24)";
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(wx - wheels.w * 0.28, wy);
      ctx.lineTo(wx + wheels.w * 0.28, wy);
      ctx.lineWidth = 0.6;
      ctx.strokeStyle = "rgba(120, 145, 195, 0.28)";
      ctx.stroke();
    }
  }

  // Exhaust tips.
  ctx.fillStyle = "#0c101c";
  for (const side of [-3.3, 3.3]) {
    roundRect(ctx, -23.8, side - 1.3, 2.4, 2.6, 1.0);
    ctx.fill();
  }

  // Main painted body with a metallic top-to-bottom gradient.
  const bodyGrad = ctx.createLinearGradient(0, -11.5, 0, 11.5);
  bodyGrad.addColorStop(0.0, shade(color, 0.46));
  bodyGrad.addColorStop(0.26, shade(color, 0.16));
  bodyGrad.addColorStop(0.52, color);
  bodyGrad.addColorStop(0.8, shade(color, -0.3));
  bodyGrad.addColorStop(1.0, shade(color, -0.52));
  traceBody(ctx, style);
  ctx.fillStyle = bodyGrad;
  ctx.fill();
  ctx.lineWidth = 1.1;
  ctx.strokeStyle = "rgba(3, 7, 16, 0.8)";
  ctx.stroke();

  // Livery, clipped to the body silhouette.
  ctx.save();
  traceBody(ctx, style);
  ctx.clip();

  if (style === "gt") {
    ctx.fillStyle = rgba(accent, 0.72);
    ctx.fillRect(-26, -3.0, 52, 1.45);
    ctx.fillRect(-26, 1.55, 52, 1.45);
    // Front splitter and side skirts.
    ctx.fillStyle = "rgba(5, 9, 18, 0.72)";
    roundRect(ctx, 19.2, -9.6, 5.2, 19.2, 1.4);
    ctx.fill();
    ctx.fillRect(-19, -11.6, 38, 1.9);
    ctx.fillRect(-19, 9.7, 38, 1.9);
    // Side vents.
    ctx.fillStyle = "rgba(4, 8, 16, 0.62)";
    for (const side of [-1, 1]) {
      roundRect(ctx, -5.5, side * 8.9 - 1.1, 8.2, 2.2, 1.0);
      ctx.fill();
    }
  } else if (style === "muscle") {
    // Twin over-the-top racing stripes.
    ctx.fillStyle = rgba(accent, 0.86);
    ctx.fillRect(-26, -4.1, 52, 2.7);
    ctx.fillRect(-26, 1.4, 52, 2.7);
    ctx.fillStyle = "rgba(4, 8, 16, 0.72)";
    roundRect(ctx, 7.6, -3.9, 9.6, 7.8, 1.8);
    ctx.fill();
    ctx.strokeStyle = rgba(accent, 0.55);
    ctx.lineWidth = 0.7;
    ctx.stroke();
    ctx.fillStyle = "rgba(4, 8, 16, 0.55)";
    ctx.fillRect(19.6, -9.8, 3.6, 19.6);
    ctx.fillRect(-20.5, -11.4, 30, 1.7);
    ctx.fillRect(-20.5, 9.7, 30, 1.7);
  } else if (style === "hyper") {
    // Formula-style centre stripe and carbon aero blades.
    ctx.fillStyle = rgba(accent, 0.8);
    ctx.beginPath();
    ctx.moveTo(25, 0);
    ctx.lineTo(8, -1.15);
    ctx.lineTo(-24, -1.7);
    ctx.lineTo(-24, 1.7);
    ctx.lineTo(8, 1.15);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "rgba(5, 9, 18, 0.7)";
    ctx.fillRect(-24, -11.8, 12, 2.3);
    ctx.fillRect(-24, 9.5, 12, 2.3);
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(-2, side * 10.4);
      ctx.lineTo(7.5, side * 8.6);
      ctx.lineTo(7.0, side * 10.0);
      ctx.lineTo(-1.5, side * 11.2);
      ctx.closePath();
      ctx.fill();
    }
  } else {
    // EV: glowing side blades and clean nose panel.
    ctx.fillStyle = "rgba(6, 12, 24, 0.72)";
    roundRect(ctx, 17.6, -8.2, 5.0, 16.4, 2.0);
    ctx.fill();
    ctx.strokeStyle = rgba(accent, 0.75);
    ctx.lineWidth = 1.15;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(-17.5, side * 9.8);
      ctx.quadraticCurveTo(-2, side * 10.9, 11.5, side * 8.6);
      ctx.stroke();
    }
  }

  // Light sheen along the upper flank.
  const sheen = ctx.createLinearGradient(0, -11, 0, 2);
  sheen.addColorStop(0, "rgba(255,255,255,0.0)");
  sheen.addColorStop(0.5, "rgba(255,255,255,0.2)");
  sheen.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = sheen;
  ctx.fillRect(-26, -12, 52, 14);
  ctx.restore();

  // Side mirrors.
  for (const side of [-1, 1]) {
    roundRect(ctx, 5.8, side * 10.7 - (side < 0 ? 2.2 : 0), 2.9, 2.2, 0.9);
    ctx.fillStyle = shade(color, -0.22);
    ctx.fill();
    ctx.strokeStyle = "rgba(3, 7, 16, 0.7)";
    ctx.lineWidth = 0.5;
    ctx.stroke();
  }

  // Glass canopy.
  ctx.save();
  const glass = ctx.createLinearGradient(0, -7, 0, 7);
  glass.addColorStop(0, "#081324");
  glass.addColorStop(0.46, "#1d3f6b");
  glass.addColorStop(0.62, "#2f5c8f");
  glass.addColorStop(1, "#081120");
  ctx.fillStyle = glass;
  if (style === "hyper") {
    ctx.beginPath();
    ctx.moveTo(8.8, 0);
    ctx.quadraticCurveTo(5.4, -4.4, -1.5, -5.5);
    ctx.quadraticCurveTo(-8.4, -5.8, -11.0, -2.8);
    ctx.lineTo(-11.0, 2.8);
    ctx.quadraticCurveTo(-8.4, 5.8, -1.5, 5.5);
    ctx.quadraticCurveTo(5.4, 4.4, 8.8, 0);
    ctx.closePath();
  } else if (style === "muscle") {
    ctx.beginPath();
    ctx.moveTo(4.2, -6.2);
    ctx.quadraticCurveTo(5.6, -3.0, 5.2, 0);
    ctx.quadraticCurveTo(5.6, 3.0, 4.2, 6.2);
    ctx.lineTo(-9.4, 6.0);
    ctx.quadraticCurveTo(-11.2, 3.0, -11.2, 0);
    ctx.quadraticCurveTo(-11.2, -3.0, -9.4, -6.0);
    ctx.closePath();
  } else if (style === "ev") {
    ctx.beginPath();
    ctx.moveTo(10.2, 0);
    ctx.bezierCurveTo(9.4, -4.6, 5.6, -6.6, 0.2, -6.7);
    ctx.bezierCurveTo(-6.0, -6.7, -10.2, -5.4, -11.2, -2.6);
    ctx.lineTo(-11.2, 2.6);
    ctx.bezierCurveTo(-10.2, 5.4, -6.0, 6.7, 0.2, 6.7);
    ctx.bezierCurveTo(5.6, 6.6, 9.4, 4.6, 10.2, 0);
    ctx.closePath();
  } else {
    ctx.beginPath();
    ctx.moveTo(7.0, 0);
    ctx.bezierCurveTo(6.2, -3.8, 3.6, -6.0, -1.2, -6.3);
    ctx.lineTo(-8.2, -5.8);
    ctx.bezierCurveTo(-10.8, -5.2, -11.6, -2.8, -11.6, 0);
    ctx.bezierCurveTo(-11.6, 2.8, -10.8, 5.2, -8.2, 5.8);
    ctx.lineTo(-1.2, 6.3);
    ctx.bezierCurveTo(3.6, 6.0, 6.2, 3.8, 7.0, 0);
    ctx.closePath();
  }
  ctx.fill();
  ctx.lineWidth = 0.65;
  ctx.strokeStyle = "rgba(170, 215, 255, 0.32)";
  ctx.stroke();

  // Canopy reflections.
  ctx.beginPath();
  ctx.ellipse(1.6, -2.4, 4.3, 1.5, -0.14, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(180, 230, 255, 0.2)";
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(-6.4, 2.9, 2.0, 0.8, 0.25, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(180, 230, 255, 0.1)";
  ctx.fill();

  if (style === "ev") {
    ctx.strokeStyle = "rgba(160, 225, 255, 0.22)";
    ctx.lineWidth = 0.55;
    for (const gx of [-5.5, -1.5, 2.5]) {
      ctx.beginPath();
      ctx.moveTo(gx, -6.4);
      ctx.lineTo(gx, 6.4);
      ctx.stroke();
    }
  } else if (style === "gt") {
    ctx.fillStyle = rgba(accent, 0.35);
    ctx.fillRect(-8.3, -0.75, 2.0, 1.5);
  }
  ctx.restore();

  // Headlights.
  ctx.save();
  if (useGlow) {
    ctx.shadowColor = "rgba(150, 240, 255, 0.95)";
    ctx.shadowBlur = 9;
  }
  ctx.fillStyle = "#e9fdff";
  if (style === "ev") {
    ctx.beginPath();
    ctx.moveTo(20.4, -6.4);
    ctx.quadraticCurveTo(22.3, -3.4, 22.6, 0);
    ctx.quadraticCurveTo(22.3, 3.4, 20.4, 6.4);
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = "#e9fdff";
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(21.0, -4.3, 1.25, 0, Math.PI * 2);
    ctx.arc(21.0, 4.3, 1.25, 0, Math.PI * 2);
    ctx.fill();
  } else if (style === "hyper") {
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(21.6, side * 3.3);
      ctx.lineTo(21.0, side * 5.5);
      ctx.lineTo(16.9, side * 6.5);
      ctx.lineTo(16.6, side * 5.5);
      ctx.lineTo(20.1, side * 4.6);
      ctx.lineTo(20.4, side * 3.1);
      ctx.closePath();
      ctx.fill();
    }
  } else if (style === "muscle") {
    for (const side of [-1, 1]) {
      roundRect(ctx, 19.6, side * 5.2 - 1.7 - (side < 0 ? 0.2 : -0.2), 2.5, 3.4, 1.1);
      ctx.fill();
    }
  } else {
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(20.0, side * 4.0);
      ctx.lineTo(22.3, side * 3.3);
      ctx.lineTo(22.0, side * 5.3);
      ctx.lineTo(19.7, side * 5.5);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.restore();

  // Tail lights.
  ctx.save();
  if (useGlow) {
    ctx.shadowColor = boosting ? "rgba(255,140,50,0.95)" : "rgba(255,40,70,0.9)";
    ctx.shadowBlur = 8;
  }
  ctx.fillStyle = boosting ? "#ffb15c" : "#ff334b";
  for (const side of [-1, 1]) {
    roundRect(ctx, -22.9, side * 5.0 - 1.25, 1.9, 4.6, 0.9);
    ctx.fill();
  }
  if (style === "hyper" || style === "ev") {
    roundRect(ctx, -22.95, -3.3, 1.5, 6.6, 0.7);
    ctx.fill();
  }
  ctx.restore();

  // Rear wings / spoilers.
  if (style === "gt") {
    ctx.fillStyle = "#0b1120";
    ctx.fillRect(-18.6, -4.8, 2.4, 1.4);
    ctx.fillRect(-18.6, 3.4, 2.4, 1.4);
    roundRect(ctx, -21.2, -9.4, 3.1, 18.8, 1.2);
    ctx.fill();
    ctx.fillStyle = rgba(accent, 0.6);
    ctx.fillRect(-19.4, -9.0, 0.9, 18.0);
  } else if (style === "muscle") {
    ctx.fillStyle = "#0a0f1c";
    roundRect(ctx, -22.0, -9.8, 2.6, 19.6, 1.0);
    ctx.fill();
    ctx.fillStyle = rgba(accent, 0.5);
    ctx.fillRect(-21.2, -9.4, 0.7, 18.8);
  } else if (style === "hyper") {
    ctx.fillStyle = "#0a1020";
    ctx.fillRect(-18.6, -7.8, 3.6, 2.2);
    ctx.fillRect(-18.6, 5.6, 3.6, 2.2);
    roundRect(ctx, -21.6, -11.7, 3.4, 23.4, 1.4);
    ctx.fill();
    ctx.fillStyle = accent;
    roundRect(ctx, -21.8, -11.9, 3.8, 2.2, 1.0);
    ctx.fill();
    roundRect(ctx, -21.8, 9.7, 3.8, 2.2, 1.0);
    ctx.fill();
  } else {
    ctx.fillStyle = "#0a1020";
    roundRect(ctx, -22.3, -8.7, 2.4, 17.4, 1.0);
    ctx.fill();
    ctx.fillStyle = rgba(accent, 0.45);
    ctx.fillRect(-21.7, -8.2, 0.7, 16.4);
  }

  // Off-road dust tint and finish sheen.
  if (offroad) {
    ctx.fillStyle = "rgba(170, 120, 60, 0.16)";
    traceBody(ctx, style);
    ctx.fill();
  }
  if (finished) {
    ctx.save();
    ctx.globalCompositeOperation = "source-atop";
    ctx.restore();
  }

  ctx.restore();
}

/* ---------------------------------------------------------------------- */
/* Menu previews                                                           */
/* ---------------------------------------------------------------------- */

export function drawCarPreview(canvas, car, colorHex, opts = {}) {
  const f = fitCanvas(canvas, opts.dprCap || 2);
  if (!f) return;
  const { ctx, w, h } = f;
  const quality = opts.quality || "high";
  ctx.clearRect(0, 0, w, h);

  glowOrb(ctx, w * 0.5, h * 0.52, Math.min(w, h) * 0.58, colorHex, 0.26);

  const angle = opts.angle ?? -0.3;
  const scale = opts.scale ?? Math.min((w * 0.86) / 46, (h * 0.86) / 39);

  // Floor glow ellipse.
  ctx.save();
  ctx.translate(w * 0.5, h * 0.58);
  ctx.scale(1, 0.28);
  glowOrb(ctx, 0, 0, Math.max(w * 0.28, 46), colorHex, 0.3);
  ctx.restore();

  drawCar(ctx, car, colorHex, w * 0.5, h * 0.49, angle, {
    scale,
    quality,
    boosting: Boolean(opts.boosting),
    time: opts.time || 0,
  });
}

/** Animated garage showcase: rings, stage lights and a slowly hovering car. */
export function drawCarStage(canvas, car, colorHex, time, opts = {}) {
  const f = fitCanvas(canvas, 2);
  if (!f) return;
  const { ctx, w, h } = f;
  const quality = opts.quality || "high";
  ctx.clearRect(0, 0, w, h);

  // Backdrop.
  const bg = ctx.createRadialGradient(w * 0.5, h * 0.52, 4, w * 0.5, h * 0.52, Math.max(w, h) * 0.72);
  bg.addColorStop(0, rgba(colorHex, 0.24));
  bg.addColorStop(0.48, "rgba(28, 52, 120, 0.14)");
  bg.addColorStop(1, "rgba(4, 7, 16, 0)");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  const cx = w * 0.5;
  const cy = h * 0.52;

  // Holographic rings behind the car.
  ctx.save();
  ctx.translate(cx, cy);
  for (let i = 0; i < 3; i += 1) {
    const rr = Math.min(w, h) * (0.28 + i * 0.1);
    ctx.beginPath();
    ctx.ellipse(0, 0, rr * 1.25, rr * 0.62, -0.12, 0, Math.PI * 2);
    ctx.strokeStyle = i === 0 ? rgba(colorHex, 0.24) : "rgba(130, 170, 255, 0.11)";
    ctx.lineWidth = i === 0 ? 1.6 : 1;
    if (i === 1) ctx.setLineDash([10, 12]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // Rotating scanner arc.
  const arcA = time * 0.7;
  ctx.beginPath();
  ctx.ellipse(0, 0, Math.min(w, h) * 0.44 * 1.25, Math.min(w, h) * 0.44 * 0.62, -0.12, arcA, arcA + 0.9);
  ctx.strokeStyle = rgba(colorHex, 0.6);
  ctx.lineWidth = 2.2;
  if (quality !== "performance") {
    ctx.shadowColor = colorHex;
    ctx.shadowBlur = 12;
  }
  ctx.stroke();
  ctx.restore();

  // Stage platform.
  ctx.save();
  ctx.translate(cx, h * 0.76);
  ctx.scale(1, 0.24);
  const plat = ctx.createRadialGradient(0, 0, 10, 0, 0, w * 0.36);
  plat.addColorStop(0, "rgba(40, 80, 170, 0.42)");
  plat.addColorStop(0.64, rgba(colorHex, 0.16));
  plat.addColorStop(1, "rgba(8, 12, 26, 0)");
  ctx.fillStyle = plat;
  ctx.beginPath();
  ctx.arc(0, 0, w * 0.36, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = rgba(colorHex, 0.4);
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.arc(0, 0, w * 0.3, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  const hover = Math.sin(time * 1.25) * 2.2;
  const angle = -0.34 + Math.sin(time * 0.55) * 0.075;
  const scale = Math.min((w * 0.72) / 46, (h * 0.84) / 39);

  glowOrb(ctx, cx, cy + 4, Math.min(w, h) * 0.34, colorHex, 0.16);
  drawCar(ctx, car, colorHex, cx, cy + hover, angle, {
    scale,
    quality,
    boosting: Boolean(opts.boosting),
    time,
  });
}
