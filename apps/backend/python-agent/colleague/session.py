"""
Xyne Colleague in one call: who talks to it, hearing that person, and speaking back with Ming.

Who talks to it is Xyne AI's control protocol (ai/session_manager.py, dashboard roomMachine
VOICE_AGENT_*), answering only messages whose `agent` is this colleague's identity:
  from people:  ai_voice_toggle {enabled}, ai_control_request, ai_control_transfer {new_controller_*}
  from us:      ai_controller_changed {controller, controllerName}
Asking for control while someone has it is between the dashboards (they show the controller the
request); the controller approving it sends ai_control_transfer.

The colleague hears the controller's microphone only; Silero ends a turn when they pause, and the
turn goes to Ming, which answers out loud. Call memory is Xyne Automatic's transcript
(call:<id>:conversation in Redis): what others said reaches Ming as notes, never as requests.
"""
import asyncio
import json
from dataclasses import dataclass
from typing import List, Optional

import redis.asyncio as redis
from livekit import rtc
from livekit.agents import JobContext, vad as agents_vad

from colleague.ming import SAMPLE_RATE, MingVoice
from config.logging import get_logger

logger = get_logger(__name__)

FRAME = SAMPLE_RATE // 50   # 20 ms
MIN_TURN_SECONDS = 0.3
ANNOUNCE_DELAY = 1.5         # data sent the instant someone connects can reach them before they know us
MAX_CONTEXT_LINES = 60


@dataclass
class Person:
    identity: str
    name: str


def _is_person(p: rtc.RemoteParticipant) -> bool:
    return not p.identity.startswith("agent-")


class ColleagueSession:
    def __init__(self, ctx: JobContext, vad: agents_vad.VAD, ming_url: str, ming_model: str,
                 ming_voice: Optional[str], memory: Optional[redis.Redis], ming_api_key: Optional[str] = None):
        self.ctx = ctx
        self.room = ctx.room
        self.vad = vad
        self.memory = memory
        self.memory_key = f"call:{ctx.room.name}:conversation"
        self.memory_seen = 0.0        # spoken_at of the last transcript line already given to Ming
        self.controller: Optional[Person] = None
        self.source = rtc.AudioSource(SAMPLE_RATE, 1)
        self.listen_task: Optional[asyncio.Task] = None
        self.play_generation = 0
        self.play_buffer = b""
        self.ming = MingVoice(ming_url, ming_model, ming_voice, self._play, lambda: None, ming_api_key)
        self.speaking_until = 0.0

    @property
    def identity(self) -> str:
        return self.room.local_participant.identity

    async def start(self) -> None:
        track = rtc.LocalAudioTrack.create_audio_track("xyne-colleague-voice", self.source)
        await self.room.local_participant.publish_track(
            track, rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE))
        self.room.on("data_received", self._on_data)
        self.room.on("participant_connected", self._on_participant_connected)
        self.room.on("participant_disconnected", self._on_participant_disconnected)
        self.room.on("track_subscribed", self._on_track_subscribed)
        self.room.on("track_published", self._on_track_published)
        self.ctx.add_shutdown_callback(self.close)
        asyncio.get_running_loop().call_later(ANNOUNCE_DELAY, self._announce)
        logger.info(f"colleague_ready | identity={self.identity}")

    async def close(self) -> None:
        if self.listen_task:
            self.listen_task.cancel()
        await self.ming.close()

    # ── Who talks to the colleague ─────────────────────────────────────────────

    def _on_data(self, packet: rtc.DataPacket) -> None:
        sender = packet.participant
        if sender is None or not _is_person(sender):
            return
        try:
            m = json.loads(packet.data.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return
        if not isinstance(m, dict) or m.get("agent") != self.identity:
            return
        person = Person(sender.identity, sender.name or sender.identity)
        kind = m.get("type")
        if kind == "ai_voice_toggle":
            if m.get("enabled") and not self.controller:
                self._set_controller(person)
            elif not m.get("enabled") and self.controller and self.controller.identity == person.identity:
                self._set_controller(None)
        elif kind == "ai_control_request" and not self.controller:
            self._set_controller(person)
        elif kind == "ai_control_transfer" and self.controller and self.controller.identity == person.identity:
            new_id = m.get("new_controller_id")
            if new_id:
                self._set_controller(Person(new_id, m.get("new_controller_name") or new_id))

    def _on_participant_connected(self, p: rtc.RemoteParticipant) -> None:
        if _is_person(p):
            asyncio.get_running_loop().call_later(ANNOUNCE_DELAY, self._announce, [p.identity])

    def _on_participant_disconnected(self, p: rtc.RemoteParticipant) -> None:
        if self.controller and p.identity == self.controller.identity:
            self._set_controller(None)

    def _set_controller(self, person: Optional[Person]) -> None:
        previous = self.controller
        if (person and previous and person.identity == previous.identity) or (person is None and previous is None):
            return
        self.controller = person
        logger.info(f"colleague_controller | {'set' if person else 'cleared'}")
        self._subscribe(person.identity if person else None)
        self._announce()
        asyncio.ensure_future(self._greet(person, previous))

    async def _greet(self, person: Optional[Person], previous: Optional[Person]) -> None:
        if person:
            await self.ming.prepare()
            await self._give_memory()
            took_over = f", taking over from {previous.name}" if previous else ""
            self.ming.tell(f"{person.name} now talks with you{took_over}. Greet them by name in a few words.", reply=True)
        else:
            self._interrupt()
            if previous:
                self.ming.tell(f"{previous.name} stopped talking with you. Nobody is talking with you now.")

    def _announce(self, to: Optional[List[str]] = None) -> None:
        body = json.dumps({"type": "ai_controller_changed",
                           "controller": self.controller.identity if self.controller else None,
                           "controllerName": self.controller.name if self.controller else None})
        asyncio.ensure_future(self.room.local_participant.publish_data(
            body.encode(), reliable=True, destination_identities=to or []))

    def _subscribe(self, identity: Optional[str]) -> None:
        for p in self.room.remote_participants.values():
            for pub in p.track_publications.values():
                if pub.kind == rtc.TrackKind.KIND_AUDIO:
                    pub.set_subscribed(p.identity == identity and pub.source == rtc.TrackSource.SOURCE_MICROPHONE)

    # ── Hearing the controller ─────────────────────────────────────────────────

    def _on_track_published(self, pub: rtc.RemoteTrackPublication, p: rtc.RemoteParticipant) -> None:
        if self.controller and p.identity == self.controller.identity:
            self._subscribe(p.identity)

    def _on_track_subscribed(self, track: rtc.Track, pub: rtc.RemoteTrackPublication, p: rtc.RemoteParticipant) -> None:
        if track.kind != rtc.TrackKind.KIND_AUDIO or not self.controller or p.identity != self.controller.identity:
            return
        if self.listen_task:
            self.listen_task.cancel()
        self.listen_task = asyncio.create_task(self._listen(track, p.identity))

    async def _listen(self, track: rtc.Track, identity: str) -> None:
        audio = rtc.AudioStream(track, sample_rate=SAMPLE_RATE, num_channels=1)
        turns = self.vad.stream()

        async def feed() -> None:
            async for event in audio:
                turns.push_frame(event.frame)

        feeder = asyncio.create_task(feed())
        try:
            async for ev in turns:
                if not self.controller or self.controller.identity != identity:
                    break
                if ev.type == agents_vad.VADEventType.START_OF_SPEECH and self._speaking():
                    self._interrupt()   # talking over the colleague stops it
                elif ev.type == agents_vad.VADEventType.END_OF_SPEECH:
                    pcm = b"".join(bytes(f.data) for f in ev.frames)
                    if len(pcm) / 2 / SAMPLE_RATE >= MIN_TURN_SECONDS:
                        await self._turn(pcm)
        finally:
            feeder.cancel()
            await turns.aclose()
            await audio.aclose()

    async def _turn(self, pcm: bytes) -> None:
        if self._speaking():
            self._interrupt()
        await self.ming.prepare()
        await self._give_memory()
        logger.info(f"colleague_turn | ms={int(len(pcm) / 2 / SAMPLE_RATE * 1000)}")
        self.ming.commit(pcm)

    async def _give_memory(self) -> None:
        """New lines of Xyne Automatic's transcript since the last turn, as a note and as history."""
        if self.memory is None:
            return
        try:
            raw = await self.memory.zrangebyscore(self.memory_key, f"({self.memory_seen}", "+inf", withscores=True)
        except Exception as e:  # noqa: BLE001 — memory is best effort; the turn still goes out
            logger.warning(f"colleague_memory_unavailable | error={e}")
            return
        others: List[str] = []
        for line, score in raw[-MAX_CONTEXT_LINES:]:
            self.memory_seen = max(self.memory_seen, score)
            try:
                entry = json.loads(str(line))
            except ValueError:
                continue
            text = (entry.get("text") or "").strip()
            if not text or entry.get("source") == "ai":
                continue
            said = f"{entry.get('user') or 'Someone'}: {text}"
            self.ming.remember(said)
            if not self.controller or entry.get("participant_identity") != self.controller.identity:
                others.append(said)
        if others:
            self.ming.tell("From the call's transcript, what others said:\n" + "\n".join(others))

    # ── Speaking ───────────────────────────────────────────────────────────────

    def _speaking(self) -> bool:
        return self.ming.responding or asyncio.get_running_loop().time() < self.speaking_until

    async def _play(self, pcm: bytes) -> None:
        generation = self.play_generation
        self.play_buffer += pcm
        loop = asyncio.get_running_loop()
        self.speaking_until = max(loop.time(), self.speaking_until) + len(pcm) / 2 / SAMPLE_RATE
        while len(self.play_buffer) >= FRAME * 2 and generation == self.play_generation:
            chunk, self.play_buffer = self.play_buffer[:FRAME * 2], self.play_buffer[FRAME * 2:]
            await self.source.capture_frame(rtc.AudioFrame(chunk, SAMPLE_RATE, 1, FRAME))

    def _interrupt(self) -> None:
        self.ming.cancel()
        self.play_generation += 1
        self.play_buffer = b""
        self.speaking_until = 0.0
        self.source.clear_queue()
