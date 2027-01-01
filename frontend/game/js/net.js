/* Velocity Rush — WebSocket transport with reconnection, ping and clock sync. */

import {
  PING_INTERVAL_MS,
  getStoredToken,
  storeToken,
  toWsUrl,
} from "./config.js";

export class Net {
  constructor({ apiBase, onMessage, onStatus, onWelcome, onLatency }) {
    this.apiBase = apiBase;
    this.onMessage = onMessage || (() => {});
    this.onStatus = onStatus || (() => {});
    this.onWelcome = onWelcome || (() => {});
    this.onLatency = onLatency || (() => {});

    this.ws = null;
    this.status = "idle";
    this.manualClose = false;
    this.token = getStoredToken();
    this.playerId = "";
    this.welcome = null;
    this.isOpen = false;

    this.reconnectAttempts = 0;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.watchdogTimer = null;
    this.lastMessageAt = 0;

    this.pending = [];
    this.samples = [];
    this.latency = null;
    this.offsetMs = 0;
    this._closingIntentionally = false;
  }

  setApiBase(apiBase) {
    this.apiBase = apiBase;
  }

  setStatus(status) {
    if (this.status === status) return;
    this.status = status;
    this.onStatus(status);
  }

  connect() {
    this.manualClose = false;
    this._clearTimers();
    if (this.ws) {
      this._closingIntentionally = true;
      try {
        this.ws.close();
      } catch (_) {
        /* ignore */
      }
      this.ws = null;
    }
    this._closingIntentionally = false;
    this.isOpen = false;
    this.welcome = null;
    if (this.status !== "reconnecting") this.setStatus(this.reconnectAttempts > 0 ? "reconnecting" : "connecting");

    let url;
    try {
      url = toWsUrl(this.apiBase, this.token);
    } catch (_) {
      this._scheduleReconnect();
      return;
    }

    let ws;
    try {
      ws = new WebSocket(url);
    } catch (_) {
      this._scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.isOpen = true;
      this.lastMessageAt = Date.now();
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      this.lastMessageAt = Date.now();
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (_) {
        return;
      }
      if (!msg || typeof msg !== "object") return;
      this._handleMessage(msg);
    };

    ws.onerror = () => {
      /* close event always follows; reconnection is handled there */
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.isOpen = false;
      this._stopPing();
      if (this._closingIntentionally) {
        this._closingIntentionally = false;
        return;
      }
      if (this.manualClose) {
        this.setStatus("offline");
        return;
      }
      this.setStatus("reconnecting");
      this._scheduleReconnect();
    };
  }

  reconnectNow() {
    this.reconnectAttempts = 0;
    this._clearTimers();
    this.setStatus("reconnecting");
    this.connect();
  }

  disconnect() {
    this.manualClose = true;
    this._clearTimers();
    if (this.ws) {
      this._closingIntentionally = true;
      try {
        this.ws.close();
      } catch (_) {
        /* ignore */
      }
      this.ws = null;
    }
    this.isOpen = false;
    this.setStatus("offline");
  }

  _clearTimers() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this._stopPing();
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    this.watchdogTimer = null;
  }

  _stopPing() {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  _scheduleReconnect() {
    if (this.manualClose) return;
    if (this.reconnectTimer) return;
    this.setStatus("reconnecting");
    const delay = Math.min(4000, 450 * Math.pow(1.55, Math.min(this.reconnectAttempts, 6)));
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manualClose) this.connect();
    }, delay + Math.random() * 180);
  }

  _handleMessage(msg) {
    const type = msg.t;
    if (type === "welcome") {
      this.welcome = msg;
      this.playerId = msg.player_id || "";
      if (msg.token) {
        this.token = msg.token;
        storeToken(msg.token);
      }
      this.reconnectAttempts = 0;
      this.isOpen = true;
      this.setStatus("online");
      this._startPing();
      this.onWelcome(msg);
      // On resume the server immediately sends room_state / snapshot / results.
      // Any actions queued while offline are stale in that case and discarded.
      if (msg.resumed) {
        this.pending = [];
      } else {
        this._flushPending();
      }
      this.onMessage(msg);
      return;
    }
    if (type === "pong") {
      this._handlePong(msg);
      return;
    }
    this.onMessage(msg);
  }

  _flushPending() {
    const queued = this.pending;
    this.pending = [];
    for (const payload of queued) this.send(payload, { queue: false });
  }

  send(payload, { queue = true } = {}) {
    const text = JSON.stringify(payload);
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.welcome) {
      try {
        this.ws.send(text);
        return true;
      } catch (_) {
        /* fall through to queueing */
      }
    }
    if (queue && payload.type !== "input" && payload.type !== "ping") {
      this.pending.push(payload);
      if (this.pending.length > 12) this.pending.shift();
    }
    return false;
  }

  _startPing() {
    this._stopPing();
    this.send({ type: "ping", ts: Date.now() }, { queue: false });
    this.pingTimer = setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      this.send({ type: "ping", ts: Date.now() }, { queue: false });
    }, PING_INTERVAL_MS);

    if (!this.watchdogTimer) {
      this.watchdogTimer = setInterval(() => {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
        // 12 s of complete silence despite 2 s pings means the link is dead.
        if (Date.now() - this.lastMessageAt > 12000) {
          try {
            this.ws.close();
          } catch (_) {
            /* ignore */
          }
        }
      }, 4000);
    }
  }

  _handlePong(msg) {
    const now = Date.now();
    if (typeof msg.ct !== "number" || typeof msg.st !== "number") return;
    const rtt = Math.max(0, now - msg.ct);
    const sample = { rtt, offset: msg.st + rtt / 2 - now, at: now };
    this.samples.push(sample);
    this.samples = this.samples.filter((s) => now - s.at < 30000);
    if (this.samples.length > 10) this.samples.shift();
    // Prefer the low-latency samples; they give the cleanest clock offset.
    let best = this.samples[0];
    for (const s of this.samples) {
      if (s.rtt < best.rtt) best = s;
    }
    this.offsetMs = best.offset;
    this.latency = Math.round(best.rtt);
    this.onLatency(this.latency);
  }

  /** Estimated current server clock in epoch milliseconds. */
  serverNow() {
    return Date.now() + this.offsetMs;
  }
}
