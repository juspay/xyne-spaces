"""The Meet bot's chat: the data message the agent opens, and the object it stores.

Run: python -m pytest tests/  (from apps/backend/python-agent)
"""
import asyncio
import base64
import json

import pytest
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

import fake_object_crypto as fake
from tests.test_sealed_transcript import WRAPPED, FakeBucket
from transcription.meet_chat import (
    ChatPacketError,
    MeetChatStore,
    chat_key,
    chat_path,
    format_chat,
    open_chat_packet,
)
from transcription.sealed import TranscriptKey

CALL = "room-abc"
CALL_KEY = "test-call-key"
# Made by the bot's sealChatMessage (apps/meet-bot test/meetChat.test.ts holds the same bytes).
VECTOR = (
    b'{"v":1,"n":"AAECAwQFBgcICQoL","c":"eKs79c6a+hbzKn6sJx8lhu704ANoJVlpcWePUXEtXQGM+4+Oswxx7ChTKkC6fn47uOE0M/g8U'
    b'lkU5U7yt2E7WuzYldtly/4x5Ds+ZpQwONiN6MGTDzwJMUiIMrjPlBZxx3TvzV83R4o="}'
)


def _packet(message, room=CALL, key=None, nonce=b"\x01" * 12):
    sealed = AESGCM(key or chat_key(CALL_KEY)).encrypt(nonce, json.dumps(message).encode(), b"xyne-meet-chat:v1|" + room.encode())
    return json.dumps({"v": 1, "n": base64.b64encode(nonce).decode(), "c": base64.b64encode(sealed).decode()}).encode()


def _message(i, sender="Ana", at=1765800000000):
    return {"id": f"m-{i}", "sender": sender, "text": f"message {i}", "sentAt": at + i * 1000}


# --- the data message ----------------------------------------------------------------------


def test_opens_the_bots_vector():
    assert open_chat_packet(chat_key(CALL_KEY), CALL, VECTOR) == {
        "id": "m-1",
        "sender": "Ana Gomez",
        "text": "hello https://x.io ✓",
        "timestamp": 1765800000.123,
    }


def test_refuses_another_room_another_key_or_tampering():
    with pytest.raises(ChatPacketError):
        open_chat_packet(chat_key(CALL_KEY), "room-other", VECTOR)
    with pytest.raises(ChatPacketError):
        open_chat_packet(chat_key("another-key"), CALL, VECTOR)
    envelope = json.loads(VECTOR)
    raw = bytearray(base64.b64decode(envelope["c"]))
    raw[0] ^= 1
    envelope["c"] = base64.b64encode(bytes(raw)).decode()
    with pytest.raises(ChatPacketError):
        open_chat_packet(chat_key(CALL_KEY), CALL, json.dumps(envelope).encode())


@pytest.mark.parametrize(
    "data",
    [b"not json", b"[]", b'{"v":2}', b'{"v":1,"n":"!!","c":"AA=="}', b'{"v":1,"n":"AAEC","c":"AA=="}'],
)
def test_refuses_malformed_envelopes(data):
    with pytest.raises(ChatPacketError):
        open_chat_packet(chat_key(CALL_KEY), CALL, data)


@pytest.mark.parametrize(
    "message",
    [
        {"sender": "Ana", "text": "x", "sentAt": 1},
        {"id": "", "sender": "Ana", "text": "x", "sentAt": 1},
        {"id": "m", "sender": "Ana", "text": "   ", "sentAt": 1},
        {"id": "m", "sender": 3, "text": "x", "sentAt": 1},
        {"id": "m", "sender": "Ana", "text": "x", "sentAt": True},
        {"id": "m", "sender": "Ana", "text": "x", "sentAt": -5},
    ],
)
def test_refuses_bad_messages(message):
    with pytest.raises(ChatPacketError):
        open_chat_packet(chat_key(CALL_KEY), CALL, _packet(message))


def test_bounds_long_fields():
    opened = open_chat_packet(chat_key(CALL_KEY), CALL, _packet({"id": "m", "sender": " " + "S" * 500, "text": "t" * 9000, "sentAt": 5}))
    assert len(opened["sender"]) == 200 and len(opened["text"]) == 8000


def test_formats_from_the_start_in_the_transcripts_line_format():
    messages = [
        {"id": "a", "sender": "Ana", "text": "two\nlines", "timestamp": 1000.0},
        {"id": "b", "sender": "Ravi", "text": "late", "timestamp": 1075.5},
    ]
    assert format_chat(messages, 990.0) == "[00:10] Ana: two lines\n[01:25] Ravi: late\n"
    assert format_chat(messages, None) == "[00:00] Ana: two lines\n[01:15] Ravi: late\n"
    assert format_chat([], None) == ""


# --- the stored object ---------------------------------------------------------------------


def _store(bucket, sealed=True, **kwargs):
    key = TranscriptKey(CALL, WRAPPED, fake.make_key(bytes(range(32)))) if sealed else None
    return MeetChatStore(call_id=CALL, safe_call_id=CALL, bucket=bucket, transcript_key=key, **kwargs), key


def _opened(message):
    return open_chat_packet(chat_key(CALL_KEY), CALL, _packet(message))


def test_stores_plain_json_without_sealing():
    bucket = FakeBucket()
    store, _ = _store(bucket, sealed=False)

    async def run():
        assert store.add(_opened(_message(2)))
        assert store.add(_opened(_message(1)))
        assert not store.add(_opened(_message(1)))  # the same message again
        await store.flush()

    asyncio.run(run())
    document = json.loads(bucket.objects[chat_path(CALL, False)])
    assert [m["id"] for m in document["messages"]] == ["m-1", "m-2"]
    assert document["stats"] == {"messageCount": 2}
    assert document["formatted"].startswith("[00:00] Ana: message 1\n")
    assert store.report() == {"path": "transcriptions/room-abc.chat.json", "sealed": False, "stats": {"messageCount": 2}}
    assert not store.add(_opened(_message(3)))  # closed after the final flush


def test_seals_under_the_calls_transcript_key():
    bucket = FakeBucket()
    store, key = _store(bucket)

    async def run():
        store.add(_opened(_message(1)))
        await store.flush()

    asyncio.run(run())
    path = chat_path(CALL, True)
    blob = bucket.objects[path]
    assert b"message 1" not in blob
    assert key.open_document(blob)["messages"][0]["text"] == "message 1"
    assert json.loads(bucket.metadata[path]["xyne-meet-chat-stats"]) == {"messageCount": 1}
    assert bucket.metadata[path]["xyne-wrapped-key"] == WRAPPED
    assert store.report()["sealed"] is True


def test_merges_what_an_earlier_session_stored():
    bucket = FakeBucket()
    first, key = _store(bucket)
    second, _ = _store(bucket)

    async def run():
        first.add(_opened(_message(1)))
        await first.flush()
        second.add(_opened(_message(1)))
        second.add(_opened(_message(2)))
        await second.flush()

    asyncio.run(run())
    messages = key.open_document(bucket.objects[chat_path(CALL, True)])["messages"]
    assert [m["id"] for m in messages] == ["m-1", "m-2"]
    assert second.report()["stats"] == {"messageCount": 2}


def test_never_writes_over_an_object_it_cannot_open():
    bucket = FakeBucket()
    bucket.put(chat_path(CALL, True), b"not a container")
    store, _ = _store(bucket)

    async def run():
        store.add(_opened(_message(1)))
        await store.flush()

    asyncio.run(run())
    assert bucket.objects[chat_path(CALL, True)] == b"not a container"
    assert store.report() is None


def test_stores_nothing_in_plaintext_where_sealing_is_required():
    bucket = FakeBucket()
    store, _ = _store(bucket, sealed=False, require_sealed=True)

    async def run():
        assert not store.add(_opened(_message(1)))
        await store.flush()

    asyncio.run(run())
    assert bucket.objects == {}
    assert store.report() is None


def test_uploads_during_the_meeting():
    bucket = FakeBucket()
    store, _ = _store(bucket, sealed=False)

    async def run(monkeypatch_delay):
        store.add(_opened(_message(1)))
        await asyncio.sleep(monkeypatch_delay)

    import transcription.meet_chat as module

    original = module.UPLOAD_DELAY_S
    module.UPLOAD_DELAY_S = 0.01
    try:
        asyncio.run(run(0.2))
    finally:
        module.UPLOAD_DELAY_S = original
    assert json.loads(bucket.objects[chat_path(CALL, False)])["stats"] == {"messageCount": 1}
