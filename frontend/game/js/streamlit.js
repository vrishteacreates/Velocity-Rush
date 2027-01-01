/* Velocity Rush — Streamlit custom-component bridge.
 *
 * When the game is embedded inside Streamlit (iframe), we speak the tiny
 * static-component postMessage protocol: announce readiness, report the frame
 * height and listen for `streamlit:render` events carrying sidebar args.
 * Outside Streamlit the bridge is inert and the game runs standalone.
 */

import { isEmbedded } from "./config.js";

export const EMBED_HEIGHT = 920;

export function initStreamlitBridge({ onArgs }) {
  if (!isEmbedded()) {
    return {
      embedded: false,
      waitForArgs: async () => null,
      post: () => {},
    };
  }

  let resolveFirst = null;
  let firstSettled = false;
  const firstArgs = new Promise((resolve) => {
    resolveFirst = resolve;
  });

  const post = (payload) => {
    try {
      window.parent.postMessage({ isStreamlitMessage: true, ...payload }, "*");
    } catch (_) {
      /* parent unreachable — ignore */
    }
  };

  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || typeof data !== "object" || data.type !== "streamlit:render") return;
    const args = data.args && typeof data.args === "object" ? data.args : {};
    if (!firstSettled) {
      firstSettled = true;
      resolveFirst(args);
    }
    onArgs(args);
  });

  post({ type: "streamlit:componentReady", apiVersion: 1 });
  post({ type: "streamlit:setFrameHeight", height: EMBED_HEIGHT });

  return {
    embedded: true,
    post,
    /** Resolves with the first render args, or null when Streamlit stays silent. */
    waitForArgs(timeoutMs = 1700) {
      return new Promise((resolve) => {
        let done = false;
        const finish = (value) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(value);
        };
        const timer = setTimeout(() => finish(null), timeoutMs);
        firstArgs.then((args) => finish(args));
      });
    },
  };
}
