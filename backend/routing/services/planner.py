"""Trip planning: routes → checkpoints → ETAs → forecasts at those ETAs → risk → recommendation.

``plan_events`` yields progress events as each stage finishes, so the UI can show real progress and
draw (and request the heatmap for) the routes before the weather scoring is done:

    {"type": "progress", "stage": "routing"}
    {"type": "routes", "routes": [{id, name, distance_mi, geometry}], ...}
    {"type": "progress", "stage": "weather", "points": N}
    {"type": "progress", "stage": "scoring"}
    {"type": "result", "plan": {...}}

``plan_trip`` runs the same pipeline and returns only the final plan.
"""

from __future__ import annotations

import itertools
import math
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from ..domain.evaluation import (
    DepartureOption,
    RouteStats,
    checkpoint_distances,
    coverage,
    recommend,
    route_stats,
    suggest_departure,
)
from ..domain.geo import METERS_PER_MILE, LatLon, point_at_distance, simplify, slice_by_distance
from ..domain.risk import Risk, assess
from ..domain.timeline import Route, Stop, elapsed_for_drive
from ..providers import routers, weather
from ..providers.weather import HourlySeries

ROUTE_IDS = ("A", "B", "C")
DISPLAY_TOLERANCE_M = 25.0
FORECAST_HORIZON = timedelta(days=15)
DEPARTURE_WINDOW_H = 36  # also evaluate leaving 1 … 36 h later


class PlanningError(ValueError):
    """The request is valid but cannot be planned (e.g. the trip runs past the forecast horizon)."""


@dataclass(frozen=True)
class TripRequest:
    origin: LatLon
    destination: LatLon
    departure: datetime  # timezone-aware
    load_lb: float
    interval_mi: int
    apply_hos: bool = True


@dataclass
class _Sampled:
    """One route with its checkpoints and the forecast series at each checkpoint."""

    route: Route
    distances: list[float]
    points: list[LatLon]
    coverage: list[float]
    series: list[HourlySeries]
    geometry: list[LatLon]


def plan_trip(req: TripRequest) -> dict:
    for event in plan_events(req):
        if event["type"] == "result":
            return event["plan"]
    raise RuntimeError("planner finished without a result")  # pragma: no cover


def plan_events(req: TripRequest) -> Iterator[dict]:
    yield {"type": "progress", "stage": "routing"}
    routes = routers.three_routes(req.origin, req.destination, req.load_lb, req.apply_hos)
    departure = req.departure.astimezone(UTC)
    longest_s = max(r.total_s for r in routes)

    horizon_end = datetime.now(UTC) + FORECAST_HORIZON
    latest_arrival = departure + timedelta(seconds=longest_s)
    if latest_arrival > horizon_end:
        raise PlanningError("This trip would end beyond the 15-day forecast horizon — choose an earlier departure.")
    window_h = min(DEPARTURE_WINDOW_H, math.floor((horizon_end - latest_arrival).total_seconds() / 3600))

    start = departure.replace(minute=0, second=0, microsecond=0)
    sampled = []
    for route in routes:
        distances = checkpoint_distances(route.distance_m, req.interval_mi)
        sampled.append(
            _Sampled(
                route=route,
                distances=distances,
                points=[point_at_distance(route.coords, route.cum_m, d) for d in distances],
                coverage=coverage(distances),
                series=[],
                geometry=simplify(route.coords, DISPLAY_TOLERANCE_M),
            )
        )
    yield {
        "type": "routes",
        "departure": departure.isoformat(timespec="seconds"),
        "forecast_start": start.isoformat(timespec="seconds"),
        "routes": [
            {
                "id": ROUTE_IDS[i],
                "name": s.route.name,
                "distance_mi": round(s.route.distance_m / METERS_PER_MILE, 1),
                "geometry": _lonlat(s.geometry),
            }
            for i, s in enumerate(sampled)
        ],
    }

    # One batched forecast lookup for every checkpoint, long enough to also cover later departures.
    all_points = [p for s in sampled for p in s.points]
    yield {"type": "progress", "stage": "weather", "points": len(all_points)}
    needed_h = (latest_arrival - start).total_seconds() / 3600 + window_h
    series = iter(weather.hourly_series(all_points, start, weather.window_hours(needed_h)))
    for s in sampled:
        s.series = [next(series) for _ in s.points]

    yield {"type": "progress", "stage": "scoring"}
    route_payloads, all_stats = [], []
    for idx, s in enumerate(sampled):
        checkpoints, levels = _score_checkpoints(s, departure, req.load_lb)
        stats = route_stats(levels, s.coverage, s.route.total_s)
        all_stats.append(stats)
        route_payloads.append(_route_payload(ROUTE_IDS[idx], s, departure, checkpoints, levels, stats))

    names = [f"Route {r['id']}" for r in route_payloads]
    rec = recommend(all_stats, names)
    for rank, i in enumerate(rec.order, start=1):
        route_payloads[i]["rank"] = rank
        route_payloads[i]["recommended"] = rank == 1

    yield {
        "type": "result",
        "plan": {
            "departure": departure.isoformat(timespec="seconds"),
            "load_lb": req.load_lb,
            "interval_mi": req.interval_mi,
            "apply_hos": req.apply_hos,
            "routing_source": routes[0].source,
            "forecast_start": start.isoformat(timespec="seconds"),
            "routes": route_payloads,
            "recommendation": {
                "route_id": ROUTE_IDS[rec.best_index],
                "reasons": rec.reasons,
                "warning": rec.warning,
                "criteria": [
                    "Fewest No-Travel miles",
                    "Fewest Severe miles",
                    "Fewest High miles",
                    "Lowest average risk",
                    "Shortest travel time",
                ],
            },
            "departure_window": _departure_window(sampled, departure, req.load_lb, window_h),
        },
    }


def _score_checkpoints(s: _Sampled, departure: datetime, load_lb: float) -> tuple[list[dict], list[Risk]]:
    checkpoints, levels = [], []
    for n, (d, p, cov, ser) in enumerate(zip(s.distances, s.points, s.coverage, s.series)):
        eta = s.route.eta(departure, d)
        sample = ser.at(eta)
        a = assess(sample.wind_mph, sample.rain_in_hr, sample.snow_in_hr, load_lb)
        levels.append(a.level)
        checkpoints.append(
            {
                "index": n,
                "mile": round(d / METERS_PER_MILE, 1),
                "coverage_mi": round(cov / METERS_PER_MILE, 2),
                "lat": round(p[0], 5),
                "lon": round(p[1], 5),
                "eta": eta.isoformat(timespec="seconds"),
                "elapsed_s": round(s.route.elapsed_s_at(d)),
                "wind_mph": round(sample.wind_mph, 1),
                "gust_mph": round(sample.gust_mph, 1),
                "rain_in_hr": round(sample.rain_in_hr, 3),
                "snow_in_hr": round(sample.snow_in_hr, 3),
                "weather_code": sample.weather_code,
                "forecast_available": sample.available,
                "level": int(a.level),
                "score": a.score,
                "drivers": list(a.drivers),
            }
        )
    return checkpoints, levels


def _departure_window(sampled: list[_Sampled], departure: datetime, load_lb: float, window_h: int) -> dict:
    """Re-score every route for departures 0 … window_h hours later (same routes and checkpoints,
    every ETA shifted) and pick the best route for each. Uses the forecasts already fetched."""
    # ETA offsets don't depend on the departure, so compute them once per checkpoint.
    elapsed = [[s.route.elapsed_s_at(d) for d in s.distances] for s in sampled]
    options: list[DepartureOption] = []
    for offset in range(window_h + 1):
        leave = departure + timedelta(hours=offset)
        per_route = []
        for s, secs in zip(sampled, elapsed):
            levels = []
            for ser, e in zip(s.series, secs):
                w = ser.at(leave + timedelta(seconds=e))
                levels.append(assess(w.wind_mph, w.rain_in_hr, w.snow_in_hr, load_lb).level)
            per_route.append(route_stats(levels, s.coverage, s.route.total_s))
        best = min(range(len(per_route)), key=lambda i: per_route[i].sort_key())
        options.append(DepartureOption(offset_h=offset, best_index=best, stats=per_route[best]))

    def option_payload(o: DepartureOption) -> dict:
        leave = departure + timedelta(hours=o.offset_h)
        m = o.stats.miles_by_level
        return {
            "offset_h": o.offset_h,
            "departure": leave.isoformat(timespec="seconds"),
            "arrival": (leave + timedelta(seconds=o.stats.total_s)).isoformat(timespec="seconds"),
            "route_id": ROUTE_IDS[o.best_index],
            "max_level": int(o.stats.max_level),
            "avg_risk": round(o.stats.avg_risk, 3),
            "miles": {r.key: round(m[r], 1) for r in (Risk.NO_TRAVEL, Risk.SEVERE, Risk.HIGH, Risk.MODERATE)},
        }

    suggestion = suggest_departure(options)
    return {
        "hours": window_h,
        "options": [option_payload(o) for o in options],
        "suggestion": option_payload(suggestion) if suggestion else None,
    }


def _lonlat(coords: list[LatLon]) -> list[list[float]]:
    return [[round(lon, 5), round(lat, 5)] for lat, lon in coords]


def _route_payload(
    route_id: str,
    s: _Sampled,
    departure: datetime,
    checkpoints: list[dict],
    levels: list[Risk],
    stats: RouteStats,
) -> dict:
    route = s.route
    return {
        "id": route_id,
        "name": route.name,
        "source": route.source,
        "distance_mi": round(route.distance_m / METERS_PER_MILE, 1),
        "drive_s": round(route.drive_s),
        "total_s": round(route.total_s),
        "arrival": (departure + timedelta(seconds=route.total_s)).isoformat(timespec="seconds"),
        "geometry": _lonlat(s.geometry),
        "risk_segments": _risk_segments(route, s.distances, levels),
        "track": _track(route),
        "stops": [_stop_payload(route, departure, s) for s in route.stops],
        "checkpoints": checkpoints,
        "stats": {
            "miles_by_level": {r.key: round(stats.miles_by_level[r], 1) for r in Risk},
            "avg_risk": round(stats.avg_risk, 3),
            "max_level": int(stats.max_level),
        },
    }


def _stop_payload(route: Route, departure: datetime, stop: Stop) -> dict:
    distance = route.distance_at_drive_s(stop.drive_s)
    lat, lon = point_at_distance(route.coords, route.cum_m, distance)
    return {
        "kind": stop.kind,
        "duration_s": stop.duration_s,
        "eta": (departure + timedelta(seconds=elapsed_for_drive(stop.drive_s, route.stops))).isoformat(
            timespec="seconds"
        ),
        "mile": round(distance / METERS_PER_MILE, 1),
        "lat": round(lat, 5),
        "lon": round(lon, 5),
    }


def _risk_segments(route: Route, distances: list[float], levels: list[Risk]) -> list[dict]:
    """Route geometry split at the boundaries between checkpoint coverage areas, merged by level."""
    bounds = [0.0] + [(a + b) / 2 for a, b in itertools.pairwise(distances)] + [route.distance_m]
    runs: list[tuple[float, float, Risk]] = []
    for i, level in enumerate(levels):
        if runs and runs[-1][2] == level:
            runs[-1] = (runs[-1][0], bounds[i + 1], level)
        else:
            runs.append((bounds[i], bounds[i + 1], level))
    out = []
    for start, end, level in runs:
        if end - start < 1:
            continue
        coords = simplify(slice_by_distance(route.coords, route.cum_m, start, end), DISPLAY_TOLERANCE_M)
        out.append({"level": int(level), "coords": _lonlat(coords)})
    return out


def _track(route: Route) -> list[list[float]]:
    """[lon, lat, elapsed_s] keyframes so the UI can place the truck at any time on the slider.
    Each HOS stop gets an arrive and a depart keyframe so the truck visibly waits there."""
    keyframe_m = 2 * METERS_PER_MILE
    distances = [i * keyframe_m for i in range(int(route.distance_m // keyframe_m) + 1)] + [route.distance_m]
    frames = [(d, route.elapsed_s_at(d)) for d in distances]
    for stop in route.stops:
        d = route.distance_at_drive_s(stop.drive_s)
        arrive = elapsed_for_drive(stop.drive_s, route.stops)
        frames += [(d, arrive), (d, arrive + stop.duration_s)]
    frames.sort(key=lambda f: (f[1], f[0]))
    out = []
    for d, t in frames:
        lat, lon = point_at_distance(route.coords, route.cum_m, d)
        out.append([round(lon, 5), round(lat, 5), round(t)])
    return out
