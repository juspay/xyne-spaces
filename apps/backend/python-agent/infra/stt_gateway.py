"""STT through the gateway: the agent holds no STT key.

The agent reaches the gateway at its own STT_GATEWAY_URL. The backend sends the tickets (in
/session for a call, in X-Xyne-Stt-Tickets for a REST job); the agent sends a provider's ticket
where its key used to go. Never log a ticket.
"""
import base64
import json
from dataclasses import dataclass, field
from typing import Mapping, Optional
from urllib.parse import urlparse

from config.logging import get_logger

logger = get_logger(__name__)

TICKETS_HEADER = "X-Xyne-Stt-Tickets"
# gRPC metadata the gateway reads (names must be lowercase in gRPC).
_TICKET_METADATA = "x-xyne-stt-ticket"
_HOST_METADATA = "x-xyne-stt-host"
_TICKET_PREFIX = "ENC:v1|tk-"


class SttGatewayError(Exception):
    """No gateway or no ticket for a provider: that STT cannot run."""


@dataclass(frozen=True)
class SttGateway:
    # http://host:port, no trailing slash.
    url: str
    # provider -> ticket
    tickets: Mapping[str, str] = field(default_factory=dict)

    def __repr__(self) -> str:  # never the tickets
        return f"SttGateway(url={self.url}, providers={sorted(self.tickets)})"

    def has(self, provider: str) -> bool:
        return provider in self.tickets

    def ticket(self, provider: str) -> str:
        t = self.tickets.get(provider)
        if not t:
            raise SttGatewayError(f"no STT ticket for {provider}")
        return t

    def http_url(self, path: str = "") -> str:
        return f"{self.url}{path}"

    @property
    def grpc_target(self) -> str:
        """host:port for h2c gRPC (the mesh's mTLS encrypts it)."""
        parsed = urlparse(self.url)
        return f"{parsed.hostname}:{parsed.port or 80}"

    @staticmethod
    def create(url: Optional[str], tickets: Optional[Mapping[str, object]]) -> "SttGateway":
        url = (url or "").strip().rstrip("/")
        if not url:
            raise SttGatewayError("STT_GATEWAY_URL is not configured")
        # Plain http only: the mesh's mTLS encrypts it, and the gRPC channel has no TLS of its own.
        if urlparse(url).scheme != "http":
            raise SttGatewayError("STT_GATEWAY_URL must be an http:// URL")
        clean = {
            str(p): t
            for p, t in (tickets or {}).items()
            if isinstance(t, str) and t.startswith(_TICKET_PREFIX)
        }
        return SttGateway(url=url, tickets=clean)

    @staticmethod
    def from_session_answer(url: Optional[str], answer: Mapping[str, object]) -> Optional["SttGateway"]:
        """/session's `stt.tickets`, or None when absent."""
        stt = answer.get("stt")
        if not isinstance(stt, dict) or not isinstance(stt.get("tickets"), dict):
            return None
        return SttGateway.create(url, stt["tickets"])

    @staticmethod
    def from_headers(url: Optional[str], headers: Mapping[str, str]) -> "SttGateway":
        """X-Xyne-Stt-Tickets: base64 JSON {provider: ticket}."""
        raw = headers.get(TICKETS_HEADER) or ""
        try:
            tickets = json.loads(base64.b64decode(raw).decode("utf-8")) if raw else {}
        except (ValueError, UnicodeDecodeError) as e:
            raise SttGatewayError(f"{TICKETS_HEADER} is malformed") from e
        if not isinstance(tickets, dict):
            raise SttGatewayError(f"{TICKETS_HEADER} is malformed")
        return SttGateway.create(url, tickets)

    def google_metadata(self, host: Optional[str] = None) -> tuple:
        md = [(_TICKET_METADATA, self.ticket("google"))]
        if host:
            md.append((_HOST_METADATA, host))
        return tuple(md)


def google_speech_host(location: Optional[str]) -> str:
    """Regional endpoint unless global."""
    if location and location != "global":
        return f"{location}-speech.googleapis.com"
    return "speech.googleapis.com"


def _metadata_interceptors(extra: tuple) -> list:
    """One per call shape: grpc.aio files an interceptor under its first matching shape only."""
    import grpc

    def details(d):
        metadata = list(d.metadata or []) + list(extra)
        return grpc.aio.ClientCallDetails(d.method, d.timeout, metadata, d.credentials, d.wait_for_ready)

    class _UnaryUnary(grpc.aio.UnaryUnaryClientInterceptor):
        async def intercept_unary_unary(self, continuation, client_call_details, request):
            return await continuation(details(client_call_details), request)

    class _UnaryStream(grpc.aio.UnaryStreamClientInterceptor):
        async def intercept_unary_stream(self, continuation, client_call_details, request):
            return await continuation(details(client_call_details), request)

    class _StreamUnary(grpc.aio.StreamUnaryClientInterceptor):
        async def intercept_stream_unary(self, continuation, client_call_details, request_iterator):
            return await continuation(details(client_call_details), request_iterator)

    class _StreamStream(grpc.aio.StreamStreamClientInterceptor):
        async def intercept_stream_stream(self, continuation, client_call_details, request_iterator):
            return await continuation(details(client_call_details), request_iterator)

    return [_UnaryUnary(), _UnaryStream(), _StreamUnary(), _StreamStream()]


def google_speech_client(gateway: SttGateway, location: Optional[str], version: int = 2):
    """Speech async client over h2c to the gateway, ticket and host as metadata, no Google credentials."""
    import grpc

    channel = grpc.aio.insecure_channel(
        gateway.grpc_target,
        interceptors=_metadata_interceptors(gateway.google_metadata(google_speech_host(location))),
    )
    if version == 1:
        from google.cloud.speech_v1 import SpeechAsyncClient as V1Client
        from google.cloud.speech_v1.services.speech.transports import SpeechGrpcAsyncIOTransport as V1Transport

        return V1Client(transport=V1Transport(channel=channel))
    from google.cloud.speech_v2 import SpeechAsyncClient as V2Client
    from google.cloud.speech_v2.services.speech.transports import SpeechGrpcAsyncIOTransport as V2Transport

    return V2Client(transport=V2Transport(channel=channel))


def gateway_google_stt(gateway: SttGateway, *, project: str, location: str, **kwargs):
    """livekit-plugins-google STT on google_speech_client.

    Overrides the plugin's private `_create_client`, `_location` and `_config.version`
    (livekit-plugins-google is pinned in pyproject.toml; tests/test_stt_gateway.py checks them).
    """
    from google.auth.credentials import AnonymousCredentials
    from livekit.plugins import google

    class _GatewayGoogleSTT(google.STT):
        async def _create_client(self, timeout: float):  # noqa: ARG002 - the plugin's signature
            return google_speech_client(gateway, self._location, version=self._config.version)

    # Only stops the plugin looking for ADC; nothing is sent.
    return _GatewayGoogleSTT(project=project, location=location, credentials=AnonymousCredentials(), **kwargs)
