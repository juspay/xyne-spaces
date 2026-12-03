"""Checks for the agent's transcript storage: per-line formatting, sealed flushes, rejoin and
the transcript-ready payload.

Run with `make agent-checks` (CI runs it too). Sealing uses stand-ins: the private
`xyne_object_crypto` package's own tests (and its vectors from the encryption service) live in
the private repo; here only the agent's wiring to it is checked. The formatting fixture is also checked against the backend's own formatter
(apps/backend/src/services/transcriptFormat.test.ts), so the two cannot drift apart.
"""
import asyncio
import base64
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from infra import transcript_crypto
from infra.storage_base import ObjectChangedError, StorageBucket, StoredObject
from transcription.formatter import TranscriptFormatter, format_timestamp
from transcription.storage import TranscriptionStorage, transcript_path

FIXTURES = Path(__file__).resolve().parent / "fixtures"
WRAPPED = "ENC:v1|ws-dek|abc"


class MemoryBucket(StorageBucket):
    """In-memory bucket with versions and conditional writes, as GCS generations behave."""

    def __init__(self):
        self.objects: dict[str, StoredObject] = {}
        self.writes = 0
        self.read_error: Exception | None = None
        self.read_failures_left = 0
        self._generation = 0

    @property
    def name(self) -> str:
        return "memory"

    def read_object(self, filename: str) -> StoredObject | None:
        if self.read_error is not None:
            if self.read_failures_left == 0:
                raise self.read_error
            self.read_failures_left -= 1
            if self.read_failures_left == 0:
                self.read_error = None
            raise ConnectionError("flaky")
        return self.objects.get(filename)

    def put(self, filename, data, metadata=None):
        """An object written by someone else (another session, an earlier format)."""
        self._generation += 1
        self.objects[filename] = StoredObject(data=data, metadata=dict(metadata or {}), version=str(self._generation))
        return self.objects[filename]

    def write_object(self, filename, data, content_type, metadata, expected_version):
        current = self.objects.get(filename)
        if (current.version if current else None) != expected_version:
            raise ObjectChangedError(filename)
        self.writes += 1
        return self.put(filename, bytes(data), metadata).version


class FakeSealer:
    """Stand-in with the TranscriptSealer interface (reversible, clearly not plaintext)."""

    def __init__(self, wrapped_key: str = WRAPPED):
        self.wrapped_key = wrapped_key
        self.metadata = {"enc-v": "3", "enc-wdek": wrapped_key}

    def seal(self, text: str) -> bytes:
        return b"FAKE" + text.encode("utf-8")[::-1]

    def open(self, sealed: bytes) -> str:
        if not sealed.startswith(b"FAKE"):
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
    assert storage.ready_payload() == {"path": "transcriptions/room-1.txt", "encrypted": False}
    e = entries()
    assert obj.metadata["transcript-entries"] == str(len(e))
    assert obj.metadata["transcript-participants"] == str(len({x["user"] for x in e if x["user"]}))
    assert obj.metadata["transcript-bytes"] == str(len(obj.data))


def test_every_flush_is_sealed():
    bucket = MemoryBucket()
    storage = TranscriptionStorage("room-1", "room-1", bucket=bucket, sealer=FakeSealer(), flush_every_n=2)

    async def go():
        for e in entries():
            await storage.write(e)
            await asyncio.sleep(0)  # let incremental flushes run
            obj = bucket.objects.get("transcriptions/room-1.txt")
            if obj is not None:
                assert obj.data.startswith(b"FAKE") and b"Asha" not in obj.data
                assert obj.metadata["enc-v"] == "3" and obj.metadata["enc-wdek"] == WRAPPED
        await asyncio.gather(*storage._flush_tasks)
        assert bucket.writes >= 1, "flushed while the call runs, not only at the end"
        await storage.flush()

    run(go())
    obj = bucket.objects["transcriptions/room-1.txt"]
    text = (FIXTURES / "transcript_formatted.txt").read_text("utf-8")
    assert FakeSealer().open(obj.data) == text
    assert obj.metadata["transcript-bytes"] == str(len(text.encode("utf-8")))  # the text's, not the sealed object's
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
    assert float(obj.metadata["transcript-end"]) - float(obj.metadata["transcript-start"]) == 75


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
    prior = bucket.put("transcriptions/r.txt", b"FAKEsecret", metadata)
    storage = TranscriptionStorage("r", "r", bucket=bucket, sealer=sealer, flush_every_n=1)
    run(write_all(storage, entries()[:3]))
    assert bucket.objects["transcriptions/r.txt"] is prior and bucket.writes == 0
    assert storage.ready_payload() is None


def _prior_session(bucket):
    run(write_all(TranscriptionStorage("r", "r", bucket=bucket, flush_every_n=0),
                  [{"user": "A", "text": "earlier", "timestamp": 100.0}]))


def test_a_read_that_keeps_failing_never_overwrites_the_prior_transcript():
    bucket = MemoryBucket()
    _prior_session(bucket)
    prior = bucket.objects["transcriptions/r.txt"]
    bucket.read_error = ConnectionError("down")
    storage = TranscriptionStorage("r", "r", bucket=bucket, flush_every_n=1, base_load_max_retries=2, base_load_backoff_cap_s=0)
    run(write_all(storage, [{"user": "B", "text": "later", "timestamp": 130.0}]))
    assert bucket.objects["transcriptions/r.txt"] is prior and bucket.writes == 1
    assert storage.ready_payload() is None


def test_a_read_that_recovers_by_a_later_flush_keeps_both_sessions():
    bucket = MemoryBucket()
    _prior_session(bucket)
    bucket.read_error, bucket.read_failures_left = ConnectionError("flaky"), 2  # the first flush's two tries
    storage = TranscriptionStorage("r", "r", bucket=bucket, flush_every_n=1, base_load_max_retries=2, base_load_backoff_cap_s=0)

    async def go():
        await storage.write({"user": "B", "text": "later", "timestamp": 130.0})
        await asyncio.gather(*storage._flush_tasks)  # read fails twice: deferred, nothing written
        assert bucket.objects["transcriptions/r.txt"].data == b"[00:00] A: earlier\n"
        await storage.write({"user": "B", "text": "again", "timestamp": 135.0})
        await storage.flush()

    run(go())
    assert bucket.objects["transcriptions/r.txt"].data == b"[00:00] A: earlier\n[00:30] B: later again\n"


def test_another_sessions_write_is_never_overwritten():
    bucket = MemoryBucket()
    storage = TranscriptionStorage("r", "r", bucket=bucket, flush_every_n=0)

    async def go():
        await storage.write({"user": "A", "text": "mine", "timestamp": 100.0})
        await storage._incremental_flush()
        theirs = bucket.put("transcriptions/r.txt", b"[00:00] B: theirs\n")  # an overlapping session
        await storage.write({"user": "A", "text": "more", "timestamp": 200.0})
        await storage.flush()
        return theirs

    theirs = run(go())
    assert bucket.objects["transcriptions/r.txt"] is theirs
    assert storage.ready_payload() is None


def test_a_new_object_is_only_created_if_still_absent():
    bucket = MemoryBucket()
    storage = TranscriptionStorage("r", "r", bucket=bucket, flush_every_n=0)

    async def go():
        await storage.write({"user": "A", "text": "mine", "timestamp": 100.0})
        await storage._ensure_base_loaded()  # read: nothing there yet
        bucket.put("transcriptions/r.txt", b"[00:00] B: first\n")  # created meanwhile
        await storage.flush()

    run(go())
    assert bucket.objects["transcriptions/r.txt"].data == b"[00:00] B: first\n"


@pytest.mark.parametrize("timestamp", [None, 0, "12", True])
def test_an_entry_without_a_time_is_dropped(timestamp):
    bucket = MemoryBucket()
    storage = TranscriptionStorage("r", "r", bucket=bucket, flush_every_n=0)
    run(write_all(storage, [{"user": "A", "text": "untimed", "timestamp": timestamp},
                            {"user": "A", "text": "timed", "timestamp": 50.0}]))
    assert bucket.objects["transcriptions/r.txt"].data == b"[00:00] A: timed\n"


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


# --- wiring to the private package (a stand-in module) -----------------------------------------


class FakeCryptoModule:
    """Stand-in for `xyne_object_crypto` with its API; records what the agent hands it."""

    AVAILABLE = True

    def __init__(self):
        self.grant_calls: list[tuple] = []

    def call_storage_key_from_grant(self, scalar, server_point, grant, call_id, wrapped_key):
        self.grant_calls.append((scalar, server_point, grant, call_id, wrapped_key))
        if grant != "good-grant":
            raise ValueError("call storage key grant does not open")
        return object()

    def transcript_context(self, call_id):
        return f"ctx:{call_id}"

    def seal_object(self, key, context, plaintext):
        return b"FAKE" + context.encode() + b"|" + plaintext[::-1]

    def open_object(self, key, context, sealed):
        prefix = b"FAKE" + context.encode() + b"|"
        if not sealed.startswith(prefix):
            raise ValueError("stored object failed to decrypt")
        return sealed[len(prefix):][::-1]

    def is_sealed(self, data):
        return data.startswith(b"FAKE")


@pytest.fixture()
def fake_crypto(monkeypatch):
    fake = FakeCryptoModule()
    monkeypatch.setattr(transcript_crypto, "_crypto", fake)
    monkeypatch.setattr(transcript_crypto, "AVAILABLE", True)
    monkeypatch.setitem(sys.modules, "xyne_object_crypto", fake)
    return fake


def _transit():
    """An AgentTransit with a fresh agent key and server key version 2; returns the agent's
    scalar and the server point the package must receive."""
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    from infra.agent_transit import load_agent_transit

    agent = ec.generate_private_key(ec.SECP256R1())
    server_point = ec.generate_private_key(ec.SECP256R1()).public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    scalar = agent.private_numbers().private_value.to_bytes(32, "big")
    transit = load_agent_transit({
        "AGENT_TRANSIT_CLIENT_KEY": f"1:{scalar.hex()}",
        "AGENT_TRANSIT_SERVER_KEYS": f"2:{base64.b64encode(server_point).decode()}",
    })
    return transit, scalar, server_point


def test_sealer_from_grant_hands_the_package_the_right_inputs(fake_crypto):
    transit, scalar, server_point = _transit()
    sealer = transcript_crypto.sealer_from_grant(
        transit, "room-1", {"wrappedKey": WRAPPED, "grant": "good-grant", "keyVersion": 2})
    assert fake_crypto.grant_calls == [(scalar, server_point, "good-grant", "room-1", WRAPPED)]
    assert sealer.metadata == {"enc-v": "3", "enc-wdek": WRAPPED}
    sealed = sealer.seal("[00:00] A: hi\n")
    assert sealed.startswith(b"FAKEctx:room-1|") and sealer.open(sealed) == "[00:00] A: hi\n"
    assert "redacted" in repr(sealer)
    with pytest.raises(TypeError):
        __import__("pickle").dumps(sealer)


@pytest.mark.parametrize(
    "storage_key",
    [
        {"wrappedKey": WRAPPED, "grant": "bad-grant", "keyVersion": 2},  # the package refuses it
        {"wrappedKey": WRAPPED, "grant": "good-grant", "keyVersion": 7},  # unknown server version
        {"wrappedKey": WRAPPED, "grant": "good-grant"},  # malformed
        {"wrappedKey": WRAPPED, "grant": "good-grant", "keyVersion": "x"},
    ],
)
def test_sealer_from_grant_refusals_become_transcript_errors(fake_crypto, storage_key):
    transit, _, _ = _transit()
    with pytest.raises(transcript_crypto.TranscriptCryptoError):
        transcript_crypto.sealer_from_grant(transit, "room-1", storage_key)


def test_agent_transit_has_no_api_that_hands_out_its_scalar():
    from infra.agent_transit import AgentTransit

    public = {name for name in dir(AgentTransit) if not name.startswith("_")}
    assert public == {"open", "open_call_key", "open_storage_grant"}


def test_without_the_package_there_is_no_sealer(monkeypatch):
    monkeypatch.setattr(transcript_crypto, "AVAILABLE", False)
    transit, _, _ = _transit()
    with pytest.raises(transcript_crypto.TranscriptCryptoError):
        transcript_crypto.sealer_from_grant(
            transit, "room-1", {"wrappedKey": WRAPPED, "grant": "good-grant", "keyVersion": 2})


def test_sealer_from_grant_in_storage(fake_crypto):
    transit, _, _ = _transit()
    sealer = transcript_crypto.sealer_from_grant(
        transit, "room-1", {"wrappedKey": WRAPPED, "grant": "good-grant", "keyVersion": 2})
    bucket = MemoryBucket()
    run(write_all(TranscriptionStorage("room-1", "room-1", bucket=bucket, sealer=sealer, flush_every_n=3), entries()))
    obj = bucket.objects["transcriptions/room-1.txt"]
    assert transcript_crypto.is_sealed(obj.data) and b"Asha" not in obj.data
    assert sealer.open(obj.data) == (FIXTURES / "transcript_formatted.txt").read_text("utf-8")
