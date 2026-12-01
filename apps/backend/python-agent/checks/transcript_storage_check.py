"""Checks for the agent's transcript storage: per-line formatting, sealed flushes, rejoin and
the transcript-ready payload.

Run with `pytest checks/transcript_storage_check.py`. The sealing checks need the private
`xyne_object_crypto` wheel and are skipped without it (an open-source checkout); the rest use a
stand-in sealer. The formatting fixture is also checked against the backend's own formatter
(apps/backend/src/services/transcriptFormat.test.ts), so the two cannot drift apart.
"""
import asyncio
import base64
import hashlib
import json
import os
import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from infra import transcript_crypto
from infra.storage_base import StorageBucket, StoredObject
from transcription.formatter import TranscriptFormatter, format_timestamp
from transcription.storage import TranscriptionStorage, transcript_path

FIXTURES = Path(__file__).resolve().parent / "fixtures"
WRAPPED = "ENC:v1|ws-dek|abc"


class MemoryBucket(StorageBucket):
    def __init__(self):
        self.objects: dict[str, StoredObject] = {}
        self.writes = 0
        self.read_error: Exception | None = None

    @property
    def name(self) -> str:
        return "memory"

    def read_object(self, filename: str) -> StoredObject | None:
        if self.read_error is not None:
            raise self.read_error
        return self.objects.get(filename)

    def write_object(self, filename, data, content_type, metadata):
        self.writes += 1
        self.objects[filename] = StoredObject(data=bytes(data), metadata=dict(metadata))


class FakeSealer:
    """Stand-in with the TranscriptSealer interface (reversible, clearly not plaintext)."""

    def __init__(self, wrapped_key: str = WRAPPED):
        self.wrapped_key = wrapped_key

    def seal(self, text: str) -> bytes:
        return b"XYD1" + text.encode("utf-8")[::-1]

    def open(self, sealed: bytes) -> str:
        if not sealed.startswith(b"XYD1"):
            raise transcript_crypto.TranscriptCryptoError("not sealed")
        return sealed[4:][::-1].decode("utf-8")


def run(coro):
    return asyncio.run(coro)


def entries():
    return json.loads((FIXTURES / "transcript_entries.json").read_text("utf-8"))


async def write_all(storage, items):
    for e in items:
        await storage.write(e)
    await storage.flush()


# --- formatting ---------------------------------------------------------------------------

def test_formatter_matches_the_backend_fixture():
    f = TranscriptFormatter()
    for e in entries():
        f.add(e["user"], e["text"], e["timestamp"])
    assert f.render() == (FIXTURES / "transcript_formatted.txt").read_text("utf-8")
    assert f.entry_count == len(entries())


def test_timestamps():
    assert format_timestamp(0) == "00:00"
    assert format_timestamp(59.99) == "00:59"
    assert format_timestamp(3599.5) == "59:59"
    assert format_timestamp(3600) == "01:00:00"


def test_only_the_last_line_changes():
    f = TranscriptFormatter()
    f.add("A", "one", 100.0)
    f.add("A", "two", 110.0)
    assert f.render() == "[00:00] A: one two\n"
    f.add("B", "three", 111.0)
    assert f.render() == "[00:00] A: one two\n[00:11] B: three\n"


# --- storage ------------------------------------------------------------------------------

def test_plaintext_without_a_key():
    bucket = MemoryBucket()
    storage = TranscriptionStorage("room-1", "room-1", bucket=bucket, flush_every_n=0)
    run(write_all(storage, entries()))
    obj = bucket.objects[transcript_path("room-1")]
    assert obj.data.decode("utf-8") == (FIXTURES / "transcript_formatted.txt").read_text("utf-8")
    assert "enc-v" not in obj.metadata
    e = entries()
    assert storage.ready_payload() == {
        "path": "transcriptions/room-1.txt",
        "entryCount": len(e),
        "encrypted": False,
        "durationSeconds": round(e[-1]["timestamp"] - e[0]["timestamp"]),
        "participantCount": len({x["user"] for x in e if x["user"]}),
    }


def test_every_flush_is_sealed():
    bucket = MemoryBucket()
    storage = TranscriptionStorage("room-1", "room-1", bucket=bucket, sealer=FakeSealer(), flush_every_n=2)

    async def go():
        for e in entries():
            await storage.write(e)
            await asyncio.sleep(0)  # let incremental flushes run
            obj = bucket.objects.get("transcriptions/room-1.txt")
            if obj is not None:
                assert obj.data.startswith(b"XYD1") and b"Asha" not in obj.data
                assert obj.metadata["enc-v"] == "3" and obj.metadata["enc-wdek"] == WRAPPED
        await asyncio.gather(*storage._flush_tasks)
        assert bucket.writes >= 1, "flushed while the call runs, not only at the end"
        await storage.flush()

    run(go())
    obj = bucket.objects["transcriptions/room-1.txt"]
    assert FakeSealer().open(obj.data) == (FIXTURES / "transcript_formatted.txt").read_text("utf-8")
    assert storage.ready_payload()["encrypted"] is True


def test_rejoin_continues_the_prior_transcript():
    bucket = MemoryBucket()
    first = TranscriptionStorage("room-1", "room-1", bucket=bucket, sealer=FakeSealer(), flush_every_n=0)
    run(write_all(first, [{"user": "A", "text": "before", "timestamp": 1000.0}]))
    second = TranscriptionStorage("room-1", "room-1", bucket=bucket, sealer=FakeSealer(), flush_every_n=0)
    # Same speaker within 30 s: a rejoin still starts a new line, timed from the call's start.
    run(write_all(second, [{"user": "A", "text": "after", "timestamp": 1075.0}]))
    obj = bucket.objects["transcriptions/room-1.txt"]
    assert FakeSealer().open(obj.data) == "[00:00] A: before\n[01:15] A: after\n"
    assert obj.metadata["transcript-entries"] == "2"
    assert second.ready_payload()["entryCount"] == 2
    assert second.ready_payload()["durationSeconds"] == 75


def test_rejoin_seals_a_prior_plaintext_transcript():
    bucket = MemoryBucket()
    run(write_all(TranscriptionStorage("r", "r", bucket=bucket, flush_every_n=0), [{"user": "A", "text": "clear", "timestamp": 5.0}]))
    run(write_all(TranscriptionStorage("r", "r", bucket=bucket, sealer=FakeSealer(), flush_every_n=0), [{"user": "B", "text": "x", "timestamp": 6.0}]))
    obj = bucket.objects["transcriptions/r.txt"]
    assert obj.metadata["enc-v"] == "3"
    assert FakeSealer().open(obj.data) == "[00:00] A: clear\n[00:01] B: x\n"


@pytest.mark.parametrize(
    "metadata,sealer",
    [
        ({"enc-v": "2"}, FakeSealer()),  # a backend container
        ({"enc-v": "3", "enc-wdek": "ENC:v1|ws-dek|other", "transcript-start": "1.0"}, FakeSealer()),  # another key
        ({"enc-v": "3", "enc-wdek": WRAPPED, "transcript-start": "1.0"}, None),  # encrypted, no key here
    ],
)
def test_an_unreadable_prior_transcript_is_never_overwritten(metadata, sealer):
    bucket = MemoryBucket()
    prior = StoredObject(data=b"XYD1secret", metadata=metadata)
    bucket.objects["transcriptions/r.txt"] = prior
    storage = TranscriptionStorage("r", "r", bucket=bucket, sealer=sealer, flush_every_n=1)
    run(write_all(storage, entries()[:3]))
    assert bucket.objects["transcriptions/r.txt"] is prior and bucket.writes == 0
    assert storage.ready_payload() is None


def test_a_transient_read_error_is_retried_not_overwritten_at_once():
    bucket = MemoryBucket()
    bucket.read_error = ConnectionError("flaky")
    storage = TranscriptionStorage("r", "r", bucket=bucket, flush_every_n=0, base_load_max_retries=2, base_load_backoff_cap_s=0)
    run(write_all(storage, entries()[:1]))
    # Gave up after retries (logged as accepted data loss) and wrote this session's text.
    assert bucket.writes == 1


def test_identified_transcript_is_its_own_object():
    bucket = MemoryBucket()
    storage = TranscriptionStorage("r_identified", "r", bucket=bucket, sealer=FakeSealer(), identified=True, flush_every_n=0)
    run(write_all(storage, entries()[:2]))
    assert set(bucket.objects) == {"transcriptions/r_identified.txt"}


def test_nothing_written_means_no_payload():
    storage = TranscriptionStorage("r", "r", bucket=MemoryBucket(), flush_every_n=0)
    run(storage.flush())
    assert storage.ready_payload() is None


def test_a_key_needs_a_bucket():
    with pytest.raises(ValueError):
        TranscriptionStorage("r", "r", bucket=None, sealer=FakeSealer())


# --- the private binding (skipped without the wheel) ----------------------------------------

needs_wheel = pytest.mark.skipif(not transcript_crypto.AVAILABLE, reason="xyne_object_crypto wheel not installed")


def _grant(server, agent_point: bytes, call: str, exp_ms: int) -> str:
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF

    server_point = server.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    shared = server.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), agent_point))
    gk = HKDF(hashes.SHA256(), 32, salt=agent_point + server_point, info=b"call-storage/v1" + call.encode()).derive(shared)
    body = {"k": base64.b64encode(bytes(range(32))).decode(), "call": call,
            "wk": base64.b64encode(hashlib.sha256(WRAPPED.encode()).digest()).decode(), "exp": exp_ms}
    iv = os.urandom(12)
    return base64.b64encode(iv + AESGCM(gk).encrypt(iv, json.dumps(body).encode(), None)).decode()


def _transit_and_server():
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    from infra.agent_transit import load_agent_transit

    agent = ec.generate_private_key(ec.SECP256R1())
    server = ec.generate_private_key(ec.SECP256R1())
    server_b64 = base64.b64encode(server.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)).decode()
    scalar_hex = agent.private_numbers().private_value.to_bytes(32, "big").hex()
    transit = load_agent_transit({"AGENT_TRANSIT_CLIENT_KEY": f"1:{scalar_hex}", "AGENT_TRANSIT_SERVER_KEYS": f"2:{server_b64}"})
    agent_point = agent.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    return transit, server, agent_point


@needs_wheel
def test_real_sealer_round_trip_and_binding():
    transit, server, agent_point = _transit_and_server()
    grant = _grant(server, agent_point, "room-1", int(time.time() * 1000) + 300_000)
    sealer = transcript_crypto.sealer_from_grant(transit, "room-1", {"wrappedKey": WRAPPED, "grant": grant, "keyVersion": 2})
    sealed = sealer.seal("[00:00] A: hi\n")
    assert b"hi" not in sealed and sealer.open(sealed) == "[00:00] A: hi\n"
    assert "redacted" in repr(sealer)
    with pytest.raises(TypeError):
        __import__("pickle").dumps(sealer)
    for bad in (
        {"wrappedKey": WRAPPED, "grant": grant, "keyVersion": 2, "_room": "room-2"},
        {"wrappedKey": "ENC:v1|ws-dek|other", "grant": grant, "keyVersion": 2},
        {"wrappedKey": WRAPPED, "grant": grant, "keyVersion": 7},
        {"wrappedKey": WRAPPED, "grant": _grant(server, agent_point, "room-1", int(time.time() * 1000) - 60_000), "keyVersion": 2},
    ):
        room = bad.pop("_room", "room-1")
        with pytest.raises(transcript_crypto.TranscriptCryptoError):
            transcript_crypto.sealer_from_grant(transit, room, bad)


@needs_wheel
def test_real_sealer_in_storage():
    transit, server, agent_point = _transit_and_server()
    grant = _grant(server, agent_point, "room-1", int(time.time() * 1000) + 300_000)
    sealer = transcript_crypto.sealer_from_grant(transit, "room-1", {"wrappedKey": WRAPPED, "grant": grant, "keyVersion": 2})
    bucket = MemoryBucket()
    run(write_all(TranscriptionStorage("room-1", "room-1", bucket=bucket, sealer=sealer, flush_every_n=3), entries()))
    obj = bucket.objects["transcriptions/room-1.txt"]
    assert transcript_crypto.is_sealed(obj.data) and b"Asha" not in obj.data
    assert sealer.open(obj.data) == (FIXTURES / "transcript_formatted.txt").read_text("utf-8")
