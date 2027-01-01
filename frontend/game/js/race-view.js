/* Velocity Rush — race renderer facade.
 *
 * Picks the 3D chase-camera renderer (Three.js/WebGL) when the browser supports
 * it and transparently falls back to the classic top-down Canvas renderer when
 * WebGL or the bundled Three.js build is unavailable. game.js only ever talks
 * to this facade, so both renderers share the same physics, networking and HUD.
 */

import { RaceRenderer2D } from "./race-renderer.js";
import { RaceRenderer3D, webglAvailable } from "./render3d/race-renderer3d.js";

export class RaceRenderer {
  constructor(canvas, minimapCanvas) {
    this.impl = null;
    this.mode = "2d";

    if (webglAvailable()) {
      try {
        this.impl = new RaceRenderer3D(canvas, minimapCanvas);
        this.mode = "3d";
      } catch (err) {
        console.warn("[velocity-rush] 3D renderer unavailable — using the classic 2D view.", err);
        this.impl = null;
      }
    }

    if (!this.impl) {
      // A canvas that already handed out a WebGL context can never return a 2D
      // context, so swap in a pristine clone before starting the 2D renderer.
      const host = canvas.parentNode;
      if (host) host.querySelectorAll(".race-fx-canvas").forEach((node) => node.remove());
      const fresh = document.createElement("canvas");
      fresh.id = canvas.id || "race-canvas";
      for (const attr of Array.from(canvas.attributes)) {
        if (attr.name !== "id") fresh.setAttribute(attr.name, attr.value);
      }
      if (host) host.replaceChild(fresh, canvas);
      this.impl = new RaceRenderer2D(fresh, minimapCanvas);
      this.mode = "2d";
    }

    this.canvas = this.impl.canvas;
  }

  setTrack(track) {
    this.impl.setTrack(track);
  }

  setQuality(quality) {
    this.impl.setQuality(quality);
  }

  resize() {
    this.impl.resize();
  }

  ensureWorld() {
    this.impl.ensureWorld();
  }

  spawnWall(x, y, angle, color) {
    this.impl.spawnWall(x, y, angle, color);
  }

  spawnBump(x, y, color) {
    this.impl.spawnBump(x, y, color);
  }

  spawnNitro(x, y, angle, color) {
    this.impl.spawnNitro(x, y, angle, color);
  }

  addShake(amount, settingsShake) {
    this.impl.addShake(amount, settingsShake);
  }

  resetCameraFor(states, localSlot) {
    this.impl.resetCameraFor(states, localSlot);
  }

  render(states, localSlot, metaBySlot, dt, settings, racing) {
    this.impl.render(states, localSlot, metaBySlot, dt, settings, racing);
  }

  renderIdle(states, localSlot, metaBySlot, dt, settings) {
    this.impl.renderIdle(states, localSlot, metaBySlot, dt, settings);
  }
}
