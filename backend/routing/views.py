import json
import logging
from collections.abc import Iterator

from django.http import HttpResponse, StreamingHttpResponse
from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from .domain.risk import rules_table
from .providers import geocoding
from .providers.http import UpstreamError
from .serializers import HeatmapRequestSerializer, PlanRequestSerializer
from .services.heatmap import corridor_heatmap, encode_binary
from .services.planner import PlanningError, TripRequest, plan_events, plan_trip

log = logging.getLogger(__name__)


@api_view(["GET"])
def health(_request: Request) -> Response:
    return Response({"ok": True})


@api_view(["GET"])
def rules(_request: Request) -> Response:
    return Response(rules_table())


@api_view(["GET"])
def geocode(request: Request) -> Response:
    query = request.query_params.get("q", "").strip()
    if len(query) < 2:
        return Response({"results": []})
    try:
        return Response({"results": geocoding.search(query[:200])})
    except UpstreamError as exc:
        return _upstream_failure(exc)


@api_view(["POST"])
def plan(request: Request) -> Response:
    s = PlanRequestSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    v = s.validated_data
    trip = TripRequest(
        origin=(v["origin"]["lat"], v["origin"]["lon"]),
        destination=(v["destination"]["lat"], v["destination"]["lon"]),
        departure=v["departure"],
        load_lb=v["load_lb"],
        interval_mi=v["interval_mi"],
        apply_hos=v["apply_hos"],
    )
    if request.query_params.get("stream") == "1":
        # NDJSON progress events (see services/planner.py); errors arrive as a final event.
        response = StreamingHttpResponse(_ndjson(plan_events(trip)), content_type="application/x-ndjson")
        response["Cache-Control"] = "no-cache"
        response["X-Accel-Buffering"] = "no"
        return response
    try:
        return Response(plan_trip(trip))
    except PlanningError as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_422_UNPROCESSABLE_ENTITY)
    except UpstreamError as exc:
        return _upstream_failure(exc)


@api_view(["POST"])
def heatmap(request: Request) -> Response:
    s = HeatmapRequestSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    v = s.validated_data
    routes = [[(lat, lon) for lon, lat in r] for r in v["routes"]]
    try:
        data = corridor_heatmap(routes, v["departure"], v["load_lb"])
    except UpstreamError as exc:
        return _upstream_failure(exc)
    if request.query_params.get("encoding") == "bin":
        return HttpResponse(encode_binary(data), content_type="application/octet-stream")
    return Response(data)


def _ndjson(events: Iterator[dict]) -> Iterator[str]:
    def line(obj: dict) -> str:
        return json.dumps(obj, separators=(",", ":")) + "\n"

    try:
        for event in events:
            yield line(event)
    except PlanningError as exc:
        yield line({"type": "error", "status": 422, "detail": str(exc)})
    except UpstreamError as exc:
        log.warning("upstream failure: %s", exc)
        yield line({"type": "error", "status": 502, "detail": str(exc)})


def _upstream_failure(exc: UpstreamError) -> Response:
    log.warning("upstream failure: %s", exc)
    return Response({"detail": str(exc)}, status=status.HTTP_502_BAD_GATEWAY)
