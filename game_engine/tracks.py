"""Track geometry for Velocity Rush.

Tracks are built once at import time from a compact set of polar control points
using a centripetal Catmull-Rom spline. The spline is resampled at a fixed arc
length so that checkpoint sectors, AI look-ahead, lap validation and rendering
all share one canonical centre line.

Coordinates are in virtual world pixels. Cars are validated against these walls
on the server, so the frontend only draws what the engine defines.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any

CP_COUNT = 12
ROAD_HALF = 84.0
RUNOFF = 24.0
WALL_HALF = 109.0
SAMPLE_SPACING = 13.0


def _catmull_rom_closed(p0: tuple[float, float], p1: tuple[float, float], p2: tuple[float, float], p3: tuple[float, float], samples: int, alpha: float = 0.5) -> list[tuple[float, float]]:
    """Sample a closed centripetal Catmull-Rom segment from p1 to p2."""
    # Convert to knot intervals using centripetal parameterisation.
    def tj(ti: float, a: tuple[float, float], b: tuple[float, float]) -> float:
        return ti + max(1e-6, math.hypot(b[0] - a[0], b[1] - a[1])) ** alpha

    t0 = 0.0
    t1 = tj(t0, p0, p1)
    t2 = tj(t1, p1, p2)
    t3 = tj(t2, p2, p3)

    out: list[tuple[float, float]] = []
    for i in range(samples):
        t = t1 + (t2 - t1) * (i / samples)
        a1x = (t1 - t) / (t1 - t0) * p0[0] + (t - t0) / (t1 - t0) * p1[0]
        a1y = (t1 - t) / (t1 - t0) * p0[1] + (t - t0) / (t1 - t0) * p1[1]
        a2x = (t2 - t) / (t2 - t1) * p1[0] + (t - t1) / (t2 - t1) * p2[0]
        a2y = (t2 - t) / (t2 - t1) * p1[1] + (t - t1) / (t2 - t1) * p2[1]
        a3x = (t3 - t) / (t3 - t2) * p2[0] + (t - t2) / (t3 - t2) * p3[0]
        a3y = (t3 - t) / (t3 - t2) * p2[1] + (t - t2) / (t3 - t2) * p3[1]
        b1x = (t2 - t) / (t2 - t0) * a1x + (t - t0) / (t2 - t0) * a2x
        b1y = (t2 - t) / (t2 - t0) * a1y + (t - t0) / (t2 - t0) * a2y
        b2x = (t3 - t) / (t3 - t1) * a2x + (t - t1) / (t3 - t1) * a3x
        b2y = (t3 - t) / (t3 - t1) * a2y + (t - t1) / (t3 - t1) * a3y
        c = (t2 - t) / (t2 - t1) * b1x + (t - t1) / (t2 - t1) * b2x
        d = (t2 - t) / (t2 - t1) * b1y + (t - t1) / (t2 - t1) * b2y
        out.append((c, d))
    return out


def _resample_closed(
    dense: list[tuple[float, float]], start_point: tuple[float, float], spacing: float
) -> list[tuple[float, float]]:
    """Resample a closed polyline at equal arc-length spacing, starting at start_point."""
    # Find dense point nearest to the requested start so index 0 sits on the line.
    start_idx = min(range(len(dense)), key=lambda i: (dense[i][0] - start_point[0]) ** 2 + (dense[i][1] - start_point[1]) ** 2)
    dense = dense[start_idx:] + dense[:start_idx]
    closed = dense + [dense[0]]
    cumulative = [0.0]
    for a, b in zip(closed, closed[1:]):
        cumulative.append(cumulative[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))
    total = cumulative[-1]
    count = max(40, int(round(total / spacing)))
    exact_spacing = total / count
    out: list[tuple[float, float]] = []
    seg = 0
    for i in range(count):
        target = i * exact_spacing
        while seg < len(closed) - 2 and cumulative[seg + 1] < target:
            seg += 1
        seg_len = cumulative[seg + 1] - cumulative[seg]
        t = 0.0 if seg_len <= 1e-9 else (target - cumulative[seg]) / seg_len
        ax, ay = closed[seg]
        bx, by = closed[seg + 1]
        out.append((ax + (bx - ax) * t, ay + (by - ay) * t))
    return out


@dataclass(frozen=True)
class Projection:
    segment: int
    progress: float  # 0..1 along the centre line
    lateral: float  # signed offset from centre line (+ = right of travel direction)
    distance: float
    tangent_angle: float
    px: float
    py: float
    nx: float
    ny: float


def _polar_points(rx: float, ry: float, cx: float, cy: float, spec: list[tuple[float, float]]) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    for deg, radius in spec:
        rad = math.radians(deg)
        pts.append((cx + rx * radius * math.cos(rad), cy + ry * radius * math.sin(rad)))
    return pts


@dataclass
class Track:
    id: str
    name: str
    tagline: str
    location: str
    theme: str
    difficulty: str  # Easy | Medium | Hard
    world: tuple[float, float]
    control_points: list[tuple[float, float]]
    points: list[tuple[float, float]] = field(default_factory=list)
    cumulative: list[float] = field(default_factory=list)
    segment_lengths: list[float] = field(default_factory=list)
    tangents: list[tuple[float, float]] = field(default_factory=list)
    curvature: list[float] = field(default_factory=list)
    length: float = 0.0

    def __post_init__(self) -> None:
        dense: list[tuple[float, float]] = []
        n = len(self.control_points)
        samples = 22
        for i in range(n):
            p0 = self.control_points[(i - 1) % n]
            p1 = self.control_points[i]
            p2 = self.control_points[(i + 1) % n]
            p3 = self.control_points[(i + 2) % n]
            dense.extend(_catmull_rom_closed(p0, p1, p2, p3, samples))
        self.points = _resample_closed(dense, self.control_points[0], SAMPLE_SPACING)
        m = len(self.points)
        self.segment_lengths = []
        self.cumulative = [0.0]
        self.tangents = []
        for i in range(m):
            ax, ay = self.points[i]
            bx, by = self.points[(i + 1) % m]
            dx, dy = bx - ax, by - ay
            seg_len = math.hypot(dx, dy)
            self.segment_lengths.append(seg_len)
            self.cumulative.append(self.cumulative[-1] + seg_len)
            self.tangents.append((dx / seg_len, dy / seg_len) if seg_len > 1e-9 else (1.0, 0.0))
        self.length = self.cumulative[-1]
        self._compute_curvature()

    def _compute_curvature(self) -> None:
        m = len(self.tangents)
        raw: list[float] = []
        for i in range(m):
            tx0, ty0 = self.tangents[(i - 3) % m]
            tx1, ty1 = self.tangents[(i + 3) % m]
            cross = tx0 * ty1 - ty0 * tx1
            dot = max(-1.0, min(1.0, tx0 * tx1 + ty0 * ty1))
            angle = abs(math.atan2(cross, dot))
            arc = sum(self.segment_lengths[(i - 3 + k) % m] for k in range(6))
            raw.append(angle / max(1e-6, arc))
        # Light smoothing so AI braking does not react to resampling noise.
        self.curvature = [
            (raw[(i - 2) % m] + 2 * raw[i] + raw[(i + 2) % m]) / 4.0 for i in range(m)
        ]

    # ------------------------------------------------------------------
    # Geometry helpers
    # ------------------------------------------------------------------
    @property
    def world_width(self) -> float:
        return self.world[0]

    @property
    def world_height(self) -> float:
        return self.world[1]

    def _project_scan(self, x: float, y: float, indices: range) -> tuple[int, float, float]:
        pts = self.points
        m = len(pts)
        best_d2 = float("inf")
        best_i = 0
        best_t = 0.0
        for raw_i in indices:
            i = raw_i % m
            ax, ay = pts[i]
            bx, by = pts[(i + 1) % m]
            dx, dy = bx - ax, by - ay
            len2 = dx * dx + dy * dy
            t = ((x - ax) * dx + (y - ay) * dy) / len2 if len2 > 1e-9 else 0.0
            if t < 0.0:
                t = 0.0
            elif t > 1.0:
                t = 1.0
            px = ax + dx * t
            py = ay + dy * t
            rx = x - px
            ry = y - py
            d2 = rx * rx + ry * ry
            if d2 < best_d2:
                best_d2 = d2
                best_i = i
                best_t = t
        return best_i, best_t, best_d2

    def project(self, x: float, y: float, hint: int | None = None) -> Projection:
        """Find the nearest point on the centre line.

        ``hint`` is the previously known segment index. Cars move less than a
        segment per server tick, so searching a local window makes this roughly
        15x faster while remaining exact for normal movement. If the best match
        sits on the window edge, the search expands to a full scan.
        """
        pts = self.points
        m = len(pts)
        if hint is None:
            best_i, best_t, best_d2 = self._project_scan(x, y, range(m))
        else:
            window = 8
            best_i, best_t, best_d2 = self._project_scan(x, y, range(hint - window, hint + window + 1))
            offset = (best_i - hint + m // 2) % m - m // 2
            if abs(offset) >= window - 1:
                best_i, best_t, best_d2 = self._project_scan(x, y, range(m))
        i = best_i
        tx, ty = self.tangents[i]
        ax, ay = pts[i]
        bx, by = pts[(i + 1) % m]
        px = ax + (bx - ax) * best_t
        py = ay + (by - ay) * best_t
        nx, ny = -ty, tx  # right-hand normal in screen coordinates
        lateral = (x - px) * nx + (y - py) * ny
        dist = math.sqrt(best_d2)
        progress = (self.cumulative[i] + self.segment_lengths[i] * best_t) / self.length
        if progress >= 1.0:
            progress -= 1.0
        return Projection(
            segment=i,
            progress=progress,
            lateral=lateral,
            distance=dist,
            tangent_angle=math.atan2(ty, tx),
            px=px,
            py=py,
            nx=nx,
            ny=ny,
        )

    def point_at(self, progress: float, lateral: float = 0.0) -> tuple[float, float, float]:
        """Return (x, y, heading) at a normalised progress with optional lateral offset."""
        progress %= 1.0
        target = progress * self.length
        # cumulative is sorted; binary search is nice but linear is fine for 300 pts.
        m = len(self.segment_lengths)
        lo, hi = 0, m - 1
        while lo < hi:
            mid = (lo + hi + 1) // 2
            if self.cumulative[mid] <= target:
                lo = mid
            else:
                hi = mid - 1
        i = lo
        seg_len = self.segment_lengths[i]
        t = 0.0 if seg_len <= 1e-9 else (target - self.cumulative[i]) / seg_len
        ax, ay = self.points[i]
        bx, by = self.points[(i + 1) % m]
        tx, ty = self.tangents[i]
        nx, ny = -ty, tx
        x = ax + (bx - ax) * t + nx * lateral
        y = ay + (by - ay) * t + ny * lateral
        return x, y, math.atan2(ty, tx)

    def sector_at(self, progress: float) -> int:
        return int((progress % 1.0) * CP_COUNT) % CP_COUNT

    def max_curvature_ahead(self, progress: float, distance_px: float) -> float:
        """Maximum curvature within the next distance_px (used by AI braking)."""
        start = int((progress % 1.0) * len(self.points)) % len(self.points)
        count = max(1, int(distance_px / SAMPLE_SPACING))
        return max(self.curvature[(start + k) % len(self.points)] for k in range(count))

    def min_corner_radius(self) -> float:
        c = max(self.curvature) if self.curvature else 0.0
        return float("inf") if c <= 1e-9 else 1.0 / c

    def bounds(self) -> tuple[float, float, float, float]:
        xs = [p[0] for p in self.points]
        ys = [p[1] for p in self.points]
        return min(xs), min(ys), max(xs), max(ys)

    def to_public_dict(self) -> dict[str, Any]:
        """Serialisable payload consumed by the canvas renderer."""
        # Round coordinates to keep config payloads compact.
        return {
            "id": self.id,
            "name": self.name,
            "tagline": self.tagline,
            "location": self.location,
            "theme": self.theme,
            "difficulty": self.difficulty,
            "world": {"width": self.world[0], "height": self.world[1]},
            "road_half": ROAD_HALF,
            "runoff": RUNOFF,
            "wall_half": WALL_HALF,
            "sample_spacing": SAMPLE_SPACING,
            "length_px": round(self.length, 2),
            "length_km": round(self.length * 0.00025, 2),
            "points": [[round(x, 2), round(y, 2)] for x, y in self.points],
            "curvature": [round(c, 5) for c in self.curvature],
        }


# ----------------------------------------------------------------------
# Track definitions (all original layouts)
# ----------------------------------------------------------------------
def _build_tracks() -> dict[str, Track]:
    specs: list[dict[str, Any]] = [
        {
            "id": "neon-harbor",
            "name": "Neon Harbor",
            "tagline": "A flowing waterfront sweep under electric city lights.",
            "location": "Harbor District",
            "theme": "harbor",
            "difficulty": "Easy",
            "world": (2600.0, 1500.0),
            "rx": 850.0,
            "ry": 465.0,
            "cx": 1300.0,
            "cy": 750.0,
            "spec": [
                (180, 0.94), (196, 0.99), (218, 0.90), (246, 1.03),
                (272, 0.88), (296, 1.00), (320, 0.92), (346, 1.04),
                (14, 0.96), (40, 1.01), (68, 0.90), (96, 1.04),
                (122, 0.92), (146, 1.00), (162, 0.89), (174, 0.96),
            ],
        },
        {
            "id": "sunset-canyon",
            "name": "Sunset Canyon",
            "tagline": "Rhythm-breaking esses carved through a desert mesa.",
            "location": "Red Mesa",
            "theme": "canyon",
            "difficulty": "Medium",
            "world": (2600.0, 1500.0),
            "rx": 870.0,
            "ry": 455.0,
            "cx": 1300.0,
            "cy": 760.0,
            "spec": [
                (180, 0.95), (203, 0.74), (228, 0.94), (254, 0.83),
                (282, 1.02), (308, 0.80), (333, 1.00), (356, 0.84),
                (22, 1.03), (48, 0.76), (76, 1.01), (104, 0.88),
                (130, 1.02), (152, 0.82), (167, 1.00),
            ],
        },
        {
            "id": "midnight-circuit",
            "name": "Midnight Circuit",
            "tagline": "High-speed sweepers and a brutal final sector.",
            "location": "Sector 9",
            "theme": "midnight",
            "difficulty": "Hard",
            "world": (2600.0, 1500.0),
            "rx": 885.0,
            "ry": 465.0,
            "cx": 1300.0,
            "cy": 760.0,
            "spec": [
                (180, 0.94), (198, 0.97), (216, 0.84), (236, 0.98),
                (260, 0.88), (284, 0.83), (306, 0.98), (330, 0.93),
                (346, 0.85), (6, 0.99), (27, 0.94), (50, 0.81),
                (76, 0.97), (100, 1.01), (124, 0.89), (147, 0.80),
                (166, 0.95),
            ],
        },
    ]
    tracks: dict[str, Track] = {}
    for s in specs:
        pts = _polar_points(s["rx"], s["ry"], s["cx"], s["cy"], s["spec"])
        tracks[s["id"]] = Track(
            id=s["id"],
            name=s["name"],
            tagline=s["tagline"],
            location=s["location"],
            theme=s["theme"],
            difficulty=s["difficulty"],
            world=s["world"],
            control_points=pts,
        )
    return tracks


TRACK_CATALOG: dict[str, Track] = _build_tracks()
DEFAULT_TRACK_ID = "neon-harbor"


def get_track(track_id: str | None) -> Track:
    """Return a track by id, falling back to the default layout."""
    return TRACK_CATALOG.get(track_id or "", TRACK_CATALOG[DEFAULT_TRACK_ID])


def list_tracks() -> list[Track]:
    return list(TRACK_CATALOG.values())
