import pytest

from routing.domain.evaluation import RouteStats, checkpoint_distances, coverage, recommend, route_stats
from routing.domain.geo import METERS_PER_MILE as MI
from routing.domain.risk import Risk


def miles(ds):
    return [round(d / MI, 3) for d in ds]


@pytest.mark.parametrize(
    ("total_mi", "interval", "expected"),
    [
        (100, 25, [0, 25, 50, 75, 100]),
        (110, 25, [0, 25, 50, 75, 100, 110]),
        (100.3, 25, [0, 25, 50, 75, 100.3]),  # a sample within ½ mi of the destination snaps to it
        (8, 10, [0, 8]),
        (120, 50, [0, 50, 100, 120]),
    ],
)
def test_checkpoint_distances(total_mi, interval, expected):
    assert miles(checkpoint_distances(total_mi * MI, interval)) == expected


def test_coverage_sums_to_route_length_for_every_interval():
    for interval in (10, 25, 50):
        ds = checkpoint_distances(437.7 * MI, interval)
        assert sum(coverage(ds)) == pytest.approx(437.7 * MI)


def test_coverage_is_midpoint_rule():
    assert miles(coverage([0, 25 * MI, 50 * MI, 60 * MI])) == [12.5, 25, 17.5, 5]


def test_route_stats_weights_by_miles():
    s = route_stats([Risk.LOW, Risk.HIGH, Risk.LOW], [10 * MI, 20 * MI, 10 * MI], total_s=3600)
    assert s.miles_by_level[Risk.HIGH] == pytest.approx(20)
    assert s.avg_risk == pytest.approx(1.0)  # (0*20 + 2*20) / 40
    assert s.max_level == Risk.HIGH


def stats(no_travel=0.0, severe=0.0, high=0.0, avg=0.0, hours=10.0):
    m = {r: 0.0 for r in Risk}
    m[Risk.NO_TRAVEL], m[Risk.SEVERE], m[Risk.HIGH] = no_travel, severe, high
    return RouteStats(miles_by_level=m, avg_risk=avg, max_level=Risk.LOW, total_s=hours * 3600)


NAMES = ["A", "B", "C"]


def test_fewest_severe_miles_beats_everything_else():
    rec = recommend([stats(severe=10, hours=5), stats(severe=0, high=300, avg=2, hours=20)], NAMES[:2])
    assert rec.best_index == 1
    assert "fewer Severe miles" in rec.reasons[0]


def test_no_travel_miles_rank_before_severe():
    rec = recommend([stats(no_travel=5), stats(severe=400)], NAMES[:2])
    assert rec.best_index == 1


def test_high_miles_break_severe_ties():
    rec = recommend([stats(severe=10, high=50), stats(severe=10, high=20)], NAMES[:2])
    assert rec.best_index == 1


def test_average_risk_breaks_high_ties():
    rec = recommend([stats(high=20, avg=0.9), stats(high=20, avg=0.4)], NAMES[:2])
    assert rec.best_index == 1
    assert "lower average risk" in rec.reasons[0]


def test_travel_time_is_the_last_tiebreaker():
    rec = recommend([stats(hours=12), stats(hours=11), stats(hours=13)], NAMES)
    assert rec.order == [1, 0, 2]
    assert "faster" in rec.reasons[0]


def test_float_noise_does_not_override_travel_time():
    rec = recommend([stats(high=20.0001, hours=10), stats(high=20.0, hours=12)], NAMES[:2])
    assert rec.best_index == 0


def test_warning_when_no_safe_route_exists():
    rec = recommend([stats(no_travel=3), stats(no_travel=8)], NAMES[:2])
    assert rec.warning and "No-Travel" in rec.warning
    assert recommend([stats(), stats()], NAMES[:2]).warning is None


def test_routes_losing_for_the_same_reason_share_one_sentence():
    rec = recommend([stats(avg=0.02), stats(avg=0.10), stats(avg=0.10)], NAMES)
    assert rec.reasons == ["A: same No-Travel/Severe/High miles as B and C, but lower average risk (0.02 vs 0.10)."]


def test_different_reasons_stay_separate():
    rec = recommend([stats(), stats(severe=10), stats(hours=12)], NAMES)
    assert len(rec.reasons) == 2


def option(offset, **kw):
    from routing.domain.evaluation import DepartureOption

    return DepartureOption(offset_h=offset, best_index=0, stats=stats(**kw))


def test_suggests_earliest_safer_departure():
    from routing.domain.evaluation import suggest_departure

    opts = [option(0, severe=40), option(1, severe=20), option(2, severe=0, high=5), option(3, severe=0, high=5)]
    assert suggest_departure(opts).offset_h == 2


def test_no_suggestion_when_leaving_now_is_already_safest():
    from routing.domain.evaluation import suggest_departure

    assert suggest_departure([option(0), option(1, high=3), option(2)]) is None


def test_cosmetic_average_risk_gain_is_not_worth_waiting_for():
    from routing.domain.evaluation import suggest_departure

    assert suggest_departure([option(0, avg=0.12), option(5, avg=0.05)]) is None
    assert suggest_departure([option(0, avg=0.40), option(5, avg=0.05)]).offset_h == 5
