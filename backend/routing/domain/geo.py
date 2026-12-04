"""Small, dependency-free geometry helpers. Coordinates are (lat, lon) tuples in degrees."""

from __future__ import annotations

import bisect
import itertools
import math
from collections.abc import Sequence

EARTH_RADIUS_M = 6_371_008.8
METERS_PER_MILE = 1609.344

LatLon = tuple[float, float]


def haversine_m(a: LatLon, b: LatLon) -> float:
    lat1, lon1 = map(math.radians, a)
    lat2, lon2 = map(math.radians, b)
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(h)))


def decode_polyline(encoded: str, precision: int = 6) -> list[LatLon]:
    """Decode a Google-style encoded polyline (Valhalla uses precision 6, OSRM 5 or 6)."""
    coords: list[LatLon] = []
    index = lat = lon = 0
    factor = 10**precision
    while index < len(encoded):
        for is_lon in (False, True):
            shift = result = 0
            while True:
                byte = ord(encoded[index]) - 63
                index += 1
                result |= (byte & 0x1F) << shift
                shift += 5
                if byte < 0x20:
                    break
            delta = ~(result >> 1) if result & 1 else result >> 1
            if is_lon:
                lon += delta
            else:
                lat += delta
        coords.append((lat / factor, lon / factor))
    return coords


def cumulative_distances(coords: Sequence[LatLon]) -> list[float]:
    out = [0.0]
    for a, b in itertools.pairwise(coords):
        out.append(out[-1] + haversine_m(a, b))
    return out


def interpolate(xs: Sequence[float], ys: Sequence[float], x: float) -> float:
    """Piecewise-linear y(x) for monotonically non-decreasing xs; clamps outside the range."""
    if x <= xs[0]:
        return ys[0]
    if x >= xs[-1]:
        return ys[-1]
    i = bisect.bisect_right(xs, x)
    x0, x1 = xs[i - 1], xs[i]
    if x1 == x0:
        return ys[i]
    t = (x - x0) / (x1 - x0)
    return ys[i - 1] + t * (ys[i] - ys[i - 1])


def point_at_distance(coords: Sequence[LatLon], cum: Sequence[float], distance_m: float) -> LatLon:
    if distance_m <= 0:
        return coords[0]
    if distance_m >= cum[-1]:
        return coords[-1]
    i = bisect.bisect_right(cum, distance_m)
    seg = cum[i] - cum[i - 1]
    t = 0.0 if seg == 0 else (distance_m - cum[i - 1]) / seg
    (la0, lo0), (la1, lo1) = coords[i - 1], coords[i]
    return (la0 + t * (la1 - la0), lo0 + t * (lo1 - lo0))


def slice_by_distance(coords: Sequence[LatLon], cum: Sequence[float], start_m: float, end_m: float) -> list[LatLon]:
    """The polyline between two along-route distances (inclusive, with interpolated ends)."""
    start_m, end_m = max(0.0, start_m), min(cum[-1], end_m)
    out = [point_at_distance(coords, cum, start_m)]
    i = bisect.bisect_right(cum, start_m)
    while i < len(cum) and cum[i] < end_m:
        out.append(coords[i])
        i += 1
    out.append(point_at_distance(coords, cum, end_m))
    return out


def simplify(coords: Sequence[LatLon], tolerance_m: float) -> list[LatLon]:
    """Douglas–Peucker simplification (iterative, equirectangular projection — fine at road scale)."""
    n = len(coords)
    if n < 3:
        return list(coords)
    lat0 = math.radians(sum(c[0] for c in coords) / n)
    kx, ky = EARTH_RADIUS_M * math.cos(lat0) * math.pi / 180, EARTH_RADIUS_M * math.pi / 180
    pts = [(lon * kx, lat * ky) for lat, lon in coords]
    keep = [False] * n
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    tol2 = tolerance_m**2
    while stack:
        first, last = stack.pop()
        (ax, ay), (bx, by) = pts[first], pts[last]
        dx, dy = bx - ax, by - ay
        seg2 = dx * dx + dy * dy
        best, best_i = -1.0, -1
        for i in range(first + 1, last):
            px, py = pts[i]
            if seg2 == 0:
                d2 = (px - ax) ** 2 + (py - ay) ** 2
            else:
                t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / seg2))
                d2 = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2
            if d2 > best:
                best, best_i = d2, i
        if best > tol2:
            keep[best_i] = True
            stack.append((first, best_i))
            stack.append((best_i, last))
    return [c for c, k in zip(coords, keep) if k]


def offset_point(origin: LatLon, bearing_deg: float, distance_m: float) -> LatLon:
    lat1, lon1 = map(math.radians, origin)
    brng = math.radians(bearing_deg)
    d = distance_m / EARTH_RADIUS_M
    lat2 = math.asin(math.sin(lat1) * math.cos(d) + math.cos(lat1) * math.sin(d) * math.cos(brng))
    lon2 = lon1 + math.atan2(
        math.sin(brng) * math.sin(d) * math.cos(lat1), math.cos(d) - math.sin(lat1) * math.sin(lat2)
    )
    return (math.degrees(lat2), (math.degrees(lon2) + 540) % 360 - 180)


def bearing_deg(a: LatLon, b: LatLon) -> float:
    lat1, lon1 = map(math.radians, a)
    lat2, lon2 = map(math.radians, b)
    y = math.sin(lon2 - lon1) * math.cos(lat2)
    x = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(lon2 - lon1)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def resample(coords: Sequence[LatLon], cum: Sequence[float], step_m: float) -> list[LatLon]:
    """Points every ``step_m`` along the polyline (plus the final vertex)."""
    total = cum[-1]
    count = max(1, int(total // step_m))
    pts = [point_at_distance(coords, cum, i * step_m) for i in range(count + 1)]
    if total - count * step_m > 1:
        pts.append(coords[-1])
    return pts
