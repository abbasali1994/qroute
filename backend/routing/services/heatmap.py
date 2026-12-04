"""Weather heatmap along the trip corridor, hourly from the departure hour to +48 h.

The corridor is a lattice of forecast points within ``half_width`` of any route. Lattice spacing
adapts to trip length so a 50-mile hop and a 2,000-mile haul both stay around 300
points — dense enough to look continuous, light enough to load quickly and animate at 60 fps.

Each point carries 49 hourly values for the combined risk score (load rules included) and the raw
wind / rain / snow, so the UI can switch layer and scrub time without another request.
"""

from __future__ import annotations

import json
import math
import struct
import sys
from array import array
from datetime import UTC, datetime, timedelta

from ..domain.geo import EARTH_RADIUS_M, LatLon, cumulative_distances, resample
from ..domain.risk import assess
from ..providers import weather

HEATMAP_HOURS = 48
TARGET_POINTS = 300
MIN_SPACING_KM = 6.0
MAX_POINTS = 450
KM_PER_DEG_LAT = math.pi * EARTH_RADIUS_M / 180 / 1000
CLOSE_RADIUS_KM = 100.0  # fill gaps between alternative routes narrower than ~200 km


def corridor_heatmap(routes: list[list[LatLon]], departure: datetime, load_lb: float) -> dict:
    start = departure.astimezone(UTC).replace(minute=0, second=0, microsecond=0)
    lattice, spacing_km, dlat, dlon = corridor_lattice(routes)
    frames = HEATMAP_HOURS + 1
    hours = weather.window_hours(HEATMAP_HOURS)
    series = weather.hourly_series(lattice, start, hours)

    score, wind, rain, snow = [], [], [], []
    for s in series:
        row_score, row_wind, row_rain, row_snow = [], [], [], []
        for h in range(frames):
            sample = s.at(start + timedelta(hours=h))
            a = assess(sample.wind_mph, sample.rain_in_hr, sample.snow_in_hr, load_lb)
            row_score.append(round(a.score, 2))
            row_wind.append(round(sample.wind_mph))
            row_rain.append(round(sample.rain_in_hr, 2))
            row_snow.append(round(sample.snow_in_hr, 2))
        score.append(row_score)
        wind.append(row_wind)
        rain.append(row_rain)
        snow.append(row_snow)

    return {
        "start": start.isoformat(timespec="seconds"),
        "hours": frames,
        "spacing_km": round(spacing_km, 2),
        "spacing_deg": [round(dlat, 5), round(dlon, 5)],
        "points": [[round(lon, 4), round(lat, 4)] for lat, lon in lattice],
        "series": {"score": score, "wind": wind, "rain": rain, "snow": snow},
    }


def corridor_lattice(routes: list[list[LatLon]]) -> tuple[list[LatLon], float, float, float]:
    """Grid cells (snapped to a global lattice) whose centres lie within the corridor."""
    lengths_km = [cumulative_distances(r)[-1] / 1000 for r in routes if len(r) > 1]
    longest = max(lengths_km, default=0.0)
    half_width_km = min(max(longest * 0.04, 25.0), 60.0)
    mid_lat = sum(p[0] for r in routes for p in r) / max(1, sum(len(r) for r in routes))
    cos_lat = max(0.2, math.cos(math.radians(mid_lat)))

    def build(spacing_km: float) -> set[tuple[int, int]]:
        radius = min(6, max(2, round(CLOSE_RADIUS_KM / spacing_km)))
        return _close(_cells(routes, spacing_km, half_width_km, cos_lat), radius)

    # First guess assumes the routes don't overlap, so it is too coarse when they share road.
    # Measure the real corridor area at that spacing and re-derive the spacing from it.
    area = sum(lengths_km) * 2 * half_width_km + math.pi * half_width_km**2
    spacing = max(MIN_SPACING_KM, math.sqrt(area / TARGET_POINTS))
    cells = build(spacing)
    refined = max(MIN_SPACING_KM, math.sqrt(len(cells) * spacing**2 / TARGET_POINTS))
    if abs(refined - spacing) / spacing > 0.08:
        spacing = refined
        cells = build(spacing)
    while len(cells) > MAX_POINTS:
        spacing *= 1.1
        cells = build(spacing)
    dlat = spacing / KM_PER_DEG_LAT
    dlon = spacing / (KM_PER_DEG_LAT * cos_lat)
    lattice = [(i * dlat, j * dlon) for i, j in sorted(cells)]
    return lattice, spacing, dlat, dlon


def _cells(routes: list[list[LatLon]], spacing_km: float, half_width_km: float, cos_lat: float) -> set[tuple[int, int]]:
    dlat = spacing_km / KM_PER_DEG_LAT
    dlon = spacing_km / (KM_PER_DEG_LAT * cos_lat)
    reach = math.ceil(half_width_km / spacing_km)
    cells: set[tuple[int, int]] = set()
    for route in routes:
        if len(route) < 2:
            continue
        for lat, lon in resample(route, cumulative_distances(route), spacing_km * 500):  # every ½ cell
            ci, cj = round(lat / dlat), round(lon / dlon)
            for di in range(-reach, reach + 1):
                for dj in range(-reach, reach + 1):
                    i, j = ci + di, cj + dj
                    dy = (i * dlat - lat) * KM_PER_DEG_LAT
                    dx = (j * dlon - lon) * KM_PER_DEG_LAT * cos_lat
                    if dx * dx + dy * dy <= half_width_km**2:
                        cells.add((i, j))
    return cells


def _close(cells: set[tuple[int, int]], radius: int) -> set[tuple[int, int]]:
    """Morphological closing (dilate, then erode): fills small holes and pinches between nearby
    routes so the corridor reads as one region, without growing its outer edge."""
    disk = [
        (di, dj)
        for di in range(-radius, radius + 1)
        for dj in range(-radius, radius + 1)
        if di * di + dj * dj <= radius * radius
    ]
    dilated = {(i + di, j + dj) for i, j in cells for di, dj in disk}
    return {c for c in dilated if all((c[0] + di, c[1] + dj) in dilated for di, dj in disk)}


# --- Compact binary encoding -------------------------------------------------------------------
#
# JSON spends ~5 bytes per number; the heatmap is ~300 points × 49 hours × 4 layers. The binary form
# quantises each value to one byte (resolution well below what the map can show) and is ~10× smaller:
#
#   b"QRH1" | uint32 header length | header JSON (padded to 4 bytes)
#   | float32[count·2] points (lon, lat) | uint8[count·hours] per layer, point-major
#
# value = byte / scale. The header carries the scales, so the client never hard-codes them.

MAGIC = b"QRH1"
LAYER_SCALES = {
    "score": 63.0,  # level·63 + fraction in 1/63 steps (see _quantise_score); 4.0 → 252
    "wind": 2.0,  # 0.5 mph steps, ≤ 127.5 mph
    "rain": 100.0,  # 0.01 in/hr, ≤ 2.55 (No Travel starts at 1.0)
    "snow": 50.0,  # 0.02 in/hr, ≤ 5.1 (No Travel starts at 3.0)
}


def encode_binary(data: dict) -> bytes:
    count, hours = len(data["points"]), data["hours"]
    header = {k: data[k] for k in ("start", "hours", "spacing_km", "spacing_deg")}
    header |= {"count": count, "layers": [{"key": k, "scale": v} for k, v in LAYER_SCALES.items()]}
    head = json.dumps(header, separators=(",", ":")).encode()
    head += b" " * (-len(head) % 4)
    points = array("f", (v for p in data["points"] for v in p))
    out = [MAGIC, struct.pack("<I", len(head)), head, _little_endian(points)]
    for key, scale in LAYER_SCALES.items():
        rows = data["series"][key]
        quantise = _quantise_score if key == "score" else (lambda v, sc=scale: min(255, max(0, round(v * sc))))
        out.append(bytes(quantise(v) for row in rows for v in row))
        assert len(out[-1]) == count * hours
    return b"".join(out)


def _quantise_score(score: float) -> int:
    """Keep the level exact and quantise only the fraction within it, so decoding can never move a
    value across a level boundary (plain rounding would turn 0.997 'Low' into 1.0 'Moderate')."""
    level = min(4, int(score))
    fraction = min(62, int((score - level) * 63)) if level < 4 else 0
    return level * 63 + fraction


def _little_endian(a: array) -> bytes:
    if sys.byteorder == "big":  # pragma: no cover
        a.byteswap()
    return a.tobytes()
