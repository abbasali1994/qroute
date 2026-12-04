import pytest

from routing.domain.geo import METERS_PER_MILE, offset_point
from routing.domain.risk import RAIN, SNOW, WIND, assess
from routing.services.heatmap import LAYER_SCALES, MAX_POINTS, TARGET_POINTS, _quantise_score, corridor_lattice


def line(start, bearing, miles, n=200):
    return [offset_point(start, bearing, i * miles * METERS_PER_MILE / n) for i in range(n + 1)]


@pytest.mark.parametrize("miles", [60, 400, 1200])
def test_lattice_lands_near_target_density(miles):
    routes = [line((35.0, -100.0), 90, miles), line((35.0, -100.0), 85, miles), line((35.0, -100.0), 95, miles)]
    lattice, *_ = corridor_lattice(routes)
    assert TARGET_POINTS * 0.6 <= len(lattice) <= MAX_POINTS


def test_byte_quantisation_never_changes_a_risk_level():
    scale = LAYER_SCALES["score"]
    for bands in (WIND, RAIN, SNOW):
        top = bands.no_travel * 1.3
        for i in range(2000):
            v = top * i / 1999
            score = bands.score(v)
            assert int(_quantise_score(score) / scale) == int(score), (bands.unit, v)
    for wind in range(0, 70):
        s = assess(wind, 0, 0, 45_000).score
        assert int(_quantise_score(s) / scale) == int(s)
