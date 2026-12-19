"""The STT gateway helper: tickets in, never out (infra/stt_gateway.py)."""
import base64
import json

import pytest

from infra.stt_gateway import SttGateway, SttGatewayError, gateway_google_stt, google_speech_host

T = "ENC:v1|tk-1|abc"


def test_session_answer_keeps_only_tickets():
    gw = SttGateway.from_session_answer("http://gw:3022/", {"stt": {"tickets": {"google": T, "deepgram": "plain-key", "azure": 5}}})
    assert gw.url == "http://gw:3022"
    assert dict(gw.tickets) == {"google": T}
    assert gw.ticket("google") == T and gw.has("google") and not gw.has("deepgram")
    with pytest.raises(SttGatewayError):
        gw.ticket("deepgram")
    assert T not in repr(gw)
    assert gw.grpc_target == "gw:3022"
    assert gw.http_url("/v1/listen") == "http://gw:3022/v1/listen"


def test_no_stt_in_answer_means_none():
    assert SttGateway.from_session_answer("http://gw:3022", {"success": True}) is None


def test_gateway_url_is_required():
    with pytest.raises(SttGatewayError):
        SttGateway.from_session_answer("", {"stt": {"tickets": {"google": T}}})
    with pytest.raises(SttGatewayError):
        SttGateway.create("ftp://gw", {})


def test_tickets_header():
    raw = base64.b64encode(json.dumps({"google": T}).encode()).decode()
    gw = SttGateway.from_headers("http://gw:3022", {"X-Xyne-Stt-Tickets": raw})
    assert (gw.url, gw.ticket("google")) == ("http://gw:3022", T)
    with pytest.raises(SttGatewayError):
        SttGateway.from_headers("http://gw:3022", {"X-Xyne-Stt-Tickets": "%%%"})
    assert not SttGateway.from_headers("http://gw:3022", {}).tickets


def test_google_plugin_internals_we_override_still_exist():
    """gateway_google_stt relies on livekit-plugins-google private names; fail loudly on upgrade."""
    from livekit.plugins import google

    assert callable(getattr(google.STT, "_create_client", None))
    stt = gateway_google_stt(SttGateway("http://gw:3022", {"google": T}), project="p", location="us")
    assert stt._location == "us" and stt._config.version in (1, 2)


def test_google_hosts():
    assert google_speech_host("us") == "us-speech.googleapis.com"
    assert google_speech_host("global") == "speech.googleapis.com"
    assert google_speech_host(None) == "speech.googleapis.com"
