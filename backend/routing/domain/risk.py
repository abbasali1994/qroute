"""Weather risk classification — the assessment's risk table and load rules, as pure functions.

Boundary interpretation (the table's ranges share endpoints, e.g. Rain "0.10–0.25" and "0.25–0.50"):

* Wind:   Low <25 · Moderate [25,35) · High [35,45) · Severe [45,55) · No Travel ≥55   (mph)
* Rain:   Low <0.10 · Moderate [0.10,0.25) · High [0.25,0.50) · Severe [0.50,1.00] · No Travel >1.00 (in/hr)
* Snow:   Low <0.5 · Moderate [0.5,1.0) · High [1.0,2.0) · Severe [2.0,3.0] · No Travel >3.0     (in/hr)

A shared endpoint belongs to the *higher* band (the conservative choice), except the No Travel
threshold for rain/snow, which the table states as strictly greater-than (">1.00", ">3.0").
Wind's "<25" / "≥55" make its edges explicit and consistent with this rule.

The checkpoint level is the worst of wind (after load rules), rain and snow.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import IntEnum


class Risk(IntEnum):
    LOW = 0
    MODERATE = 1
    HIGH = 2
    SEVERE = 3
    NO_TRAVEL = 4

    @property
    def label(self) -> str:
        return _LABELS[self]

    @property
    def key(self) -> str:
        return self.name.lower()


_LABELS = {
    Risk.LOW: "Low",
    Risk.MODERATE: "Moderate",
    Risk.HIGH: "High",
    Risk.SEVERE: "Severe",
    Risk.NO_TRAVEL: "No Travel",
}


@dataclass(frozen=True)
class Bands:
    """Lower bounds of Moderate, High, Severe and No Travel for one weather variable."""

    moderate: float
    high: float
    severe: float
    no_travel: float
    no_travel_inclusive: bool  # True: value == no_travel is No Travel (wind ≥55); False: strictly >
    unit: str

    def level(self, value: float) -> Risk:
        if value > self.no_travel or (self.no_travel_inclusive and value == self.no_travel):
            return Risk.NO_TRAVEL
        if value >= self.severe:
            return Risk.SEVERE
        if value >= self.high:
            return Risk.HIGH
        if value >= self.moderate:
            return Risk.MODERATE
        return Risk.LOW

    def score(self, value: float) -> float:
        """Continuous 0–4 score whose floor equals ``level(value)``; used for the smooth heatmap."""
        level = self.level(value)
        if level == Risk.NO_TRAVEL:
            return 4.0
        edges = (0.0, self.moderate, self.high, self.severe, self.no_travel)
        lo, hi = edges[level], edges[level + 1]
        fraction = (value - lo) / (hi - lo) if hi > lo else 0.0
        return level + min(max(fraction, 0.0), 0.999)


WIND = Bands(25, 35, 45, 55, no_travel_inclusive=True, unit="mph")
RAIN = Bands(0.10, 0.25, 0.50, 1.00, no_travel_inclusive=False, unit="in/hr")
SNOW = Bands(0.5, 1.0, 2.0, 3.0, no_travel_inclusive=False, unit="in/hr")

# Load rules (wind × load weight)
HEAVY_LOAD_NO_TRAVEL_LB = 30_000  # 45–54 mph with > 30,000 lb → No Travel
HEAVY_LOAD_SEVERE_LB = 40_000  # 35–44 mph with > 40,000 lb → Severe


def wind_level_for_load(wind_mph: float, load_lb: float) -> tuple[Risk, str | None]:
    """Wind level after load rules, plus a human-readable note when a load rule escalated it."""
    base = WIND.level(wind_mph)
    if base == Risk.SEVERE and load_lb > HEAVY_LOAD_NO_TRAVEL_LB:
        return Risk.NO_TRAVEL, f"45–54 mph wind with load > {HEAVY_LOAD_NO_TRAVEL_LB:,} lb"
    if base == Risk.HIGH and load_lb > HEAVY_LOAD_SEVERE_LB:
        return Risk.SEVERE, f"35–44 mph wind with load > {HEAVY_LOAD_SEVERE_LB:,} lb"
    return base, None


@dataclass(frozen=True)
class Assessment:
    level: Risk
    score: float  # continuous 0–4, floor(score) == level
    drivers: tuple[str, ...]  # which conditions produced the level (empty when Low)


def assess(wind_mph: float, rain_in_hr: float, snow_in_hr: float, load_lb: float) -> Assessment:
    wind_risk, load_note = wind_level_for_load(wind_mph, load_lb)
    rain_risk = RAIN.level(rain_in_hr)
    snow_risk = SNOW.level(snow_in_hr)
    level = max(wind_risk, rain_risk, snow_risk)

    wind_score = float(wind_risk) if load_note else WIND.score(wind_mph)
    score = max(wind_score, RAIN.score(rain_in_hr), SNOW.score(snow_in_hr))

    drivers: list[str] = []
    if level > Risk.LOW:
        if wind_risk == level:
            drivers.append(f"Wind {wind_mph:.0f} mph" + (f" ({load_note})" if load_note else ""))
        if rain_risk == level:
            drivers.append(f"Rain {rain_in_hr:.2f} in/hr")
        if snow_risk == level:
            drivers.append(f"Snow {snow_in_hr:.2f} in/hr")
    return Assessment(level=level, score=round(score, 3), drivers=tuple(drivers))


def rules_table() -> dict:
    """The thresholds, served to the UI so the legend can never drift from the backend rules."""

    def bands(b: Bands) -> dict:
        return {
            "unit": b.unit,
            "moderate": b.moderate,
            "high": b.high,
            "severe": b.severe,
            "no_travel": b.no_travel,
            "no_travel_inclusive": b.no_travel_inclusive,
        }

    return {
        "levels": [{"value": int(r), "key": r.key, "label": r.label} for r in Risk],
        "wind": bands(WIND),
        "rain": bands(RAIN),
        "snow": bands(SNOW),
        "load_rules": [
            {"wind_mph": [55, None], "load_over_lb": 0, "level": Risk.NO_TRAVEL.key},
            {"wind_mph": [45, 55], "load_over_lb": HEAVY_LOAD_NO_TRAVEL_LB, "level": Risk.NO_TRAVEL.key},
            {"wind_mph": [35, 45], "load_over_lb": HEAVY_LOAD_SEVERE_LB, "level": Risk.SEVERE.key},
        ],
    }
