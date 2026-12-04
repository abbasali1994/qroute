from datetime import UTC, datetime, timedelta

import pytest

from routing.domain.geo import cumulative_distances, decode_polyline, simplify, slice_by_distance
from routing.providers.weather import HourlySeries

T0 = datetime(2026, 12, 3, 12, tzinfo=UTC)


def test_decode_reference_polyline():
    # Google's documented example (precision 5)
    pts = decode_polyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@", precision=5)
    assert pts == [(38.5, -120.2), (40.7, -120.95), (43.252, -126.453)]


def test_simplify_keeps_endpoints_and_drops_collinear_points():
    line = [(0.0, i / 1000) for i in range(101)]
    assert simplify(line, 10) == [line[0], line[-1]]


def test_slice_by_distance_has_exact_ends():
    line = [(0.0, i / 100) for i in range(11)]
    cum = cumulative_distances(line)
    part = slice_by_distance(line, cum, cum[2] + 10, cum[5])
    assert cumulative_distances(part)[-1] == pytest.approx(cum[5] - cum[2] - 10, rel=1e-6)


def series():
    return HourlySeries(
        start=T0,
        wind=(10.0, 20.0, 30.0),
        gust=(15.0, 25.0, 35.0),
        rain=(0.0, 0.2, 0.6),  # hour ending 13:00 → 0.2, hour ending 14:00 → 0.6
        snow=(0.0, 0.0, 1.0),
        code=(0, 61, 63),
    )


def test_wind_is_interpolated_between_hours():
    assert series().at(T0 + timedelta(minutes=30)).wind_mph == pytest.approx(15)


def test_precipitation_uses_the_hour_bucket_containing_the_eta():
    s = series()
    assert s.at(T0 + timedelta(minutes=20)).rain_in_hr == 0.2  # 12:20 is in (12:00, 13:00]
    assert s.at(T0 + timedelta(hours=1)).rain_in_hr == 0.2  # exactly 13:00 still in that hour
    assert s.at(T0 + timedelta(hours=1, minutes=1)).rain_in_hr == 0.6


def test_outside_forecast_window_is_flagged():
    assert not series().at(T0 + timedelta(hours=5)).available
    assert series().at(T0 + timedelta(hours=1)).available
