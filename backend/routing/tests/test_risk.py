import pytest

from routing.domain.risk import RAIN, SNOW, WIND, Risk, assess, wind_level_for_load

L, M, H, S, N = Risk.LOW, Risk.MODERATE, Risk.HIGH, Risk.SEVERE, Risk.NO_TRAVEL


@pytest.mark.parametrize(
    ("mph", "level"),
    [(0, L), (24.9, L), (25, M), (34.9, M), (35, H), (44.9, H), (45, S), (54.9, S), (55, N), (80, N)],
)
def test_wind_bands(mph, level):
    assert WIND.level(mph) == level


@pytest.mark.parametrize(
    ("inches", "level"),
    [(0, L), (0.099, L), (0.10, M), (0.249, M), (0.25, H), (0.499, H), (0.50, S), (1.00, S), (1.001, N)],
)
def test_rain_bands(inches, level):
    assert RAIN.level(inches) == level


@pytest.mark.parametrize(
    ("inches", "level"),
    [(0, L), (0.49, L), (0.5, M), (0.99, M), (1.0, H), (1.99, H), (2.0, S), (3.0, S), (3.01, N)],
)
def test_snow_bands(inches, level):
    assert SNOW.level(inches) == level


@pytest.mark.parametrize(
    ("mph", "load", "level"),
    [
        (55, 0, N),  # ≥55 mph → No Travel for any load
        (60, 10_000, N),
        (45, 30_000, S),  # 45–54 mph needs load > 30,000 lb (strictly) to become No Travel
        (45, 30_001, N),
        (54.9, 45_000, N),
        (35, 40_000, H),  # 35–44 mph needs load > 40,000 lb to become Severe
        (35, 40_001, S),
        (44.9, 35_000, H),  # between 30k and 40k: no escalation in the 35–44 band
        (30, 80_000, M),  # load rules never touch Moderate wind
    ],
)
def test_load_rules(mph, load, level):
    assert wind_level_for_load(mph, load)[0] == level


def test_worst_condition_wins_and_drivers_explain_it():
    a = assess(wind_mph=30, rain_in_hr=0.6, snow_in_hr=0, load_lb=10_000)
    assert a.level == S
    assert a.drivers == ("Rain 0.60 in/hr",)

    b = assess(wind_mph=40, rain_in_hr=0.3, snow_in_hr=0, load_lb=42_000)
    assert b.level == S
    assert "load > 40,000 lb" in b.drivers[0]


def test_calm_weather_has_no_drivers():
    assert assess(5, 0, 0, 40_000) == assess(5, 0, 0, 0)
    assert assess(5, 0, 0, 0).drivers == ()


@pytest.mark.parametrize("bands", [WIND, RAIN, SNOW])
def test_continuous_score_agrees_with_level(bands):
    top = bands.no_travel * 1.5
    for i in range(1000):
        v = top * i / 999
        assert int(bands.score(v)) == bands.level(v), v


def test_assessment_score_floor_matches_level_with_load_rules():
    for wind in range(0, 70):
        for load in (0, 35_000, 45_000):
            a = assess(wind, 0.05, 0.1, load)
            assert int(a.score) == a.level
