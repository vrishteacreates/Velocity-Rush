/* Velocity Rush — 3D race renderer (Three.js r128).
 *
 * A perspective chase-camera view layered over the same server-authoritative
 * simulation as the classic top-down renderer:
 *   • the procedurally painted 2D circuit is used as the lit ground texture,
 *   • neon barriers, a start/finish gantry and 3D cars are real geometry with
 *     height, lighting, shadows, nitro flames and moving wheels,
 *   • sparks, smoke, nitro glow, name tags and the player marker are projected
 *     to a transparent 2D overlay canvas sitting above the WebGL canvas,
 *   • the minimap stays a plain 2D canvas.
 *
 * Public API mirrors the 2D renderer so game.js can swap between them.
 */

import { clamp, prefersReducedMotion, rgba } from "../config.js";
import { drawMinimapBase, getTheme, getWorldCanvas, roundRect } from "../render/index.js";
import { createCarModel, disposeObject, getFxTextures } from "./car-models.js";

const THREE = window.THREE || null;

const MAX_PARTICLES = 380;
const WALL_H = 8.0;

const LIGHT_RIG = {
  harbor: { sky: 0xbcd9ff, ground: 0x16264a, key: 0xffffff, fill: 0x27e6ff, fillI: 0.5 },
  canyon: { sky: 0xffd6a8, ground: 0x3a1a10, key: 0xfff0dc, fill: 0xff8a3d, fillI: 0.55 },
  midnight: { sky: 0xcdb8ff, ground: 0x1b1440, key: 0xf0e8ff, fill: 0xa866ff, fillI: 0.55 },
};

/** True when this browser can create a WebGL context for Three.js. */
export function webglAvailable() {
  if (!THREE) return false;
  try {
    const probe = document.createElement("canvas");
    const gl = probe.getContext("webgl2") || probe.getContext("webgl") || probe.getContext("experimental-webgl");
    if (!gl) return false;
    const lose = gl.getExtension("WEBGL_lose_context");
    if (lose) lose.loseContext();
    return true;
  } catch (err) {
    return false;
  }
}

function makeCheckerTexture() {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 64;
  const ctx = c.getContext("2d");
  const cols = 16;
  const rows = 2;
  const cw = c.width / cols;
  const ch = c.height / rows;
  for (let r = 0; r < rows; r += 1) {
    for (let col = 0; col < cols; col += 1) {
      ctx.fillStyle = (r + col) % 2 === 0 ? "#f2f7ff" : "#0a0f1d";
      ctx.fillRect(col * cw, r * ch, cw, ch);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.encoding = THREE.sRGBEncoding;
  return tex;
}

export class RaceRenderer3D {
  constructor(canvas, minimapCanvas) {
    if (!THREE) throw new Error("Three.js is not loaded");
    this.canvas = canvas;
    this.minimap = minimapCanvas;
    this.mctx = minimapCanvas ? minimapCanvas.getContext("2d") : null;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
      stencil: false,
    });
    this.renderer.outputEncoding = THREE.sRGBEncoding;
    this.renderer.setClearColor(0x04060d, 1);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(58, 16 / 9, 0.5, 4200);
    this.scene.add(this.camera);

    // 2D overlay for particles, labels and nitro effects.
    this.fx = document.createElement("canvas");
    this.fx.className = "race-fx-canvas";
    this.fx.setAttribute("aria-hidden", "true");
    if (canvas.parentNode) canvas.parentNode.insertBefore(this.fx, canvas.nextSibling);
    this.fctx = this.fx.getContext("2d");
    this.fxDpr = 1;

    this.carsGroup = new THREE.Group();
    this.carsGroup.name = "cars";
    this.scene.add(this.carsGroup);

    this.track = null;
    this.trackKey = "";
    this.theme = getTheme(null);
    this.world = null;
    this.worldKey = "";
    this.env = null;
    this.ground = null;
    this.playerLight = null;
    this.quality = "high";

    this.W = 2600;
    this.H = 1500;
    this.w = 0;
    this.h = 0;
    this.camX = 1300;
    this.camY = 700;
    this.camHeight = 270;
    this.camAngle = 0;
    this.camReady = false;
    this.lookX = 1300;
    this.lookY = 750;
    this.fov = 58;
    this.roll = 0;
    this.yawRate = 0;
    this.shake = 0;
    this.time = 0;

    this.carModels = new Map();
    this.particles = [];
    this._reducedMotion = prefersReducedMotion();
    this._v3 = new THREE.Vector3();
    this._fwd = new THREE.Vector3();
    this._p = { x: 0, y: 0, scale: 1, depth: 0, ok: true };
    this._pp = { x: 0, y: 0, scale: 1, depth: 0, ok: true };
    this._sprites = new Map();

    this.miniCssW = 200;
    this.miniCssH = 124;
    this.miniDpr = 1;
    this.miniBase = null;
    this.mapper = null;
  }

  /* ------------------------------------------------------------------ */
  /* Lifecycle                                                           */
  /* ------------------------------------------------------------------ */

  setTrack(track) {
    const key = track?.id || "";
    if (this.trackKey === key && this.track) return;
    this.track = track;
    this.trackKey = key;
    this.theme = getTheme(track);
    this.W = track?.world?.width || 2600;
    this.H = track?.world?.height || 1500;
    this._disposeEnv();
    this._clearCars();
    this.world = null;
    this.worldKey = "";
    this.camReady = false;
    this.particles = [];
    this.shake = 0;
    this.time = 0;

    this._frameStartGrid();
    this._initMinimap();
    this.resize();
  }

  /** Pre-race camera: sit on the grid behind the start line and look at the gantry. */
  _frameStartGrid() {
    const pts = this.track?.points || [];
    let px = this.W / 2;
    let py = this.H / 2;
    let angle = 0;
    if (pts.length > 4) {
      px = pts[0][0];
      py = pts[0][1];
      const pn = pts[1];
      const pp = pts[pts.length - 1];
      angle = Math.atan2(pn[1] - pp[1], pn[0] - pp[0]);
    }
    const dist = this._viewDistance(0, false) * 1.06;
    this.camAngle = angle;
    this.camX = px - Math.cos(angle) * dist;
    this.camY = py - Math.sin(angle) * dist;
    this.camHeight = this._viewHeight(0, false) * 1.16;
    this.lookX = px + Math.cos(angle) * 80;
    this.lookY = py + Math.sin(angle) * 80;
    this.fov = 56;
    this.roll = 0;
    this.yawRate = 0;
    this.camReady = false;
    this.camera.fov = 56;
    this.camera.updateProjectionMatrix();
  }

  setQuality(quality) {
    if (this.quality === quality) return;
    this.quality = quality;
    this.world = null;
    this.worldKey = "";
    this._initMinimap();
    if (this.track) {
      this.resize();
      if (this.w >= 10) this.ensureWorld();
    }
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.floor(rect.width);
    const h = Math.floor(rect.height);
    if (w < 10 || h < 10) return;
    const dpr = Math.min(window.devicePixelRatio || 1, this.quality === "performance" ? 1 : 1.75);
    this.w = w;
    this.h = h;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);

    const fdpr = Math.min(window.devicePixelRatio || 1, 2);
    const fw = Math.round(w * fdpr);
    const fh = Math.round(h * fdpr);
    if (this.fx.width !== fw || this.fx.height !== fh) {
      this.fx.width = fw;
      this.fx.height = fh;
    }
    this.fxDpr = fdpr;

    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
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
    if (!this.track || !this.minimap) return;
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

  _clearCars() {
    for (const entry of this.carModels.values()) {
      this.carsGroup.remove(entry.model.group);
      entry.model.dispose();
    }
    this.carModels.clear();
  }

  _disposeEnv() {
    if (!this.env) return;
    this.scene.remove(this.env);
    disposeObject(this.env, { textures: true });
    this.env = null;
    this.ground = null;
    this.playerLight = null;
  }

  ensureWorld() {
    if (!this.track) return;
    const key = `${this.trackKey}:${this.quality}`;
    if (!this.world || this.worldKey !== key) {
      this.world = getWorldCanvas(this.track, this.quality);
      this.worldKey = key;
      this._buildEnvironment();
    }
    if (!this.miniBase) this._initMinimap();
  }

  /* ------------------------------------------------------------------ */
  /* Environment: ground, barriers, gantry, lights                       */
  /* ------------------------------------------------------------------ */

  /**
   * Vertical wall strip built from offset samples. Quads whose endpoints are
   * covered by another stretch of track (inside of hairpins, tight corners)
   * are dropped so the barrier follows the visible outer edge of the circuit.
   */
  _wallGeometry(samples, f0, f1) {
    const n = samples.length;
    const pos = [];
    const idx = [];
    let v = 0;
    for (let k = 0; k < n; k += 1) {
      const a = samples[k];
      const b = samples[(k + 1) % n];
      if (a.covered || b.covered) continue;
      const fx = (b.x - a.x) * a.tx + (b.z - a.z) * a.ty;
      if (fx <= 0.5) continue;
      // Taper the wall into the ground where it ends at a cusp/hairpin tip.
      const ha = WALL_H * a.taper;
      const hb = WALL_H * b.taper;
      pos.push(
        a.x, f0 * ha, a.z, a.x, f1 * ha, a.z,
        b.x, f1 * hb, b.z, b.x, f0 * hb, b.z,
      );
      idx.push(v, v + 3, v + 2, v, v + 2, v + 1);
      v += 4;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  }

  _buildEnvironment() {
    this._disposeEnv();
    const theme = this.theme;
    const track = this.track;
    const root = new THREE.Group();
    root.name = "environment";

    const bg = new THREE.Color(theme.ground[1] || "#050b18").lerp(new THREE.Color(theme.ground[0] || "#0a1a36"), 0.42);
    this.scene.background = bg;
    this.scene.fog = new THREE.Fog(bg, 700, 2500);

    // --- Outer skirt so the circuit sits in an endless night plain ----------
    const skirt = new THREE.Mesh(
      new THREE.PlaneGeometry(9000, 9000),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(theme.ground[2] || "#040a17"), fog: true }),
    );
    skirt.rotation.x = -Math.PI / 2;
    skirt.position.y = -0.8;
    root.add(skirt);

    // --- Ground: the procedural 2D circuit painting as a textured plane ----
    const tex = new THREE.CanvasTexture(this.world);
    tex.encoding = THREE.sRGBEncoding;
    tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(this.W, this.H),
      new THREE.MeshBasicMaterial({ map: tex, fog: true }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = 0;
    root.add(ground);
    this.ground = ground;

    // --- Starfield far above the fog line for sky depth ----------------------
    const starCount = this.quality === "performance" ? 240 : 520;
    const starPos = new Float32Array(starCount * 3);
    const starCol = new Float32Array(starCount * 3);
    const palette = [theme.glow, theme.accent, theme.wallNeon, "#ffffff"].filter(Boolean);
    const tmpCol = new THREE.Color();
    let seed = 7;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < starCount; i += 1) {
      const ang = rnd() * Math.PI * 2;
      const rad = 2500 + rnd() * 1150;
      const hgt = 260 + Math.pow(rnd(), 1.5) * 1350;
      starPos[i * 3] = Math.cos(ang) * rad;
      starPos[i * 3 + 1] = hgt;
      starPos[i * 3 + 2] = Math.sin(ang) * rad;
      tmpCol.set(palette[Math.floor(rnd() * palette.length)]);
      const dim = 0.45 + rnd() * 0.55;
      starCol[i * 3] = tmpCol.r * dim;
      starCol[i * 3 + 1] = tmpCol.g * dim;
      starCol[i * 3 + 2] = tmpCol.b * dim;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
    starGeo.setAttribute("color", new THREE.BufferAttribute(starCol, 3));
    const stars = new THREE.Points(
      starGeo,
      new THREE.PointsMaterial({
        size: 20,
        map: getFxTextures().glow,
        vertexColors: true,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        fog: false,
        sizeAttenuation: true,
      }),
    );
    stars.name = "stars";
    root.add(stars);

    // --- Neon barrier ribbons following the circuit walls -------------------
    const pts = track.points || [];
    const n = pts.length;
    const half = track.wall_half || 109;
    if (n > 8) {
      const step = 2;
      const count = Math.floor(n / step);
      const barrierMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(theme.barrier),
        roughness: 0.75,
        metalness: 0.2,
        emissive: new THREE.Color(theme.ground[0]),
        emissiveIntensity: 0.4,
        side: THREE.DoubleSide,
      });
      const railMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(theme.wallNeon), side: THREE.DoubleSide });
      const baseMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(theme.glow),
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.55,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      // Distance from a world-space point to the centre line (all segments).
      const distToTrack = (px, py) => {
        let best = Infinity;
        for (let j = 0; j < n; j += 1) {
          const a = pts[j];
          const b = pts[(j + 1) % n];
          const abx = b[0] - a[0];
          const aby = b[1] - a[1];
          const len2 = abx * abx + aby * aby || 1;
          let u = ((px - a[0]) * abx + (py - a[1]) * aby) / len2;
          u = u < 0 ? 0 : u > 1 ? 1 : u;
          const dx = px - (a[0] + abx * u);
          const dy = py - (a[1] + aby * u);
          const d2 = dx * dx + dy * dy;
          if (d2 < best) best = d2;
        }
        return Math.sqrt(best);
      };
      for (const side of [1, -1]) {
        const samples = [];
        for (let k = 0; k < count; k += 1) {
          const i = k * step;
          const p = pts[i];
          const pn = pts[(i + 1) % n];
          const pp = pts[(i - 1 + n) % n];
          let tx = pn[0] - pp[0];
          let ty = pn[1] - pp[1];
          const len = Math.hypot(tx, ty) || 1;
          tx /= len;
          ty /= len;
          const nx = -ty * side;
          const ny = tx * side;
          const qx = p[0] + nx * half;
          const qy = p[1] + ny * half;

          // The barrier only exists on the outer boundary of the tube of radius
          // `wall_half` around the centre line. Where another stretch of track
          // (hairpin arms, tight corners) comes within that distance the offset
          // point is covered by road/barrier from elsewhere, so skip it instead
          // of raising a wall across the asphalt. This mirrors the 2D artwork.
          const covered = distToTrack(qx, qy) < half - 2.0;

          samples.push({
            x: qx - this.W / 2,
            z: qy - this.H / 2,
            tx,
            ty,
            covered,
            taper: 1,
          });
        }
        // Smoothly lower the barrier over the last two samples before a gap.
        for (let k = 0; k < count; k += 1) {
          if (samples[k].covered) {
            samples[k].taper = 0;
            continue;
          }
          let near = 0;
          for (let d = -2; d <= 2; d += 1) {
            if (d === 0) continue;
            const j = (k + d + count) % count;
            if (samples[j].covered) near = Math.max(near, 3 - Math.abs(d));
          }
          if (near === 1) samples[k].taper = 0.72;
          else if (near === 2) samples[k].taper = 0.36;
        }
        root.add(new THREE.Mesh(this._wallGeometry(samples, 0, 0.75), barrierMat));
        root.add(new THREE.Mesh(this._wallGeometry(samples, 0.75, 1), railMat));
        root.add(new THREE.Mesh(this._wallGeometry(samples, 0, 0.106), baseMat));
      }

      // --- Start / finish gantry -------------------------------------------
      const p0 = pts[0];
      const pNext = pts[step % n];
      const pPrev = pts[(n - step) % n];
      const gantry = new THREE.Group();
      gantry.position.set(p0[0] - this.W / 2, 0, p0[1] - this.H / 2);
      gantry.rotation.y = -Math.atan2(pNext[1] - pPrev[1], pNext[0] - pPrev[0]);
      const pillarZ = half + 10;
      const span = pillarZ * 2;
      const pillarMat = new THREE.MeshStandardMaterial({ color: 0x121a2e, roughness: 0.42, metalness: 0.65 });
      const pillarGeo = new THREE.BoxGeometry(6, 34, 6);
      const stripGeo = new THREE.BoxGeometry(1.1, 26, 1.1);
      const accentMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(theme.accent) });
      for (const s of [-1, 1]) {
        const pillar = new THREE.Mesh(pillarGeo, pillarMat);
        pillar.position.set(0, 17, s * pillarZ);
        gantry.add(pillar);
        const strip = new THREE.Mesh(stripGeo, railMat);
        strip.position.set(0, 17, s * (pillarZ - 3.25));
        gantry.add(strip);
      }
      const checker = makeCheckerTexture();
      const beam = new THREE.Mesh(
        new THREE.BoxGeometry(7, 7.5, span + 8),
        new THREE.MeshBasicMaterial({ map: checker, fog: true }),
      );
      beam.position.set(0, 32.5, 0);
      gantry.add(beam);
      for (const dy of [-4.2, 4.2]) {
        const bar = new THREE.Mesh(new THREE.BoxGeometry(8, 0.9, span + 9), accentMat);
        bar.position.set(0, 32.5 + dy, 0);
        gantry.add(bar);
      }
      root.add(gantry);
    }

    // --- Lights ---------------------------------------------------------------
    const rig = LIGHT_RIG[track?.theme] || LIGHT_RIG.harbor;
    root.add(new THREE.HemisphereLight(rig.sky, rig.ground, 0.95));
    const key = new THREE.DirectionalLight(rig.key, 1.15);
    key.position.set(260, 680, -320);
    root.add(key);
    const fill = new THREE.DirectionalLight(rig.fill, rig.fillI);
    fill.position.set(-360, 260, 420);
    root.add(fill);
    const playerLight = new THREE.PointLight(0x27e6ff, 1.15, 330, 1.5);
    playerLight.position.set(0, 26, 0);
    root.add(playerLight);
    this.playerLight = playerLight;

    this.scene.add(root);
    this.env = root;
  }

  /* ------------------------------------------------------------------ */
  /* Particles (world-space simulation, projected to the 2D overlay)      */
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

  /* ------------------------------------------------------------------ */
  /* Camera                                                              */
  /* ------------------------------------------------------------------ */

  addShake(amount, settingsShake) {
    if (!settingsShake || this._reducedMotion) return;
    this.shake = Math.min(15, Math.max(this.shake, amount));
  }

  _viewScale() {
    const aspect = this.w / Math.max(1, this.h);
    if (aspect < 0.82) return 1.02 + (0.82 - aspect) * 0.5;
    if (aspect > 2.3) return 0.95;
    return 1.0;
  }

  _viewDistance(ratio, boosting) {
    return (224 + ratio * 32 + (boosting ? 12 : 0)) * this._viewScale();
  }

  _viewHeight(ratio, boosting) {
    return (122 + ratio * 11 + (boosting ? 4 : 0)) * this._viewScale();
  }

  resetCameraFor(states, localSlot) {
    if (this.camReady) return;
    const local = states.find((s) => s.slot === localSlot);
    if (!local) return;
    const dist = this._viewDistance(0, false);
    this.camAngle = local.angle;
    this.camX = local.x - Math.cos(local.angle) * dist;
    this.camY = local.y - Math.sin(local.angle) * dist;
    this.camHeight = this._viewHeight(0, false);
    this.lookX = local.x + Math.cos(local.angle) * 64;
    this.lookY = local.y + Math.sin(local.angle) * 64;
    this.fov = 56;
    this.roll = 0;
    this.yawRate = 0;
    this.camReady = true;
  }

  _updateCamera(local, meta, dt) {
    const maxSpeed = meta?.car?.max_speed || 290;
    const ratio = clamp(Math.max(0, local.speed) / maxSpeed, 0, 1.45);
    const boosting = Boolean(local.boosting) && !local.finished;

    let dA = local.angle - this.camAngle;
    dA = Math.atan2(Math.sin(dA), Math.cos(dA));
    const kA = 1 - Math.exp(-dt * 5.0);
    const nextAngle = this.camAngle + dA * kA;
    this.camAngle = Math.atan2(Math.sin(nextAngle), Math.cos(nextAngle));

    const rawYaw = dt > 0.0005 ? dA / dt : 0;
    this.yawRate += (clamp(rawYaw, -3.4, 3.4) - this.yawRate) * (1 - Math.exp(-dt * 5.5));

    const dist = this._viewDistance(ratio, boosting);
    const height = this._viewHeight(ratio, boosting);
    const ca = Math.cos(this.camAngle);
    const sa = Math.sin(this.camAngle);
    const kP = 1 - Math.exp(-dt * 7.5);
    this.camX += (local.x - ca * dist - this.camX) * kP;
    this.camY += (local.y - sa * dist - this.camY) * kP;
    this.camHeight += (height - this.camHeight) * (1 - Math.exp(-dt * 3.4));

    const ahead = 62 + ratio * 34 + (boosting ? 12 : 0);
    const kL = 1 - Math.exp(-dt * 9.5);
    this.lookX += (local.x + Math.cos(local.angle) * ahead - this.lookX) * kL;
    this.lookY += (local.y + Math.sin(local.angle) * ahead - this.lookY) * kL;

    this.roll += (clamp(-this.yawRate * 0.017, -0.05, 0.05) - this.roll) * (1 - Math.exp(-dt * 4.5));
    const fovT = clamp(
      56 + ratio * 8 + (boosting ? 4 : 0) + (this._viewScale() > 1.05 ? 5 : 0),
      52,
      86,
    );
    this.fov += (fovT - this.fov) * (1 - Math.exp(-dt * 3.2));
  }

  _applyCamera() {
    const cam = this.camera;
    const sh = this.shake;
    const sx = sh ? (Math.random() - 0.5) * 2 * sh : 0;
    const sy = sh ? (Math.random() - 0.5) * 2 * sh : 0;
    cam.position.set(this.camX - this.W / 2 + sx * 0.75, this.camHeight + sy * 0.45, this.camY - this.H / 2 + sy * 0.3);
    cam.up.set(Math.sin(this.roll), Math.cos(this.roll), 0);
    cam.lookAt(this.lookX - this.W / 2 + sx * 0.4, 9, this.lookY - this.H / 2);
    if (Math.abs(cam.fov - this.fov) > 0.03) {
      cam.fov = this.fov;
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
    cam.getWorldDirection(this._fwd);
  }

  /* ------------------------------------------------------------------ */
  /* Cars                                                                */
  /* ------------------------------------------------------------------ */

  _syncCars(states, localSlot, metaBySlot, dt) {
    const seen = new Set();
    const halfW = this.W / 2;
    const halfH = this.H / 2;

    for (const st of states) {
      const meta = metaBySlot[st.slot];
      if (!meta) continue;
      const key = `${meta.car?.id || meta.car?.style || "car"}:${meta.colorHex || ""}`;
      let entry = this.carModels.get(st.slot);
      if (!entry || entry.key !== key) {
        if (entry) {
          this.carsGroup.remove(entry.model.group);
          entry.model.dispose();
        }
        entry = {
          key,
          model: createCarModel(meta.car, meta.colorHex),
          steer: 0,
          prevAngle: st.angle,
        };
        this.carsGroup.add(entry.model.group);
        this.carModels.set(st.slot, entry);
      }
      seen.add(st.slot);
      const m = entry.model;
      m.group.position.set(st.x - halfW, 0, st.y - halfH);
      m.group.rotation.y = -st.angle;

      // Steering visual + wheel spin.
      let dA = st.angle - entry.prevAngle;
      dA = Math.atan2(Math.sin(dA), Math.cos(dA));
      entry.prevAngle = st.angle;
      const steerT = dt > 0.0005 ? clamp((dA / dt) * 0.2, -0.42, 0.42) : 0;
      entry.steer += (steerT - entry.steer) * (1 - Math.exp(-dt * 14));
      for (const pivot of m.steerPivots) pivot.rotation.y = -entry.steer;
      const spin = ((Number(st.speed) || 0) * dt) / 4.0;
      for (const wheel of m.wheels) wheel.rotation.z -= spin;

      // Nitro flames.
      const boosting = Boolean(st.boosting) && !st.finished;
      for (const flame of m.flames) {
        flame.visible = boosting;
        if (boosting) {
          const ud = flame.userData;
          const k = 0.86 + 0.26 * Math.sin(this.time * 42 + ud.phase) + Math.random() * 0.18;
          const len = k * ud.baseLen * (st.slot === localSlot ? 1.15 : 1);
          flame.scale.set(len, ud.thick, ud.thick);
        }
      }

      const isLocal = st.slot === localSlot;
      m.underglowMat.opacity = isLocal ? 0.8 : 0.34;
    }

    for (const [slot, entry] of this.carModels) {
      if (seen.has(slot)) continue;
      this.carsGroup.remove(entry.model.group);
      entry.model.dispose();
      this.carModels.delete(slot);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Overlay (particles, name tags, marker, nitro effects)               */
  /* ------------------------------------------------------------------ */

  _project(wx, wy, height, out) {
    const cam = this.camera.position;
    const rx = wx - this.W / 2 - cam.x;
    const ry = height - cam.y;
    const rz = wy - this.H / 2 - cam.z;
    const depth = rx * this._fwd.x + ry * this._fwd.y + rz * this._fwd.z;
    const v = this._v3.set(wx - this.W / 2, height, wy - this.H / 2).project(this.camera);
    out.x = (v.x * 0.5 + 0.5) * this.w;
    out.y = (-v.y * 0.5 + 0.5) * this.h;
    const dist = Math.max(2, Math.hypot(rx, ry, rz));
    out.scale = (this.h * 0.5) / (Math.tan((this.camera.fov * Math.PI) / 360) * dist);
    out.ok = depth > 1.5 && out.x > -180 && out.x < this.w + 180 && out.y > -140 && out.y < this.h + 140;
    return out;
  }

  _sprite(color) {
    const key = String(color || "#ffffff");
    let sheet = this._sprites.get(key);
    if (sheet) return sheet;
    const size = 96;
    sheet = document.createElement("canvas");
    sheet.width = size;
    sheet.height = size;
    const sctx = sheet.getContext("2d");
    const g = sctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, rgba(key, 0.95));
    g.addColorStop(0.32, rgba(key, 0.55));
    g.addColorStop(0.68, rgba(key, 0.16));
    g.addColorStop(1, rgba(key, 0));
    sctx.fillStyle = g;
    sctx.fillRect(0, 0, size, size);
    this._sprites.set(key, sheet);
    return sheet;
  }

  _drawParticles(ctx) {
    const p = this._pp;
    ctx.save();
    for (const part of this.particles) {
      const age = clamp(part.life / part.maxLife, 0, 1);
      // Smoke and nitro drifts upwards as it fades, so project it a little higher over time.
      const rise = part.type === "smoke" ? (1 - age) * 20 : part.type === "glow" ? (1 - age) * 8 : 0;
      this._project(part.x, part.y, 5 + rise, p);
      if (!p.ok) continue;
      const sprite = this._sprite(part.color || "#ffffff");
      if (part.type === "spark") {
        const s = p.scale;
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = age;
        ctx.strokeStyle = part.color;
        ctx.lineWidth = clamp(part.size * s * 0.75, 1, 7);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - part.vx * 0.022 * s, p.y - part.vy * 0.022 * s * 0.72);
        ctx.stroke();
      } else if (part.type === "glow") {
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = Math.min(1, age * 0.95);
        const r = clamp(part.size * p.scale * (0.9 + (1 - age) * 1.5), 2, 120);
        ctx.drawImage(sprite, p.x - r, p.y - r, r * 2, r * 2);
      } else {
        ctx.globalCompositeOperation = "source-over";
        ctx.globalAlpha = Math.min(0.8, age * (part.alpha ?? 0.3) * 1.9);
        const r = clamp(part.size * p.scale * (1.3 + (1 - age) * 2.0), 2, 150);
        ctx.drawImage(sprite, p.x - r, p.y - r, r * 2, r * 2);
      }
    }
    ctx.restore();
  }

  _drawNameTag(ctx, name, colorHex, cx, cy) {
    if (!name) return;
    ctx.save();
    ctx.font = '700 12.5px Rajdhani, "Segoe UI", sans-serif';
    const textW = Math.min(ctx.measureText(name).width, 120);
    const padX = 8;
    const dotW = 11;
    const hh = 21;
    const w = textW + padX * 2 + dotW;
    const px = cx - w / 2;
    const py = cy - hh - 6;
    roundRect(ctx, px, py, w, hh, 7);
    ctx.fillStyle = "rgba(5, 9, 20, 0.8)";
    ctx.fill();
    ctx.strokeStyle = rgba(colorHex, 0.55);
    ctx.lineWidth = 1.1;
    ctx.stroke();
    ctx.fillStyle = colorHex;
    ctx.beginPath();
    ctx.arc(px + padX + 3, py + hh / 2, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#eef5ff";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(name, px + padX + dotW, py + hh / 2 + 0.8, 120);
    ctx.restore();
  }

  _drawOverlay(states, localSlot, metaBySlot, settings, local) {
    const ctx = this.fctx;
    if (!ctx) return;
    const w = this.w;
    const h = this.h;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.fx.width, this.fx.height);
    const dpr = this.fxDpr || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (this.particles.length) this._drawParticles(ctx);

    const p = this._p;
    if (settings.showNames) {
      for (const st of states) {
        if (st.slot === localSlot) continue;
        const meta = metaBySlot[st.slot];
        if (!meta) continue;
        this._project(st.x, st.y, 25, p);
        if (!p.ok || p.y < 8 || p.y > h + 40 || p.x < -90 || p.x > w + 90) continue;
        this._drawNameTag(ctx, meta.name, meta.colorHex, p.x, p.y);
      }
    }

    if (local) {
      this._project(local.x, local.y, 31, p);
      if (p.ok) {
        const bounce = Math.sin(this.time * 4.4) * 2.4;
        const cx = p.x;
        const cy = p.y - 16 - bounce;
        ctx.save();
        ctx.fillStyle = "#5cecff";
        ctx.strokeStyle = "rgba(4, 10, 22, 0.85)";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(cx, cy + 8);
        ctx.lineTo(cx - 6.5, cy - 4);
        ctx.lineTo(cx + 6.5, cy - 4);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    if (local && local.boosting && !local.finished && this.quality !== "performance") {
      // Nitro vignette + speed streaks.
      const vg = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.68);
      vg.addColorStop(0, "rgba(0,0,0,0)");
      vg.addColorStop(1, "rgba(64,170,255,0.20)");
      ctx.fillStyle = vg;
      ctx.fillRect(0, 0, w, h);

      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.lineCap = "round";
      const cx = w / 2;
      const cy = h * 0.52;
      for (let i = 0; i < 16; i += 1) {
        const a = Math.random() * Math.PI * 2;
        const r0 = Math.min(w, h) * (0.44 + Math.random() * 0.3);
        const len = 40 + Math.random() * 110;
        const cos = Math.cos(a);
        const sin = Math.sin(a);
        ctx.strokeStyle = `rgba(150, 226, 255, ${(0.1 + Math.random() * 0.22).toFixed(3)})`;
        ctx.lineWidth = 1 + Math.random() * 1.8;
        ctx.beginPath();
        ctx.moveTo(cx + cos * r0, cy + sin * r0 * 0.72);
        ctx.lineTo(cx + cos * (r0 + len), cy + sin * (r0 + len) * 0.72);
        ctx.stroke();
      }
      ctx.restore();
    }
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

  /* ------------------------------------------------------------------ */
  /* Frame                                                               */
  /* ------------------------------------------------------------------ */

  render(states, localSlot, metaBySlot, dt, settings, racing) {
    if (!this.track) return;
    this.ensureWorld();
    if (!this.world || !this.env) return;
    const cw = this.canvas.clientWidth;
    const ch = this.canvas.clientHeight;
    if (cw > 10 && (cw !== this.w || ch !== this.h)) this.resize();
    if (this.w < 10 || this.h < 10) return;

    this.time += dt;
    const local = states.find((s) => s.slot === localSlot) || null;
    if (local) {
      if (!this.camReady) this.resetCameraFor(states, localSlot);
      this._updateCamera(local, metaBySlot[localSlot], dt);
    }

    this._syncCars(states, localSlot, metaBySlot, dt);
    this._emitAmbient(states, metaBySlot, dt, settings);
    this._updateParticles(dt);
    this.shake *= Math.exp(-dt * 8.5);
    if (this.shake < 0.05) this.shake = 0;

    this._applyCamera();
    if (local && this.playerLight) {
      this.playerLight.position.set(local.x - this.W / 2, 26, local.y - this.H / 2);
      const hex = metaBySlot[localSlot]?.colorHex;
      if (hex) this.playerLight.color.set(hex);
    }

    this.renderer.render(this.scene, this.camera);
    this._drawOverlay(states, localSlot, metaBySlot, settings, local);
    this._renderMinimap(states, localSlot, metaBySlot);
  }

  /** Draws one frame during countdown when no interpolated states may exist yet. */
  renderIdle(states, localSlot, metaBySlot, dt, settings) {
    this.render(states || [], localSlot, metaBySlot || {}, dt, settings, false);
  }
}
