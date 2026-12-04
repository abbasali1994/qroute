"""Checkpoint sampling, per-route risk statistics and the route recommendation.

Miles at risk: every checkpoint "owns" the stretch of road halfway back to the previous checkpoint
and halfway on to the next one (origin and destination are checkpoints too). So with a 25-mile
interval each interior checkpoint represents 25 miles, and the per-level miles always sum to the
route length — whatever the sampling interval.

Recommendation — strict lexicographic order, as specified:
    0. fewest No-Travel miles (a route you legally/safely cannot drive is never preferred)
    1. fewest Severe miles
    2. fewest High miles
    3. lowest average risk (mile-weighted mean of level 0–4)
    4. shortest travel time (including HOS stops)
Miles compare at 0.1 mi and average risk at 0.01 so float noise can't decide a tie.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from .geo import METERS_PER_MILE
from .risk import Risk

SAMPLING_INTERVALS_MI = (10, 25, 50)
_SNAP_TO_DESTINATION_M = 0.5 * METERS_PER_MILE


def checkpoint_distances(total_m: float, interval_mi: float) -> list[float]:
    """0, interval, 2·interval, … and the destination. A sample that would land within half a
    mile of the destination is replaced by the destination itself."""
    step = interval_mi * METERS_PER_MILE
    out = [0.0]
    d = step
    while d < total_m - _SNAP_TO_DESTINATION_M:
        out.append(d)
        d += step
    if total_m > 0:
        out.append(total_m)
    return out


def coverage(distances: Sequence[float]) -> list[float]:
    """Metres of road each checkpoint represents (midpoint rule); sums to the route length."""
    n = len(distances)
    if n == 1:
        return [0.0]
    out = []
    for i, d in enumerate(distances):
        left = (d - distances[i - 1]) / 2 if i > 0 else 0.0
        right = (distances[i + 1] - d) / 2 if i < n - 1 else 0.0
        out.append(left + right)
    return out


@dataclass(frozen=True)
class RouteStats:
    miles_by_level: dict[Risk, float]
    avg_risk: float
    max_level: Risk
    total_s: float

    def sort_key(self) -> tuple:
        m = self.miles_by_level
        return (
            round(m[Risk.NO_TRAVEL], 1),
            round(m[Risk.SEVERE], 1),
            round(m[Risk.HIGH], 1),
            round(self.avg_risk, 2),
            self.total_s,
        )


def route_stats(levels: Sequence[Risk], coverage_m: Sequence[float], total_s: float) -> RouteStats:
    miles = {r: 0.0 for r in Risk}
    for level, cov in zip(levels, coverage_m):
        miles[level] += cov / METERS_PER_MILE
    total_mi = sum(miles.values())
    avg = sum(int(r) * mi for r, mi in miles.items()) / total_mi if total_mi else 0.0
    return RouteStats(
        miles_by_level=miles,
        avg_risk=avg,
        max_level=max(levels, default=Risk.LOW),
        total_s=total_s,
    )


@dataclass(frozen=True)
class Recommendation:
    best_index: int
    order: list[int]  # route indices, best first
    reasons: list[str]  # why the best route beats each other route
    warning: str | None


def recommend(stats: Sequence[RouteStats], names: Sequence[str]) -> Recommendation:
    order = sorted(range(len(stats)), key=lambda i: stats[i].sort_key())
    best = order[0]
    warning = None
    if stats[best].miles_by_level[Risk.NO_TRAVEL] > 0:
        warning = (
            "Every route crosses No-Travel conditions at the planned departure. "
            "Delay departure or reduce the load before driving."
        )
    elif stats[best].miles_by_level[Risk.SEVERE] > 0:
        warning = "The safest route still includes Severe weather. Drive with extreme caution."
    return Recommendation(
        best_index=best, order=order, reasons=_reasons(stats, names, best, order[1:]), warning=warning
    )


def _reasons(stats: Sequence[RouteStats], names: Sequence[str], best: int, others: Sequence[int]) -> list[str]:
    """One sentence per *distinct* reason; routes that lose for the identical reason share it."""
    groups: dict[tuple, list[str]] = {}
    for i in others:
        groups.setdefault(_difference(stats[best], stats[i]), []).append(names[i])
    return [_phrase(key, names[best], losers) for key, losers in groups.items()]


def _difference(best: RouteStats, other: RouteStats) -> tuple:
    """The first ranking criterion on which ``best`` beats ``other``, with the values compared."""
    for level in (Risk.NO_TRAVEL, Risk.SEVERE, Risk.HIGH):
        a, b = round(best.miles_by_level[level], 1), round(other.miles_by_level[level], 1)
        if a != b:
            return ("miles", level, a, b)
    a, b = round(best.avg_risk, 2), round(other.avg_risk, 2)
    if a != b:
        return ("avg", a, b)
    minutes = round((other.total_s - best.total_s) / 60)
    return ("time", minutes) if minutes >= 1 else ("same",)


def _phrase(key: tuple, best_name: str, losers: list[str]) -> str:
    who = " and ".join(losers)
    match key:
        case ("miles", level, a, b):
            return f"{best_name}: {b - a:.0f} fewer {level.label} miles than {who} ({a:.0f} vs {b:.0f})."
        case ("avg", a, b):
            return (
                f"{best_name}: same No-Travel/Severe/High miles as {who}, but lower average risk ({a:.2f} vs {b:.2f})."
            )
        case ("time", minutes):
            return f"{best_name}: weather risk equal to {who}, and {_fmt_minutes(minutes)} faster."
    return f"{best_name} and {who} are equivalent on risk and travel time."


def _fmt_minutes(minutes: float) -> str:
    if minutes < 60:
        return f"{minutes:.0f} min"
    return f"{int(minutes // 60)} h {int(minutes % 60):02d} min"


# --- Departure window ------------------------------------------------------------------------

MIN_AVG_RISK_GAIN = 0.1  # don't suggest waiting for a cosmetic improvement in average risk


@dataclass(frozen=True)
class DepartureOption:
    """The best route if the truck left ``offset_h`` hours after the requested departure."""

    offset_h: int
    best_index: int
    stats: RouteStats

    def risk_key(self) -> tuple:
        return self.stats.sort_key()[:4]  # everything except travel time


def suggest_departure(options: Sequence[DepartureOption]) -> DepartureOption | None:
    """The earliest departure with the lowest risk, if it is meaningfully safer than leaving now:
    fewer No-Travel/Severe/High miles, or (with those equal) average risk lower by ≥ 0.1."""
    if not options:
        return None
    now = options[0]
    best = min(options, key=lambda o: (o.risk_key(), o.offset_h))
    if best.offset_h == now.offset_h:
        return None
    b, n = best.risk_key(), now.risk_key()
    if b[:3] < n[:3] or (b[:3] == n[:3] and n[3] - b[3] >= MIN_AVG_RISK_GAIN):
        return best
    return None
