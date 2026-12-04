from datetime import UTC, datetime, timedelta

from rest_framework import serializers

from .domain.evaluation import SAMPLING_INTERVALS_MI
from .domain.geo import haversine_m

MAX_LOAD_LB = 80_000
MAX_DEPARTURE_AHEAD = timedelta(days=7)
DEPARTURE_GRACE = timedelta(hours=1)


class PointSerializer(serializers.Serializer):
    lat = serializers.FloatField(min_value=-90, max_value=90)
    lon = serializers.FloatField(min_value=-180, max_value=180)
    label = serializers.CharField(required=False, allow_blank=True, max_length=300)


def validate_departure(value: datetime) -> datetime:
    now = datetime.now(UTC)
    if value < now - DEPARTURE_GRACE:
        raise serializers.ValidationError("Departure can't be in the past.")
    if value > now + MAX_DEPARTURE_AHEAD:
        raise serializers.ValidationError("Departure must be within the next 7 days (forecast range).")
    return value


class PlanRequestSerializer(serializers.Serializer):
    origin = PointSerializer()
    destination = PointSerializer()
    departure = serializers.DateTimeField(validators=[validate_departure])
    load_lb = serializers.FloatField(min_value=0, max_value=MAX_LOAD_LB)
    interval_mi = serializers.ChoiceField(choices=SAMPLING_INTERVALS_MI, default=25)
    apply_hos = serializers.BooleanField(default=True)

    def validate(self, attrs):
        o, d = attrs["origin"], attrs["destination"]
        if haversine_m((o["lat"], o["lon"]), (d["lat"], d["lon"])) < 1000:
            raise serializers.ValidationError("Origin and destination are the same place.")
        return attrs


class HeatmapRequestSerializer(serializers.Serializer):
    departure = serializers.DateTimeField(validators=[validate_departure])
    load_lb = serializers.FloatField(min_value=0, max_value=MAX_LOAD_LB)
    routes = serializers.ListField(
        child=serializers.ListField(
            child=serializers.ListField(child=serializers.FloatField(), min_length=2, max_length=2),
            min_length=2,
            max_length=20_000,
        ),
        min_length=1,
        max_length=3,
        help_text="Route geometries as [[lon, lat], …] (as returned by /api/plan).",
    )
