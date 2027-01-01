/* Canvas utilities shared by the Velocity Rush artwork modules. */

export const MAX_DPR = 2;

/** Resize a canvas backing store to its CSS size and return a 2D context. */
export function fitCanvas(canvas, dprCap = MAX_DPR) {
  const w = canvas.clientWidth || canvas.width || 0;
  const h = canvas.clientHeight || canvas.height || 0;
  if (w < 2 || h < 2) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, dprCap);
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h, dpr };
}

export function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** Deterministic 32-bit PRNG (FNV-1a string hash → mulberry32). */
export function seededRandom(seedStr) {
  let h = 2166136261;
  const str = String(seedStr);
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function glowOrb(ctx, x, y, r, color, alpha = 1) {
  const grad = ctx.createRadialGradient(x, y, 0, x, y, Math.max(1, r));
  const { r: cr, g: cg, b: cb } = hexToRgbLocal(color);
  grad.addColorStop(0, `rgba(${cr},${cg},${cb},${alpha})`);
  grad.addColorStop(0.45, `rgba(${cr},${cg},${cb},${alpha * 0.45})`);
  grad.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, Math.max(1, r), 0, Math.PI * 2);
  ctx.fill();
}

function hexToRgbLocal(hex) {
  let h = String(hex || "#27e6ff").replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const n = parseInt(h, 16);
  if (!Number.isFinite(n)) return { r: 39, g: 230, b: 255 };
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function pathFromPoints(pts, closed = true) {
  const path = new Path2D();
  if (!pts.length) return path;
  path.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i += 1) path.lineTo(pts[i][0], pts[i][1]);
  if (closed) path.closePath();
  return path;
}

/** Build an offset polyline of a closed track loop. Positive = left normal (screen space). */
export function offsetPoints(points, offset) {
  const n = points.length;
  const out = new Array(n);
  for (let i = 0; i < n; i += 1) {
    const p = points[i];
    const prev = points[(i - 1 + n) % n];
    const next = points[(i + 1) % n];
    let tx = next[0] - prev[0];
    let ty = next[1] - prev[1];
    const len = Math.hypot(tx, ty) || 1;
    tx /= len;
    ty /= len;
    out[i] = [p[0] - ty * offset, p[1] + tx * offset];
  }
  return out;
}

export function traceOffset(ctx, points, offset) {
  const n = points.length;
  if (!n) return;
  const p0 = points[0];
  const prev0 = points[(n - 1) % n];
  const next0 = points[1];
  let tx = next0[0] - prev0[0];
  let ty = next0[1] - prev0[1];
  let len = Math.hypot(tx, ty) || 1;
  ctx.beginPath();
  ctx.moveTo(p0[0] - (ty / len) * offset, p0[1] + (tx / len) * offset);
  for (let i = 1; i < n; i += 1) {
    const p = points[i];
    const prev = points[i - 1];
    const next = points[(i + 1) % n];
    tx = next[0] - prev[0];
    ty = next[1] - prev[1];
    len = Math.hypot(tx, ty) || 1;
    ctx.lineTo(p[0] - (ty / len) * offset, p[1] + (tx / len) * offset);
  }
  ctx.closePath();
}

/** Tangent angle of a closed loop of points at a fractional progress (0..1). */
export function angleAtProgress(points, progress) {
  const n = points.length;
  const i = ((Math.round(progress * n) % n) + n) % n;
  const prev = points[(i - 1 + n) % n];
  const next = points[(i + 1) % n];
  return Math.atan2(next[1] - prev[1], next[0] - prev[0]);
}

export function shadedCircle(ctx, x, y, r, inner, outer) {
  const g = ctx.createRadialGradient(x - r * 0.32, y - r * 0.36, r * 0.08, x, y, r);
  g.addColorStop(0, inner);
  g.addColorStop(1, outer);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}
