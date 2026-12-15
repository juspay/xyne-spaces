"""
Cleanup manager - handles graceful shutdown when all participants leave
"""
import asyncio
import logging
from typing import Awaitable, Callable, List, Optional

from livekit import rtc
from transcription import TranscriptionStorage
from transcription.meet_chat import MeetChatStore
from transcription.meet_chat_answers import MeetChatAnswerer
from infra import WebhookNotifier
from history import ConversationStore
from config import get_logger

logger = get_logger(__name__)


class CleanupManager:
    """
    Manages graceful cleanup when all participants leave the room.
    """

    def __init__(
        self,
        call_id: str,
        storage: TranscriptionStorage,
        webhook: WebhookNotifier,
        room: rtc.Room,
        conversation_store: Optional[ConversationStore] = None,
        additional_storages: Optional[List[TranscriptionStorage]] = None,
        meet_chat: Optional[MeetChatStore] = None,
        meet_chat_answers: Optional[MeetChatAnswerer] = None,
    ):
        self.call_id = call_id
        self.storage = storage
        self.webhook = webhook
        self.room = room
        self.conversation_store = conversation_store
        self.additional_storages: List[TranscriptionStorage] = additional_storages or []
        # The Meet bot's chat (transcription.meet_chat): flushed and reported with the transcript.
        self.meet_chat = meet_chat
        # Its "@xyne" answers: none after the meeting.
        self.meet_chat_answers = meet_chat_answers
        # MultiUserTranscriber.drain: last turns still being transcribed and the final eval batch
        self.transcriber_drain: Optional[Callable[[], Awaitable[None]]] = None

        # Idempotency: cleanup can be triggered from multiple paths (empty room,
        # SIGTERM shutdown callback, entrypoint finally). Only run once; concurrent
        # callers await the first run instead of flushing/notifying again.
        self._cleanup_lock = asyncio.Lock()
        self._has_run = False

    async def run(self, reason: str = "unspecified"):
        """
        Execute full cleanup sequence with hard deadline.

        Idempotent: safe to call from the empty-room handler, the LiveKit shutdown
        callback, and the entrypoint finally block. Only the first call performs
        the flush/notify/drain work; later callers return immediately once it is done.

        Args:
            reason: Why cleanup was triggered (e.g. "room_empty", "shutdown:sigterm").
        """
        async with self._cleanup_lock:
            if self._has_run:
                logger.info("cleanup_skipped_already_run", extra={"reason": reason})
                return
            self._has_run = True

            await self._run_with_deadline(reason)

    async def _run_with_deadline(self, reason: str):
        logger.info("cleanup_started", extra={"timeout_s": 30, "reason": reason})
        # Track which steps completed so the timeout log is actionable.
        self._flush_completed = False
        self._notify_completed = False
        self._drain_completed = False

        try:
            await asyncio.wait_for(self._run_cleanup_steps(), timeout=30.0)
            logger.info(f"cleanup_completed | success=true")
        except asyncio.TimeoutError:
            logger.error(f"cleanup_timeout_exceeded | forcing_disconnect=true")
            await self._force_disconnect()
        finally:
            # Drain in-memory transcript buffers for this call (ended or failed) so they
            # don't linger until GC. Runs after flushes have uploaded, on every path.
            self._release_storage_memory()

    def _release_storage_memory(self):
        """Release in-memory transcript buffers for this call (ended or failed) so they
        don't linger until GC. Runs after cleanup regardless of success / timeout / exception."""
        try:
            self.storage.release()
            for extra in self.additional_storages:
                extra.release()
            if self.meet_chat is not None:
                self.meet_chat.release()
            logger.info("storage_memory_released", extra={"call_id": self.call_id})
        except Exception:
            logger.error("storage_memory_release_failed", exc_info=True)

    async def _run_cleanup_steps(self):
        # 0. Let the transcriber finish last turns, so the transcript is flushed and notified once
        await self._drain_transcriber()

        # 1. Upload transcript to GCS (what we have so far)
        await self._flush_storage()
        
        # 2. Send transcript to BE using S2S api
        await self._notify_backend()
        
        # 3. Delete REDIS entry
        await self._cleanup_state()
        
        # 4. Close LiveKit room
        await self._disconnect()

    async def _drain_transcriber(self):
        if self.transcriber_drain is None:
            return
        try:
            await self.transcriber_drain()
        except Exception:
            logger.error("transcriber_drain_failed", exc_info=True)

    async def _flush_storage(self):
        try:
            await self.storage.flush()
            logger.info(f"storage_flush_completed | stage=initial")
        except Exception:
            logger.error(f"storage_flush_failed | stage=initial", exc_info=True)

        if self.meet_chat_answers is not None:
            await self.meet_chat_answers.close()
        if self.meet_chat is not None:
            try:
                await self.meet_chat.flush()
            except Exception:
                logger.error("meet_chat_flush_failed", exc_info=True)

        for extra in self.additional_storages:
            try:
                await extra.flush()
                logger.info(f"additional_storage_flush_completed | call_id={extra.call_id}")
            except Exception:
                logger.error(f"additional_storage_flush_failed | call_id={extra.call_id}", exc_info=True)

    async def _notify_backend(self):
        try:
            report = self._transcript_report()
            chat = self.meet_chat.report() if self.meet_chat is not None else None
            if chat is not None:
                report["meet_chat"] = chat
            await self.webhook.notify_transcript_ready(self.call_id, **report)
            logger.info(f"backend_webhook_sent | endpoint=transcript-ready")
        except Exception:
            logger.error(f"backend_webhook_failed | stage=initial", exc_info=True)

    def _transcript_report(self) -> dict:
        """What transcript-ready says about this call's transcript: for a sealed call the object's
        path and stats, never its content. Nothing stored (sealing required, no key) = no transcript."""
        storage = self.storage
        # This session's transcript could not be stored without overwriting what is there.
        not_stored_reason = getattr(storage, "not_stored_reason", None)
        not_stored = {"not_stored": {"reason": not_stored_reason}} if not_stored_reason else {}
        if getattr(storage, "require_sealed", False) and not getattr(storage, "sealed", False):
            return {"has_transcript": False}
        if not_stored_reason and storage.last_stats is None:
            return {"has_transcript": False, **not_stored}
        if not getattr(storage, "sealed", False):
            return {}
        if storage.last_stats is None:
            return {"has_transcript": False}
        sealed = {
            "path": storage.storage_filename,
            "wrappedKey": storage.transcript_key.wrapped_key,
            "stats": storage.last_stats,
        }
        for extra in self.additional_storages:
            if getattr(extra, "sealed", False) and extra.last_stats is not None:
                sealed["identifiedPath"] = extra.storage_filename
        return {"has_transcript": storage.last_stats.get("entryCount", 0) > 0, "sealed": sealed, **not_stored}

    async def _cleanup_state(self):
        if not self.conversation_store:
            return

        try:
            await self.conversation_store.delete()
            await self.conversation_store.redis_client.aclose()
            logger.info(f"redis_cleanup_completed | deleted=true")
        except Exception:
            logger.error(f"redis_cleanup_failed | error=true", exc_info=True)

    async def _disconnect(self):
        try:
            await self.room.disconnect()
            logger.info(f"room_disconnect_completed | graceful=true")
        except Exception:
            logger.error(f"room_disconnect_failed | error=true", exc_info=True)

    async def _force_disconnect(self):
        try:
            await asyncio.wait_for(self.room.disconnect(), timeout=2.0)
            logger.warning(f"force_disconnect_completed | reason=timeout")
        except Exception:
            logger.error(f"force_disconnect_failed | error=true", exc_info=True)
