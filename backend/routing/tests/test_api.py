import json
import struct
from datetime import UTC, datetime, timedelta

import pytest
from rest_framework.test import APIClient

from routing.domain.geo import METERS_PER_MILE, offset_point
from routing.domain.timeline import build_route
from routing.providers.weather import HourlySeries
from routing.services import heatmap, planner

ORIGIN, DEST = (35.0, -100.0), (35.0, -96.0)


def fake_route(name: str, miles: float):
    n = 100
    step = miles * METERS_PER_MILE / n
    coords = [offset_point(ORIGIN, 90, i * step) for i in range(n + 1)]
    return build_route(coords, [step / 26.8] * n, name, "fake", apply_hos=True)


def calm_except_far_east(points, start, hours):
    """60 mph wind east of -97.5° → a No-Travel stretch on the longest route only."""
    out = []
    for _lat, lon in points:
        wind = 60.0 if lon > -97.5 else 5.0
        out.append(HourlySeries(start, (wind,) * hours, (wind,) * hours, (0.0,) * hours, (0.0,) * hours, (0,) * hours))
    return out


@pytest.fixture
def stub_providers(monkeypatch):
    routes = [fake_route("via I 1", 150), fake_route("via I 2", 120), fake_route("via I 3", 200)]
    monkeypatch.setattr(planner.routers, "three_routes", lambda *a, **k: routes)
    monkeypatch.setattr(planner.weather, "hourly_series", calm_except_far_east)
    monkeypatch.setattr(heatmap.weather, "hourly_series", calm_except_far_east)


def body(**overrides):
    payload = {
        "origin": {"lat": ORIGIN[0], "lon": ORIGIN[1], "label": "A"},
        "destination": {"lat": DEST[0], "lon": DEST[1], "label": "B"},
        "departure": (datetime.now(UTC) + timedelta(hours=1)).isoformat(),
        "load_lb": 20_000,
        "interval_mi": 25,
    }
    payload.update(overrides)
    return payload


def test_plan_returns_three_ranked_routes(stub_providers):
    res = APIClient().post("/api/plan", body(), format="json")
    assert res.status_code == 200, res.content
    data = res.json()
    assert len(data["routes"]) == 3
    assert sorted(r["rank"] for r in data["routes"]) == [1, 2, 3]
    # Route C (200 mi) reaches the 60 mph zone → No Travel miles → can't be recommended.
    c = next(r for r in data["routes"] if r["id"] == "C")
    assert c["stats"]["miles_by_level"]["no_travel"] > 0
    assert data["recommendation"]["route_id"] == "B"  # risk-free and fastest
    cp = data["routes"][0]["checkpoints"][1]
    assert cp["mile"] == 25 and {"eta", "wind_mph", "rain_in_hr", "snow_in_hr", "level"} <= cp.keys()


def test_sampling_interval_changes_checkpoint_count(stub_providers):
    counts = {}
    for interval in (10, 25, 50):
        data = APIClient().post("/api/plan", body(interval_mi=interval), format="json").json()
        counts[interval] = len(data["routes"][1]["checkpoints"])
    assert counts == {10: 13, 25: 6, 50: 4}  # 120-mile route incl. origin & destination


@pytest.mark.parametrize(
    "override",
    [
        {"interval_mi": 15},
        {"load_lb": -1},
        {"load_lb": 90_000},
        {"departure": (datetime.now(UTC) - timedelta(days=1)).isoformat()},
        {"departure": (datetime.now(UTC) + timedelta(days=9)).isoformat()},
        {"destination": {"lat": ORIGIN[0], "lon": ORIGIN[1]}},
    ],
)
def test_plan_validation(override):
    assert APIClient().post("/api/plan", body(**override), format="json").status_code == 400


def test_heatmap_frames(stub_providers):
    geometry = [[lon, lat] for lat, lon in fake_route("x", 150).coords]
    res = APIClient().post(
        "/api/heatmap",
        {"departure": body()["departure"], "load_lb": 20_000, "routes": [geometry]},
        format="json",
    )
    assert res.status_code == 200, res.content
    data = res.json()
    assert data["hours"] == 49
    assert len(data["series"]["score"]) == len(data["points"]) > 20
    assert all(len(row) == 49 for row in data["series"]["score"])
    assert max(max(row) for row in data["series"]["score"]) == 4.0


def test_rules_endpoint_matches_domain():
    data = APIClient().get("/api/rules").json()
    assert data["wind"]["no_travel"] == 55 and data["rain"]["moderate"] == 0.10


def storm_first_hours(points, start, hours):
    """60 mph everywhere for the first 6 forecast hours, calm afterwards."""
    wind = tuple(60.0 if h < 6 else 5.0 for h in range(hours))
    zeros = (0.0,) * hours
    return [HourlySeries(start, wind, wind, zeros, zeros, (0,) * hours) for _ in points]


def test_departure_window_suggests_waiting_out_the_storm(monkeypatch):
    routes = [fake_route("via I 1", 150), fake_route("via I 2", 120), fake_route("via I 3", 200)]
    monkeypatch.setattr(planner.routers, "three_routes", lambda *a, **k: routes)
    monkeypatch.setattr(planner.weather, "hourly_series", storm_first_hours)
    data = APIClient().post("/api/plan", body(), format="json").json()
    window = data["departure_window"]
    assert window["hours"] == 36 and len(window["options"]) == 37
    assert window["options"][0]["miles"]["no_travel"] > 0
    s = window["suggestion"]
    assert s is not None and 4 <= s["offset_h"] <= 7
    assert s["miles"]["no_travel"] == 0 and s["max_level"] == 0


def test_streamed_plan_emits_stages_then_result(stub_providers):
    res = APIClient().post("/api/plan?stream=1", body(), format="json")
    assert res["Content-Type"] == "application/x-ndjson"
    events = [json.loads(line) for line in b"".join(res.streaming_content).decode().splitlines()]
    kinds = [e.get("stage", e["type"]) for e in events]
    assert kinds == ["routing", "routes", "weather", "scoring", "result"]
    assert len(events[1]["routes"]) == 3 and events[1]["routes"][0]["geometry"]
    assert events[-1]["plan"]["recommendation"]["route_id"] == "B"


def test_streamed_plan_reports_upstream_failure_as_event(monkeypatch):
    from routing.providers.http import UpstreamError

    def fail(*a, **k):
        raise UpstreamError("routing service down")

    monkeypatch.setattr(planner.routers, "three_routes", fail)
    res = APIClient().post("/api/plan?stream=1", body(), format="json")
    last = json.loads(b"".join(res.streaming_content).decode().splitlines()[-1])
    assert last == {"type": "error", "status": 502, "detail": "routing service down"}


def test_binary_heatmap_round_trips(stub_providers):
    geometry = [[lon, lat] for lat, lon in fake_route("x", 150).coords]
    payload = {"departure": body()["departure"], "load_lb": 20_000, "routes": [geometry]}
    as_json = APIClient().post("/api/heatmap", payload, format="json").json()
    raw = APIClient().post("/api/heatmap?encoding=bin", payload, format="json").content
    assert raw[:4] == b"QRH1"
    (head_len,) = struct.unpack("<I", raw[4:8])
    header = json.loads(raw[8 : 8 + head_len])
    count, hours = header["count"], header["hours"]
    assert count == len(as_json["points"])
    offset = 8 + head_len + count * 8
    scale = header["layers"][0]["scale"]
    score = raw[offset : offset + count * hours]
    for k in range(count):
        for h in range(hours):
            assert int(score[k * hours + h] / scale) == int(as_json["series"]["score"][k][h])
    assert len(raw) < len(res_json := json.dumps(as_json)) / 4, (len(raw), len(res_json))
