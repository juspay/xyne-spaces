"""The transcript ends when everyone has left, not when the agent loses its own connection."""
import asyncio
from types import SimpleNamespace

import pytest
from livekit import rtc

from orchestration import ParticipantTracker, room_lifecycle

CONNECTED = rtc.ConnectionState.CONN_CONNECTED
RECONNECTING = rtc.ConnectionState.CONN_RECONNECTING


class FakeRoom:
    def __init__(self):
        self.connection_state = CONNECTED
        self.handlers = {}

    def on(self, event):
        return lambda fn: self.handlers.setdefault(event, fn)

    def emit(self, event, *args):
        self.handlers[event](*args)


class FakeCleanup:
    def __init__(self):
        self.reasons = []

    async def run(self, reason):
        self.reasons.append(reason)


HUMAN = SimpleNamespace(sid="PA_1", identity="human", name="Human")


@pytest.fixture
def call(monkeypatch):
    monkeypatch.setattr(room_lifecycle, "ROOM_EMPTY_CONFIRM_S", 0.02)
    room, cleanup, tracker = FakeRoom(), FakeCleanup(), ParticipantTracker()
    context = SimpleNamespace(call_id="c", add_participant=lambda *_: None)
    room_lifecycle.RoomLifecycle(SimpleNamespace(room=room), tracker, cleanup, context).register_handlers()
    tracker.add(HUMAN)
    return room, cleanup


def run(steps):
    async def main():
        steps()
        await asyncio.sleep(0.1)

    asyncio.run(main())


def test_everyone_leaving_ends_the_transcript(call):
    room, cleanup = call
    run(lambda: room.emit("participant_disconnected", HUMAN))
    assert cleanup.reasons == ["room_empty"]


@pytest.mark.parametrize("state_when_reported", [CONNECTED, RECONNECTING])
def test_a_full_reconnect_does_not(call, state_when_reported):
    room, cleanup = call

    async def main():
        room.connection_state = state_when_reported
        room.emit("participant_disconnected", HUMAN)
        room.connection_state = RECONNECTING
        await asyncio.sleep(0.05)
        assert cleanup.reasons == []
        room.emit("participant_connected", HUMAN)
        room.connection_state = CONNECTED
        room.emit("reconnected")
        await asyncio.sleep(0.05)

    asyncio.run(main())
    assert cleanup.reasons == []


@pytest.mark.parametrize("event", ["reconnected", "disconnected"])
def test_everyone_gone_after_the_reconnect_ends_it(call, event):
    room, cleanup = call

    def steps():
        room.connection_state = RECONNECTING
        room.emit("participant_disconnected", HUMAN)
        room.connection_state = CONNECTED if event == "reconnected" else rtc.ConnectionState.CONN_DISCONNECTED
        room.emit(event)

    run(steps)
    assert cleanup.reasons and set(cleanup.reasons) == {"room_empty"}


@pytest.mark.parametrize("enabled", [True, False])
def test_audio_is_asked_for_again_after_a_reconnect_unless_transcription_is_off(enabled):
    from modules.multi_user_transcriber import MultiUserTranscriber

    asked = []

    def publication(kind):
        return SimpleNamespace(kind=kind, sid="TR_1", muted=False, set_subscribed=lambda on: asked.append((kind, on)))

    pubs = {"a": publication(rtc.TrackKind.KIND_AUDIO), "v": publication(rtc.TrackKind.KIND_VIDEO)}
    t = MultiUserTranscriber.__new__(MultiUserTranscriber)
    t.ctx = SimpleNamespace(room=SimpleNamespace(remote_participants={"human": SimpleNamespace(identity="human", track_publications=pubs)}))
    t._enabled = enabled
    t._on_reconnected()
    assert asked == ([(rtc.TrackKind.KIND_AUDIO, True)] if enabled else [])
