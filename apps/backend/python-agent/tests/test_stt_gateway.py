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
        # https too: gRPC would go to port 80 without TLS.
        SttGateway.create("https://gw", {})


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


def test_a_clip_uses_azure_unless_google_or_deepgram():
    """The ticket asked for is the one of the provider that runs (neurolink and chutes clips run Azure)."""
    from types import SimpleNamespace
    from transcribe_audio_handler import _clip_provider

    def pick(voice, stt):
        return _clip_provider(SimpleNamespace(voice_input_stt_model=voice, stt_model=stt))

    assert [pick("google", "azure"), pick("", "Deepgram")] == ["google", "deepgram"]
    assert [pick("neurolink", ""), pick("", "chutes"), pick("azure", "google"), pick("", "")] == ["azure"] * 4


def test_a_call_without_a_usable_ticket_is_known_before_start():
    from modules.multi_user_transcriber import MultiUserTranscriber

    def usable(tickets, *, provider="azure", model="google", override=None):
        t = MultiUserTranscriber.__new__(MultiUserTranscriber)
        t._stt_provider, t._stt_model, t._stt_model_override = provider, model, override
        t._stt_gateway = SttGateway("http://gw:3022", {p: T for p in tickets}) if tickets is not None else None
        t._google_stt_project, t._azure_deployment, t._neurolink_model = "p", "d", "m"
        t._neurolink_fallback_logged = t._stt_fallback_logged = False
        return t._has_usable_stt()

    assert usable(["google"]) and usable(["azure"]) and usable(["deepgram"], override="deepgram")
    assert usable(["chutes"], provider="chutes")
    assert not usable(None) and not usable([]) and not usable(["chutes"]) and not usable(["google"], provider="chutes")


def test_stt_model_env_runs_unless_the_backend_overrides_it():
    from modules.multi_user_transcriber import MultiUserTranscriber

    def resolved(stt_model, override=None):
        t = MultiUserTranscriber.__new__(MultiUserTranscriber)
        t._stt_provider, t._stt_model, t._stt_model_override = "azure", stt_model, None
        t._stt_gateway = SttGateway("http://gw:3022", {p: T for p in ("google", "deepgram", "azure", "neurolink")})
        t._google_stt_project, t._azure_deployment, t._neurolink_model = "p", "d", "m"
        t.set_stt_model_override(override)
        return t._resolve_stt_model()

    assert [resolved(m) for m in ("google", "deepgram", "azure")] == ["google", "deepgram", "azure"]
    assert resolved("deepgram", "neurolink") == "neurolink"
