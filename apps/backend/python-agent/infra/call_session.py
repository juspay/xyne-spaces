"""Call session fetch: the backend's go-ahead and E2EE key for one agent job.

LiveKit hands the agent a job, but the key never travels through LiveKit. Before
joining, the job asks the backend (POST /internal/transcription-agent/:callId/session)
and only joins once the backend answers. A service-issued call key comes back
encrypted by the encryption service to the agent's pinned transit key
(`encryptedKey`, see agent_transit); a derived one sealed to a one-time X25519 key
generated for this job (`sealedKey`). It lives only in this process's memory. Never log it.
"""
import asyncio
import base64
from dataclasses import dataclass
from typing import Optional

import aiohttp
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from livekit import rtc

from config.logging import get_logger
from infra.agent_transit import AgentTransit, AgentTransitError, agent_transit
from infra.stt_gateway import SttGateway, SttGatewayError
from transcription.sealed import SealedTranscriptError, TranscriptKey

logger = get_logger(__name__)

# Must match AGENT_SEAL_INFO in the backend's callEncryptionService.
_SEAL_INFO = b"xyne-agent-call-key:v1"
_MAX_ATTEMPTS = 4


class CallSessionError(Exception):
    """The backend did not give this job a usable session; the agent must not join."""


@dataclass(frozen=True)
class CallSession:
    # The call key as the clients receive it (base64 text), or None for an unencrypted call.
    call_key: Optional[str]
    # The call's transcript key (encryption service grant, relayed by the backend), or None when
    # the backend sent none: everything stored for the call is sealed with it (transcription.sealed).
    transcript_key: Optional[TranscriptKey] = None
    # The call's STT gateway and tickets; None: no STT.
    stt: Optional[SttGateway] = None

    def __repr__(self) -> str:  # keep the keys out of any accidental log line
        return f"CallSession(encrypted={self.call_key is not None}, sealed={self.transcript_key is not None}, stt={self.stt is not None})"

    def encryption_options(self) -> Optional[rtc.E2EEOptions]:
        if self.call_key is None:
            return None
        # Same derivation as the web/mobile clients: the key *string* through PBKDF2
        # with LiveKit's default salt, no ratcheting.
        return rtc.E2EEOptions(
            key_provider_options=rtc.KeyProviderOptions(
                shared_key=self.call_key.encode("utf-8"),
                ratchet_window_size=0,
            )
        )


def _open_transcript_key(room_name: str, transit: Optional[AgentTransit], data: dict) -> Optional[TranscriptKey]:
    """The transcript key from `/session`'s `transcriptKey: {wrappedKeyBase64, grant, keyVersion}`, if sent.

    A grant that doesn't open is an error, not "no key": the backend meant this call to be sealed.
    """
    grant = data.get("transcriptKey")
    if not grant:
        logger.info("e2ee: agent_transcript_key_absent | transcript=plaintext_unless_required")
        return None
    if transit is None:
        raise CallSessionError("transcript key sent but the agent transit key is not configured")
    encoded, sealed_grant, version = grant.get("wrappedKeyBase64"), grant.get("grant"), grant.get("keyVersion")
    if not isinstance(encoded, str) or not isinstance(sealed_grant, str) or not isinstance(version, int):
        raise CallSessionError("invalid transcript key in session response")
    try:
        wrapped_key = base64.b64decode(encoded, validate=True).decode("utf-8")
    except (ValueError, UnicodeDecodeError):
        raise CallSessionError("invalid transcript key in session response") from None
    try:
        key = transit.open_call_storage_grant(room_name, sealed_grant, version, wrapped_key)
    except AgentTransitError as e:  # messages carry no key material
        raise CallSessionError(f"transcript key: {e}") from None
    try:
        transcript_key = TranscriptKey(room_name, wrapped_key, key)
        logger.info(f"e2ee: agent_transcript_key_opened | key_version={version}")
        return transcript_key
    except SealedTranscriptError as e:
        raise CallSessionError(f"transcript key: {e}") from None


def _unseal(room_name: str, private_key: X25519PrivateKey, sealed: dict) -> str:
    peer = X25519PublicKey.from_public_bytes(base64.b64decode(sealed["ephemeralPublicKey"]))
    shared = private_key.exchange(peer)
    wrap_key = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=_SEAL_INFO).derive(shared)
    plaintext = AESGCM(wrap_key).decrypt(
        base64.b64decode(sealed["nonce"]),
        base64.b64decode(sealed["ciphertext"]),
        room_name.encode("utf-8"),
    )
    return plaintext.decode("utf-8")


def _stt_gateway(room_name: str, stt_gateway_url: Optional[str], data: dict) -> Optional[SttGateway]:
    try:
        gateway = SttGateway.from_session_answer(stt_gateway_url, data)
    except SttGatewayError as e:
        logger.error(f"[{room_name}] stt_gateway_unavailable | error={e}")
        return None
    if gateway is None:
        logger.warning(f"[{room_name}] stt_tickets_absent | transcription=off")
    return gateway


async def fetch_call_session(
    backend_url: str, api_key: str, room_name: str, dispatch_id: str, stt_gateway_url: Optional[str] = None,
    stt_model: Optional[str] = None,
) -> CallSession:
    """Raises CallSessionError if the backend refuses or can't be reached."""
    if not backend_url or not api_key:
        raise CallSessionError("backend URL or API key not configured")
    if not dispatch_id:
        raise CallSessionError("job has no dispatch id")

    private_key = X25519PrivateKey.generate()
    public_key = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.Raw, format=serialization.PublicFormat.Raw
    )
    # Already in memory when the forkserver preloaded it; loaded here only when it didn't.
    transit, transit_error = None, "agent transit key not configured"
    try:
        transit = await asyncio.to_thread(agent_transit)
    except AgentTransitError as e:  # messages carry no key material
        transit_error = f"agent transit key: {e}"
        logger.warning(f"[{room_name}] {transit_error}; only derived call keys can be opened")

    url = f"{backend_url}/internal/transcription-agent/{room_name}/session"
    headers = {"x-api-key": api_key, "Content-Type": "application/json"}
    # The backend gives each dispatch it created exactly one session.
    body = {"publicKey": base64.b64encode(public_key).decode("ascii"), "dispatchId": dispatch_id}
    if stt_model:
        # STT_MODEL: the provider the backend gets this call's ticket for.
        body["sttModel"] = stt_model
    if transit is not None:
        # The service encrypts to this version of our pinned key, so agents roll keys on their own.
        body["transitKeyVersion"] = transit.version

    last_error = "no attempt"
    for attempt in range(_MAX_ATTEMPTS):
        try:
            async with aiohttp.ClientSession() as session:
                async with session.post(
                    url, headers=headers, json=body, timeout=aiohttp.ClientTimeout(total=10)
                ) as response:
                    if response.status == 200:
                        data = await response.json()
                        transcript_key = _open_transcript_key(room_name, transit, data)
                        stt = _stt_gateway(room_name, stt_gateway_url, data)
                        if not data.get("encrypted"):
                            return CallSession(call_key=None, transcript_key=transcript_key, stt=stt)
                        if data.get("encryptedKey"):
                            if transit is None:
                                raise CallSessionError(transit_error)
                            return CallSession(
                                call_key=transit.open_call_key(room_name, data["encryptedKey"]),
                                transcript_key=transcript_key,
                                stt=stt,
                            )
                        return CallSession(
                            call_key=_unseal(room_name, private_key, data["sealedKey"]),
                            transcript_key=transcript_key,
                            stt=stt,
                        )
                    reason = ""
                    if response.status == 403:
                        try:
                            reason = (await response.json()).get("reason", "")
                        except Exception:  # noqa: BLE001
                            pass
                    last_error = f"status={response.status} {reason}".strip()
                    # Only an unknown dispatch is worth retrying: the backend records it right after
                    # creating it. Any other 4xx (claimed by another key, call ended) is final.
                    if 400 <= response.status < 500 and reason != "dispatch_unknown":
                        break
        except (asyncio.TimeoutError, aiohttp.ClientError) as e:
            last_error = type(e).__name__
        except CallSessionError:
            raise
        except AgentTransitError as e:  # messages carry no key material
            raise CallSessionError(f"agent transit key: {e}") from None
        except Exception as e:  # malformed response or unseal failure
            raise CallSessionError(f"invalid session response: {type(e).__name__}") from None

        if attempt < _MAX_ATTEMPTS - 1:
            await asyncio.sleep(2 ** attempt)

    raise CallSessionError(last_error)
