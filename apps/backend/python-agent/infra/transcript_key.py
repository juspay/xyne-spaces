"""The storage key for one call's transcripts, as y-sweet gets its docs' keys.

After /session, the job asks the backend (POST /api/transcriptionAgent/:callId/storage-key) with
the same dispatch id and public key, so only the job that claimed the call's dispatch gets its
key. The backend relays the encryption service's answer: `wrappedKey`, stored beside each object
(`enc-wdek`), and `grant`, which only the agent's pinned transit key opens (agent_transit). One key
per call, the same for every job of the call, so a rejoin reads what an earlier job wrote. It lives
only in this process's memory. Never log it.
"""
import asyncio
from typing import Optional

import aiohttp

from config.logging import get_logger
from infra.agent_transit import AgentTransitError, agent_transit
from infra.storage_base import ObjectKey

logger = get_logger(__name__)

_MAX_ATTEMPTS = 4


class TranscriptKeyError(Exception):
    """Storage encryption is on but this job got no usable key; it must not write transcripts."""


async def fetch_transcript_key(
    backend_url: str, api_key: str, room_name: str, dispatch_id: str, job_public_key: str
) -> Optional[ObjectKey]:
    """The call's object key, or None when the backend has storage encryption off."""
    if not backend_url or not api_key:
        raise TranscriptKeyError("backend URL or API key not configured")
    if not dispatch_id or not job_public_key:
        raise TranscriptKeyError("job has no dispatch id or public key")

    url = f"{backend_url}/api/transcriptionAgent/{room_name}/storage-key"
    headers = {"x-api-key": api_key, "Content-Type": "application/json"}
    body = {"publicKey": job_public_key, "dispatchId": dispatch_id}

    last_error = "no attempt"
    for attempt in range(_MAX_ATTEMPTS):
        try:
            async with aiohttp.ClientSession() as session:
                async with session.post(
                    url, headers=headers, json=body, timeout=aiohttp.ClientTimeout(total=10)
                ) as response:
                    if response.status == 200:
                        data = await response.json()
                        if not data.get("encrypt"):
                            return None
                        wrapped_key = data["wrappedKey"]
                        transit = await asyncio.to_thread(agent_transit)  # first use: one KMS call
                        key = transit.open_call_storage_grant(room_name, data["grant"], wrapped_key, int(data["keyVersion"]))
                        return ObjectKey(key=key, wrapped_key=wrapped_key)
                    last_error = f"status={response.status}"
                    # The dispatch was claimed moments ago by /session: any 4xx is final.
                    if 400 <= response.status < 500:
                        break
        except (asyncio.TimeoutError, aiohttp.ClientError) as e:
            last_error = type(e).__name__
        except AgentTransitError as e:
            raise TranscriptKeyError(f"grant does not open: {e}") from None
        except Exception as e:  # malformed response
            raise TranscriptKeyError(f"invalid storage-key response: {type(e).__name__}") from None

        if attempt < _MAX_ATTEMPTS - 1:
            await asyncio.sleep(2 ** attempt)

    raise TranscriptKeyError(last_error)
