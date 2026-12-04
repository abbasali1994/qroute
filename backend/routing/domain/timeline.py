"""Route timing: drive time along the route, truck speed cap, and FMCSA hours-of-service stops.

The ETA at any point along a route is:

    departure + drive_time_to(point) + duration of every HOS stop taken before reaching it

HOS model (property-carrying driver, starting with fresh clocks):
* a 30-minute break once 8 cumulative hours have been driven since the last break/rest;
* a 10-hour off-duty rest once 11 hours have been driven since the last rest (resets both clocks).
The 14-hour on-duty window is never the binding limit here (11 h driving + 0.5 h break < 14 h,
no loading time is modelled), so it is not simulated.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta

from .geo import LatLon, cumulative_distances, interpolate

TRUCK_MAX_SPEED_MPH = 65.0
MPS_PER_MPH = 0.44704

HOS_BREAK_AFTER_S = 8 * 3600
HOS_BREAK_S = 30 * 60
HOS_DRIVE_LIMIT_S = 11 * 3600
HOS_REST_S = 10 * 3600


@dataclass(frozen=True)
class Stop:
    kind: str  # "break" (30 min) | "rest" (10 h)
    drive_s: float  # cumulative driving time when the stop starts
    duration_s: float


@dataclass
class Route:
    """A routed path with per-vertex cumulative distance (m) and cumulative driving time (s)."""

    coords: list[LatLon]
    cum_m: list[float]
    cum_drive_s: list[float]
    name: str
    source: str
    stops: list[Stop] = field(default_factory=list)

    @property
    def distance_m(self) -> float:
        return self.cum_m[-1]

    @property
    def drive_s(self) -> float:
        return self.cum_drive_s[-1]

    @property
    def total_s(self) -> float:
        return self.drive_s + sum(s.duration_s for s in self.stops)

    def drive_s_at(self, distance_m: float) -> float:
        return interpolate(self.cum_m, self.cum_drive_s, distance_m)

    def distance_at_drive_s(self, drive_s: float) -> float:
        return interpolate(self.cum_drive_s, self.cum_m, drive_s)

    def elapsed_s_at(self, distance_m: float) -> float:
        """Wall-clock seconds from departure until the truck reaches ``distance_m``."""
        return elapsed_for_drive(self.drive_s_at(distance_m), self.stops)

    def eta(self, departure: datetime, distance_m: float) -> datetime:
        return departure + timedelta(seconds=self.elapsed_s_at(distance_m))


def build_route(
    coords: list[LatLon],
    segment_durations_s: list[float],
    name: str,
    source: str,
    apply_hos: bool,
    max_speed_mph: float = TRUCK_MAX_SPEED_MPH,
) -> Route:
    """Normalise provider output: cap per-segment speed at the truck limit, then add HOS stops.

    ``segment_durations_s[i]`` is the routing engine's time for coords[i] → coords[i+1].
    """
    if len(segment_durations_s) != len(coords) - 1:
        raise ValueError("need exactly one duration per polyline segment")
    cum_m = cumulative_distances(coords)
    max_mps = max_speed_mph * MPS_PER_MPH
    cum_drive = [0.0]
    for i, dur in enumerate(segment_durations_s):
        seg_m = cum_m[i + 1] - cum_m[i]
        cum_drive.append(cum_drive[-1] + max(dur, seg_m / max_mps))
    route = Route(coords=coords, cum_m=cum_m, cum_drive_s=cum_drive, name=name, source=source)
    route.stops = hos_stops(route.drive_s) if apply_hos else []
    return route


def hos_stops(total_drive_s: float) -> list[Stop]:
    stops: list[Stop] = []
    driven = since_break = since_rest = 0.0
    while True:
        step = min(HOS_BREAK_AFTER_S - since_break, HOS_DRIVE_LIMIT_S - since_rest)
        if driven + step >= total_drive_s:  # arrives before the next required stop
            return stops
        driven += step
        since_break += step
        since_rest += step
        if since_rest >= HOS_DRIVE_LIMIT_S:
            stops.append(Stop("rest", driven, HOS_REST_S))
            since_rest = since_break = 0.0
        else:
            stops.append(Stop("break", driven, HOS_BREAK_S))
            since_break = 0.0


def elapsed_for_drive(drive_s: float, stops: list[Stop]) -> float:
    """Wall-clock time to accumulate ``drive_s`` of driving. A stop beginning exactly at
    ``drive_s`` has not been taken yet: the truck *arrives* there, then stops."""
    return drive_s + sum(s.duration_s for s in stops if s.drive_s < drive_s)


def distance_at_elapsed(route: Route, elapsed_s: float) -> float:
    """Inverse of ``elapsed_s_at``: where the truck is ``elapsed_s`` after departure."""
    drive = elapsed_s
    for stop in route.stops:
        if drive <= stop.drive_s:
            break
        drive = max(stop.drive_s, drive - stop.duration_s)
    return route.distance_at_drive_s(min(drive, route.drive_s))
