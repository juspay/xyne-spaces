"""
Xyne Colleague: a voice agent in every call, separate from Xyne Automatic (main.py) but built
from the same pieces. It is its own LiveKit worker (agent name XYNE_COLLEAGUE_AGENT_NAME), its
own job per call and its own participant; the backend dispatches it as a call starts
(services/liveKitService.ts dispatchColleagueForCall), like the transcription agent.

A job gets the call's E2EE key from the backend exactly as the transcription agent does
(infra/call_session.py): the backend issues it only for its own dispatch, re-encrypted by the
encryption service to this worker's pinned key (role voice-agent: AGENT_TRANSIT_* here hold the
colleague's key, not the transcription agent's) or a derived key sealed to the job's one-time key.

Run: python colleague_main.py start   (dev: python colleague_main.py dev)
"""
import asyncio
import os
import ssl

import redis.asyncio as redis
from dotenv import load_dotenv
from livekit.agents import AutoSubscribe, JobContext, JobProcess, JobRequest, WorkerOptions, cli
from livekit.plugins import silero

# The transcription agent's .env (LiveKit, backend, Redis, MING_*); COLLEAGUE_ENV_FILE picks another file.
load_dotenv(os.getenv("COLLEAGUE_ENV_FILE", ".env"))

from colleague import prompts  # noqa: E402  (after the env is loaded)
from colleague.claw import Backend  # noqa: E402
from colleague.session import ColleagueSession  # noqa: E402
from config.logging import get_logger, set_call_id  # noqa: E402
from infra.call_session import CallSessionError, fetch_call_session  # noqa: E402

logger = get_logger(__name__)

AGENT_NAME = os.getenv("XYNE_COLLEAGUE_AGENT_NAME", "xyne-colleague")
# A pause this long ends the controller's turn.
TURN_SILENCE_SECONDS = float(os.getenv("COLLEAGUE_TURN_SILENCE_SECONDS", "0.9"))


def prewarm(proc: JobProcess) -> None:
    proc.userdata["vad"] = silero.VAD.load(min_silence_duration=TURN_SILENCE_SECONDS)


async def accept(req: JobRequest) -> None:
    # agent-voice-*: an agent, but never the transcription agent (backend livekitParticipants.ts,
    # dashboard utils/livekitAgent.ts).
    await req.accept(name="Xyne Colleague", identity=f"agent-voice-colleague-{req.job.id}")


def _memory() -> "redis.Redis | None":
    host = os.getenv("REDIS_HOST")
    if not host:
        return None
    # TLS without verification, as main.py: Memorystore's server CA isn't in the image's trust store.
    return redis.Redis(host=host, port=int(os.getenv("REDIS_PORT", "6379")), password=os.getenv("REDIS_PASSWORD") or None,
                       ssl=os.getenv("REDIS_TLS", "").lower() == "true", ssl_cert_reqs=ssl.CERT_NONE, decode_responses=True)


async def entrypoint(ctx: JobContext) -> None:
    call_id = ctx.room.name
    set_call_id(call_id)
    backend_url, api_key = os.getenv("BACKEND_URL", "http://localhost:3001"), os.getenv("TRANSCRIPTION_AGENT_API_KEY", "")
    backend = Backend(backend_url, api_key, call_id)
    loading = asyncio.create_task(prompts.load(backend.config))   # alongside the session and the join
    try:
        call = await fetch_call_session(backend_url, api_key, call_id, ctx.job.dispatch_id)
    except CallSessionError as e:
        logger.error(f"colleague_no_call_session | error={e}")  # never join without the backend's go-ahead
        loading.cancel()
        await backend.close()
        return
    try:
        await ctx.connect(encryption=call.encryption_options(), auto_subscribe=AutoSubscribe.SUBSCRIBE_NONE)
    except BaseException:
        loading.cancel()
        await backend.close()
        raise
    session = ColleagueSession(ctx, ctx.proc.userdata["vad"], os.getenv("MING_URL", ""), os.getenv("MING_MODEL", "Ming-3.0-audio-flash-NVFP4"),
                               os.getenv("MING_VOICE") or None, _memory(), backend, await loading)
    await session.start()


if __name__ == "__main__":
    if not os.getenv("MING_URL"):
        logger.warning("colleague_config | MING_URL is not set: the colleague can join calls but cannot hear or speak")
    cli.run_app(WorkerOptions(
        entrypoint_fnc=entrypoint,
        prewarm_fnc=prewarm,
        request_fnc=accept,
        agent_name=AGENT_NAME,
        port=int(os.getenv("COLLEAGUE_HEALTH_PORT", "8081")),  # the worker's health endpoint
        # Opens the colleague's transit key once in the forkserver; job processes inherit it.
        preload_modules=["infra.agent_transit_preload"],
    ))
