/* Velocity Rush — procedural 3D car models (Three.js r128).
 *
 * Every machine is assembled from primitives at runtime: an extruded side-profile
 * body, a dark glass canopy, a painted roof cap, racing stripes, a rear wing,
 * emissive lights, spinning wheels, nitro flames, a soft blob shadow and a
 * coloured underglow decal. No external model files are required.
 *
 * Local axes: +X = forward (nose), +Y = up, +Z = right-hand side of the car.
 * With group.rotation.y = -angle the nose points along (cos angle, 0, sin angle)
 * in world space, matching the server's top-down track coordinates.
 */

const THREE = window.THREE || null;

const STYLE_SPECS = {
  gt: {
    len: 43.0, wid: 20.6, sill: 2.3, bodyH: 5.4,
    cabinLen: 16.8, cabinW: 15.2, cabinH: 4.4, cabinX: -3.2,
    wheelR: 3.95, wheelW: 3.0, axleF: 13.4, axleR: -13.6,
    wing: 5.4, wingLift: 1.0, wingX: 2.2, // wingX = distance of the wing leading edge from the tail
    stripe: 1.0, splitter: true, hoodScoop: false, lightbar: false, singleExhaust: false,
  },
  muscle: {
    len: 45.5, wid: 21.8, sill: 2.4, bodyH: 5.8,
    cabinLen: 14.8, cabinW: 16.0, cabinH: 4.5, cabinX: -6.0,
    wheelR: 4.25, wheelW: 3.5, axleF: 14.2, axleR: -14.0,
    wing: 4.6, wingLift: 0.95, wingX: 2.0,
    stripe: 2.2, splitter: false, hoodScoop: true, lightbar: false, singleExhaust: false,
  },
  hyper: {
    len: 45.0, wid: 22.2, sill: 2.1, bodyH: 4.6,
    cabinLen: 14.6, cabinW: 14.8, cabinH: 3.8, cabinX: -2.2,
    wheelR: 3.6, wheelW: 3.3, axleF: 14.0, axleR: -14.2,
    wing: 12.8, wingLift: 3.3, wingX: 2.0,
    stripe: 0.8, splitter: true, hoodScoop: false, lightbar: false, singleExhaust: true,
  },
  ev: {
    len: 42.6, wid: 20.8, sill: 2.3, bodyH: 5.3,
    cabinLen: 20.4, cabinW: 15.8, cabinH: 4.6, cabinX: -1.2,
    wheelR: 3.95, wheelW: 3.0, axleF: 13.2, axleR: -13.2,
    wing: 3.8, wingLift: 0.5, wingX: 1.5,
    stripe: 1.4, splitter: false, hoodScoop: false, lightbar: true, singleExhaust: false,
  },
};

/* ---------------------------------------------------------------------- */
/* Shared FX textures (blob shadow + radial glow)                          */
/* ---------------------------------------------------------------------- */

let _fxTextures = null;

function radialTexture(stops) {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [offset, color] of stops) g.addColorStop(offset, color);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export function getFxTextures() {
  if (_fxTextures) return _fxTextures;
  _fxTextures = {
    shadow: radialTexture([
      [0, "rgba(0,0,0,0.95)"],
      [0.5, "rgba(0,0,0,0.62)"],
      [0.8, "rgba(0,0,0,0.2)"],
      [1, "rgba(0,0,0,0)"],
    ]),
    glow: radialTexture([
      [0, "rgba(255,255,255,0.95)"],
      [0.3, "rgba(255,255,255,0.55)"],
      [0.65, "rgba(255,255,255,0.16)"],
      [1, "rgba(255,255,255,0)"],
    ]),
  };
  return _fxTextures;
}

export function disposeObject(root, opts = {}) {
  const { textures = false } = opts;
  root.traverse((obj) => {
    if (obj.geometry && obj.geometry.dispose) obj.geometry.dispose();
    const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
    for (const mat of mats) {
      if (textures) {
        for (const key of ["map", "alphaMap", "emissiveMap"]) {
          if (mat[key] && mat[key].dispose) mat[key].dispose();
        }
      }
      if (mat.dispose) mat.dispose();
    }
  });
}

/* ---------------------------------------------------------------------- */
/* Model builder                                                           */
/* ---------------------------------------------------------------------- */

function extrudeProfile(points, width, bevel) {
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i += 1) shape.lineTo(points[i][0], points[i][1]);
  shape.closePath();
  const depth = Math.max(1, width - bevel * 2);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
    steps: 1,
    curveSegments: 4,
  });
  geo.translate(0, 0, -depth / 2);
  return geo;
}

export function createCarModel(car, colorHex) {
  const style = String(car?.style || "gt");
  const spec = STYLE_SPECS[style] || STYLE_SPECS.gt;
  const color = colorHex || "#18d8ff";
  const accent = car?.accent || "#f4f8ff";
  const fx = getFxTextures();

  const L = spec.len;
  const W = spec.wid;
  const H = spec.bodyH;
  const S = spec.sill;

  const group = new THREE.Group();
  group.name = `car:${style}`;

  // --- Materials (one set per car so liveries and disposal stay independent) ---
  const paint = new THREE.MeshStandardMaterial({
    color, metalness: 0.55, roughness: 0.33, emissive: color, emissiveIntensity: 0.14,
  });
  const glass = new THREE.MeshStandardMaterial({
    color: 0x081120, metalness: 0.9, roughness: 0.12, emissive: 0x0c1e3a, emissiveIntensity: 0.35,
  });
  const trim = new THREE.MeshStandardMaterial({ color: 0x0b0f1a, metalness: 0.55, roughness: 0.5 });
  const carbon = new THREE.MeshStandardMaterial({ color: 0x121724, metalness: 0.6, roughness: 0.42 });
  const rubber = new THREE.MeshStandardMaterial({ color: 0x0a0c11, roughness: 0.92, metalness: 0.05 });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xc8d4ea, metalness: 0.95, roughness: 0.22 });
  const accentMat = new THREE.MeshStandardMaterial({
    color: accent, metalness: 0.4, roughness: 0.4, emissive: accent, emissiveIntensity: 0.2,
  });
  const headMat = new THREE.MeshBasicMaterial({ color: 0xe6f7ff });
  const tailMat = new THREE.MeshBasicMaterial({ color: 0xff283f });
  const exhaustMat = new THREE.MeshStandardMaterial({ color: 0x4d5870, metalness: 0.9, roughness: 0.3 });

  // --- Lower body: extruded wedge profile with a soft bevel ------------------
  const bodyBev = 0.85;
  const bodyGeo = extrudeProfile(
    [
      [-0.485 * L, S],
      [0.475 * L, S],
      [0.505 * L, S + 0.34 * H],
      [0.455 * L, S + 0.72 * H],
      [0.3 * L, S + 0.98 * H],
      [-0.33 * L, S + H],
      [-0.475 * L, S + 0.9 * H],
      [-0.5 * L, S + 0.42 * H],
    ],
    W,
    bodyBev,
  );
  group.add(new THREE.Mesh(bodyGeo, paint));

  // --- Glass canopy + painted roof cap --------------------------------------
  const cF = spec.cabinX + spec.cabinLen / 2;
  const cR = spec.cabinX - spec.cabinLen / 2;
  const cBase = S + H - 1.0;
  const cTop = S + H + spec.cabinH;
  const cabGeo = extrudeProfile(
    [
      [cR - 0.4, cBase],
      [cR + spec.cabinLen * 0.2, cTop - 0.2],
      [cF - spec.cabinLen * 0.34, cTop],
      [cF + 0.4, cBase],
    ],
    spec.cabinW,
    0.7,
  );
  group.add(new THREE.Mesh(cabGeo, glass));

  const rFront = cF - spec.cabinLen * 0.34;
  const rRear = cR + spec.cabinLen * 0.2;
  const rLen = Math.max(4, rFront - rRear - 1.6);
  const rCx = (rFront + rRear) / 2;
  const roof = new THREE.Mesh(new THREE.BoxGeometry(rLen, 0.85, spec.cabinW * 0.82), paint);
  roof.position.set(rCx, cTop + 0.76, 0);
  group.add(roof);

  // --- Racing stripes (hood, roof, deck) ------------------------------------
  if (spec.stripe > 0) {
    const hoodSlope = Math.atan2(-0.26 * H, 0.155 * L);
    const hoodLen = Math.hypot(0.155 * L, 0.26 * H) * 0.84;
    const hoodStripe = new THREE.Mesh(new THREE.BoxGeometry(hoodLen, 0.3, spec.stripe), accentMat);
    hoodStripe.position.set(0.39 * L, S + 0.85 * H + 0.92, 0);
    hoodStripe.rotation.z = hoodSlope;
    group.add(hoodStripe);

    const roofStripe = new THREE.Mesh(new THREE.BoxGeometry(rLen * 0.94, 0.26, spec.stripe), accentMat);
    roofStripe.position.set(rCx, cTop + 1.26, 0);
    group.add(roofStripe);

    const deckLen = Math.hypot(0.145 * L, 0.1 * H) * 0.82;
    const deckStripe = new THREE.Mesh(new THREE.BoxGeometry(deckLen, 0.3, spec.stripe), accentMat);
    deckStripe.position.set(-0.4025 * L, S + 0.95 * H + 0.9, 0);
    deckStripe.rotation.z = Math.atan2(-0.1 * H, -0.145 * L);
    group.add(deckStripe);
  }

  // --- Aero bits -------------------------------------------------------------
  const skirtGeo = new THREE.BoxGeometry(L * 0.52, 1.1, 1.4);
  for (const side of [-1, 1]) {
    const skirt = new THREE.Mesh(skirtGeo, trim);
    skirt.position.set(-0.02 * L, S + 0.45, side * (W / 2 - 0.25));
    group.add(skirt);
  }
  if (spec.splitter) {
    const splitter = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.55, W * 1.02), carbon);
    splitter.position.set(L * 0.5 - 1.3, S - 0.18, 0);
    group.add(splitter);
  }
  const diffuser = new THREE.Mesh(new THREE.BoxGeometry(2.8, 1.3, W * 0.84), trim);
  diffuser.position.set(-L * 0.5 + 1.5, S + 0.25, 0);
  group.add(diffuser);

  if (spec.hoodScoop) {
    const scoop = new THREE.Mesh(new THREE.BoxGeometry(6.0, 1.5, 5.6), trim);
    scoop.position.set(0.335 * L, S + 0.9 * H + 0.8, 0);
    scoop.rotation.z = Math.atan2(-0.26 * H, 0.155 * L) * 0.8;
    group.add(scoop);
  }

  if (spec.wing > 0) {
    const wingY = S + H + spec.wingLift;
    const wingX = -L * 0.5 + spec.wingX;
    const wing = new THREE.Mesh(new THREE.BoxGeometry(spec.wing, 0.75, W * 0.9), carbon);
    wing.position.set(wingX, wingY, 0);
    wing.rotation.z = 0.09;
    group.add(wing);
    const plateGeo = new THREE.BoxGeometry(spec.wing + 0.8, 2.6, 0.55);
    for (const side of [-1, 1]) {
      const plate = new THREE.Mesh(plateGeo, carbon);
      plate.position.set(wingX, wingY + 0.1, side * (W * 0.45 + 0.2));
      group.add(plate);
    }
    const pylonH = Math.max(0.9, spec.wingLift + 1.3);
    const pylonGeo = new THREE.BoxGeometry(1.6, pylonH, 0.8);
    for (const side of [-1, 1]) {
      const pylon = new THREE.Mesh(pylonGeo, trim);
      pylon.position.set(wingX + 0.5, S + H + spec.wingLift * 0.5 + 0.1, side * (W * 0.3));
      group.add(pylon);
    }
  }

  // --- Lights ------------------------------------------------------------------
  if (spec.lightbar) {
    const headBar = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.9, W * 0.72), headMat);
    headBar.position.set(0.49 * L + 0.35, S + 0.64 * H, 0);
    group.add(headBar);
    const tailBar = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.9, W * 0.82), tailMat);
    tailBar.position.set(-0.497 * L - 0.4, S + 0.74 * H, 0);
    group.add(tailBar);
  } else {
    const headGeo = new THREE.BoxGeometry(1.0, 1.1, 3.8);
    const tailGeo = new THREE.BoxGeometry(0.9, 1.2, 4.2);
    for (const side of [-1, 1]) {
      const hl = new THREE.Mesh(headGeo, headMat);
      hl.position.set(0.478 * L + 0.5, S + 0.6 * H, side * W * 0.285);
      group.add(hl);
      const tl = new THREE.Mesh(tailGeo, tailMat);
      tl.position.set(-0.49 * L - 0.5, S + 0.72 * H, side * W * 0.28);
      group.add(tl);
    }
  }

  // --- Mirrors -----------------------------------------------------------------
  const mirrorGeo = new THREE.BoxGeometry(1.8, 0.85, 2.0);
  for (const side of [-1, 1]) {
    const mirror = new THREE.Mesh(mirrorGeo, paint);
    mirror.position.set(cF - 2.6, S + H + 0.55, side * (spec.cabinW / 2 + 1.0));
    group.add(mirror);
  }

  // --- Exhausts + nitro flames ---------------------------------------------------
  const exX = -0.5 * L - 0.8;
  const exY = S + 0.48;
  const exGeo = new THREE.CylinderGeometry(0.9, 0.9, 2.6, 10);
  exGeo.rotateZ(Math.PI / 2);
  const flameGeo = new THREE.ConeGeometry(1.9, 11, 10, 1, true);
  flameGeo.translate(0, 5.5, 0);
  flameGeo.rotateZ(Math.PI / 2);
  const coreGeo = new THREE.ConeGeometry(1.0, 7, 8, 1, true);
  coreGeo.translate(0, 3.5, 0);
  coreGeo.rotateZ(Math.PI / 2);
  const flameOuterMat = new THREE.MeshBasicMaterial({
    color: 0x7fe9ff, transparent: true, opacity: 0.82, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });
  const flameCoreMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });
  const flames = [];
  const exhaustZ = spec.singleExhaust ? [0] : [-3.5, 3.5];
  for (const z of exhaustZ) {
    const ex = new THREE.Mesh(exGeo, exhaustMat);
    ex.position.set(exX, exY, z);
    if (spec.singleExhaust) ex.scale.set(1.5, 1.5, 1.5);
    group.add(ex);
    const outer = new THREE.Mesh(flameGeo, flameOuterMat);
    outer.position.set(exX - 1.0, exY, z);
    outer.visible = false;
    outer.userData = { phase: (z + 3.5) * 0.9, baseLen: 1.0, thick: 1.0 };
    group.add(outer);
    flames.push(outer);
    const core = new THREE.Mesh(coreGeo, flameCoreMat);
    core.position.set(exX - 1.0, exY, z);
    core.visible = false;
    core.userData = { phase: (z + 3.5) * 0.9 + 0.7, baseLen: 0.62, thick: 0.62 };
    group.add(core);
    flames.push(core);
  }

  // --- Wheels --------------------------------------------------------------------
  const wheels = [];
  const steerPivots = [];
  const wheelZ = W / 2 - spec.wheelW * 0.26;
  const tireGeo = new THREE.CylinderGeometry(spec.wheelR, spec.wheelR, spec.wheelW, 16);
  tireGeo.rotateX(Math.PI / 2);
  const rimGeo = new THREE.CylinderGeometry(spec.wheelR * 0.6, spec.wheelR * 0.6, spec.wheelW + 0.14, 12);
  rimGeo.rotateX(Math.PI / 2);
  const spokeGeo = new THREE.BoxGeometry(spec.wheelR * 1.16, 0.62, spec.wheelW + 0.22);
  const makeWheel = (x, z, front) => {
    const wheel = new THREE.Group();
    wheel.add(new THREE.Mesh(tireGeo, rubber));
    wheel.add(new THREE.Mesh(rimGeo, chrome));
    wheel.add(new THREE.Mesh(spokeGeo, chrome));
    const spoke2 = new THREE.Mesh(spokeGeo, chrome);
    spoke2.rotation.z = Math.PI / 2;
    wheel.add(spoke2);
    wheels.push(wheel);
    if (front) {
      const pivot = new THREE.Group();
      pivot.position.set(x, spec.wheelR, z);
      pivot.add(wheel);
      group.add(pivot);
      steerPivots.push(pivot);
    } else {
      wheel.position.set(x, spec.wheelR, z);
      group.add(wheel);
    }
  };
  makeWheel(spec.axleF, -wheelZ, true);
  makeWheel(spec.axleF, wheelZ, true);
  makeWheel(spec.axleR, -wheelZ, false);
  makeWheel(spec.axleR, wheelZ, false);

  // --- Soft blob shadow + coloured underglow --------------------------------------
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(L * 1.22, W * 1.42),
    new THREE.MeshBasicMaterial({ map: fx.shadow, transparent: true, opacity: 0.62, depthWrite: false }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.28;
  shadow.renderOrder = 1;
  group.add(shadow);

  const underglowMat = new THREE.MeshBasicMaterial({
    map: fx.glow, color, transparent: true, opacity: 0.36, blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const underglow = new THREE.Mesh(new THREE.PlaneGeometry(L * 2.1, W * 2.0), underglowMat);
  underglow.rotation.x = -Math.PI / 2;
  underglow.position.y = 0.16;
  underglow.renderOrder = 0;
  group.add(underglow);

  return {
    group,
    wheels,
    steerPivots,
    flames,
    shadow,
    underglow,
    underglowMat,
    style,
    color,
    spec,
    dispose() {
      disposeObject(group, { textures: false });
    },
  };
}
