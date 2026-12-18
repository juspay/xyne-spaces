"""Speech-to-text through the STT gateway: the agent holds no STT key.

Every STT call leaves through the gateway (the egress transit proxy's STT port,
STT_GATEWAY_URL, e.g. http://xyne-transit-proxy-egress:3022). The agent speaks each
provider's own protocol to it, unchanged (HTTPS, websocket, gRPC), and sends an STT
ticket where the provider's key used to go. The backend gets the tickets from the
encryption service and hands them over: for a call in the /session answer, for a REST
job in the X-Xyne-Stt-Tickets header. A ticket is sealed to the gateway's key, so to the
agent it is an opaque string; the gateway opens it and adds the real credential (or, for
Google, a token for its own Workload Identity).

Never log a ticket: it lets whoever holds it use the provider until it expires.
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
        """The gateway URL for a provider path, e.g. http_url('/v1/listen')."""
        return f"{self.url}{path}"

    @property
    def grpc_target(self) -> str:
        """host:port for a plaintext (h2c) gRPC channel; the mesh's mTLS carries it in the cluster."""
        parsed = urlparse(self.url)
        return f"{parsed.hostname}:{parsed.port or 80}"

    @staticmethod
    def create(url: Optional[str], tickets: Optional[Mapping[str, object]]) -> "SttGateway":
        url = (url or "").strip().rstrip("/")
        if not url:
            raise SttGatewayError("STT_GATEWAY_URL is not configured")
        if urlparse(url).scheme not in ("http", "https"):
            raise SttGatewayError("STT_GATEWAY_URL must be an http(s) URL")
        clean = {
            str(p): t
            for p, t in (tickets or {}).items()
            if isinstance(t, str) and t.startswith(_TICKET_PREFIX)
        }
        return SttGateway(url=url, tickets=clean)

    @staticmethod
    def from_session_answer(url: Optional[str], answer: Mapping[str, object]) -> Optional["SttGateway"]:
        """The `stt` part of the backend's /session answer, or None when it sent none."""
        stt = answer.get("stt")
        if not isinstance(stt, dict) or not isinstance(stt.get("tickets"), dict):
            return None
        return SttGateway.create(url, stt["tickets"])

    @staticmethod
    def from_headers(url: Optional[str], headers: Mapping[str, str]) -> "SttGateway":
        """The tickets a backend REST request carries: base64 JSON {provider: ticket}."""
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
    """Google's endpoint for a location: regional for a non-global one."""
    if location and location != "global":
        return f"{location}-speech.googleapis.com"
    return "speech.googleapis.com"


def _metadata_interceptors(extra: tuple) -> list:
    """One interceptor per call shape: grpc.aio files each interceptor under one shape only
    (the first it matches), so a single object would miss the streaming calls."""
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
    """A Speech async client (v2 by default) whose every call goes through the gateway.

    Plaintext gRPC to the gateway with the ticket (and the regional host) as metadata, and no
    Google credentials at all: the gateway signs in to Google as itself.
    """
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
    """livekit-plugins-google's STT, with its client built on the gateway (see google_speech_client)."""
    from google.auth.credentials import AnonymousCredentials
    from livekit.plugins import google

    class _GatewayGoogleSTT(google.STT):
        async def _create_client(self, timeout: float):  # noqa: ARG002 - the plugin's signature
            return google_speech_client(gateway, self._location, version=self._config.version)

    # AnonymousCredentials only stops the plugin looking for Application Default Credentials;
    # the client above never sends any.
    return _GatewayGoogleSTT(project=project, location=location, credentials=AnonymousCredentials(), **kwargs)
