"""Hourly forecasts from Open-Meteo (keyless, multi-location requests, global coverage).

Units requested: wind mph, precipitation inches — the same units as the risk table, so no
conversion happens anywhere else.

Variable semantics (Open-Meteo docs):
* ``wind_speed_10m`` / ``wind_gusts_10m`` — instantaneous at the timestamp → linearly interpolated.
* ``rain`` + ``showers`` — liquid precipitation accumulated over the *preceding* hour, i.e. an
  in/hr rate for the window (H-1, H]. ``rain`` alone excludes convective showers, so both are summed.
* ``snowfall`` — snow depth accumulated over the preceding hour (in/hr), same window rule.
So a truck at 14:20 gets wind interpolated between 14:00 and 15:00, and the precipitation of the
hour ending 15:00.

Each point's series is cached on its own, so overlapping trips, a changed sampling interval or the
corridor heatmap re-use forecasts already fetched.
"""

from __future__ import annotations

import math
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timedelta

from django.conf import settings
from django.core.cache import cache

from ..domain.geo import LatLon
from .http import UpstreamError, get_json

HOURLY_VARS = "wind_speed_10m,wind_gusts_10m,rain,showers,snowfall,weather_code"
BATCH_SIZE = 100
MAX_PARALLEL = 4
CACHE_TTL_S = 20 * 60
COORD_DECIMALS = 2  # ~1 km: finer than the weather models' grids, so no information is lost


@dataclass(frozen=True)
class WeatherSample:
    wind_mph: float
    gust_mph: float
    rain_in_hr: float
    snow_in_hr: float
    weather_code: int | None
    available: bool  # False when the time is outside the forecast horizon


@dataclass(frozen=True)
class HourlySeries:
    start: datetime  # UTC, top of the hour; index i is start + i hours
    wind: tuple[float | None, ...]
    gust: tuple[float | None, ...]
    rain: tuple[float | None, ...]
    snow: tuple[float | None, ...]
    code: tuple[int | None, ...]

    def at(self, t: datetime) -> WeatherSample:
        h = (t - self.start).total_seconds() / 3600
        n = len(self.wind)
        if h < 0 or h > n - 1:
            return WeatherSample(0, 0, 0, 0, None, available=False)
        lo, hi = math.floor(h), min(math.ceil(h), n - 1)
        frac = h - lo
        bucket = hi  # precipitation of the hour ending at the next timestamp
        wind = _lerp(self.wind[lo], self.wind[hi], frac)
        gust = _lerp(self.gust[lo], self.gust[hi], frac)
        rain, snow = self.rain[bucket], self.snow[bucket]
        available = None not in (wind, rain, snow)
        return WeatherSample(
            wind_mph=wind or 0.0,
            gust_mph=gust or 0.0,
            rain_in_hr=rain or 0.0,
            snow_in_hr=snow or 0.0,
            weather_code=self.code[round(h)],
            available=available,
        )


def _lerp(a: float | None, b: float | None, t: float) -> float | None:
    if a is None or b is None:
        return a if t < 0.5 else b
    return a + (b - a) * t


def window_hours(needed_hours: float) -> int:
    """Round the window up to whole days so different trips share cache entries."""
    return 24 * max(1, math.ceil((needed_hours + 1) / 24)) + 1


def hourly_series(points: list[LatLon], start: datetime, hours: int) -> list[HourlySeries]:
    """One hourly series per input point, covering ``start`` … ``start + hours - 1``."""
    start = start.replace(minute=0, second=0, microsecond=0)
    keys = [_cache_key(p, start, hours) for p in points]
    found = cache.get_many(list(set(keys)))
    missing = list({k: p for k, p in zip(keys, points) if k not in found}.items())

    batches = [missing[i : i + BATCH_SIZE] for i in range(0, len(missing), BATCH_SIZE)]
    if batches:
        with ThreadPoolExecutor(max_workers=min(MAX_PARALLEL, len(batches))) as pool:
            # _fetch_batch writes into the cache; list() surfaces any exception raised in a worker.
            list(pool.map(lambda b: _fetch_batch([p for _, p in b], start, hours), batches))
        found = cache.get_many(list(set(keys)))
    try:
        return [found[k] for k in keys]
    except KeyError as exc:
        raise UpstreamError("Weather forecast unavailable for part of the route") from exc


def _cache_key(p: LatLon, start: datetime, hours: int) -> str:
    return f"wx:{round(p[0], COORD_DECIMALS)},{round(p[1], COORD_DECIMALS)}:{start:%Y%m%d%H}:{hours}"


def _fetch_batch(points: list[LatLon], start: datetime, hours: int) -> None:
    end = start + timedelta(hours=hours - 1)
    rounded = [(round(lat, COORD_DECIMALS), round(lon, COORD_DECIMALS)) for lat, lon in points]
    params = {
        "latitude": ",".join(str(lat) for lat, _ in rounded),
        "longitude": ",".join(str(lon) for _, lon in rounded),
        "hourly": HOURLY_VARS,
        "wind_speed_unit": "mph",
        "precipitation_unit": "inch",
        "timezone": "GMT",
        "start_hour": start.strftime("%Y-%m-%dT%H:%M"),
        "end_hour": end.strftime("%Y-%m-%dT%H:%M"),
    }
    if settings.OPEN_METEO_API_KEY:  # commercial plan: customer-api.open-meteo.com + key
        params["apikey"] = settings.OPEN_METEO_API_KEY
    data = get_json(settings.OPEN_METEO_URL, params=params)
    locations = data if isinstance(data, list) else [data]
    if len(locations) != len(points):
        raise UpstreamError("Open-Meteo returned an unexpected number of locations")
    entries = {}
    for p, loc in zip(points, locations):
        h = loc["hourly"]
        rain = [_sum(a, b) for a, b in zip(h["rain"], h["showers"])]
        entries[_cache_key(p, start, hours)] = HourlySeries(
            start=start,
            wind=tuple(h["wind_speed_10m"]),
            gust=tuple(h["wind_gusts_10m"]),
            rain=tuple(rain),
            snow=tuple(h["snowfall"]),
            code=tuple(h["weather_code"]),
        )
    cache.set_many(entries, CACHE_TTL_S)


def _sum(a: float | None, b: float | None) -> float | None:
    if a is None and b is None:
        return None
    return (a or 0.0) + (b or 0.0)
