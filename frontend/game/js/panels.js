/* Velocity Rush — Garage, Circuits and Leaderboard panels. */

import {
  carById,
  colorById,
  formatTime,
  sanitizeName,
  trackById,
} from "./config.js";
import { drawCarPreview, drawCarStage, drawTrackPreview } from "./render/index.js";

const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function statBar(id, value) {
  const fill = $(`stat-${id}`);
  const label = $(`stat-${id}-val`);
  const v = Math.max(0, Math.min(10, Number(value) || 0));
  if (fill) {
    fill.style.width = `${v * 10}%`;
    fill.parentElement?.parentElement?.classList.toggle("low", v <= 4);
  }
  if (label) label.textContent = String(v);
}

/* ====================================================================== */
/* Garage                                                                  */
/* ====================================================================== */

export class GaragePanel {
  constructor(app, ui) {
    this.app = app;
    this.ui = ui;
    this.el = {
      grid: $("garage-grid"),
      swatches: $("garage-swatches"),
      canvas: $("garage-preview-canvas"),
      maker: $("garage-manufacturer"),
      name: $("garage-car-name"),
      tagline: $("garage-car-tagline"),
      colorName: $("garage-color-name"),
      nameInput: $("garage-name-input"),
      lockNote: $("garage-lock-note"),
    };
    this.cards = new Map();
    this.swatches = new Map();
    this.built = false;
    this.lastCardDraw = 0;
  }

  build() {
    const { cars, colors } = this.app.config;
    this.el.grid.textContent = "";
    this.cards.clear();
    for (const car of cars) {
      const card = el("article", "glass-card car-card");
      card.dataset.carId = car.id;
      card.tabIndex = 0;
      card.setAttribute("role", "button");
      card.setAttribute("aria-label", `Select ${car.name}`);

      const stage = el("div", "car-card-stage");
      const canvas = document.createElement("canvas");
      canvas.setAttribute("aria-hidden", "true");
      stage.appendChild(canvas);

      const info = el("div", "car-card-info");
      const nameWrap = el("div");
      nameWrap.append(el("span", "car-card-name", car.name), el("span", "car-card-maker", car.manufacturer));
      info.appendChild(nameWrap);

      const tagline = el("p", "car-card-tagline", car.tagline);

      const stats = el("div", "car-card-stats");
      const s = car.stats || {};
      for (const [label, key] of [["SPD", "speed"], ["ACC", "accel"], ["HND", "handling"], ["N2O", "nitro"]]) {
        const span = el("span");
        span.append(document.createTextNode(`${label} `), el("b", null, String(s[key] ?? "—")));
        stats.appendChild(span);
      }

      card.append(stage, info, tagline, stats);
      this.el.grid.appendChild(card);
      this.cards.set(car.id, { card, canvas });
    }

    this.el.swatches.textContent = "";
    this.swatches.clear();
    for (const color of colors) {
      const btn = el("button", "swatch");
      btn.type = "button";
      btn.dataset.colorId = color.id;
      btn.title = color.name;
      btn.setAttribute("aria-label", `Paint: ${color.name}`);
      btn.style.setProperty("--sw", color.hex);
      this.el.swatches.appendChild(btn);
      this.swatches.set(color.id, btn);
    }
    this.built = true;
  }

  refresh() {
    if (!this.built) this.build();
    const { profile, config } = this.app;
    const car = carById(config, profile.carId);
    const color = colorById(config, profile.colorId);
    if (!car || !color) return;

    for (const [id, entry] of this.cards) entry.card.classList.toggle("active", id === car.id);
    for (const [id, btn] of this.swatches) btn.classList.toggle("active", id === color.id);

    this.el.maker.textContent = car.manufacturer.toUpperCase();
    this.el.name.textContent = car.name.toUpperCase();
    this.el.tagline.textContent = car.tagline;
    this.el.colorName.textContent = color.name.toUpperCase();
    const stats = car.stats || {};
    statBar("speed", stats.speed);
    statBar("accel", stats.accel);
    statBar("handling", stats.handling);
    statBar("nitro", stats.nitro);

    if (this.el.nameInput.value !== profile.name && document.activeElement !== this.el.nameInput) {
      this.el.nameInput.value = profile.name;
    }
    const inRoom = Boolean(this.app.room && this.app.room.mode === "multi");
    const locked = Boolean(this.app.room && this.app.room.status !== "lobby" && this.app.room.status !== "finished");
    if (locked) {
      this.el.lockNote.textContent = "Locked during the race";
    } else if (inRoom) {
      this.el.lockNote.textContent = "Live sync to your room seat";
    } else if (!this.app.profile.name) {
      this.el.lockNote.textContent = "A name is generated when you race";
    } else {
      this.el.lockNote.textContent = "Saved on this device";
    }
    this.drawCards();
  }

  drawCards(force = false) {
    if (!this.built || this.app.view !== "garage") return;
    const now = performance.now();
    if (!force && now - this.lastCardDraw < 40) return;
    this.lastCardDraw = now;
    const color = colorById(this.app.config, this.app.profile.colorId);
    const quality = this.app.settings.quality;
    for (const [id, entry] of this.cards) {
      const car = carById(this.app.config, id);
      if (!car) continue;
      drawCarPreview(entry.canvas, car, color?.hex || "#18d8ff", {
        quality,
        angle: -0.28,
        dprCap: 1.75,
      });
    }
  }

  drawShowcase(time) {
    if (this.app.view !== "garage") return;
    const car = carById(this.app.config, this.app.profile.carId);
    const color = colorById(this.app.config, this.app.profile.colorId);
    if (!car || !color) return;
    drawCarStage(this.el.canvas, car, color.hex, time, { quality: this.app.settings.quality });
  }
}

/* ====================================================================== */
/* Circuits                                                                */
/* ====================================================================== */

export class TracksPanel {
  constructor(app, ui) {
    this.app = app;
    this.ui = ui;
    this.el = { grid: $("tracks-grid") };
    this.cards = new Map();
    this.built = false;
  }

  build() {
    this.el.grid.textContent = "";
    this.cards.clear();
    for (const track of this.app.config.tracks) {
      const card = el("article", "glass-card track-card");
      card.dataset.trackId = track.id;
      card.tabIndex = 0;
      card.setAttribute("role", "button");
      card.setAttribute("aria-label", `${track.name} circuit`);

      const wrap = el("div", "track-preview-wrap");
      const diff = String(track.difficulty || "Easy");
      const badge = el("span", `track-badge${diff === "Medium" ? " medium" : diff === "Hard" ? " hard" : ""}`, diff.toUpperCase());
      const canvas = document.createElement("canvas");
      canvas.setAttribute("aria-hidden", "true");
      wrap.append(badge, canvas);

      const body = el("div", "track-body");
      body.appendChild(el("span", "track-loc", String(track.location || "").toUpperCase()));
      body.appendChild(el("h3", "track-name", track.name.toUpperCase()));
      body.appendChild(el("p", "track-tagline", track.tagline));

      const stats = el("div", "track-stats");
      const items = [
        ["LENGTH", `${Number(track.length_km || 0).toFixed(2)} KM`],
        ["DIFFICULTY", diff.toUpperCase()],
        ["DEFAULT", "3 LAPS"],
      ];
      for (const [label, value] of items) {
        const stat = el("div", "track-stat");
        stat.append(el("span", null, label), el("b", null, value));
        stats.appendChild(stat);
      }
      body.appendChild(stats);

      const btn = el("button", "btn btn-blue btn-sm");
      btn.type = "button";
      btn.dataset.practiceTrack = track.id;
      btn.append(document.createTextNode("PRACTICE THIS CIRCUIT "), el("span", null, "→"));
      body.appendChild(btn);

      card.append(wrap, body);
      this.el.grid.appendChild(card);
      this.cards.set(track.id, { card, canvas });
    }
    this.built = true;
  }

  refresh() {
    if (!this.built) this.build();
    const activeId = this.app.profile.trackId;
    for (const [id, entry] of this.cards) entry.card.classList.toggle("active", id === activeId);
    this.draw();
  }

  draw() {
    if (this.app.view !== "tracks") return;
    const quality = this.app.settings.quality;
    for (const [id, entry] of this.cards) {
      const track = trackById(this.app.config, id);
      if (track) drawTrackPreview(entry.canvas, track, { quality });
    }
  }
}

/* ====================================================================== */
/* Leaderboard                                                             */
/* ====================================================================== */

export function relativeTime(iso) {
  if (!iso) return "";
  let ts = Date.parse(iso);
  if (!Number.isFinite(ts)) {
    ts = Date.parse(`${iso}Z`);
  }
  if (!Number.isFinite(ts)) return "";
  const diff = Math.max(0, Date.now() - ts);
  const sec = Math.floor(diff / 1000);
  if (sec < 45) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export class LeaderboardPanel {
  constructor(app, ui) {
    this.app = app;
    this.ui = ui;
    this.mode = "";
    this.track = "";
    this.token = 0;
    this.loading = false;
    this.el = {
      races: $("lb-stat-races"),
      drivers: $("lb-stat-drivers"),
      fastest: $("lb-stat-fastest"),
      multi: $("lb-stat-multi"),
      tbody: $("lb-tbody"),
      history: $("lb-history"),
      trackFilter: $("lb-track-filter"),
      refreshBtn: $("lb-refresh-btn"),
      tabs: $("lb-mode-tabs"),
    };
    this.built = false;
  }

  build() {
    const select = this.el.trackFilter;
    select.textContent = "";
    const all = el("option", null, "ALL CIRCUITS");
    all.value = "";
    select.appendChild(all);
    for (const track of this.app.config.tracks) {
      const opt = el("option", null, track.name.toUpperCase());
      opt.value = track.id;
      select.appendChild(opt);
    }
    this.built = true;
  }

  setMode(mode) {
    this.mode = mode || "";
    this.el.tabs?.querySelectorAll("[data-mode]").forEach((btn) => {
      btn.classList.toggle("active", (btn.dataset.mode || "") === this.mode);
    });
    this.refresh();
  }

  setTrack(track) {
    this.track = track || "";
    if (this.el.trackFilter.value !== this.track) this.el.trackFilter.value = this.track;
    this.refresh();
  }

  async refresh() {
    if (!this.built) this.build();
    const token = ++this.token;
    this.loading = true;
    this.el.refreshBtn?.classList.add("is-loading");
    if (!this.el.tbody.children.length) {
      this.el.tbody.innerHTML = '<tr><td colspan="7" class="table-empty">Loading leaderboard…</td></tr>';
    }
    const params = new URLSearchParams();
    params.set("limit", "25");
    if (this.mode) params.set("mode", this.mode);
    if (this.track) params.set("track", this.track);
    try {
      const base = this.app.apiBase;
      const [lbRes, histRes] = await Promise.all([
        fetch(`${base}/api/leaderboard?${params.toString()}`, { headers: { Accept: "application/json" } }),
        fetch(`${base}/api/history?limit=12`, { headers: { Accept: "application/json" } }),
      ]);
      if (!lbRes.ok) throw new Error(`Leaderboard request failed (${lbRes.status})`);
      const lb = await lbRes.json();
      let history = { entries: [] };
      if (histRes.ok) history = await histRes.json();
      if (token !== this.token) return;
      this.renderStats(lb.stats || {});
      this.renderEntries(lb.entries || []);
      this.renderHistory(history.entries || []);
    } catch (err) {
      if (token !== this.token) return;
      this.el.tbody.innerHTML = '<tr><td colspan="7" class="table-empty">Leaderboard is unavailable right now. Check the server link and try again.</td></tr>';
      if (!this._errored) {
        this._errored = true;
        this.ui.toast("error", "Could not load the leaderboard.");
      }
    } finally {
      if (token === this.token) {
        this.loading = false;
        this.el.refreshBtn?.classList.remove("is-loading");
      }
    }
  }

  renderStats(stats) {
    this.el.races.textContent = String(stats.total_races ?? 0);
    this.el.drivers.textContent = String(stats.total_drivers ?? 0);
    this.el.fastest.textContent = stats.fastest_lap ? formatTime(stats.fastest_lap, 3) : "—";
    this.el.multi.textContent = String(stats.multiplayer_races ?? 0);
  }

  renderEntries(entries) {
    const tbody = this.el.tbody;
    tbody.textContent = "";
    if (!entries.length) {
      const tr = el("tr");
      const td = el("td", "table-empty", "No races yet for this filter. Be the first name on the board.");
      td.colSpan = 7;
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }
    const frag = document.createDocumentFragment();
    for (const entry of entries) {
      const tr = el("tr", `rank-${entry.rank}`);
      const tdRank = el("td", "rank");
      tdRank.appendChild(el("span", "rank-medal", String(entry.rank)));
      tr.appendChild(tdRank);

      const tdDriver = el("td");
      tdDriver.appendChild(el("span", "driver-cell", entry.player_name || "Driver"));
      tr.appendChild(tdDriver);

      tr.appendChild(el("td", "points", String(entry.points ?? 0)));
      tr.appendChild(el("td", null, String(entry.races ?? 0)));
      tr.appendChild(el("td", null, String(entry.wins ?? 0)));
      const tdBest = el("td", entry.best_lap ? null : "muted-cell", entry.best_lap ? formatTime(entry.best_lap, 3) : "—");
      tr.appendChild(tdBest);
      const avg = Number(entry.avg_position);
      tr.appendChild(el("td", null, Number.isFinite(avg) ? `P${avg.toFixed(1)}` : "—"));
      frag.appendChild(tr);
    }
    tbody.appendChild(frag);
  }

  renderHistory(entries) {
    const box = this.el.history;
    box.textContent = "";
    if (!entries.length) {
      box.appendChild(el("div", "table-empty", "No races recorded yet. Finish a practice run to open the feed."));
      return;
    }
    const frag = document.createDocumentFragment();
    for (const race of entries) {
      const item = el("div", "history-item");
      const top = el("div", "history-top");
      top.appendChild(el("span", "history-winner", `${race.winner_name || "Winner"} wins`));
      top.appendChild(el("span", `history-mode ${race.mode === "multi" ? "multi" : "solo"}`, race.mode === "multi" ? "MULTI" : "PRACTICE"));
      item.appendChild(top);

      const meta = el("div", "history-meta");
      const trackName = trackById(this.app.config, race.track_id)?.name || "Circuit";
      const parts = [
        ["", trackName],
        ["", `${race.laps} lap${Number(race.laps) === 1 ? "" : "s"}`],
        ["", race.mode === "multi" ? `${race.human_players ?? race.player_count ?? 0} driver${Number(race.human_players ?? race.player_count ?? 0) === 1 ? "" : "s"}` : `${race.player_count ?? 0} cars`],
        ["", relativeTime(race.finished_at || race.started_at)],
      ];
      for (const [, text] of parts) {
        if (text) meta.appendChild(el("span", null, text));
      }
      item.appendChild(meta);
      frag.appendChild(item);
    }
    box.appendChild(frag);
  }
}

export { sanitizeName };
