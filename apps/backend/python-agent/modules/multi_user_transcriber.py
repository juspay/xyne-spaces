"""
MultiUserTranscriber - Built-in STT with AgentSession per participant

Uses livekit-agents built-in STT with:
- silero.VAD for voice activity detection (with pre-buffering)
- openai.STT.with_azure() for Azure OpenAI Whisper transcription
- google.STT() for Google Cloud Speech-to-Text transcription
- openai.STT(use_realtime=True) for NeuroLink, which speaks the OpenAI Realtime transcription protocol
- Optional second STT run in parallel for evaluation, never shown (modules/stt_eval.py)
- LiveKit Turn Detector for contextually-aware end-of-turn detection
- One AgentSession per participant for proper audio isolation
- Retry logic for handling transient errors
- Every provider reached through the STT gateway with the call's tickets: no STT key here (infra/stt_gateway.py)
"""
import asyncio
import aiohttp
import base64
import concurrent.futures
import json
import logging
import math
import os
import time
from typing import Dict, List, Optional, Callable, Awaitable, Set, Any, AsyncIterable, AsyncGenerator
from urllib.parse import urlparse

import aiohttp

from livekit import rtc
from livekit.agents import (
    Agent,
    AgentSession,
    JobContext,
    LanguageCode,
    ModelSettings,
    StopResponse,
    llm,
    room_io,
    stt,
)
from livekit.agents import vad as agents_vad
from livekit.plugins import openai, silero, google
from livekit.plugins import deepgram
from livekit.agents.types import NOT_GIVEN
from livekit.plugins.turn_detector.multilingual import MultilingualModel

from events import EventBus
from config import get_logger
from infra.stt_gateway import SttGateway, gateway_google_stt
from modules.stt_eval import ShadowTranscriber, SttEvalCollector, find_microphone_track

logger = get_logger(__name__)

# Values accepted from room metadata `sttModel` / `sttShadowModel`
SUPPORTED_STT_MODELS = ('google', 'azure', 'deepgram', 'neurolink')
# Parallel eval STT streams one room may run at once (each speaker costs a second STT stream)
MAX_SHADOW_STREAMS = 10
# A closing session waits this long for the final its STT still owes. NeuroLink closes an
# utterance 0.7 s after audio stops and waits up to ~3 s for the corrected text.
FINAL_WAIT_SECONDS = 5.0
# Room cleanup (drain): closing sessions and parallel streams, then the final eval POST
CLOSING_WAIT_SECONDS = 8.0
EVAL_FINAL_POST_SECONDS = 4.0

def _load_turn_detector_model():
    """
    Load the multilingual turn detector model.
    Models download automatically and cache in /app/.cache/huggingface.
    
    Returns None if loading fails, allowing graceful fallback to VAD-based detection.
    """
    try:
        model = MultilingualModel()
        logger.info("✓ Turn Detector loaded - context-aware end-of-turn detection enabled")
        return model
    except RuntimeError as e:
        if "no job context found" in str(e):
            logger.info("Turn Detector will initialize when job context is available")
        else:
            logger.error(f"Failed to load Turn Detector: {e}")
        return None
    except Exception as e:
        logger.warning(f"Turn Detector unavailable: {e}. Using VAD-based detection.")
        return None

class ResilientSTT(stt.STT):
    """
    STT wrapper with retry logic for handling transient errors.
    Retries on network errors, timeouts, and other temporary failures.
    Note: For streaming, we delegate directly to the inner STT since
    retry logic for streams is complex and best handled by the underlying provider.
    """

    def __init__(
        self,
        inner_stt: stt.STT,
        max_retries: int = 3,
        base_delay: float = 1.0,
    ):
        """
        Initialize the resilient STT wrapper.
        Args:
            inner_stt: The actual STT implementation to wrap
            max_retries: Maximum number of retry attempts
            base_delay: Base delay in seconds for exponential backoff
        """
        super().__init__(
            capabilities=inner_stt.capabilities,
        )
        self._inner_stt = inner_stt
        self._max_retries = max_retries
        self._base_delay = base_delay
    
    def stream(self, *, language=None, conn_options=None):
        """
        Delegate streaming directly to the inner STT.
        The inner STT (Google/Azure) handles its own reconnection logic.
        """
        if language is not None:
            return self._inner_stt.stream(language=language, conn_options=conn_options)
        else:
            return self._inner_stt.stream(conn_options=conn_options)
    
    async def _recognize_impl(
        self,
        buffer,
        *,
        language=None,
        conn_options=None,
    ) -> stt.SpeechEvent:
        """
        Recognize speech with retry on transient errors.
        """
        last_error = None
        
        for attempt in range(self._max_retries):
            try:
                return await self._inner_stt._recognize_impl(
                    buffer, 
                    language=language,
                    conn_options=conn_options,
                )
            except Exception as e:
                last_error = e
                error_str = str(e)
                
                # Don't retry on certain errors (e.g., authentication, invalid input)
                if any(err in error_str.lower() for err in ["unauthorized", "invalid", "authentication"]):
                    logger.error(f"STT_RECOGNITION_FAILED_NON_RETRYABLE | error={e}, error_type=auth")
                    raise
                
                # For other errors (network, timeout, temporary), retry
                if attempt < self._max_retries - 1:
                    delay = self._base_delay * (2 ** attempt)  # Exponential backoff
                    logger.warning(
                        f"STT_RECOGNITION_RETRY | attempt={attempt + 1}, total_attempts={self._max_retries}, "
                        f"error={e}, next_retry_delay={delay:.1f}s"
                    )
                    await asyncio.sleep(delay)
                else:
                    logger.error(f"STT_RECOGNITION_ALL_RETRIES_FAILED | attempts={self._max_retries}, last_error={e}")
        
        # All retries exhausted
        raise last_error
class ChuteSTT(stt.STT):
    """
    Custom STT implementation for Chutes.ai Whisper API.
    
    Chutes.ai uses a non-OpenAI-compatible API:
    - POST JSON with audio_b64 to /transcribe
    - Returns JSON with text, language, segments, etc.
    """

    def __init__(
        self,
        *,
        api_key: str,
        base_url: str = "https://chutes-whisper-large-v3.chutes.ai",
        language: Optional[str] = None,
    ):
        super().__init__(
            capabilities=stt.STTCapabilities(
                streaming=False,
                interim_results=False,
            ),
        )
        self._api_key = api_key
        self._base_url = base_url.rstrip("/")
        self._language = language
        self._session: Optional[aiohttp.ClientSession] = None

    def _get_session(self) -> aiohttp.ClientSession:
        if self._session is None or self._session.closed:
            self._session = aiohttp.ClientSession()
        return self._session

    async def _recognize_impl(
        self,
        buffer,
        *,
        language=None,
        conn_options=None,
    ) -> stt.SpeechEvent:
        """
        Send audio to Chutes.ai Whisper API and return a SpeechEvent.
        Uses rtc.combine_audio_frames().to_wav_bytes()
        """
        # Convert audio frames to WAV bytes using LiveKit's built-in utilities
        wav_data = rtc.combine_audio_frames(buffer).to_wav_bytes()
        audio_b64 = base64.b64encode(wav_data).decode("ascii")

        payload = {"audio_b64": audio_b64}
        lang = language or self._language
        if lang:
            payload["language"] = lang

        headers = {
            "Authorization": f"Bearer {self._api_key}",
            "Content-Type": "application/json",
        }

        session = self._get_session()
        url = f"{self._base_url}/transcribe"

        #logger.info(f"Sending STT request directly to Chutes.ai Whisper API for {len(audio_b64)} chars of audio...")

        async with session.post(url, json=payload, headers=headers) as resp:
            if resp.status != 200:
                body = await resp.text()
                raise RuntimeError(
                    f"Chutes STT API error {resp.status}: {body[:300]}"
                )
            data = await resp.json()

        text = ""
        detected_lang = ""
        
        # Chutes.ai returns a list of segment dictionaries
        if isinstance(data, list):
            # Concatenate all segment texts
            text = " ".join(segment.get("text", "").strip() for segment in data if "text" in segment).strip()
            # If any segment has a language, use it (though segments usually don't have language, 
            # we rely on the input language if provided)
            # Just default to input language or 'en'
            detected_lang = language or self._language or "en"
        elif isinstance(data, dict):
            # Fallback just in case they change their API
            text = data.get("text", "").strip()
            detected_lang = data.get("language", language or self._language or "en")

        return stt.SpeechEvent(
            type=stt.SpeechEventType.FINAL_TRANSCRIPT,
            alternatives=[
                stt.SpeechData(
                    text=text,
                    language=LanguageCode(detected_lang),
                    confidence=1.0,
                )
            ],
        )


class ParticipantTranscriber(Agent):
    """
    Agent that handles transcription for a single participant.
    
    Uses built-in STT and emits transcription events via callback.
    """
    
    def __init__(
        self,
        *,
        participant_identity: str,
        participant_name: str,
        on_transcription: Callable[[dict], Awaitable[None]],
        call_id: str = "unknown",
        ai_enabled: bool = False,
        turn_detector=None,
        on_identified_transcription: Optional[Callable[[dict], Awaitable[None]]] = None,
        identifier: Optional[Any] = None,
        clear_dropped_interim: bool = False,
    ):
        """
        Initialize the transcriber agent.
        
        Args:
            participant_identity: The participant's identity (for backend lookup)
            participant_name: The participant's display name
            on_transcription: Async callback to emit transcription events
            call_id: Call ID for logging
            ai_enabled: Whether AI voice is enabled (affects turn detection)
            turn_detector: Pre-loaded shared turn detector model (avoids per-participant loading)
            on_identified_transcription: Optional callback for real-name identified transcript
            identifier: Optional RealtimeIdentifier for speaker lookup
            clear_dropped_interim: Clear the interim of an utterance the STT completes empty (NeuroLink)
        """
        super().__init__(
            instructions="not-needed",
            turn_detection=turn_detector,
        )
        self.participant_identity = participant_identity
        self.participant_name = participant_name
        self._on_transcription = on_transcription
        self._call_id = call_id
        self.ai_enabled = ai_enabled
        self._on_identified_transcription = on_identified_transcription
        self._identifier = identifier
        self._clear_dropped_interim = clear_dropped_interim

    async def stt_node(
        self, audio: AsyncIterable[rtc.AudioFrame], model_settings: ModelSettings
    ) -> AsyncGenerator[stt.SpeechEvent, None]:
        """NeuroLink completes an utterance it drops (noise, a phantom phrase) with an empty
        transcript. The openai plugin emits no FINAL for it, only the usage event that follows
        every completion, so LiveKit would keep the dropped interim and commit it at close.
        An empty interim in its place clears it."""
        interim_open = False
        async for ev in Agent.default.stt_node(self, audio, model_settings):
            if self._clear_dropped_interim:
                if ev.type == stt.SpeechEventType.INTERIM_TRANSCRIPT:
                    interim_open = bool(ev.alternatives and ev.alternatives[0].text.strip())
                elif ev.type == stt.SpeechEventType.FINAL_TRANSCRIPT:
                    interim_open = False
                elif ev.type == stt.SpeechEventType.RECOGNITION_USAGE and interim_open:
                    interim_open = False
                    yield stt.SpeechEvent(
                        type=stt.SpeechEventType.INTERIM_TRANSCRIPT,
                        alternatives=[stt.SpeechData(language="", text="")],
                    )
            yield ev

    async def on_user_turn_completed(
        self, 
        chat_ctx: llm.ChatContext, 
        new_message: llm.ChatMessage
    ):
        """
        Called when a user finishes speaking and transcription is complete.
        
        Args:
            chat_ctx: Chat context (not used for transcription-only)
            new_message: The transcribed message
        """
        user_transcript = new_message.text_content
        
        if not user_transcript or not user_transcript.strip():
            raise StopResponse()
        
        # Emit transcription event (same format as ear.py)
        await self._on_transcription({
            "user": self.participant_name,
            "text": user_transcript,
            "timestamp": time.time(),
            "spoken_at": time.time(),  # Built-in STT doesn't expose exact speech time
            "participant_identity": self.participant_identity,
        })

        # Emit identified transcription with real name if voiceprint match is available
        if self._on_identified_transcription is not None:
            # Wait briefly for the current turn's embedding to complete.
            # The identifier VAD fires at roughly the same time as AgentSession VAD.
            # Timeout is configurable via SPEAKER_ID_TIMEOUT_SECS env var (default 2s).
            if self._identifier is not None:
                identified_name = await self._identifier.wait_for_identification(
                    self.participant_identity
                )
            else:
                identified_name = None
            identified_name = identified_name or "Unknown"
            await self._on_identified_transcription({
                "user": identified_name,
                "text": user_transcript,
                "timestamp": time.time(),
                "spoken_at": time.time(),
                "participant_identity": self.participant_identity,
            })

        # Log transcription generated (Phase 2.1.16)
        logger.info(f"transcription_generated | participant_id={self.participant_identity}")
        
        # Stop response generation - we're only transcribing
        raise StopResponse()


class MultiUserTranscriber:
    """
    Manages transcription for multiple participants in a room.
    
    Creates one AgentSession per participant for proper audio isolation.
    Uses built-in VAD and STT for reliable speech detection and transcription.
    """
    
    def __init__(
        self,
        ctx: JobContext,
        event_bus: EventBus,
        *,
        # STT Provider Selection ('azure' or 'chutes')
        stt_provider: str = "azure",
        # The call's STT gateway and tickets; None: no STT.
        stt_gateway: Optional[SttGateway] = None,
        # Azure OpenAI STT Configuration
        azure_api_version: str,
        azure_deployment: str,
        stt_model: str = "azure",
        google_stt_model: str = "chirp_3",
        google_stt_language: str = "en-US",
        google_stt_project: Optional[str] = None,
        # Deepgram STT Configuration
        deepgram_model: str = "nova-3",
        deepgram_language: str = "en-US",
        # VAD Configuration
        vad_activation_threshold: float = 0.5,
        vad_min_speech_duration: float = 0.1,
        vad_min_silence_duration: float = 0.5,
        vad_prefix_padding_duration: float = 0.5,  # Pre-buffer to capture speech onset
        # AI Session for interruption (optional)
        agent_session: Optional[AgentSession] = None,
        # Call ID for logging
        call_id: str = "unknown",
        # Real-time speaker identifier (optional, created from voiceprints in room metadata)
        identifier: Optional[Any] = None,
    ):
        """
        Initialize the multi-user transcriber.
        Args:
            ctx: JobContext from livekit-agents
            event_bus: EventBus for emitting transcription events
            stt_gateway: The STT gateway and this call's tickets
            azure_api_version: Azure OpenAI API version
            azure_deployment: Azure OpenAI Whisper deployment name
            stt_model: STT provider to use ('google', 'azure', or 'deepgram', default: 'google')
            google_stt_model: Google STT model name (e.g., long, latest_long, short)
            google_stt_language: Language code (e.g., en-US)
            google_stt_project: The Google project whose Speech recognizers are used
            deepgram_model: Deepgram model name (e.g., nova-3, flux-general-en)
            deepgram_language: Language code (e.g., en-US)
            vad_activation_threshold: VAD sensitivity (0.0-1.0, higher = less sensitive)
            vad_min_speech_duration: Minimum speech duration to trigger detection
            vad_min_silence_duration: Minimum silence before end of speech
            vad_prefix_padding_duration: Audio buffer before VAD triggers (fixes clipping)
            agent_session: Optional main AgentSession for AI interruption
        """
        self.ctx = ctx
        self.bus = event_bus
        self.agent_session = agent_session
        self._stt_provider = stt_provider.lower()
        self._stt_gateway = stt_gateway
        self._azure_api_version = azure_api_version
        self._azure_deployment = azure_deployment

        self._stt_model = stt_model.lower()
        self._google_stt_project = google_stt_project
        self._google_stt_model = google_stt_model
        self._google_stt_language = google_stt_language
        
        self._deepgram_model = deepgram_model
        self._deepgram_language = deepgram_language
        
        self._vad_activation_threshold = vad_activation_threshold
        self._vad_min_speech_duration = vad_min_speech_duration
        self._vad_min_silence_duration = vad_min_silence_duration
        self._vad_prefix_padding_duration = vad_prefix_padding_duration
        
        self._sessions: Dict[str, AgentSession] = {}
        self._call_id = call_id
        self._tasks: Set[asyncio.Task] = set()
        self._agent_session: Optional[AgentSession] = None
        self._ai_manager: Optional[Any] = None
        self._call_type: Optional[str] = None
        self._stt_model_override: Optional[str] = None  # User's STT model preference from UI
        self._pending_sessions: Set[str] = set()  # Participants with session creation in progress
        self._identifier: Optional[Any] = identifier  # RealtimeIdentifier for speaker ID
        self._enabled: bool = True  # Host kill-switch; False = silenced (audio unsubscribed, no sinks)
        # Session and parallel-STT closes still delivering their last speech; drain() waits on them
        self._closing: Set[asyncio.Task] = set()
        # Parallel eval STT (room metadata `sttShadowModel`), see set_stt_shadow_model
        self._shadow_model: Optional[str] = None
        self._shadow_stt: Optional[stt.STT] = None
        self._shadows: Dict[str, ShadowTranscriber] = {}
        self._eval: Optional[SttEvalCollector] = None
        # NeuroLink; the URL may be replaced per call from backend feature flags (set_neurolink_base_url).
        # Only its path is used here: the host is the one the call's NeuroLink ticket names.
        # Engine, language, dictionary and correction live in the NeuroLink profile NEUROLINK_STT_MODEL.
        self._neurolink_url: str = (os.getenv("NEUROLINK_STT_URL") or "").strip().rstrip("/")
        self._neurolink_model: str = (os.getenv("NEUROLINK_STT_MODEL") or "").strip()
        self._neurolink_fallback_logged = False
        self._stt_fallback_logged = False
        # No usable STT ticket: the agent stays in the call, without transcription
        self._stt_unavailable = False
        # NeuroLink sessions only: set while the STT owes no final (see _close_session)
        self._final_settled: Dict[AgentSession, asyncio.Event] = {}

        # === Multi-core VAD optimization ===
        # Silero VAD hardcodes ONNX to intra_op_num_threads=1, inter_op_num_threads=1.
        # When multiple VADStreams share the same ONNX session, inference calls
        # serialize internally (one core busy, others idle).
        #
        # Fix: Create N separate VAD instances (each with its own ONNX session)
        # so inference can run truly in parallel across CPU cores.
        # Each speaker gets assigned a VAD instance via round-robin.
        cpu_count = os.cpu_count() or 4
        self._num_vad_instances = max(2, min(cpu_count, 6))  # 2-6 VAD instances
        self._vad_instances: List[agents_vad.VAD] = []
        self._vad_round_robin = 0  # Counter for round-robin VAD assignment
        
        # Enlarge default thread pool so ONNX run_in_executor calls
        # can actually use all cores in parallel
        executor = concurrent.futures.ThreadPoolExecutor(
            max_workers=self._num_vad_instances + 4,  # VAD threads + headroom
            thread_name_prefix="vad-onnx"
        )
        asyncio.get_event_loop().set_default_executor(executor)
        
        # Shared resilient STT with retry logic
        self._shared_stt: Optional[ResilientSTT] = None
        
        # Shared turn detector (loaded once, reused across all participants)
        self._turn_detector = None
        self._turn_detector_loaded = False
        
        # Pre-warmed session pool: ready AgentSessions waiting for assignment
        # Sessions are created with VAD+STT already initialized so there's
        # zero delay when track_subscribed fires (no lost audio frames)
        self._session_pool: asyncio.Queue[AgentSession] = asyncio.Queue()
        self._pool_size = 5  # Keep 5 sessions pre-warmed at all times
        self._pool_replenish_task: Optional[asyncio.Task] = None
        
        logger.info(
            f"multi_user_transcriber_initialized | "
            f"stt_provider={self._stt_provider}, "
            f"vad_threshold={vad_activation_threshold}, min_speech={vad_min_speech_duration}s, "
            f"min_silence={vad_min_silence_duration}s, prefix_padding={vad_prefix_padding_duration}s, "
            f"session_pool_size={self._pool_size}, "
            f"vad_instances={self._num_vad_instances}, cpu_cores={cpu_count}"
        )
        

    
    
    def _create_google_stt_instance(self) -> google.STT:
        """
        Helper to create Google STT instance, through the STT gateway.
        """
        language_codes = [lang.strip() for lang in self._google_stt_language.split(',')]

        # Define domain-specific hot words to bias the STT engine
        hot_words = [
            "Xyne Calls", "Juspay Euler", "Namma Cloud", "Xyne Chats",
            "Xyne Tickets", "Juspay Hyperswitch", "Xyne Support",
            "Namma Yatri", "Xyne Spaces", "Juspay", "Xyne Code",
            "Xyne Training", "Namma Bengaluru", "Xyne Automatic",
            "Juspay Payments Operating System", "Xyne AI",
            "Xyne Assistant", "Namma Shuttle", "Xyne Agent",
            "Xyne Bot", "Juspay Technologies", "Namma Switch",
        ]

        multi_language = len(language_codes) > 1

        # Create Google STT with Chirp configuration and speech adaptation.
        # Keywords are sent for multi-language too: Chirp 3 accepts adaptation alongside
        # multiple language codes, and an empty list here becomes an empty PhraseSet that
        # Google rejects with "Has no phrases" (the plugin only skips adaptation for NOT_GIVEN).
        return gateway_google_stt(
            self._stt_gateway,
            project=self._google_stt_project,
            model=self._google_stt_model,
            languages=language_codes,
            location="us",
            detect_language=multi_language,
            enable_word_confidence=False,
            min_confidence_threshold=0.5,
            sample_rate=16000,
            interim_results=True,
            keywords=[(word, 10.0) for word in hot_words],
        )
    
    def _create_stt(self, call_type: Optional[str] = None, model: Optional[str] = None) -> ResilientSTT:
        """
        Create or reuse shared resilient STT instance.
        
        Provider bridge check:
        - If stt_provider == 'chutes': use direct Chutes.ai Whisper STT
        - If stt_provider == 'azure' (default): use existing Azure/Google/Deepgram flow
        
        For HEADLESS calls, bypass cache to allow per-call STT selection. An explicit `model`
        (the parallel eval STT) is never cached either: it must not replace the shared
        instance that the visible transcript uses.
        """
        if self._stt_provider == "chutes":
            if self._shared_stt is None or call_type == 'HEADLESS':
                if self._stt_gateway is None or not self._stt_gateway.has("chutes"):
                    raise ValueError("STT_PROVIDER is 'chutes' but the call has no chutes STT ticket")
                logger.info("[STT] Using Chutes.ai Whisper STT via the STT gateway")
                inner_stt = ChuteSTT(
                    api_key=self._stt_gateway.ticket("chutes"),
                    base_url=self._stt_gateway.url,
                )
                resilient_stt = ResilientSTT(inner_stt=inner_stt, max_retries=3, base_delay=1.0)
                if call_type == 'HEADLESS':
                    return resilient_stt
                else:
                    self._shared_stt = resilient_stt
            return self._shared_stt
        
        # === Default provider: Azure (existing flow with Google/Deepgram/NeuroLink sub-models) ===
        selected_model = model or self._resolve_stt_model()
        # HEADLESS picks its STT per call; the eval STT must not overwrite the shared instance
        uncached = call_type == 'HEADLESS' or model is not None

        if self._shared_stt is None or uncached:
            # Use NeuroLink (OpenAI Realtime transcription protocol; it finds utterance ends itself)
            if selected_model == "neurolink":
                logger.info(f"[STT] Using NeuroLink realtime STT via the STT gateway | model={self._neurolink_model}")
                inner_stt = openai.STT(
                    base_url=self._neurolink_gateway_base() + "/v1",
                    api_key=self._stt_gateway.ticket("neurolink"),
                    model=self._neurolink_model,
                    use_realtime=True,
                    detect_language=True,  # otherwise the plugin pins the language to "en"
                )
                resilient_stt = ResilientSTT(inner_stt=inner_stt, max_retries=3, base_delay=1.0)
                if uncached:
                    return resilient_stt
                self._shared_stt = resilient_stt

            # Use Deepgram STT
            elif selected_model == "deepgram" and self._stt_model_available("deepgram"):
                # Domain-specific hot words shared with Google STT adaptation
                hot_words = [
                    "Xyne Calls", "Juspay Euler", "Namma Cloud", "Xyne Chats",
                    "Xyne Tickets", "Juspay Hyperswitch", "Xyne Support",
                    "Namma Yatri", "Xyne Spaces", "Juspay", "Xyne Code",
                    "Xyne Training", "Namma Bengaluru", "Xyne Automatic",
                    "Juspay Payments Operating System", "Xyne AI",
                    "Xyne Assistant", "Namma Shuttle", "Xyne Agent",
                    "Xyne Bot", "Juspay Technologies", "Namma Switch",
                ]
                # Nova-3 uses keyterms (plain strings); older models use keywords (word, boost) tuples.
                # detect_language=True is incompatible with streaming mode and with keyterms —
                # always use a fixed language when streaming.
                is_nova3 = self._deepgram_model.startswith("nova-3")
                inner_stt = deepgram.STT(
                    model=self._deepgram_model,
                    language=self._deepgram_language,
                    detect_language=False,
                    interim_results=True,
                    punctuate=True,
                    filler_words=True,
                    sample_rate=16000,
                    endpointing_ms=25,
                    base_url=self._stt_gateway.http_url("/v1/listen"),
                    api_key=self._stt_gateway.ticket("deepgram"),
                    keyterms=hot_words if is_nova3 else NOT_GIVEN,
                    keywords=[(w, 10.0) for w in hot_words] if not is_nova3 else NOT_GIVEN,
                )
                resilient_stt = ResilientSTT(inner_stt=inner_stt, max_retries=3, base_delay=1.0)
                # For HEADLESS, return without caching. For regular calls, cache it.
                if uncached:
                    return resilient_stt
                else:
                    self._shared_stt = resilient_stt
                    
            # Use Google STT
            elif selected_model == "google" and self._stt_model_available("google"):
                logger.info("[STT] Using Google Cloud Speech-to-Text via the STT gateway")
                inner_stt = self._create_google_stt_instance()
                resilient_stt = ResilientSTT(inner_stt=inner_stt, max_retries=3, base_delay=1.0)
                
                if uncached:
                    return resilient_stt
                else:
                    self._shared_stt = resilient_stt
            else:
                if not self._stt_model_available("azure"):
                    raise ValueError(f"No STT available for this call (requested {selected_model}; the backend sent no usable ticket)")
                logger.info("[STT] Using Azure OpenAI Whisper via the STT gateway")
                stt_prompt = "Technical terms: Xyne Calls, Juspay Euler, Namma Cloud, Xyne Chats, Xyne Tickets, Juspay Hyperswitch, Xyne Support, Namma Yatri, Xyne Spaces, Juspay, Xyne Code, Xyne Training, Namma Bengaluru, Xyne Automatic, Juspay Payments Operating System, Xyne AI, Xyne Assistant, Namma Shuttle, Xyne Agent, Xyne Bot, Juspay Technologies, Namma Switch."
                inner_stt = openai.STT.with_azure(
                    azure_endpoint=self._stt_gateway.url,
                    azure_deployment=self._azure_deployment,
                    api_version=self._azure_api_version,
                    api_key=self._stt_gateway.ticket("azure"),
                    #prompt=stt_prompt
                )
                resilient_stt = ResilientSTT(inner_stt=inner_stt, max_retries=3, base_delay=1.0)
                if model is not None:
                    return resilient_stt
                self._shared_stt = resilient_stt
        return self._shared_stt
    
    def _init_vad_pool(self):
        """Initialize pool of VAD instances for multi-core parallelism.
        
        Each VAD instance has its own ONNX InferenceSession, so when multiple
        VADStreams call run_in_executor, they hit DIFFERENT ONNX sessions and
        can truly run in parallel across CPU cores.
        
        Without this, all streams share one ONNX session (hardcoded to 1 thread),
        causing inference to serialize on a single core.
        """
        if self._vad_instances:
            return  # Already initialized
        
        for i in range(self._num_vad_instances):
            vad = silero.VAD.load(
                activation_threshold=self._vad_activation_threshold,
                min_speech_duration=self._vad_min_speech_duration,
                min_silence_duration=self._vad_min_silence_duration,
                prefix_padding_duration=self._vad_prefix_padding_duration,
            )
            self._vad_instances.append(vad)
        
        logger.info(
            f"vad_pool_initialized | instances={self._num_vad_instances}, "
            f"activation_threshold={self._vad_activation_threshold}, "
            f"min_speech={self._vad_min_speech_duration}, "
            f"min_silence={self._vad_min_silence_duration}"
        )
    
    def _get_next_vad(self) -> agents_vad.VAD:
        """Get next VAD instance via round-robin for even distribution across cores."""
        self._init_vad_pool()
        vad = self._vad_instances[self._vad_round_robin % self._num_vad_instances]
        self._vad_round_robin += 1
        return vad
    
    def _create_turn_detector(self):
        """Create or reuse shared turn detector singleton."""
        if not self._turn_detector_loaded:
            self._turn_detector = _load_turn_detector_model()
            self._turn_detector_loaded = True
            if self._turn_detector:
                logger.info("turn_detector_loaded | shared_across_all_participants=True")
            else:
                logger.warning("turn_detector_unavailable | fallback=vad_only")
        return self._turn_detector
    
    def _create_pooled_session(self) -> AgentSession:
        """Create a pre-configured AgentSession (not yet started).
        
        Uses round-robin VAD assignment so sessions are distributed across
        different ONNX sessions for multi-core parallelism.
        """
        return AgentSession(
            vad=self._get_next_vad(),
            stt=self._create_stt(call_type=self._call_type),
        )
    
    async def _warm_pool(self):
        """Pre-warm the session pool at startup. Called once from start()."""
        # Pre-load shared models first so pool creation is fast
        self._init_vad_pool()
        self._create_stt(call_type=self._call_type)
        self._create_turn_detector()
        
        for i in range(self._pool_size):
            try:
                session = self._create_pooled_session()
                await self._session_pool.put(session)
            except Exception as e:
                logger.error(f"pool_warm_failed | index={i}, error={e}")
        
        logger.info(f"session_pool_warmed | pool_size={self._session_pool.qsize()}")
    
    async def _replenish_pool(self):
        """Background task that keeps the session pool topped up."""
        while True:
            try:
                current_size = self._session_pool.qsize()
                if current_size < self._pool_size:
                    needed = self._pool_size - current_size
                    for _ in range(needed):
                        session = self._create_pooled_session()
                        await self._session_pool.put(session)
                    logger.debug(f"pool_replenished | added={needed}, pool_size={self._session_pool.qsize()}")
                await asyncio.sleep(1)  # Check every second
            except asyncio.CancelledError:
                break
            except Exception as e:
                logger.error(f"pool_replenish_error | error={e}")
                await asyncio.sleep(2)
    
    async def _get_session_from_pool(self) -> AgentSession:
        """Get a pre-warmed session from pool (instant, no delay)."""
        try:
            return self._session_pool.get_nowait()
        except asyncio.QueueEmpty:
            # Pool exhausted (shouldn't happen normally), create one on-demand
            logger.warning("session_pool_exhausted | creating_on_demand")
            return self._create_pooled_session()

    async def _emit_transcription(self, data: dict):
        """Emit transcription event via EventBus."""
        await self.bus.emit("TRANSCRIPTION", data)

    async def _emit_identified_transcription(self, data: dict):
        """Emit identified transcription event via EventBus."""
        await self.bus.emit("IDENTIFIED_TRANSCRIPTION", data)
    
    async def start(self):
        """Start room-level monitoring with track_subscribed for lazy session creation.
        
        Architecture:
        - Pre-warms a pool of AgentSessions at startup (no delay when audio arrives)
        - Uses track_subscribed instead of participant_connected to only create
          sessions for participants that actually publish audio tracks
        - Listeners (no mic) never get a session → no VAD inference overhead
        - Pool auto-replenishes in background to stay ready
        """
        if not self._has_usable_stt():
            self._stt_unavailable = True
            logger.error("transcription_unavailable | reason=no_usable_stt_ticket, agent_stays=true")
            return
        try:
            # Pre-warm session pool FIRST so sessions are ready before any track arrives
            await self._warm_pool()
            
            # Start background pool replenishment
            self._pool_replenish_task = asyncio.create_task(self._replenish_pool())
            self._tasks.add(self._pool_replenish_task)
            self._pool_replenish_task.add_done_callback(lambda t: self._tasks.discard(t))
            
            # Use track_subscribed: only fires when an actual audio track arrives
            # This means participants without mics (listeners) never get a session
            self.ctx.room.on("reconnected", self._on_reconnected)
            self.ctx.room.on("track_subscribed", self._on_track_subscribed)
            self.ctx.room.on("track_unsubscribed", self._on_track_unsubscribed)
            self.ctx.room.on("participant_disconnected", self._on_participant_disconnected)
            
            # Register track mute/unmute handlers for session lifecycle
            # Sessions are created on unmute, destroyed on mute
            self.ctx.room.on("track_muted", self._on_track_muted)
            self.ctx.room.on("track_unmuted", self._on_track_unmuted)
            
            logger.info(f"transcriber_started | mode=mute_lifecycle, pool_size={self._session_pool.qsize()}")
        except Exception as e:
            logger.error(f"transcriber_start_failed | error={e}", exc_info=True)
    
    async def aclose(self):
        """Clean up all sessions and tasks."""
        # Cancel pending tasks
        await asyncio.gather(
            *[self._cancel_task(task) for task in self._tasks],
            return_exceptions=True
        )
        self._tasks.clear()
        
        # Close all per-participant sessions
        await asyncio.gather(
            *[self._close_session(session, identity) for identity, session in self._sessions.items()],
            return_exceptions=True
        )
        self._sessions.clear()
        self._pending_sessions.clear()
        
        # Cancel pool replenishment task
        if self._pool_replenish_task and not self._pool_replenish_task.done():
            self._pool_replenish_task.cancel()
            try:
                await self._pool_replenish_task
            except asyncio.CancelledError:
                pass
        
        # Drain and close pooled sessions
        while not self._session_pool.empty():
            try:
                session = self._session_pool.get_nowait()
                await session.aclose()
            except Exception:
                pass
        
        # Unregister event handlers from ctx.room
        try:
            self.ctx.room.off("track_subscribed", self._on_track_subscribed)
            self.ctx.room.off("track_unsubscribed", self._on_track_unsubscribed)
            self.ctx.room.off("participant_disconnected", self._on_participant_disconnected)
            self.ctx.room.off("track_muted", self._on_track_muted)
            self.ctx.room.off("track_unmuted", self._on_track_unmuted)
            logger.info("room_event_handlers_unregistered")
        except Exception as e:
            logger.warning(f"room_event_handlers_unregister_error | error={e}")
        
        logger.info(f"all_transcriber_sessions_closed | sessions_count={len(self._sessions)}")
    
    async def _cancel_task(self, task: asyncio.Task):
        """Cancel a task gracefully."""
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
    
    def _on_track_subscribed(
        self,
        track: rtc.Track,
        publication: rtc.RemoteTrackPublication,
        participant: rtc.RemoteParticipant,
    ):
        """Handle audio track subscription.
        
        Session lifecycle is tied to mute state:
        - If participant joins unmuted → create session immediately
        - If participant joins muted → skip, session will be created on unmute
        
        This avoids creating sessions for muted participants (no VAD overhead).
        """
        if track.kind != rtc.TrackKind.KIND_AUDIO:
            return

        # Host kill-switch: while transcription is off, drop the track immediately so
        # no audio reaches STT — even for participants who join/publish during the pause.
        if not self._enabled:
            try:
                publication.set_subscribed(False)
            except Exception as e:
                logger.warning(
                    f"track_drop_while_disabled_failed | participant_id={participant.identity}, error={e}"
                )
            return

        participant_name = participant.name or participant.identity
        logger.info(
            f"track_subscribed | participant_id={participant.identity}, "
            f"participant_name={participant_name}, track_sid={track.sid}, "
            f"publication_muted={publication.muted}, pool_available={self._session_pool.qsize()}"
        )
        
        if publication.muted:
            logger.info(
                f"track_subscribed_muted_no_session | participant_id={participant.identity}, "
                f"participant_name={participant_name}"
            )
        else:
            self._create_participant_session(participant)
            if self._identifier is not None:
                task = asyncio.create_task(
                    self._identifier.process_track(track, participant.identity)
                )
                self._tasks.add(task)
                task.add_done_callback(lambda t: self._tasks.discard(t))
    
    def _on_track_unsubscribed(
        self,
        track: rtc.Track,
        publication: rtc.RemoteTrackPublication,
        participant: rtc.RemoteParticipant,
    ):
        """Handle audio track unsubscription - final cleanup when track goes away.
        
        Session may already be destroyed (by mute), but this ensures cleanup
        if participant's track is removed while unmuted.
        """
        if track.kind != rtc.TrackKind.KIND_AUDIO:
            return
        
        # Check if participant has any other audio tracks remaining
        has_other_audio = any(
            pub.kind == rtc.TrackKind.KIND_AUDIO and pub.sid != publication.sid
            for pub in participant.track_publications.values()
        )
        if has_other_audio:
            return
        
        participant_name = participant.name or participant.identity
        logger.info(f"track_unsubscribed | participant_id={participant.identity}, participant_name={participant_name}")
        self._destroy_participant_session(participant)
        if self._identifier is not None:
            self._identifier.cancel_participant(participant.identity)
    
    def _on_participant_disconnected(self, participant: rtc.RemoteParticipant):
        """Handle participant disconnection - final cleanup."""
        participant_name = participant.name or participant.identity
        logger.info(f"participant_disconnected | participant_id={participant.identity}, participant_name={participant_name}")
        self._destroy_participant_session(participant)
        if self._identifier is not None:
            self._identifier.cancel_participant(participant.identity)
    
    def _on_track_muted(self, participant, publication):
        """Handle track muted - destroy the participant's session.
        
        Session lifecycle: unmuted = session exists, muted = no session.
        This ensures only unmuted participants consume VAD/CPU resources.
        NOTE: SDK emits ("track_muted", participant, publication) — participant FIRST.
        """
        try:
            if publication.kind != rtc.TrackKind.KIND_AUDIO or publication.source != rtc.TrackSource.SOURCE_MICROPHONE:
                return
            
            participant_name = participant.name or participant.identity
            logger.info(
                f"track_muted_destroying_session | participant_id={participant.identity}, "
                f"participant_name={participant_name}, publication_sid={publication.sid}"
            )
            self._destroy_participant_session(participant)
        except Exception as e:
            logger.error(f"track_muted_error | error={e}", exc_info=True)
    
    def _on_track_unmuted(self, participant, publication):
        """Handle track unmuted - create a new session for the participant.
        
        Session lifecycle: unmuted = session exists, muted = no session.
        Uses pre-warmed pool for instant session creation (no lost audio frames).
        NOTE: SDK emits ("track_unmuted", participant, publication) — participant FIRST.
        """
        try:
            if publication.kind != rtc.TrackKind.KIND_AUDIO or publication.source != rtc.TrackSource.SOURCE_MICROPHONE:
                return
            
            participant_name = participant.name or participant.identity
            logger.info(
                f"track_unmuted_creating_session | participant_id={participant.identity}, "
                f"participant_name={participant_name}, publication_sid={publication.sid}, "
                f"pool_available={self._session_pool.qsize()}"
            )
            self._create_participant_session(participant)
        except Exception as e:
            logger.error(f"track_unmuted_error | error={e}", exc_info=True)
    
    async def _start_session(self, participant: rtc.RemoteParticipant) -> AgentSession:
        """
        Start an AgentSession for a participant using a pre-warmed session from the pool.
        
        The pool ensures zero delay — the session (with VAD+STT already configured)
        is grabbed instantly, so no audio frames are lost.
        
        Args:
            participant: The remote participant to transcribe
        Returns:
            The started AgentSession
        """
        participant_name = participant.name or participant.identity
        neurolink = self._resolve_stt_model() == "neurolink"
        
        # Grab pre-warmed session from pool (instant, no initialization delay)
        session = await self._get_session_from_pool()
        
        # Create agent for this participant with shared turn detector
        agent = ParticipantTranscriber(
            participant_identity=participant.identity,
            participant_name=participant_name,
            on_transcription=self._emit_transcription,
            call_id=self._call_id,
            ai_enabled=self._is_ai_enabled(),
            turn_detector=self._create_turn_detector(),
            on_identified_transcription=self._emit_identified_transcription if self._identifier is not None else None,
            identifier=self._identifier,
            clear_dropped_interim=neurolink,
        )
        
        # NeuroLink only: track whether the STT owes a final, so closing can wait for the last sentence
        if neurolink:
            settled = asyncio.Event()
            settled.set()
            self._final_settled[session] = settled

            @session.on("user_input_transcribed")
            def _on_transcribed(ev):
                if ev.is_final or not ev.transcript.strip():
                    settled.set()
                else:
                    settled.clear()

        # Parallel eval: the visible STT's finals, the same granularity as the shadow's
        collector = self._eval
        if collector is not None:
            @session.on("user_input_transcribed")
            def _on_primary_final(ev):
                if ev.is_final and self._enabled:
                    collector.add(
                        source="primary",
                        participant_identity=participant.identity,
                        participant_name=participant_name,
                        text=ev.transcript,
                        language=ev.language,
                    )

        # Start session with participant-specific options
        try:
            await session.start(
                agent=agent,
                room=self.ctx.room,
                room_options=room_io.RoomOptions(
                    audio_input=True,
                    # Off: captions go out on our own `transcriptions` topic. The SDK's legacy
                    # transcription packets are never E2EE-encrypted, so they'd leak to LiveKit.
                    text_output=False,
                    audio_output=False,  # Don't generate audio responses
                    participant_identity=participant.identity,  # Link to specific participant
                    # Text input not supported for multiple participants
                    text_input=False,
                ),
            )
        except BaseException:
            self._final_settled.pop(session, None)
            raise
        
        return session
    
    async def _close_session(self, session: AgentSession, participant_identity: str = None):
        """
        Close an AgentSession gracefully.

        Args:
            session: The session to close
            participant_identity: The participant's identity (for cleanup)
        """
        settled = self._final_settled.pop(session, None)
        try:
            # NeuroLink's final can come ~3.7 s after speech, but LiveKit's own close waits only ~2 s
            if (
                settled is not None
                and self._resolve_stt_model() == "neurolink"
                and self._enabled
                and not settled.is_set()
            ):
                # The participant may unmute into a new session meanwhile: this one hears no more
                session.input.audio = None
                try:
                    await asyncio.wait_for(settled.wait(), FINAL_WAIT_SECONDS)
                except asyncio.TimeoutError:
                    logger.warning(f"stt_final_wait_timeout | participant_id={participant_identity}")
            logger.info(f"stt_drain_started")
            await session.drain()
            logger.info(f"stt_drain_completed")
            await session.aclose()
        except asyncio.TimeoutError:
            logger.warning(f"stt_drain_timeout")
        except Exception as e:
            logger.warning(f"participant_session_close_error | error={e}")
    
    def handle_existing_participants(self):
        """Start sessions for participants already in the room with unmuted audio tracks.
        
        Delegates to _on_track_subscribed which checks mute state:
        - Unmuted participants → session created immediately
        - Muted participants → session created when they unmute
        """
        for participant in self.ctx.room.remote_participants.values():
            for _, publication in participant.track_publications.items():
                if (
                    publication.kind == rtc.TrackKind.KIND_AUDIO
                    and publication.track is not None
                ):
                    self._on_track_subscribed(
                        publication.track, publication, participant
                    )
                    break  # One audio track per participant is enough
    def set_agent_session(self, agent_session: AgentSession):
        """Set the agent session for VAD-based speech interruption."""
        self._agent_session = agent_session
    
    def set_ai_manager(self, ai_manager: Any):
        """Set the AI manager to check AI voice state."""
        self._ai_manager = ai_manager
    
    def set_call_type(self, call_type: str):
        """Set the call type for STT selection (HEADLESS, AUDIO, VIDEO)."""
        self._call_type = call_type
    
    def set_stt_model_override(self, model: str):
        """Allow runtime override of STT model (e.g. from room metadata)"""
        if model and model.lower() in SUPPORTED_STT_MODELS:
            self._stt_model_override = model.lower()
            if self._stt_provider != "chutes":
                logger.info(f"[{self.__class__.__name__}] STT model override: {model}")

    def set_neurolink_base_url(self, url: Optional[str]):
        """Use this NeuroLink base URL for the call (from feature flags) instead of NEUROLINK_STT_URL.

        Only its path is used; the host is the one the call's NeuroLink ticket is bound to."""
        url = (url or "").strip().rstrip("/")
        if not url:
            return
        if urlparse(url).scheme not in ("https", "wss"):
            logger.warning("neurolink_base_url_rejected | reason=not_https_or_wss")
            return
        self._neurolink_url = url
        logger.info("neurolink_base_url_from_flags | source=backend")

    def set_stt_shadow_model(self, model: str):
        """Run `model` in parallel with the visible STT on every speaker's audio, never shown,
        and send both transcripts to the NeuroLink eval endpoint (modules/stt_eval.py)."""
        model = (model or "").lower()
        if model == "env":  # AGENT_STT_MODEL in the backend's callSttRouting.ts
            model = self._stt_model
        if not model or self._stt_provider == "chutes" or model not in SUPPORTED_STT_MODELS:
            return
        primary = self._resolve_stt_model()
        if model == primary or not self._stt_model_available(model):
            logger.info(f"stt_shadow_skipped | requested={model}, primary={primary}, reason=unavailable")
            return
        self._shadow_model = model
        self._eval = SttEvalCollector(
            base_url=self._neurolink_gateway_base(),
            token=self._stt_gateway.ticket("neurolink") if self._stt_gateway and self._stt_gateway.has("neurolink") else None,
            call_id=self._call_id,
            room_name=self.ctx.room.name,
            primary_model=primary,
            shadow_model=model,
        )
        self._eval.start()
        logger.info(f"stt_shadow_enabled | primary={primary}, shadow={model}")

    def _create_shadow_stt(self) -> stt.STT:
        """The eval STT for one more speaker. The provider instance is shared; a non-streaming
        provider gets its own StreamAdapter per speaker, on the next VAD of the pool."""
        if self._shadow_stt is None:
            self._shadow_stt = self._create_stt(call_type=self._call_type, model=self._shadow_model)
        if self._shadow_stt.capabilities.streaming:
            return self._shadow_stt
        return stt.StreamAdapter(stt=self._shadow_stt, vad=self._get_next_vad())

    def _start_shadow(self, participant: rtc.RemoteParticipant):
        if self._eval is None or participant.identity in self._shadows:
            return
        if len(self._shadows) >= MAX_SHADOW_STREAMS:
            logger.info(f"stt_shadow_skipped | participant_id={participant.identity}, reason=room_limit")
            return
        track = find_microphone_track(participant)
        if track is None:
            return
        identity = participant.identity
        name = participant.name or identity
        collector = self._eval

        def on_final(text: str, language: Optional[str], start: Optional[float], end: Optional[float]):
            if not self._enabled:
                return
            collector.add(
                source="shadow",
                participant_identity=identity,
                participant_name=name,
                text=text,
                language=language,
                start_time=start,
                end_time=end,
            )

        try:
            shadow = ShadowTranscriber(
                stt_instance=self._create_shadow_stt(),
                track=track,
                participant_identity=identity,
                on_final=on_final,
            )
            shadow.start()
        except Exception as e:
            logger.warning(f"shadow_stt_start_failed | participant_id={identity}, error={e}")
            return
        self._shadows[identity] = shadow

    def _stop_shadow(self, participant_identity: str):
        shadow = self._shadows.pop(participant_identity, None)
        if shadow is not None:
            # Transcription turned off: stop at once rather than let it finish what it heard
            timeout = FINAL_WAIT_SECONDS if self._enabled else 0.0
            self._track_closing(asyncio.create_task(shadow.aclose(timeout=timeout)))

    def _track_closing(self, task: asyncio.Task):
        self._closing.add(task)
        task.add_done_callback(self._closing.discard)

    async def drain(self) -> None:
        """Room cleanup, before the transcript is flushed: wait up to CLOSING_WAIT_SECONDS for
        closing sessions (their last turns) and parallel STT streams, then send the call's final
        eval batch.

        Only when NeuroLink is the visible STT (its sessions wait for an owed final when they
        close) or parallel eval runs; otherwise it returns at once and cleanup runs as before.
        """
        if self._eval is None and self._resolve_stt_model() != "neurolink":
            return
        # Agent shutting down with speakers still connected: close their sessions and streams too
        for identity, session in list(self._sessions.items()):
            self._sessions.pop(identity, None)
            self._track_closing(asyncio.create_task(self._close_session(session, identity)))
        for identity in list(self._shadows):
            self._stop_shadow(identity)
        pending = [t for t in self._closing if not t.done()]
        if pending:
            logger.info(f"transcriber_drain_started | pending={len(pending)}")
            _, still_pending = await asyncio.wait(pending, timeout=CLOSING_WAIT_SECONDS)
            if still_pending:
                logger.warning(f"transcriber_drain_timeout | pending={len(still_pending)}")
        if self._eval is not None:
            await self._eval.aclose(timeout=EVAL_FINAL_POST_SECONDS)

    def _stt_model_available(self, model: str) -> bool:
        """Whether the call has a ticket for the model's provider and the agent its settings."""
        if self._stt_gateway is None or not self._stt_gateway.has(model):
            return False
        if model == "neurolink":
            return bool(self._neurolink_model)
        if model == "deepgram":
            return True
        if model == "google":
            return bool(self._google_stt_project)
        if model == "azure":
            return bool(self._azure_deployment)
        return False

    def _neurolink_gateway_base(self) -> str:
        """The gateway URL with the NeuroLink URL's path."""
        path = urlparse(self._neurolink_url).path.rstrip("/") if self._neurolink_url else ""
        return self._stt_gateway.http_url(path) if self._stt_gateway else ""

    def _resolve_stt_model(self) -> str:
        """The STT model the provider chain in _create_stt actually runs for this call.

        Same order as before NeuroLink: Deepgram, then Google, when the call has a ticket for
        it, Azure otherwise. A NeuroLink request without a ticket or model goes through that
        order from STT_MODEL.
        """
        model = self._stt_model_override or self._stt_model
        if model == "neurolink":
            if self._stt_model_available(model):
                return model
            model = self._stt_model if self._stt_model != "neurolink" else "azure"
            if not self._neurolink_fallback_logged:
                self._neurolink_fallback_logged = True
                logger.warning(f"stt_model_unavailable | requested=neurolink, reason=not_configured, falling_back_to={model}")
        if model in ("deepgram", "google"):
            if self._stt_model_available(model):
                return model
            # No ticket: the provider is missing from STT_PROVIDERS, or issuing it failed.
            if not self._stt_fallback_logged:
                self._stt_fallback_logged = True
                logger.warning(
                    f"stt_model_unavailable | requested={model}, "
                    f"source={'call' if self._stt_model_override else 'STT_MODEL'}, "
                    f"tickets={sorted(self._stt_gateway.tickets) if self._stt_gateway else []}, falling_back_to=azure"
                )
        return "azure"

    def _has_usable_stt(self) -> bool:
        """Whether _create_stt can build an STT for this call."""
        if self._stt_provider == "chutes":
            return self._stt_gateway is not None and self._stt_gateway.has("chutes")
        return self._stt_model_available(self._resolve_stt_model())
    
    def is_enabled(self) -> bool:
        """Current authoritative transcription state (True = capturing)."""
        return self._enabled

    async def set_transcription_enabled(self, enabled: bool):
        """Host kill-switch. Disabled → unsubscribe from all audio (nothing reaches
        STT) and tear down every session; enabled → re-subscribe so the normal
        track_subscribed flow rebuilds sessions. The agent never leaves the room, so
        this is fully reversible without re-dispatch."""
        if enabled == self._enabled:
            logger.info(f"transcription_toggle_noop | enabled={enabled}")
            return
        self._enabled = enabled

        if not enabled:
            self._set_all_audio_subscribed(False)
            for participant in list(self.ctx.room.remote_participants.values()):
                self._destroy_participant_session(participant)
                if self._identifier is not None:
                    self._identifier.cancel_participant(participant.identity)
            logger.info("transcription_disabled | audio_unsubscribed, sessions_torn_down")
        else:
            # Re-subscribe; track_subscribed rebuilds sessions for unmuted publishers.
            self._set_all_audio_subscribed(True)
            logger.info("transcription_enabled | audio_resubscribed")

    def _on_reconnected(self):
        """Ask for the audio again: after a full reconnect the AUDIO_ONLY subscription is requested
        before the room is connected, and gets lost. Each track then fires track_subscribed."""
        if self._enabled:
            self._set_all_audio_subscribed(True)

    def _set_all_audio_subscribed(self, subscribed: bool):
        """(Un)subscribe the agent from every remote participant's audio track."""
        for participant in self.ctx.room.remote_participants.values():
            for pub in participant.track_publications.values():
                if pub.kind != rtc.TrackKind.KIND_AUDIO:
                    continue
                try:
                    pub.set_subscribed(subscribed)
                except Exception as e:
                    logger.warning(
                        f"set_subscribed_failed | participant_id={participant.identity}, "
                        f"subscribed={subscribed}, error={e}"
                    )

    def _is_ai_enabled(self) -> bool:
        """Check if AI voice is currently enabled."""
        if self._ai_manager is None:
            return False
        return getattr(self._ai_manager, 'ai_voice_enabled', False)
    
    def _create_participant_session(self, participant: rtc.RemoteParticipant):
        """Create a new AgentSession for a participant from the pre-warmed pool.

        Handles deduplication and race conditions:
        - Skips if session already exists or creation is in progress
        - After creation, re-checks mute state in case participant muted during async creation
        """
        if self._stt_unavailable:
            return
        # Host kill-switch: no sessions while transcription is off (covers the
        # track_unmuted path too, not just track_subscribed).
        if not self._enabled:
            logger.info(
                f"session_create_skipped_transcription_off | participant_id={participant.identity}"
            )
            return
        if participant.identity in self._sessions or participant.identity in self._pending_sessions:
            logger.debug(f"session_already_exists_or_pending | participant_id={participant.identity}")
            return
        
        participant_name = participant.name or participant.identity
        self._pending_sessions.add(participant.identity)
        
        logger.info(
            f"session_creating | participant_id={participant.identity}, "
            f"participant_name={participant_name}, pool_available={self._session_pool.qsize()}"
        )
        
        task = asyncio.create_task(self._start_session(participant))
        self._tasks.add(task)
        self._start_shadow(participant)
        
        def on_task_done(t: asyncio.Task):
            self._pending_sessions.discard(participant.identity)
            try:
                session = t.result()
                self._sessions[participant.identity] = session
                
                # Re-check: participant may have muted during async session creation
                is_still_unmuted = False
                for _, pub in participant.track_publications.items():
                    if pub.kind == rtc.TrackKind.KIND_AUDIO and pub.source == rtc.TrackSource.SOURCE_MICROPHONE:
                        is_still_unmuted = not pub.muted
                        break
                
                if is_still_unmuted:
                    logger.info(
                        f"participant_session_started | participant_id={participant.identity}, "
                        f"participant_name={participant_name}"
                    )
                else:
                    # Muted during creation — destroy immediately
                    logger.info(
                        f"session_created_but_now_muted | participant_id={participant.identity}, "
                        f"participant_name={participant_name}, closing_immediately=True"
                    )
                    self._destroy_participant_session(participant)
            except Exception as e:
                logger.error(f"participant_session_failed | participant_id={participant.identity}, error={e}")
            finally:
                self._tasks.discard(t)
        
        task.add_done_callback(on_task_done)
    
    def _destroy_participant_session(self, participant: rtc.RemoteParticipant):
        """Close and remove a participant's AgentSession.
        
        Safe to call even if no session exists (no-op).
        Also clears pending state if session creation was in progress.
        """
        self._pending_sessions.discard(participant.identity)
        self._stop_shadow(participant.identity)
        
        session = self._sessions.pop(participant.identity, None)
        if session is None:
            return
        
        participant_name = participant.name or participant.identity
        logger.info(f"session_destroying | participant_id={participant.identity}, participant_name={participant_name}")
        
        task = asyncio.create_task(self._close_session(session, participant.identity))
        self._tasks.add(task)
        task.add_done_callback(lambda t: self._tasks.discard(t))
        # Closing commits the participant's last turn; room cleanup waits for it in drain()
        self._track_closing(task)
