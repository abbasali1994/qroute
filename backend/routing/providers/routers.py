"""Routing providers.

Primary: Valhalla ``truck`` costing — truck-legal roads, honours the vehicle's gross weight, and
returns up to two alternates. Fallback: OSRM (car profile; the truck speed cap in
``timeline.build_route`` makes its timing truck-realistic).

The assessment asks for exactly three options. When an engine returns fewer, ``three_routes`` asks
for detours through via-points offset either side of the fastest route's midpoint and keeps only
candidates that are genuinely different (less than ``MAX_OVERLAP`` shared road).
"""

from __future__ import annotations

import itertools
import logging
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

from django.conf import settings
from django.core.cache import cache

from ..domain.geo import (
    METERS_PER_MILE,
    LatLon,
    bearing_deg,
    cumulative_distances,
    decode_polyline,
    haversine_m,
    offset_point,
    point_at_distance,
    resample,
)
from ..domain.timeline import Route, build_route
from .http import UpstreamError, get_json, post_json

log = logging.getLogger(__name__)

ROUTE_COUNT = 3
MAX_OVERLAP = 0.85
LB_TO_METRIC_TON = 0.000453592
TRACTOR_TRAILER_TARE_LB = 35_000  # typical empty Class-8 tractor + 53' dry van

RawRoute = tuple[list[LatLon], list[float], str]  # coords, per-segment seconds, name


def three_routes(origin: LatLon, dest: LatLon, load_lb: float, apply_hos: bool) -> list[Route]:
    gross_lb = TRACTOR_TRAILER_TARE_LB + load_lb
    key = f"routes:{origin[0]:.4f},{origin[1]:.4f}:{dest[0]:.4f},{dest[1]:.4f}:{round(gross_lb, -3)}"
    raw: list[tuple[RawRoute, str]] | None = cache.get(key)
    if raw is None:
        raw = _fetch_three(origin, dest, gross_lb)
        cache.set(key, raw, 30 * 60)
    return [
        build_route(coords, durations, name=name, source=source, apply_hos=apply_hos)
        for (coords, durations, name), source in raw
    ]


def _fetch_three(origin: LatLon, dest: LatLon, gross_lb: float) -> list[tuple[RawRoute, str]]:
    engines = (
        ("valhalla", lambda vias: _valhalla(origin, dest, vias, gross_lb)),
        ("osrm", lambda vias: _osrm(origin, dest, vias)),
    )
    last_error: Exception | None = None
    for source, fetch in engines:
        try:
            routes = fetch([])
        except UpstreamError as exc:
            log.warning("%s routing failed: %s", source, exc)
            last_error = exc
            continue
        if not routes:
            continue
        kept = _dedupe(routes)
        if len(kept) < ROUTE_COUNT:
            kept = _add_detours(kept, origin, dest, fetch)
        return [(r, source) for r in kept[:ROUTE_COUNT]]
    raise UpstreamError(f"No route found between the two places ({last_error or 'no road connection'}).")


def _add_detours(kept: list[RawRoute], origin: LatLon, dest: LatLon, fetch) -> list[RawRoute]:
    coords = kept[0][0]
    cum = cumulative_distances(coords)
    mid = point_at_distance(coords, cum, cum[-1] / 2)
    heading = bearing_deg(origin, dest)
    crow = haversine_m(origin, dest)
    vias = [offset_point(mid, heading + side, crow * frac) for frac in (0.12, 0.22) for side in (90, -90)]
    with ThreadPoolExecutor(max_workers=len(vias)) as pool:
        futures = [pool.submit(fetch, [v]) for v in vias]
        for fut in futures:
            if len(kept) >= ROUTE_COUNT:
                break
            try:
                candidates = fut.result()
            except UpstreamError as exc:
                log.info("detour request failed: %s", exc)
                continue
            for cand in candidates[:1]:
                if all(_overlap(cand[0], k[0]) < MAX_OVERLAP for k in kept):
                    kept.append(cand)
    return kept


def _dedupe(routes: list[RawRoute]) -> list[RawRoute]:
    kept: list[RawRoute] = []
    for r in routes:
        if all(_overlap(r[0], k[0]) < MAX_OVERLAP for k in kept):
            kept.append(r)
    return kept


def _overlap(a: list[LatLon], b: list[LatLon], tolerance_m: float = 300.0) -> float:
    """Share of route ``a`` (sampled every ~2 km) lying within ``tolerance_m`` of route ``b``."""
    pa = resample(a, cumulative_distances(a), 2000)
    pb = resample(b, cumulative_distances(b), 250)
    grid: dict[tuple[int, int], list[LatLon]] = {}
    cell = 0.01  # ~1 km bucket so the lookup is near-linear
    for p in pb:
        grid.setdefault((int(p[0] / cell), int(p[1] / cell)), []).append(p)
    hits = 0
    for p in pa:
        ci, cj = int(p[0] / cell), int(p[1] / cell)
        near = (q for di in (-1, 0, 1) for dj in (-1, 0, 1) for q in grid.get((ci + di, cj + dj), ()))
        if any(haversine_m(p, q) <= tolerance_m for q in near):
            hits += 1
    return hits / len(pa)


# --- Valhalla ---------------------------------------------------------------------------------


def _valhalla(origin: LatLon, dest: LatLon, vias: list[LatLon], gross_lb: float) -> list[RawRoute]:
    locations = [{"lat": origin[0], "lon": origin[1]}]
    locations += [{"lat": v[0], "lon": v[1], "type": "through", "radius": 15000} for v in vias]
    locations.append({"lat": dest[0], "lon": dest[1]})
    payload = {
        "locations": locations,
        "costing": "truck",
        "costing_options": {"truck": {"weight": round(gross_lb * LB_TO_METRIC_TON, 1), "top_speed": 105}},
        "units": "kilometers",
        "directions_type": "maneuvers",
        "alternates": 0 if vias else ROUTE_COUNT - 1,
    }
    data = post_json(f"{settings.VALHALLA_URL}/route", payload)
    trips = [data["trip"]] + [a["trip"] for a in data.get("alternates", [])]
    return [_parse_valhalla_trip(t) for t in trips]


def _parse_valhalla_trip(trip: dict) -> RawRoute:
    coords: list[LatLon] = []
    durations: list[float] = []
    names: Counter[str] = Counter()
    for leg in trip["legs"]:
        shape = decode_polyline(leg["shape"], 6)
        seg_m = [haversine_m(a, b) for a, b in itertools.pairwise(shape)]
        seg_s = [0.0] * len(seg_m)
        for man in leg["maneuvers"]:
            lo, hi = man["begin_shape_index"], man["end_shape_index"]
            span = sum(seg_m[lo:hi])
            for i in range(lo, hi):  # spread the maneuver's time over its segments by length
                seg_s[i] = man["time"] * (seg_m[i] / span if span else 1 / max(1, hi - lo))
            for street in man.get("street_names", []):
                names[street] += man.get("length", 0)
        if coords:  # legs share their joining vertex
            shape = shape[1:]
        coords.extend(shape)
        durations.extend(seg_s)
    return coords, durations, _route_name(names)


# --- OSRM -------------------------------------------------------------------------------------


def _osrm(origin: LatLon, dest: LatLon, vias: list[LatLon]) -> list[RawRoute]:
    pts = [origin, *vias, dest]
    path = ";".join(f"{lon:.6f},{lat:.6f}" for lat, lon in pts)
    data = get_json(
        f"{settings.OSRM_URL}/route/v1/driving/{path}",
        params={
            "alternatives": "false" if vias else str(ROUTE_COUNT),
            "overview": "full",
            "geometries": "polyline6",
            "annotations": "duration",
            "steps": "true",
        },
    )
    if data.get("code") != "Ok":
        raise UpstreamError(f"OSRM: {data.get('message', data.get('code'))}")
    out: list[RawRoute] = []
    for r in data["routes"]:
        coords = decode_polyline(r["geometry"], 6)
        durations: list[float] = []
        names: Counter[str] = Counter()
        for leg in r["legs"]:
            durations.extend(leg["annotation"]["duration"])
            for step in leg.get("steps", []):
                label = step.get("ref") or step.get("name")
                if label:
                    names[label.split(";")[0].strip()] += step.get("distance", 0) / 1000
        if len(durations) != len(coords) - 1:  # defensive: annotation/geometry mismatch
            total = r["duration"]
            cum = cumulative_distances(coords)
            durations = [total * (b - a) / cum[-1] for a, b in itertools.pairwise(cum)] if cum[-1] else []
        out.append((coords, durations, _route_name(names)))
    return out


def _route_name(km_by_street: Counter[str]) -> str:
    """'via I 55 / I 70': the two streets carrying the most distance, highways first."""

    def is_highway(name: str) -> bool:
        return name.upper().startswith(("I ", "I-", "US ", "US-", "INTERSTATE"))

    ranked = sorted(km_by_street.items(), key=lambda kv: (not is_highway(kv[0]), -kv[1]))
    top = [name for name, km in ranked[:2] if km * 1000 > 5 * METERS_PER_MILE]
    return "via " + " / ".join(top) if top else "Local roads"
