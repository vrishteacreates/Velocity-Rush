/* Velocity Rush — procedural Web Audio engine and sound effects.
 * Everything is synthesised at runtime; no audio files need downloading.
 */

export class GameAudio {
  constructor(settings) {
    this.enabled = Boolean(settings.sound);
    this.volume = Number.isFinite(settings.volume) ? settings.volume : 0.7;
    this.ctx = null;
    this.master = null;
    this.noiseBuffer = null;
    this.engine = null;
    this.engineActive = false;
    this._lastUpdate = 0;
  }

  applySettings(settings) {
    this.enabled = Boolean(settings.sound);
    this.volume = Number.isFinite(settings.volume) ? settings.volume : 0.7;
    if (this.master && this.ctx) {
      const v = this.enabled ? Math.pow(this.volume, 1.35) : 0;
      this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.04);
    }
    if (!this.enabled) this._fadeEngine(0, 0.08);
  }

  ensure() {
    if (this.ctx) return this.ctx;
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    try {
      this.ctx = new Ctor();
    } catch (_) {
      return null;
    }
    this.master = this.ctx.createGain();
    this.master.gain.value = this.enabled ? Math.pow(this.volume, 1.35) : 0;
    this.master.connect(this.ctx.destination);
    // Shared noise buffer (1.5 s of white noise).
    const len = Math.floor(this.ctx.sampleRate * 1.5);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i += 1) data[i] = Math.random() * 2 - 1;
    this.noiseBuffer = buf;
    return this.ctx;
  }

  unlock() {
    const ctx = this.ensure();
    if (!ctx) return;
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
  }

  /* ------------------------------------------------------------------ */
  /* Engine                                                              */
  /* ------------------------------------------------------------------ */

  _buildEngine() {
    const ctx = this.ensure();
    if (!ctx) return null;
    const out = ctx.createGain();
    out.gain.value = 0;
    out.connect(this.master);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 420;
    filter.Q.value = 1.1;
    filter.connect(out);

    const osc1 = ctx.createOscillator();
    osc1.type = "sawtooth";
    osc1.frequency.value = 60;
    const g1 = ctx.createGain();
    g1.gain.value = 0.5;
    osc1.connect(g1).connect(filter);

    const osc2 = ctx.createOscillator();
    osc2.type = "square";
    osc2.frequency.value = 30;
    const g2 = ctx.createGain();
    g2.gain.value = 0.38;
    osc2.connect(g2).connect(filter);

    const osc3 = ctx.createOscillator();
    osc3.type = "triangle";
    osc3.frequency.value = 121;
    const g3 = ctx.createGain();
    g3.gain.value = 0.2;
    osc3.connect(g3).connect(filter);

    // Tyre / wind noise layer.
    const wind = ctx.createBufferSource();
    wind.buffer = this.noiseBuffer;
    wind.loop = true;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = "bandpass";
    windFilter.frequency.value = 700;
    windFilter.Q.value = 0.65;
    const windGain = ctx.createGain();
    windGain.gain.value = 0;
    wind.connect(windFilter).connect(windGain).connect(this.master);

    osc1.start();
    osc2.start();
    osc3.start();
    wind.start();

    this.engine = { out, filter, osc1, osc2, osc3, windFilter, windGain };
    return this.engine;
  }

  startEngine() {
    const ctx = this.ensure();
    if (!ctx) return;
    if (!this.engine) this._buildEngine();
    if (!this.engine) return;
    this.engineActive = true;
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
  }

  stopEngine() {
    this.engineActive = false;
    this._fadeEngine(0, 0.12);
  }

  _fadeEngine(gain, time = 0.08) {
    if (!this.engine || !this.ctx) return;
    try {
      this.engine.out.gain.setTargetAtTime(gain, this.ctx.currentTime, time);
      this.engine.windGain.gain.setTargetAtTime(0, this.ctx.currentTime, time);
    } catch (_) {
      /* ignore */
    }
  }

  updateEngine({ speedRatio = 0, throttle = 0, boosting = false, offroad = false, active = false } = {}) {
    if (!this.engine || !this.ctx) return;
    const now = performance.now();
    if (now - this._lastUpdate < 45) return; // ~22 Hz control rate is plenty
    this._lastUpdate = now;
    const t = this.ctx.currentTime;
    const eng = this.engine;
    try {
      if (!active || !this.enabled) {
        eng.out.gain.setTargetAtTime(0, t, 0.08);
        eng.windGain.gain.setTargetAtTime(0, t, 0.08);
        return;
      }
      const sr = Math.max(0, Math.min(1.4, speedRatio));
      const baseFreq = 54 + sr * 185 + (boosting ? 26 : 0) + (offroad ? 9 : 0);
      eng.osc1.frequency.setTargetAtTime(baseFreq, t, 0.035);
      eng.osc2.frequency.setTargetAtTime(baseFreq * 0.5, t, 0.035);
      eng.osc3.frequency.setTargetAtTime(baseFreq * 2.01, t, 0.035);
      eng.filter.frequency.setTargetAtTime(320 + sr * 1250 + throttle * 320 + (boosting ? 450 : 0), t, 0.05);
      const gain = 0.035 + sr * 0.06 + throttle * 0.03 + (boosting ? 0.035 : 0) + (offroad ? 0.02 : 0);
      eng.out.gain.setTargetAtTime(gain, t, 0.05);
      eng.windFilter.frequency.setTargetAtTime(520 + sr * 1700, t, 0.05);
      const windGain = sr * sr * (0.065 + (offroad ? 0.11 : 0) + (boosting ? 0.03 : 0));
      eng.windGain.gain.setTargetAtTime(windGain, t, 0.07);
    } catch (_) {
      /* audio node errors should never affect gameplay */
    }
  }

  /* ------------------------------------------------------------------ */
  /* One-shot synthesis                                                  */
  /* ------------------------------------------------------------------ */

  _tone(freq, duration, { type = "sine", vol = 0.2, slideTo = null, delay = 0 } = {}) {
    if (!this.enabled) return;
    const ctx = this.ensure();
    if (!ctx || !this.master) return;
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freq), t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + duration);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(gain).connect(this.master);
    osc.start(t0);
    osc.stop(t0 + duration + 0.04);
  }

  _noise(duration, { vol = 0.2, type = "bandpass", freq = 1200, q = 0.8, delay = 0, slideTo = null } = {}) {
    if (!this.enabled) return;
    const ctx = this.ensure();
    if (!ctx || !this.master || !this.noiseBuffer) return;
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    const t0 = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(freq, t0);
    if (slideTo) filter.frequency.exponentialRampToValueAtTime(Math.max(40, slideTo), t0 + duration);
    filter.Q.value = q;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    src.connect(filter).connect(gain).connect(this.master);
    src.start(t0);
    src.stop(t0 + duration + 0.04);
  }

  click() {
    this._tone(620, 0.07, { type: "triangle", vol: 0.11, slideTo: 880 });
  }

  hover() {
    this._tone(1100, 0.035, { type: "sine", vol: 0.045 });
  }

  countdownBeep(final = false) {
    this._tone(final ? 880 : 520, 0.18, { type: "square", vol: 0.16 });
    this._tone(final ? 1760 : 1040, 0.12, { type: "sine", vol: 0.07, delay: 0.015 });
  }

  go() {
    this._tone(880, 0.42, { type: "sawtooth", vol: 0.2, slideTo: 1320 });
    this._tone(1320, 0.5, { type: "sine", vol: 0.16, slideTo: 1760 });
    this._noise(0.35, { vol: 0.12, type: "highpass", freq: 900 });
  }

  lap() {
    this._tone(660, 0.14, { type: "triangle", vol: 0.18 });
    this._tone(990, 0.24, { type: "triangle", vol: 0.18, delay: 0.11 });
  }

  finish() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => {
      this._tone(f, 0.32, { type: "triangle", vol: 0.19, delay: i * 0.11 });
      this._tone(f * 2, 0.24, { type: "sine", vol: 0.07, delay: i * 0.11 });
    });
  }

  ready() {
    this._tone(740, 0.11, { type: "triangle", vol: 0.14, slideTo: 980 });
  }

  unready() {
    this._tone(620, 0.1, { type: "triangle", vol: 0.1, slideTo: 460 });
  }

  nitro() {
    this._noise(0.55, { vol: 0.24, type: "bandpass", freq: 500, q: 0.7, slideTo: 3200 });
    this._tone(180, 0.45, { type: "sawtooth", vol: 0.12, slideTo: 420 });
  }

  wall() {
    this._noise(0.22, { vol: 0.28, type: "bandpass", freq: 2200, q: 0.8, slideTo: 700 });
    this._tone(130, 0.18, { type: "sine", vol: 0.24, slideTo: 55 });
  }

  bump() {
    this._noise(0.16, { vol: 0.22, type: "bandpass", freq: 420, q: 0.9, slideTo: 180 });
    this._tone(105, 0.14, { type: "square", vol: 0.13, slideTo: 60 });
  }

  error() {
    this._tone(190, 0.2, { type: "sawtooth", vol: 0.13, slideTo: 120 });
  }

  success() {
    this._tone(620, 0.12, { type: "triangle", vol: 0.15 });
    this._tone(930, 0.2, { type: "triangle", vol: 0.15, delay: 0.1 });
  }
}
