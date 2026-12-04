import pytest

from routing.domain.geo import METERS_PER_MILE, offset_point
from routing.domain.timeline import (
    HOS_BREAK_S,
    HOS_REST_S,
    build_route,
    distance_at_elapsed,
    elapsed_for_drive,
    hos_stops,
)

H = 3600


def test_short_trip_needs_no_stops():
    assert hos_stops(7.9 * H) == []
    assert hos_stops(8 * H) == []  # arriving exactly at the limit needs no break


def test_break_after_eight_hours():
    stops = hos_stops(9 * H)
    assert [(s.kind, s.drive_s / H) for s in stops] == [("break", 8)]


def test_long_haul_break_and_rest_sequence():
    stops = hos_stops(20 * H)
    assert [(s.kind, s.drive_s / H) for s in stops] == [("break", 8), ("rest", 11), ("break", 19)]


def test_elapsed_time_includes_only_stops_already_taken():
    stops = hos_stops(20 * H)
    assert elapsed_for_drive(8 * H, stops) == 8 * H  # arrives at the break point
    assert elapsed_for_drive(9 * H, stops) == 9 * H + HOS_BREAK_S
    assert elapsed_for_drive(12 * H, stops) == 12 * H + HOS_BREAK_S + HOS_REST_S


def straight_route(total_miles: float, mph: float, apply_hos=True):
    n = 200
    step = total_miles * METERS_PER_MILE / n
    coords = [offset_point((35.0, -100.0), 90, i * step) for i in range(n + 1)]
    durations = [step / (mph * 0.44704)] * n
    return build_route(coords, durations, "test", "test", apply_hos=apply_hos)


def test_truck_speed_cap():
    fast = straight_route(130, mph=90)  # engine says 90 mph; truck is capped at 65
    assert fast.drive_s == pytest.approx(2 * H, rel=1e-3)
    slow = straight_route(100, mph=50)  # slower than the cap → unchanged
    assert slow.drive_s == pytest.approx(2 * H, rel=1e-3)


def test_eta_and_inverse_position_round_trip():
    route = straight_route(1000, mph=50)  # 20 h driving → break, rest, break
    for miles in (0, 120, 400, 550, 800, 999):
        d = miles * METERS_PER_MILE
        assert distance_at_elapsed(route, route.elapsed_s_at(d)) == pytest.approx(d, abs=5)


def test_truck_waits_during_rest():
    route = straight_route(1000, mph=50)
    rest = next(s for s in route.stops if s.kind == "rest")
    arrive = elapsed_for_drive(rest.drive_s, route.stops)
    at_arrival = distance_at_elapsed(route, arrive)
    assert distance_at_elapsed(route, arrive + HOS_REST_S / 2) == pytest.approx(at_arrival)
    assert route.total_s == pytest.approx(route.drive_s + sum(s.duration_s for s in route.stops))


def test_hos_can_be_disabled():
    assert straight_route(1000, mph=50, apply_hos=False).stops == []
