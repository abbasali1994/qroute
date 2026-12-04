"""One pooled HTTP session with retries for every upstream API.

Transient 5xx errors are retried with backoff. A 429 is retried only when the service asks for a
short wait (≤ ``MAX_RATE_LIMIT_WAIT_S``); a long ``Retry-After`` (e.g. an exhausted hourly quota)
fails fast with the service's own message instead of hanging the request for minutes.
"""

from __future__ import annotations

import time

import requests
from django.conf import settings
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

MAX_RATE_LIMIT_WAIT_S = 10


class UpstreamError(RuntimeError):
    """An external API (routing, geocoding, weather) failed or returned something unusable."""


class RateLimitedError(UpstreamError):
    """The upstream quota is exhausted for longer than we are willing to wait."""


_session: requests.Session | None = None


def session() -> requests.Session:
    global _session
    if _session is None:
        s = requests.Session()
        retry = Retry(
            total=3,
            backoff_factor=0.6,
            status_forcelist=(500, 502, 503, 504),
            allowed_methods=frozenset({"GET", "POST"}),
            # urllib3 would otherwise retry any 429 carrying Retry-After and sleep for the full
            # header value (20+ min for an hourly quota). 429s are handled in _request instead.
            respect_retry_after_header=False,
        )
        adapter = HTTPAdapter(max_retries=retry, pool_connections=8, pool_maxsize=16)
        s.mount("https://", adapter)
        s.mount("http://", adapter)
        s.headers["User-Agent"] = settings.HTTP_USER_AGENT
        _session = s
    return _session


def get_json(url: str, **kwargs):
    return _request("GET", url, **kwargs)


def post_json(url: str, payload: dict, **kwargs):
    return _request("POST", url, json=payload, **kwargs)


def _request(method: str, url: str, **kwargs):
    kwargs.setdefault("timeout", settings.HTTP_TIMEOUT_S)
    for attempt in range(3):
        try:
            resp = session().request(method, url, **kwargs)
        except requests.RequestException as exc:
            raise UpstreamError(f"{url.split('?')[0]} unreachable: {exc.__class__.__name__}") from exc
        if resp.status_code != 429:
            break
        wait = _retry_after_s(resp)
        if wait > MAX_RATE_LIMIT_WAIT_S or attempt == 2:
            raise RateLimitedError(_rate_limit_message(resp, wait))
        time.sleep(wait)
    if resp.status_code >= 400:
        raise UpstreamError(f"{url.split('?')[0]} returned HTTP {resp.status_code}: {resp.text[:200]}")
    try:
        return resp.json()
    except ValueError as exc:
        raise UpstreamError(f"{url.split('?')[0]} returned non-JSON") from exc


def _retry_after_s(resp: requests.Response) -> float:
    try:
        return max(0.0, float(resp.headers.get("Retry-After", "2")))
    except ValueError:
        return float("inf")


def _rate_limit_message(resp: requests.Response, wait_s: float) -> str:
    try:
        reason = str(resp.json().get("reason") or "")
    except ValueError:
        reason = ""
    reason = reason.split(". Please")[0].rstrip(".")  # drop the service's own "please retry" advice
    host = resp.url.split("/")[2] if resp.url else "An upstream service"
    retry = f" Try again in about {max(1, round(wait_s / 60))} min." if wait_s != float("inf") else ""
    return f"{host} is rate-limiting requests{f': {reason}' if reason else ''}.{retry}"
