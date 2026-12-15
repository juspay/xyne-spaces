"""Answers to "@xyne" questions in a Meet bot's chat (transcription.meet_chat_answers).

Run: python -m pytest tests/  (from apps/backend/python-agent)
"""
import asyncio
import base64
import json

import pytest
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

import fake_object_crypto as fake
from tests.test_sealed_transcript import WRAPPED
from transcription import meet_chat_answers as answers
from transcription.meet_chat import chat_key, seal_reply
from transcription.meet_chat_answers import MeetChatAnswerer, ask_document, is_question
from transcription.sealed import TranscriptKey

CALL = "room-abc"


def _key():
    return TranscriptKey(CALL, WRAPPED, fake.make_key(bytes(range(32))))


def _question(text="@xyne what did we decide about pricing?", **extra):
    return {"id": "m-1", "sender": "Ana", "text": text, "timestamp": 1.0, "from": "meet-bot-default", **extra}


@pytest.mark.parametrize(
    "text, asks",
    [
        ("@xyne what did we decide?", True),
        ("so @Xyne, any action items?", True),
        ("thanks @XYNE", True),
        ("mail me at ana@xyne.ai", False),
        ("@xyne2 hello", False),
        ("@xyne-bot hello", False),
        ("no mention here", False),
    ],
)
def test_finds_questions_for_xyne(text, asks):
    assert is_question({"text": text}) is asks


def test_never_answers_its_own_messages():
    assert not is_question({"text": "@xyne here is the answer", "own": True})


def test_the_ask_holds_the_question_after_the_meeting_and_keeps_its_latest_part():
    long_transcript = "".join(f"[00:{i % 60:02d}] Ravi: line {i}\n" for i in range(5000))
    document = ask_document(_question(), long_transcript, "[00:01] Ana: hi\n")
    formatted = document["formatted"]
    assert formatted.index("Meeting transcript so far") < formatted.index("Meeting chat so far") < formatted.index("Question from Ana")
    assert formatted.rstrip().endswith("@xyne what did we decide about pricing?")
    assert "line 4999" in formatted and "line 0\n" not in formatted
    assert len(formatted) < answers.MAX_TRANSCRIPT_CHARS + answers.MAX_CHAT_CHARS + 1000
    assert "(nothing has been said yet)" in ask_document(_question(), "", "")["formatted"]


class _Run:
    """An answerer whose backend is stubbed: it records the ask and answers with `reply`."""

    def __init__(self, reply=None, status=200, key=None, enabled=True):
        self.key = _key() if key is None else key
        self.asks = []
        self.sent = []
        self.answerer = MeetChatAnswerer(
            call_id=CALL,
            backend_url="http://backend",
            api_key="k",
            transcript_key=self.key or None,
            transcript_text=lambda: "[00:05] Ravi: we picked plan B\n",
            chat_text=lambda: "[00:06] Ana: @xyne what did we pick?\n",
            send_reply=self._send,
            enabled=enabled,
        )
        sealed = self.key.seal_value(reply, answers.PURPOSE) if (reply is not None and self.key) else None

        async def post(payload):
            self.asks.append(payload)
            return status, sealed

        self.answerer._post = post

    async def _send(self, question, answer):
        self.sent.append((question["id"], answer))

    def ask(self, *questions):
        async def go():
            taken = [self.answerer.consider(q) for q in questions]
            while self.answerer._worker is not None and not self.answerer._worker.done():
                await asyncio.sleep(0.01)
            return taken

        return asyncio.run(go())


@pytest.fixture(autouse=True)
def no_spacing(monkeypatch):
    monkeypatch.setattr(answers, "SPACING_S", 0.0)


def test_sends_the_meeting_sealed_and_posts_the_answer_it_opens():
    run = _Run(reply="  You picked plan B.  ")
    assert run.ask(_question()) == [True]
    assert run.sent == [("m-1", "You picked plan B.")]
    [payload] = run.asks
    assert payload["questionId"] == "m-1"
    sealed = base64.b64decode(payload["ask"])
    assert b"plan B" not in sealed and b"pricing" not in sealed
    formatted = run.key.open_document(sealed)["formatted"]
    assert "we picked plan B" in formatted and "what did we decide about pricing?" in formatted


def test_ignores_what_is_not_a_question():
    run = _Run(reply="x")
    assert run.ask(_question(text="just chatting"), _question(text="@xyne done", own=True)) == [False, False]
    assert run.asks == [] and run.sent == []


def test_never_asks_without_a_transcript_key():
    run = _Run(reply="x", key=False)
    assert run.ask(_question()) == [False]
    assert run.asks == []


def test_posts_nothing_when_the_answer_does_not_open_for_this_purpose():
    run = _Run(reply=None)
    run.answerer._post = None  # replaced below

    async def post(payload):
        return 200, run.key.seal_value("for something else", "summary")

    run.answerer._post = post
    run.ask(_question())
    assert run.sent == []


def test_stops_asking_this_meeting_when_the_backend_says_off():
    run = _Run(reply="x", status=403)
    run.ask(_question())
    assert run.sent == [] and run.answerer.enabled is False
    assert run.ask(_question(id="m-2")) == [False]


def test_a_failed_answer_does_not_stop_the_next():
    run = _Run(reply="Plan B.")
    calls = []

    async def post(payload):
        calls.append(payload["questionId"])
        if len(calls) == 1:
            return 502, None
        return 200, run.key.seal_value("Plan B.", answers.PURPOSE)

    run.answerer._post = post
    run.ask(_question(), _question(id="m-2"))
    assert calls == ["m-1", "m-2"] and run.sent == [("m-2", "Plan B.")]


def test_drops_questions_beyond_the_few_it_holds():
    run = _Run(reply="x")
    taken = run.ask(*[_question(id=f"m-{i}") for i in range(answers.MAX_PENDING + 3)])
    assert taken.count(True) <= answers.MAX_PENDING + 1


def test_the_reply_opens_only_as_a_reply_for_this_room():
    key = chat_key("test-call-key")
    envelope = json.loads(seal_reply(key, CALL, {"inReplyTo": "m-1", "to": "Ana", "text": "Plan B."}))
    nonce, sealed = base64.b64decode(envelope["n"]), base64.b64decode(envelope["c"])
    opened = AESGCM(key).decrypt(nonce, sealed, b"xyne-meet-chat-reply:v1|" + CALL.encode())
    assert json.loads(opened) == {"inReplyTo": "m-1", "to": "Ana", "text": "Plan B."}
    # Not a chat message, and not for another room.
    for aad in (b"xyne-meet-chat:v1|" + CALL.encode(), b"xyne-meet-chat-reply:v1|room-other"):
        with pytest.raises(InvalidTag):
            AESGCM(key).decrypt(nonce, sealed, aad)


# The bot opens these exact bytes (apps/meet-bot test/meetChat.test.ts REPLY_VECTOR).
REPLY_VECTOR = (
    '{"v": 1, "n": "AAECAwQFBgcICQoL", "c": "eKs7/77FqBenTzOiP0xihaegsA1yJWxoMn3oHF0mRgGM+dmfrgAn9DAbbXW5ZH4jpfYvJaYzDU1b4gGQe9/'
    'VQwmQorC0yFmXh5pHeHTJXQ=="}'
)


def test_the_reply_seals_exactly_as_the_bot_opens_it(monkeypatch):
    import transcription.meet_chat as meet_chat

    monkeypatch.setattr(meet_chat.os, "urandom", lambda n: bytes(range(n)))
    sealed = seal_reply(chat_key("test-call-key"), CALL, {"inReplyTo": "m-1", "to": "Ana", "text": "You picked plan B."})
    assert sealed.decode() == REPLY_VECTOR
