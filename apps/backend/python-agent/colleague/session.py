"""
Xyne Colleague in one call: who talks to it, hearing that person, and speaking back with Ming.

Who talks to it is Xyne AI's control protocol (ai/session_manager.py, dashboard roomMachine
VOICE_AGENT_*), answering only messages whose `agent` is this colleague's identity:
  from people:  ai_voice_toggle {enabled}, ai_control_request, ai_control_transfer {new_controller_*}
  from us:      ai_controller_changed {controller, controllerName}
                colleague_status {working, activity, ready}: its work, shown on its tile, never said. `ready`
                is a result waiting for someone to take control (ai_voice_toggle) to hear it.
Asking for control while someone has it is between the dashboards (they show the controller the
request); the controller approving it sends ai_control_transfer.

The colleague hears the controller's microphone only; Silero ends a turn when they pause, and the
turn goes to the conductor (colleague/conductor.py), which has Ming answer it out loud or hands it to
the colleague's claw agent (colleague/claw.py). Call memory is Xyne Automatic's transcript
(call:<id>:conversation in Redis, unread when sealed): what others said reaches Ming as notes, never as
requests.
"""
import asyncio
import json
from typing import List, Optional

import redis.asyncio as redis
from livekit import rtc
from livekit.agents import JobContext, vad as agents_vad

from colleague.claw import Backend
from colleague.conductor import Conductor, Person
from colleague.ming import SAMPLE_RATE
from colleague.prompts import Prompts
from config.logging import get_logger

logger = get_logger(__name__)

FRAME = SAMPLE_RATE // 50   # 20 ms
MIN_TURN_SECONDS = 0.4        # speech shorter than this (a cough, a click) is not a turn
PAUSE_SECONDS = 0.2          # quiet this long inside a turn starts transcribing it early
ANNOUNCE_DELAY = 1.5         # data sent the instant someone connects can reach them before they know us


def _is_person(p: rtc.Participant) -> bool:
    return not p.identity.startswith("agent-")


class ColleagueSession:
    def __init__(self, ctx: JobContext, vad: agents_vad.VAD, ming_url: str, ming_model: str,
                 ming_voice: Optional[str], memory: Optional[redis.Redis], backend: Backend, prompt_set: Prompts = Prompts()):
        self.ctx = ctx
        self.room = ctx.room
        self.vad = vad
        self.controller: Optional[Person] = None
        self.source = rtc.AudioSource(SAMPLE_RATE, 1)
        self.listen_task: Optional[asyncio.Task] = None
        self.play_generation = 0
        self.play_buffer = b""
        self.conductor = Conductor(ctx.room.name, memory, backend, ming_url, ming_model, ming_voice, self._play,
                                   self._on_status, prompt_set)
        self.status: dict = self.conductor.status()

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
        self.room.on("active_speakers_changed", self._on_active_speakers)
        self.ctx.add_shutdown_callback(self.close)
        self.conductor.start()
        asyncio.get_running_loop().call_later(ANNOUNCE_DELAY, self._announce)
        logger.info(f"colleague_ready | identity={self.identity}")

    async def close(self) -> None:
        if self.listen_task:
            self.listen_task.cancel()
        await self.conductor.close()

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
        self.conductor.on_controller(person, previous)
        self._announce()
        if person is None:
            self._interrupt()

    def _announce(self, to: Optional[List[str]] = None) -> None:
        body = json.dumps({"type": "ai_controller_changed",
                           "controller": self.controller.identity if self.controller else None,
                           "controllerName": self.controller.name if self.controller else None})
        self._publish(body, to)
        if to:   # someone who just joined; everyone else has had it as it changed
            self._send_status(to)

    def _on_status(self, status: dict) -> None:
        if status != self.status:
            self.status = status
            self._send_status()

    def _send_status(self, to: Optional[List[str]] = None) -> None:
        self._publish(json.dumps({"type": "colleague_status", **self.status}), to)

    def _publish(self, body: str, to: Optional[List[str]] = None) -> None:
        asyncio.ensure_future(self.room.local_participant.publish_data(
            body.encode(), reliable=True, destination_identities=to or []))

    def _subscribe(self, identity: Optional[str]) -> None:
        for p in self.room.remote_participants.values():
            for pub in p.track_publications.values():
                if pub.kind == rtc.TrackKind.KIND_AUDIO:
                    pub.set_subscribed(p.identity == identity and pub.source == rtc.TrackSource.SOURCE_MICROPHONE)

    def _on_active_speakers(self, speakers: List[rtc.Participant]) -> None:
        self.conductor.people_talking(any(_is_person(p) for p in speakers))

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
        speech: List[bytes] = []   # the turn so far: Silero's buffer at its start, then each window after
        paused = kept_talking = False
        try:
            async for ev in turns:
                if not self.controller or self.controller.identity != identity:
                    break
                if ev.type == agents_vad.VADEventType.START_OF_SPEECH:
                    speech, paused, kept_talking = [bytes(f.data) for f in ev.frames], False, False
                    if self._speaking():
                        self._interrupt()   # talking over the colleague stops it
                elif ev.type == agents_vad.VADEventType.INFERENCE_DONE and ev.speaking:
                    speech += [bytes(f.data) for f in ev.frames]
                    if not kept_talking and ev.speech_duration >= MIN_TURN_SECONDS:
                        kept_talking = True   # a reply still held answers what they said before
                        self.conductor.voice.drop_held("they kept talking")
                    if not paused and ev.raw_accumulated_silence >= PAUSE_SECONDS and ev.speech_duration >= MIN_TURN_SECONDS:
                        paused = True
                        self.conductor.speculate(b"".join(speech))
                    elif paused and ev.raw_accumulated_silence == 0:
                        paused = False
                        self.conductor.unspeculate()
                elif ev.type == agents_vad.VADEventType.END_OF_SPEECH:
                    if ev.speech_duration >= MIN_TURN_SECONDS:
                        await self._turn(b"".join(bytes(f.data) for f in ev.frames))
                    else:
                        self.conductor.unspeculate()
        finally:
            feeder.cancel()
            await turns.aclose()
            await audio.aclose()

    async def _turn(self, pcm: bytes) -> None:
        if self._speaking():
            self._interrupt()
        logger.info(f"colleague_turn | ms={int(len(pcm) / 2 / SAMPLE_RATE * 1000)}")
        await self.conductor.turn(pcm)

    # ── Speaking ───────────────────────────────────────────────────────────────

    def _speaking(self) -> bool:
        return self.conductor.voice.speaking

    async def _play(self, pcm: bytes) -> None:
        generation = self.play_generation
        self.play_buffer += pcm
        while len(self.play_buffer) >= FRAME * 2 and generation == self.play_generation:
            chunk, self.play_buffer = self.play_buffer[:FRAME * 2], self.play_buffer[FRAME * 2:]
            await self.source.capture_frame(rtc.AudioFrame(chunk, SAMPLE_RATE, 1, FRAME))

    def _interrupt(self) -> None:
        self.conductor.voice.interrupt()
        self.play_generation += 1
        self.play_buffer = b""
        self.source.clear_queue()
