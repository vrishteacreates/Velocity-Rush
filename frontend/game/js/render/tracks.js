/* Velocity Rush — procedural circuits: static race worlds, previews and minimaps. */

import { clamp, hexToRgb, rgba, shade } from "../config.js";
import {
  angleAtProgress,
  fitCanvas,
  glowOrb,
  offsetPoints,
  pathFromPoints,
  roundRect,
  seededRandom,
  traceOffset,
} from "./canvas.js";

export const THEMES = {
  harbor: {
    ground: ["#0c2142", "#07142b", "#040a17"],
    grid: "rgba(84, 146, 255, 0.075)",
    runoff: "#172b4d",
    road: "#0b1120",
    centerLine: "#6ecbff",
    edgeLine: "#c9eeff",
    curbA: "#eef9ff",
    curbB: "#168dff",
    barrier: "#132444",
    wallNeon: "#27e6ff",
    wallStripe: "#ff7a1a",
    glow: "#27e6ff",
    accent: "#ff7a1a",
    secondary: "#8e5cff",
    preview: ["#0e2a55", "#050b18"],
  },
  canyon: {
    ground: ["#5a2716", "#37160f", "#1c0b09"],
    grid: "rgba(255, 196, 120, 0.055)",
    runoff: "#8b4a26",
    road: "#1a1317",
    centerLine: "#ffd58a",
    edgeLine: "#fff0d8",
    curbA: "#fff1d9",
    curbB: "#ff7a1a",
    barrier: "#2c1711",
    wallNeon: "#ff9a3d",
    wallStripe: "#ffd23f",
    glow: "#ff8a2a",
    accent: "#ffd23f",
    secondary: "#ff4d6d",
    preview: ["#682b16", "#1b0a09"],
  },
  midnight: {
    ground: ["#171041", "#0e0a28", "#060513"],
    grid: "rgba(166, 112, 255, 0.07)",
    runoff: "#241b4e",
    road: "#0b0a16",
    centerLine: "#c9a2ff",
    edgeLine: "#eadfff",
    curbA: "#f4ecff",
    curbB: "#9d5cff",
    barrier: "#181234",
    wallNeon: "#b16bff",
    wallStripe: "#27e6ff",
    glow: "#a866ff",
    accent: "#27e6ff",
    secondary: "#ff2d8d",
    preview: ["#251659", "#07061a"],
  },
};

export function getTheme(track) {
  return THEMES[track?.theme] || THEMES.harbor;
}

/* ---------------------------------------------------------------------- */
/* Static race world                                                       */
/* ---------------------------------------------------------------------- */

const WORLD_CACHE = new Map();

export function getWorldCanvas(track, quality = "high") {
  const key = `${track.id}:${quality}`;
  const cached = WORLD_CACHE.get(key);
  if (cached) return cached;
  const canvas = buildWorldCanvas(track, quality);
  WORLD_CACHE.set(key, canvas);
  if (WORLD_CACHE.size > 4) {
    const first = WORLD_CACHE.keys().next().value;
    if (first !== key) WORLD_CACHE.delete(first);
  }
  return canvas;
}

function buildWorldCanvas(track, quality) {
  const W = track.world?.width || 2600;
  const H = track.world?.height || 1500;
  const theme = getTheme(track);
  const worldScale = quality === "performance" ? 1 : quality === "balanced" ? 1.25 : 1.5;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(W * worldScale);
  canvas.height = Math.round(H * worldScale);
  const ctx = canvas.getContext("2d");
  ctx.scale(worldScale, worldScale);
  const heavy = quality !== "performance";

  // --- Ground gradient + grid ------------------------------------------
  const g = ctx.createRadialGradient(W * 0.5, H * 0.48, 80, W * 0.5, H * 0.5, Math.max(W, H) * 0.72);
  g.addColorStop(0, theme.ground[0]);
  g.addColorStop(0.55, theme.ground[1]);
  g.addColorStop(1, theme.ground[2]);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  ctx.save();
  ctx.strokeStyle = theme.grid;
  ctx.lineWidth = 1.2;
  for (let x = 0; x <= W; x += 130) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }
  for (let y = 0; y <= H; y += 130) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }
  ctx.restore();

  const rng = seededRandom(track.id);
  drawDecor(ctx, track, theme, W, H, rng);
  drawRoadWorld(ctx, track, theme, W, H, heavy);
  return canvas;
}

function randRange(rng, a, b) {
  return a + (b - a) * rng();
}

function isClear(points, x, y, radius, margin) {
  const rr = radius + margin;
  const rr2 = rr * rr;
  for (let i = 0; i < points.length; i += 1) {
    const dx = points[i][0] - x;
    const dy = points[i][1] - y;
    if (dx * dx + dy * dy < rr2) return false;
  }
  return true;
}

function drawDecor(ctx, track, theme, W, H, rng) {
  const pts = track.points;
  const margin = (track.wall_half || 109) + 16;
  if (track.theme === "canyon") {
    drawCanyonDecor(ctx, pts, theme, W, H, rng, margin);
  } else if (track.theme === "midnight") {
    drawMidnightDecor(ctx, pts, theme, W, H, rng, margin);
  } else {
    drawHarborDecor(ctx, pts, theme, W, H, rng, margin);
  }
}

function drawHarborDecor(ctx, pts, theme, W, H, rng, margin) {
  const neon = ["#27e6ff", "#ff7a1a", "#8e5cff", "#ff2d8d"];
  let placed = 0;
  for (let attempt = 0; attempt < 520 && placed < 58; attempt += 1) {
    const w = randRange(rng, 54, 148);
    const h = randRange(rng, 46, 122);
    const x = randRange(rng, 36, W - w - 36);
    const y = randRange(rng, 36, H - h - 36);
    if (!isClear(pts, x + w / 2, y + h / 2, Math.hypot(w, h) / 2, margin)) continue;
    placed += 1;
    const lit = neon[Math.floor(rng() * neon.length)];
    ctx.save();
    // Drop shadow.
    ctx.fillStyle = "rgba(0, 0, 0, 0.42)";
    roundRect(ctx, x + 12, y + 14, w, h, 10);
    ctx.fill();
    // Building body.
    const bg = ctx.createLinearGradient(x, y, x + w, y + h);
    bg.addColorStop(0, "#10284e");
    bg.addColorStop(1, "#08162e");
    ctx.fillStyle = bg;
    roundRect(ctx, x, y, w, h, 10);
    ctx.fill();
    ctx.strokeStyle = "rgba(96, 162, 255, 0.32)";
    ctx.lineWidth = 1.5;
    ctx.stroke();
    // Recessed roof.
    ctx.fillStyle = "rgba(6, 16, 36, 0.72)";
    roundRect(ctx, x + 8, y + 8, w - 16, h - 16, 6);
    ctx.fill();
    ctx.strokeStyle = "rgba(96, 162, 255, 0.12)";
    ctx.lineWidth = 1;
    ctx.stroke();
    // Neon eave.
    ctx.save();
    ctx.shadowColor = lit;
    ctx.shadowBlur = 14;
    ctx.fillStyle = lit;
    ctx.globalAlpha = 0.85;
    const side = rng() < 0.5;
    roundRect(ctx, side ? x + 10 : x + w * 0.5, side ? y + 5 : y + h - 9, w * 0.42, 3.2, 1.6);
    ctx.fill();
    ctx.restore();
    // Lit windows.
    const cols = Math.max(1, Math.floor((w - 28) / 15));
    const rows = Math.max(1, Math.floor((h - 28) / 15));
    for (let i = 0; i < cols; i += 1) {
      for (let j = 0; j < rows; j += 1) {
        const r = rng();
        const wx = x + 16 + i * 15;
        const wy = y + 16 + j * 15;
        if (r < 0.38) {
          ctx.fillStyle = rng() < 0.7 ? "rgba(126, 224, 255, 0.68)" : "rgba(255, 186, 104, 0.72)";
        } else {
          ctx.fillStyle = "rgba(26, 54, 104, 0.5)";
        }
        ctx.fillRect(wx, wy, 7.5, 9);
      }
    }
    ctx.restore();
  }
  // Scattered street lamps.
  for (let i = 0; i < 42; i += 1) {
    const x = randRange(rng, 40, W - 40);
    const y = randRange(rng, 40, H - 40);
    if (!isClear(pts, x, y, 14, margin - 8)) continue;
    glowOrb(ctx, x, y, 26, i % 3 === 0 ? "#ff9c4a" : "#5bd8ff", 0.2);
  }
}

function drawCanyonDecor(ctx, pts, theme, W, H, rng, margin) {
  // Sand ripples in the background.
  ctx.save();
  ctx.strokeStyle = "rgba(255, 196, 130, 0.055)";
  ctx.lineWidth = 2;
  for (let y = 30; y < H; y += 46) {
    ctx.beginPath();
    ctx.moveTo(0, y + Math.sin(y * 0.02) * 12);
    ctx.bezierCurveTo(W * 0.3, y - 22, W * 0.62, y + 26, W, y - 8);
    ctx.stroke();
  }
  ctx.restore();

  // Layered mesas.
  let placed = 0;
  for (let attempt = 0; attempt < 360 && placed < 24; attempt += 1) {
    const w = randRange(rng, 92, 235);
    const h = randRange(rng, 72, 168);
    const cx = randRange(rng, 80, W - 80);
    const cy = randRange(rng, 80, H - 80);
    if (!isClear(pts, cx, cy, Math.max(w, h) * 0.56 + 8, margin)) continue;
    placed += 1;
    const seed = Math.floor(rng() * 1e9);
    const mesaRng = seededRandom(`mesa-${seed}`);
    const sides = 9;
    const radii = [];
    for (let i = 0; i < sides; i += 1) radii.push(randRange(mesaRng, 0.8, 1.08));
    const poly = (scale) => {
      ctx.beginPath();
      for (let i = 0; i < sides; i += 1) {
        const a = (i / sides) * Math.PI * 2;
        const px = cx + Math.cos(a) * (w / 2) * radii[i] * scale;
        const py = cy + Math.sin(a) * (h / 2) * radii[i] * scale;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    };
    ctx.save();
    // Cast shadow.
    ctx.translate(16, 18);
    poly(1.0);
    ctx.fillStyle = "rgba(12, 5, 3, 0.5)";
    ctx.fill();
    ctx.translate(-16, -18);
    // Outer cliff.
    const g = ctx.createLinearGradient(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2);
    g.addColorStop(0, "#b65a2c");
    g.addColorStop(0.5, "#8f3e20");
    g.addColorStop(1, "#582415");
    poly(1.0);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = "rgba(28, 10, 6, 0.85)";
    ctx.lineWidth = 2.2;
    ctx.stroke();
    // Terraces.
    poly(0.8);
    ctx.fillStyle = "#9c4523";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 196, 130, 0.24)";
    ctx.lineWidth = 1.4;
    ctx.stroke();
    poly(0.58);
    ctx.fillStyle = "#7f341b";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 196, 130, 0.14)";
    ctx.stroke();
    poly(0.36);
    ctx.fillStyle = "#b1552b";
    ctx.fill();
    // Rim highlight.
    ctx.beginPath();
    ctx.arc(cx - w * 0.13, cy - h * 0.16, Math.min(w, h) * 0.16, Math.PI * 1.05, Math.PI * 1.72);
    ctx.strokeStyle = "rgba(255, 214, 160, 0.28)";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }

  // Small boulders.
  for (let i = 0; i < 80; i += 1) {
    const x = randRange(rng, 30, W - 30);
    const y = randRange(rng, 30, H - 30);
    const r = randRange(rng, 5, 17);
    if (!isClear(pts, x, y, r, margin - 4)) continue;
    ctx.save();
    ctx.fillStyle = "rgba(10, 4, 2, 0.4)";
    ctx.beginPath();
    ctx.ellipse(x + 4, y + 5, r, r * 0.75, 0.3, 0, Math.PI * 2);
    ctx.fill();
    const rg = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, 1, x, y, r);
    rg.addColorStop(0, "#b46034");
    rg.addColorStop(1, "#5b2a18");
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * 0.78, 0.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

function drawMidnightDecor(ctx, pts, theme, W, H, rng, margin) {
  // Giant faint orbit rings.
  ctx.save();
  for (const r of [260, 520, 820, 1180]) {
    ctx.beginPath();
    ctx.arc(W * 0.5, H * 0.5, r, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(170, 112, 255, 0.055)";
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }
  ctx.restore();

  const neon = ["#b16bff", "#27e6ff", "#ff2d8d", "#8e5cff"];
  let placed = 0;
  for (let attempt = 0; attempt < 460 && placed < 34; attempt += 1) {
    const kind = rng();
    const cx = randRange(rng, 100, W - 100);
    const cy = randRange(rng, 100, H - 100);
    const r = randRange(rng, 52, 128);
    if (!isClear(pts, cx, cy, r + 12, margin)) continue;
    placed += 1;
    const col = neon[Math.floor(rng() * neon.length)];
    ctx.save();
    if (kind < 0.62) {
      // Neon arena / holo plaza.
      ctx.fillStyle = "rgba(0, 0, 0, 0.42)";
      ctx.beginPath();
      ctx.ellipse(cx + 12, cy + 15, r, r * 0.82, 0, 0, Math.PI * 2);
      ctx.fill();
      const g = ctx.createRadialGradient(cx, cy, r * 0.1, cx, cy, r);
      g.addColorStop(0, "#241a58");
      g.addColorStop(0.72, "#140f32");
      g.addColorStop(1, "#0c0922");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.save();
      ctx.shadowColor = col;
      ctx.shadowBlur = 18;
      ctx.strokeStyle = col;
      ctx.globalAlpha = 0.72;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.94, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      ctx.strokeStyle = rgba(col, 0.28);
      ctx.lineWidth = 1.5;
      ctx.setLineDash([10, 10]);
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.68, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = rgba(col, 0.18);
      for (let i = 0; i < 8; i += 1) {
        const a = (i / 8) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * r * 0.3, cy + Math.sin(a) * r * 0.3);
        ctx.lineTo(cx + Math.cos(a) * r * 0.66, cy + Math.sin(a) * r * 0.66);
        ctx.stroke();
      }
      glowOrb(ctx, cx, cy, r * 0.28, col, 0.22);
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      ctx.arc(cx, cy, 3.6, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Dark tower footprint with neon trim.
      const w = r * 1.25;
      const h = r * 1.55;
      ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
      roundRect(ctx, cx - w / 2 + 12, cy - h / 2 + 14, w, h, 10);
      ctx.fill();
      const g = ctx.createLinearGradient(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2);
      g.addColorStop(0, "#1d1548");
      g.addColorStop(1, "#0d0a22");
      ctx.fillStyle = g;
      roundRect(ctx, cx - w / 2, cy - h / 2, w, h, 10);
      ctx.fill();
      ctx.strokeStyle = rgba(col, 0.55);
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.save();
      ctx.shadowColor = col;
      ctx.shadowBlur = 14;
      ctx.fillStyle = col;
      ctx.globalAlpha = 0.8;
      roundRect(ctx, cx - w / 2 + 8, cy - h / 2 + 7, w * 0.36, 2.8, 1.4);
      ctx.fill();
      roundRect(ctx, cx + w / 2 - 8 - w * 0.36, cy + h / 2 - 10, w * 0.36, 2.8, 1.4);
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = rgba(col, 0.16);
      roundRect(ctx, cx - w * 0.26, cy - h * 0.22, w * 0.52, h * 0.44, 6);
      ctx.fill();
      ctx.strokeStyle = rgba(col, 0.35);
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();
  }
  // Sparkling lights.
  for (let i = 0; i < 70; i += 1) {
    const x = randRange(rng, 20, W - 20);
    const y = randRange(rng, 20, H - 20);
    if (!isClear(pts, x, y, 10, margin - 12)) continue;
    glowOrb(ctx, x, y, randRange(rng, 8, 20), i % 4 === 0 ? "#27e6ff" : "#b16bff", 0.3);
  }
}

function drawRoadWorld(ctx, track, theme, W, H, heavy) {
  const pts = track.points;
  const n = pts.length;
  const path = pathFromPoints(pts, true);
  const ROAD_HALF = track.road_half || 84;
  const RUNOFF = track.runoff || 24;
  const WALL = track.wall_half || 109;
  const glow = theme.glow;

  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  // Outer ambient glow around the whole complex.
  ctx.save();
  ctx.strokeStyle = rgba(glow, 0.17);
  ctx.lineWidth = 2 * (WALL + 1) + 26;
  if (heavy) {
    ctx.shadowColor = glow;
    ctx.shadowBlur = 46;
  }
  ctx.stroke(path);
  ctx.stroke(path);
  ctx.restore();

  // Dark base and barrier surface.
  ctx.strokeStyle = "#03050b";
  ctx.lineWidth = 2 * (WALL + 1) + 9;
  ctx.stroke(path);
  ctx.strokeStyle = theme.barrier;
  ctx.lineWidth = 2 * (WALL + 1);
  ctx.stroke(path);

  // Thin outer rim highlight.
  ctx.strokeStyle = rgba(glow, 0.32);
  ctx.lineWidth = 1.6;
  for (const sign of [-1, 1]) {
    traceOffset(ctx, pts, sign * (WALL + 1.2));
    ctx.stroke();
  }

  // Neon wall lines.
  ctx.save();
  if (heavy) {
    ctx.shadowColor = glow;
    ctx.shadowBlur = 14;
  }
  ctx.strokeStyle = theme.wallNeon;
  ctx.lineWidth = 3.2;
  for (const sign of [-1, 1]) {
    traceOffset(ctx, pts, sign * (WALL - 2.2));
    ctx.stroke();
  }
  ctx.restore();

  // Alternating accent dashes on the barrier face.
  ctx.save();
  ctx.strokeStyle = theme.wallStripe;
  ctx.globalAlpha = 0.78;
  ctx.lineWidth = 2.4;
  ctx.setLineDash([14, 30]);
  for (const sign of [-1, 1]) {
    traceOffset(ctx, pts, sign * (WALL - 6.6));
    ctx.stroke();
  }
  ctx.restore();

  // Runoff / shouldering.
  ctx.strokeStyle = theme.runoff;
  ctx.lineWidth = 2 * (ROAD_HALF + RUNOFF - 6);
  ctx.stroke(path);
  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
  ctx.lineWidth = 1.3;
  ctx.setLineDash([26, 34]);
  for (const sign of [-1, 1]) {
    traceOffset(ctx, pts, sign * (ROAD_HALF + RUNOFF - 10.5));
    ctx.stroke();
  }
  ctx.restore();

  // Alternating kerbs hugging the road.
  for (const sign of [-1, 1]) {
    traceOffset(ctx, pts, sign * (ROAD_HALF + 3.4));
    ctx.strokeStyle = theme.curbA;
    ctx.lineWidth = 6.8;
    ctx.setLineDash([]);
    ctx.stroke();
    ctx.save();
    ctx.strokeStyle = theme.curbB;
    ctx.lineWidth = 6.8;
    ctx.setLineDash([13, 13]);
    ctx.stroke();
    ctx.restore();
  }

  // Road edge line + asphalt.
  ctx.strokeStyle = theme.edgeLine;
  ctx.lineWidth = 2 * ROAD_HALF + 4;
  ctx.stroke(path);
  const roadGrad = ctx.createLinearGradient(0, 0, W, H);
  roadGrad.addColorStop(0, shade(theme.road, 0.035));
  roadGrad.addColorStop(0.5, theme.road);
  roadGrad.addColorStop(1, shade(theme.road, -0.15));
  ctx.strokeStyle = roadGrad;
  ctx.lineWidth = 2 * ROAD_HALF - 1;
  ctx.stroke(path);

  // Faint asphalt sheen streaks along the straight.
  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.022)";
  ctx.lineWidth = 1.2;
  for (const sign of [-1, 1]) {
    traceOffset(ctx, pts, sign * (ROAD_HALF * 0.48));
    ctx.stroke();
  }
  ctx.restore();

  // Dashed centre line.
  ctx.save();
  ctx.strokeStyle = rgba(theme.centerLine, 0.4);
  ctx.lineWidth = 2.2;
  ctx.setLineDash([18, 26]);
  ctx.stroke(path);
  ctx.restore();

  drawDirectionArrows(ctx, pts, theme);
  drawSectorGates(ctx, pts, theme, ROAD_HALF, RUNOFF);
  drawStartLine(ctx, pts, theme, ROAD_HALF, WALL);

  ctx.restore();
}

function drawDirectionArrows(ctx, pts, theme) {
  const n = pts.length;
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const frac of [0.07, 0.195, 0.32, 0.445, 0.57, 0.695, 0.82, 0.94]) {
    const idx = Math.round(frac * n) % n;
    const angle = angleAtProgress(pts, frac);
    ctx.save();
    ctx.translate(pts[idx][0], pts[idx][1]);
    ctx.rotate(angle);
    for (let k = 0; k < 2; k += 1) {
      ctx.strokeStyle = `rgba(255, 255, 255, ${k === 0 ? 0.085 : 0.045})`;
      ctx.lineWidth = 4.2;
      ctx.beginPath();
      ctx.moveTo(-7 + k * 12, -10);
      ctx.lineTo(1 + k * 12, 0);
      ctx.lineTo(-7 + k * 12, 10);
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.restore();
}

function drawSectorGates(ctx, pts, theme, ROAD_HALF, RUNOFF) {
  const n = pts.length;
  const half = ROAD_HALF + RUNOFF - 9;
  ctx.save();
  for (let k = 1; k < 12; k += 1) {
    const frac = k / 12;
    const idx = Math.round(frac * n) % n;
    const angle = angleAtProgress(pts, frac);
    ctx.save();
    ctx.translate(pts[idx][0], pts[idx][1]);
    ctx.rotate(angle);
    ctx.strokeStyle = rgba(theme.glow, 0.22);
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 8]);
    ctx.beginPath();
    ctx.moveTo(0, -half);
    ctx.lineTo(0, half);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = rgba(theme.glow, 0.6);
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(0, side * (half - 1), 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
  ctx.restore();
}

function drawStartLine(ctx, pts, theme, ROAD_HALF, WALL) {
  const p0 = pts[0];
  const angle = angleAtProgress(pts, 0);
  ctx.save();
  ctx.translate(p0[0], p0[1]);
  ctx.rotate(angle);

  // Ambient glow behind the line.
  ctx.save();
  ctx.shadowColor = theme.glow;
  ctx.shadowBlur = 22;
  ctx.fillStyle = rgba(theme.glow, 0.22);
  ctx.fillRect(-13, -ROAD_HALF, 26, ROAD_HALF * 2);
  ctx.restore();

  const cols = 14;
  const cell = (ROAD_HALF * 2) / cols;
  const rowLen = 9;
  for (let row = 0; row < 2; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      ctx.fillStyle = (row + col) % 2 === 0 ? "#f3f8ff" : "#0a0f1b";
      ctx.fillRect(-rowLen + row * rowLen, -ROAD_HALF + col * cell, rowLen, cell + 0.6);
    }
  }
  ctx.strokeStyle = theme.edgeLine;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(-12, -ROAD_HALF);
  ctx.lineTo(-12, ROAD_HALF);
  ctx.moveTo(12, -ROAD_HALF);
  ctx.lineTo(12, ROAD_HALF);
  ctx.stroke();

  // Starting grid bay markings behind the line.
  ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
  ctx.lineWidth = 1.4;
  ctx.setLineDash([4, 4]);
  for (let slot = 0; slot < 8; slot += 1) {
    const row = Math.floor(slot / 2);
    const side = slot % 2 === 0 ? -1 : 1;
    const gx = 28 + row * 22;
    ctx.strokeRect(gx, side < 0 ? -50 : 4, 17, 46);
  }
  ctx.setLineDash([]);

  // Start / finish label on the barrier.
  ctx.fillStyle = rgba(theme.edgeLine, 0.9);
  ctx.font = "700 12px Orbitron, 'Segoe UI', sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("START / FINISH", 0, -(WALL - 28));
  ctx.fillText("VELOCITY RUSH", 0, WALL - 28);

  ctx.restore();
}

/* ---------------------------------------------------------------------- */
/* Previews + minimaps                                                     */
/* ---------------------------------------------------------------------- */

export function makeTrackMapper(track, w, h, pad) {
  const pts = track.points;
  let minx = Infinity;
  let miny = Infinity;
  let maxx = -Infinity;
  let maxy = -Infinity;
  for (let i = 0; i < pts.length; i += 1) {
    const x = pts[i][0];
    const y = pts[i][1];
    if (x < minx) minx = x;
    if (x > maxx) maxx = x;
    if (y < miny) miny = y;
    if (y > maxy) maxy = y;
  }
  const bw = Math.max(1, maxx - minx);
  const bh = Math.max(1, maxy - miny);
  const scale = Math.min((w - pad * 2) / bw, (h - pad * 2) / bh);
  const ox = (w - bw * scale) / 2 - minx * scale;
  const oy = (h - bh * scale) / 2 - miny * scale;
  const mapped = pts.map(([x, y]) => [x * scale + ox, y * scale + oy]);
  return {
    points: mapped,
    scale,
    ox,
    oy,
    project(x, y) {
      return [x * scale + ox, y * scale + oy];
    },
  };
}

/**
 * Draw a stylised circuit map (preview cards, lobby thumbnail, minimap base).
 * opts: { bg=true, variant="card"|"minimap", pad, quality, roadFactor, glowBlur }
 */
export function drawTrackMap(ctx, w, h, track, opts = {}) {
  const theme = getTheme(track);
  const heavy = (opts.quality || "high") !== "performance";
  const bg = opts.bg !== false;
  const minimap = opts.variant === "minimap";
  const pad = opts.pad ?? Math.min(w, h) * 0.11;

  if (bg) {
    const g = ctx.createRadialGradient(w * 0.5, h * 0.48, 4, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
    g.addColorStop(0, theme.preview[0]);
    g.addColorStop(1, theme.preview[1]);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    // Grid.
    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.04)";
    ctx.lineWidth = 1;
    const step = Math.max(24, Math.round(Math.min(w, h) / 5));
    for (let x = step; x < w; x += step) {
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, h);
      ctx.stroke();
    }
    for (let y = step; y < h; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(w, y + 0.5);
      ctx.stroke();
    }
    ctx.restore();

    // Ambient colour blobs.
    glowOrb(ctx, w * 0.14, h * 0.16, Math.min(w, h) * 0.45, theme.glow, 0.14);
    glowOrb(ctx, w * 0.88, h * 0.84, Math.min(w, h) * 0.5, theme.accent, 0.1);
  }

  const map = makeTrackMapper(track, w, h, pad);
  const path = pathFromPoints(map.points, true);
  const base = Math.min(w, h);
  const roadW = minimap
    ? clamp(base * 0.052, 2.6, 5.2)
    : clamp(base * (opts.roadFactor ?? 0.052), 3.4, 15);
  const lineW = minimap ? 0.9 : clamp(roadW * 0.15, 0.9, 1.7);

  // Small ambient specks inside the map area.
  if (!minimap && bg) {
    const rng = seededRandom(`specks-${track.id}`);
    for (let i = 0; i < 14; i += 1) {
      const x = 14 + rng() * (w - 28);
      const y = 14 + rng() * (h - 28);
      ctx.fillStyle = rgba(i % 3 === 0 ? theme.accent : theme.glow, 0.18 + rng() * 0.2);
      ctx.beginPath();
      ctx.arc(x, y, 0.8 + rng() * 1.7, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  // Wide outer glow.
  ctx.save();
  ctx.strokeStyle = rgba(theme.glow, 0.5);
  ctx.lineWidth = roadW + (minimap ? 4.2 : 7.5);
  if (heavy) {
    ctx.shadowColor = theme.glow;
    ctx.shadowBlur = opts.glowBlur ?? (minimap ? 7 : roadW * 2.1 + 6);
  }
  ctx.stroke(path);
  ctx.restore();

  // Dark frame.
  ctx.strokeStyle = "rgba(2, 4, 10, 0.92)";
  ctx.lineWidth = roadW + (minimap ? 2.6 : 4.4);
  ctx.stroke(path);

  // Neon outer edge.
  ctx.strokeStyle = rgba(theme.glow, 0.9);
  ctx.lineWidth = roadW + (minimap ? 1.2 : 1.8);
  ctx.stroke(path);

  // Road interior.
  ctx.strokeStyle = opts.roadColor || "#060a15";
  ctx.lineWidth = roadW;
  ctx.stroke(path);

  // Dashed centre line.
  ctx.save();
  ctx.strokeStyle = rgba(theme.centerLine, minimap ? 0.32 : 0.42);
  ctx.lineWidth = lineW;
  ctx.setLineDash(minimap ? [3, 4] : [roadW * 1.15, roadW * 1.5]);
  ctx.stroke(path);
  ctx.restore();

  if (!minimap) {
    // Sector dots.
    const n = map.points.length;
    ctx.save();
    ctx.fillStyle = rgba(theme.centerLine, 0.88);
    for (let k = 1; k < 12; k += 1) {
      const p = map.points[Math.round((k / 12) * n) % n];
      ctx.beginPath();
      ctx.arc(p[0], p[1], Math.max(1.3, roadW * 0.2), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Direction arrow along the route.
    const fIdx = Math.round(0.055 * n) % n;
    const prev = map.points[(fIdx - 3 + n) % n];
    const next = map.points[(fIdx + 3) % n];
    const ang = Math.atan2(next[1] - prev[1], next[0] - prev[0]);
    const size = clamp(base * 0.032, 4.4, 9);
    ctx.save();
    ctx.translate(map.points[fIdx][0], map.points[fIdx][1]);
    ctx.rotate(ang);
    if (heavy) {
      ctx.shadowColor = theme.accent;
      ctx.shadowBlur = 10;
    }
    ctx.fillStyle = theme.accent;
    ctx.beginPath();
    ctx.moveTo(size, 0);
    ctx.lineTo(-size * 0.72, -size * 0.68);
    ctx.lineTo(-size * 0.3, 0);
    ctx.lineTo(-size * 0.72, size * 0.68);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // Start / finish marker.
  const p0 = map.points[0];
  const sr = minimap ? 3.2 : clamp(base * 0.022, 4.2, 7);
  ctx.save();
  if (heavy) {
    ctx.shadowColor = "#ffffff";
    ctx.shadowBlur = minimap ? 6 : 12;
  }
  ctx.fillStyle = "#f6fbff";
  ctx.beginPath();
  ctx.arc(p0[0], p0[1], sr, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = "#050912";
  ctx.beginPath();
  ctx.arc(p0[0], p0[1], sr * 0.48, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
  return map;
}

export function drawTrackPreview(canvas, track, opts = {}) {
  const f = fitCanvas(canvas, 2);
  if (!f) return;
  const { ctx, w, h } = f;
  ctx.clearRect(0, 0, w, h);
  drawTrackMap(ctx, w, h, track, {
    bg: true,
    variant: "card",
    pad: Math.min(w, h) * (opts.padFactor ?? 0.115),
    quality: opts.quality || "high",
    roadFactor: opts.roadFactor ?? 0.058,
  });
}

/** Draws the base map on an offscreen minimap canvas. */
export function drawMinimapBase(canvas, track, quality = "high") {
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const map = makeTrackMapper(track, w, h, Math.min(w, h) * 0.085);
  drawTrackMapWithMapper(ctx, w, h, track, map, quality);
  return map;
}

function drawTrackMapWithMapper(ctx, w, h, track, map, quality) {
  // Reuse the main map routine's path drawing by temporarily computing with
  // the same padding; the mapper is deterministic so the result matches.
  drawTrackMap(ctx, w, h, track, {
    bg: false,
    variant: "minimap",
    pad: Math.min(w, h) * 0.085,
    quality,
  });
}
