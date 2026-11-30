"""Call session fetch: the backend's go-ahead and E2EE key for one agent job.

LiveKit hands the agent a job, but the key never travels through LiveKit. Before
joining, the job asks the backend (POST /internal/transcription-agent/:callId/session)
and only joins once the backend answers. The job sends a one-time X25519 public key
that claims its dispatch. Call keys come only from the encryption service, which can't
encrypt one to the agent yet, so the backend refuses encrypted calls and the agent
doesn't join them. Never log a key.
"""
import asyncio
import base64
from dataclasses import dataclass
from typing import Optional

import aiohttp
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey
from livekit import rtc

from config.logging import get_logger

logger = get_logger(__name__)

_MAX_ATTEMPTS = 4


class CallSessionError(Exception):
    """The backend did not give this job a usable session; the agent must not join."""


@dataclass(frozen=True)
class CallSession:
    # The call key as the clients receive it (base64 text), or None for an unencrypted call.
    call_key: Optional[str]

    def __repr__(self) -> str:  # keep the key out of any accidental log line
        return f"CallSession(encrypted={self.call_key is not None})"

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


async def fetch_call_session(backend_url: str, api_key: str, room_name: str, dispatch_id: str) -> CallSession:
    """Raises CallSessionError if the backend refuses or can't be reached."""
    if not backend_url or not api_key:
        raise CallSessionError("backend URL or API key not configured")
    if not dispatch_id:
        raise CallSessionError("job has no dispatch id")

    private_key = X25519PrivateKey.generate()
    public_key = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.Raw, format=serialization.PublicFormat.Raw
    )
    url = f"{backend_url}/internal/transcription-agent/{room_name}/session"
    headers = {"x-api-key": api_key, "Content-Type": "application/json"}
    # The backend gives each dispatch it created exactly one session.
    body = {"publicKey": base64.b64encode(public_key).decode("ascii"), "dispatchId": dispatch_id}

    last_error = "no attempt"
    for attempt in range(_MAX_ATTEMPTS):
        try:
            async with aiohttp.ClientSession() as session:
                async with session.post(
                    url, headers=headers, json=body, timeout=aiohttp.ClientTimeout(total=10)
                ) as response:
                    if response.status == 200:
                        data = await response.json()
                        if not data.get("encrypted"):
                            return CallSession(call_key=None)
                        raise CallSessionError("encrypted call without a key for the agent")
                    reason = ""
                    if 400 <= response.status < 500:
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
        except Exception as e:  # malformed response
            raise CallSessionError(f"invalid session response: {type(e).__name__}") from None

        if attempt < _MAX_ATTEMPTS - 1:
            await asyncio.sleep(2 ** attempt)

    raise CallSessionError(last_error)
