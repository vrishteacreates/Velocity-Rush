/* Velocity Rush — 3D hero turntable for the home screen.
 *
 * Renders the player's selected machine on a neon display platform with rim
 * lights, rotating tick ring and a soft underglow (alpha-transparent so the
 * page's own gradient shows through). Returns false when WebGL/Three.js is not
 * available so the caller can fall back to the 2D stage artwork.
 */

import { clamp } from "../config.js";
import { createCarModel, getFxTextures } from "./car-models.js";
import { webglAvailable } from "./race-renderer3d.js";

const THREE = window.THREE || null;
const heroStates = new WeakMap();

function createHeroState(canvas) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
    powerPreference: "high-performance",
    stencil: false,
  });
  renderer.setClearColor(0x000000, 0);
  renderer.outputEncoding = THREE.sRGBEncoding;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(33, 1.1, 0.5, 700);
  const basePos = new THREE.Vector3(55, 30, 66);
  const look = new THREE.Vector3(0, 5.2, 0);
  camera.position.copy(basePos);
  camera.lookAt(look);

  // --- Lights: cool key + coloured rim lights --------------------------------
  scene.add(new THREE.HemisphereLight(0xa9c8ff, 0x1a1036, 0.95));
  const key = new THREE.DirectionalLight(0xffffff, 1.3);
  key.position.set(40, 70, 55);
  scene.add(key);
  const rimA = new THREE.PointLight(0x27e6ff, 1.5, 200, 1.4);
  rimA.position.set(-42, 20, -34);
  scene.add(rimA);
  const rimB = new THREE.PointLight(0xff7a1a, 1.1, 170, 1.5);
  rimB.position.set(40, 12, -42);
  scene.add(rimB);
  const rimC = new THREE.PointLight(0x9d5cff, 0.9, 160, 1.5);
  rimC.position.set(-30, 10, 46);
  scene.add(rimC);

  // --- Display platform ------------------------------------------------------
  const stage = new THREE.Group();
  scene.add(stage);
  const platform = new THREE.Mesh(
    new THREE.CylinderGeometry(31, 33.5, 2.4, 72),
    new THREE.MeshStandardMaterial({ color: 0x0b1226, metalness: 0.75, roughness: 0.32 }),
  );
  platform.position.y = -1.2;
  stage.add(platform);
  const inlay = new THREE.Mesh(
    new THREE.CylinderGeometry(23.5, 23.5, 0.34, 64),
    new THREE.MeshStandardMaterial({ color: 0x121a36, metalness: 0.85, roughness: 0.22 }),
  );
  inlay.position.y = 0.06;
  stage.add(inlay);

  const ringMatA = new THREE.MeshBasicMaterial({ color: 0x27e6ff });
  const ringMatB = new THREE.MeshBasicMaterial({ color: 0x18d8ff });
  const ringA = new THREE.Mesh(new THREE.TorusGeometry(31.3, 0.4, 8, 96), ringMatA);
  ringA.rotation.x = Math.PI / 2;
  ringA.position.y = 0.2;
  stage.add(ringA);
  const ringB = new THREE.Mesh(new THREE.TorusGeometry(24.2, 0.22, 8, 96), ringMatB);
  ringB.rotation.x = Math.PI / 2;
  ringB.position.y = 0.28;
  stage.add(ringB);

  // Rotating tick marks around the rim.
  const ticks = new THREE.Group();
  stage.add(ticks);
  const tickGeo = new THREE.BoxGeometry(2.4, 0.22, 0.55);
  for (let i = 0; i < 36; i += 1) {
    const a = (i / 36) * Math.PI * 2;
    const tick = new THREE.Mesh(tickGeo, i % 9 === 0 ? ringMatA : ringMatB);
    tick.position.set(Math.cos(a) * 35.2, 0.05, Math.sin(a) * 35.2);
    tick.rotation.y = -a;
    ticks.add(tick);
  }

  // Faint tech grid under the platform.
  const grid = new THREE.GridHelper(260, 52, 0x2a63c8, 0x152a5a);
  grid.material.transparent = true;
  grid.material.opacity = 0.3;
  grid.position.y = -2.7;
  stage.add(grid);

  // --- Decals ------------------------------------------------------------------
  const fx = getFxTextures();
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(82, 54),
    new THREE.MeshBasicMaterial({ map: fx.shadow, transparent: true, opacity: 0.6, depthWrite: false }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.3;
  stage.add(shadow);

  const glowMat = new THREE.MeshBasicMaterial({
    map: fx.glow, color: 0x18d8ff, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const underglow = new THREE.Mesh(new THREE.PlaneGeometry(98, 62), glowMat);
  underglow.rotation.x = -Math.PI / 2;
  underglow.position.y = 0.18;
  stage.add(underglow);

  return {
    renderer, scene, camera, basePos, look, stage, ticks, ringMatB, glowMat, rimA,
    model: null, key: "", cw: 0, ch: 0, dpr: 0,
  };
}

export function drawHeroScene(canvas, car, colorHex, time, opts = {}) {
  if (!THREE) return false;
  let st = heroStates.get(canvas);
  if (st && st.failed) return false;
  if (!st && !webglAvailable()) {
    heroStates.set(canvas, { failed: true });
    return false;
  }
  if (!st) {
    try {
      st = createHeroState(canvas);
    } catch (err) {
      console.warn("[velocity-rush] 3D hero unavailable — using 2D showcase artwork.", err);
      heroStates.set(canvas, { failed: true });
      return false;
    }
    heroStates.set(canvas, st);
  }

  const quality = opts.quality || "high";
  const cw = canvas.clientWidth || 0;
  const ch = canvas.clientHeight || 0;
  if (cw < 2 || ch < 2) return true;
  const dpr = Math.min(window.devicePixelRatio || 1, quality === "performance" ? 1 : 2);
  if (st.cw !== cw || st.ch !== ch || st.dpr !== dpr) {
    st.cw = cw;
    st.ch = ch;
    st.dpr = dpr;
    st.renderer.setPixelRatio(dpr);
    st.renderer.setSize(cw, ch, false);
    const aspect = cw / ch;
    st.camera.aspect = aspect;
    // Pull the camera back on narrower canvases so the whole car stays framed.
    const fit = clamp(1.08 / Math.max(aspect, 0.55), 1, 1.5);
    st.camera.position.copy(st.basePos).multiplyScalar(fit);
    st.camera.lookAt(st.look);
    st.camera.updateProjectionMatrix();
  }

  const hex = colorHex || "#18d8ff";
  const key = `${car?.id || car?.style || "car"}:${hex}`;
  if (st.key !== key) {
    if (st.model) {
      st.stage.remove(st.model.group);
      st.model.dispose();
    }
    st.model = createCarModel(car, hex);
    st.model.underglowMat.opacity = 0.42;
    st.stage.add(st.model.group);
    st.key = key;
    const col = new THREE.Color(hex);
    st.ringMatB.color.copy(col);
    st.glowMat.color.copy(col);
    st.rimA.color.copy(col);
  }

  const t = time || 0;
  st.ticks.rotation.y = t * 0.16;
  st.model.group.rotation.y = 0.62 + t * 0.42;
  st.glowMat.opacity = 0.42 + 0.1 * Math.sin(t * 2.1);
  st.renderer.render(st.scene, st.camera);
  return true;
}
