"""
LiveKit room lifecycle management
"""
import asyncio
import logging
from typing import Optional

from livekit import rtc
from livekit.agents import JobContext

from .participants import ParticipantTracker
from .cleanup import CleanupManager
from modules import MultiUserTranscriber
from domain import CallContext
from config import get_logger

logger = get_logger(__name__)

# A full reconnect reports everyone as gone just before or while the room is reconnecting.
ROOM_EMPTY_CONFIRM_S = 2.0


class RoomLifecycle:
    """
    Manages LiveKit room lifecycle events.
    """

    def __init__(
        self,
        ctx: JobContext,
        tracker: ParticipantTracker,
        cleanup_manager: CleanupManager,
        call_context: CallContext,
        multi_user_transcriber: Optional[MultiUserTranscriber] = None,
        ai_manager=None,
    ):
        self.ctx = ctx
        self.tracker = tracker
        self.cleanup_manager = cleanup_manager
        self.call_context = call_context
        self.ai_manager = ai_manager
        self._call_id = call_context.call_id
        self.multi_user_transcriber = multi_user_transcriber

    def _finish_if_empty(self):
        """End the call's transcript, unless the agent only lost its own connection: everyone then
        comes back with "reconnected", or the SDK gives up with "disconnected"."""
        if not self.tracker.is_empty():
            return
        if self.ctx.room.connection_state == rtc.ConnectionState.CONN_RECONNECTING:
            logger.info("room_empty_ignored | reason=agent_reconnecting")
            return
        logger.info(f"room_empty | trigger_reason=all_participants_left")
        asyncio.create_task(self.cleanup_manager.run(reason="room_empty"))

    def register_handlers(self):
        @self.ctx.room.on("reconnected")
        def on_reconnected():  # pyright: ignore[reportUnusedFunction]
            logger.info(f"room_reconnected | participants={len(self.tracker.active_participants)}")
            self._finish_if_empty()

        @self.ctx.room.on("disconnected")
        def on_disconnected(*_):  # pyright: ignore[reportUnusedFunction]
            self._finish_if_empty()

        @self.ctx.room.on("participant_connected")
        def on_participant_connected(participant: rtc.RemoteParticipant):  # pyright: ignore[reportUnusedFunction]
            self.tracker.add(participant)
            participant_name = participant.name or participant.identity
            self.call_context.add_participant(participant_name, participant.identity)
            logger.info(f"participant_joined | participant_id={participant.identity}, participant_name={participant_name}, total_participants={len(self.tracker.get_all())}")
            
            # Send current AI controller state to the new joiner
            if self.ai_manager:
                controller_info = self.ai_manager.get_controller_info()
                if controller_info.get("controller_id"):
                    logger.info(f"controller_state_transferred_to_joiner | joiner_id={participant.identity}, controller_id={controller_info.get('controller_id')}")
                asyncio.create_task(self.ai_manager.send_controller_state_to_participant(participant.identity))

        @self.ctx.room.on("participant_disconnected")
        def on_participant_disconnected(participant: rtc.RemoteParticipant):  # pyright: ignore[reportUnusedFunction]
            self.tracker.remove(participant)
            participant_name = participant.name or participant.identity
            remaining = len(self.tracker.active_participants)
            logger.info(f"participant_left | participant_id={participant.identity}, participant_name={participant_name}, remaining_participants={remaining}")
            
            # Check if this participant was the AI controller and release control
            if self.ai_manager:
                controller_info = self.ai_manager.get_controller_info()
                if controller_info.get("controller_id") == participant.identity:
                    logger.info(f"ai_controller_left | participant_id={participant.identity}, participant_name={participant_name}, releasing_control=true")
                    asyncio.create_task(self.ai_manager.release_control())

            if self.tracker.is_empty():
                asyncio.get_running_loop().call_later(ROOM_EMPTY_CONFIRM_S, self._finish_if_empty)

        # MultiUserTranscriber subscribes to tracks itself.
        # MultiUserTranscriber event handlers will be registered in main.py after agent is fully ready
        if self.multi_user_transcriber is not None:
            logger.info(f"room_lifecycle_initialized | initial_participants={len(self.tracker.active_participants)}")

    async def cleanup(self):
        """Clean up transcription resources."""
        if self.multi_user_transcriber is not None:
            await self.multi_user_transcriber.aclose()
            logger.info(f"transcriber_cleanup_completed")
