from unittest import mock

import pytest
import requests

from routing.providers import http


def response(status: int, headers: dict | None = None, body: str = "{}") -> requests.Response:
    r = requests.Response()
    r.status_code = status
    r.headers.update(headers or {})
    r._content = body.encode()
    r.url = "https://api.open-meteo.com/v1/forecast?x=1"
    return r


def test_long_retry_after_fails_fast_with_reason():
    quota = response(429, {"Retry-After": "1271"}, '{"reason": "Hourly API request limit exceeded."}')
    with (
        mock.patch.object(http.session(), "request", return_value=quota) as req,
        mock.patch("time.sleep") as sleep,
        pytest.raises(
            http.RateLimitedError,
            match=r"rate-limiting requests: Hourly API request limit exceeded\. Try again in about 21 min",
        ),
    ):
        http.get_json("https://api.open-meteo.com/v1/forecast")
    assert req.call_count == 1
    sleep.assert_not_called()


def test_short_retry_after_is_retried():
    seq = [response(429, {"Retry-After": "1"}), response(200, body='{"ok": true}')]
    with mock.patch.object(http.session(), "request", side_effect=seq), mock.patch("time.sleep") as sleep:
        assert http.get_json("https://api.open-meteo.com/v1/forecast") == {"ok": True}
    sleep.assert_called_once_with(1.0)


def test_session_never_sleeps_on_retry_after_itself():
    assert http.session().get_adapter("https://x").max_retries.respect_retry_after_header is False
