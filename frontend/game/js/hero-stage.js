/* Velocity Rush — home hero showcase: 3D turntable when WebGL is available, 2D stage artwork otherwise. */

import { drawHero as drawHero2D } from "./render/index.js";
import { drawHeroScene } from "./render3d/hero3d.js";

export function drawHero(canvas, car, colorHex, time, opts = {}) {
  if (drawHeroScene(canvas, car, colorHex, time, opts)) return;
  drawHero2D(canvas, car, colorHex, time, opts);
}
