"""Place search via Photon (OpenStreetMap data, keyless, built for type-ahead)."""

from __future__ import annotations

import re

from django.conf import settings
from django.core.cache import cache

from .http import get_json

_LATLON = re.compile(r"^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$")


def search(query: str, limit: int = 6) -> list[dict]:
    query = query.strip()
    if m := _LATLON.match(query):
        lat, lon = float(m[1]), float(m[2])
        if -90 <= lat <= 90 and -180 <= lon <= 180:
            return [{"label": f"{lat:.5f}, {lon:.5f}", "lat": lat, "lon": lon}]
    key = f"geo:{query.lower()}:{limit}"
    if (hit := cache.get(key)) is not None:
        return hit
    data = get_json(
        f"{settings.PHOTON_URL}/api/",
        params={"q": query, "limit": limit, "lang": "en"},
        timeout=8,
    )
    results = []
    seen = set()
    for f in data.get("features", []):
        p = f.get("properties", {})
        lon, lat = f["geometry"]["coordinates"]
        label = _label(p)
        if not label or label in seen:
            continue
        seen.add(label)
        results.append({"label": label, "lat": lat, "lon": lon})
    cache.set(key, results, 24 * 3600)
    return results


def _label(p: dict) -> str:
    street = " ".join(x for x in (p.get("housenumber"), p.get("street")) if x)
    parts = [
        p.get("name"),
        street,
        p.get("city") if p.get("city") != p.get("name") else None,
        p.get("state"),
        p.get("countrycode"),
    ]
    out: list[str] = []
    for part in parts:
        if part and part not in out:
            out.append(part)
    return ", ".join(out)
