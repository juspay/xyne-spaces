"""Sealed transcripts: the grant the agent opens, the object it stores, the history it keeps.

Run: python -m pytest tests/  (from apps/backend/python-agent)
"""
import asyncio
import base64
import hashlib
import json
import os
import time

import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from infra.agent_transit import AgentTransit, AgentTransitError
from infra.storage_base import ANY_VERSION, ObjectChangedError, StorageBucket, VersionedObject
from transcription import file_container
from transcription import sealed as sealed_mod
from transcription.sealed import (
    SealedTranscriptError,
    TranscriptKey,
    format_transcript,
    number_segments,
    transcript_stats,
)
from transcription.storage import TranscriptionStorage

CALL = "room-abc"
WRAPPED = "ENC:v1|dek-1|wrapped"


def _point(private_key) -> bytes:
    return private_key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)


class FakeService:
    """The encryption service's side of `/transcription/storage-key` (encryption-rust call_storage_key_grant)."""

    def __init__(self):
        self.server = ec.generate_private_key(ec.SECP256R1())
        self.agent = ec.generate_private_key(ec.SECP256R1())
        self.key = os.urandom(32)

    def transit(self) -> AgentTransit:
        return AgentTransit(version=1, _private_key=self.agent, _server_points={3: _point(self.server)})

    def grant(self, call_id=CALL, wrapped=WRAPPED, exp_ms=None, info=b"call-storage/v1", for_call=None, k=None) -> str:
        shared = self.server.exchange(ec.ECDH(), self.agent.public_key())
        salt = _point(self.agent) + _point(self.server)
        key = HKDF(hashes.SHA256(), 32, salt, info + (for_call or call_id).encode()).derive(shared)
        payload = {
            "k": base64.b64encode(k if k is not None else self.key).decode(),
            "call": call_id,
            "wk": base64.b64encode(hashlib.sha256(wrapped.encode()).digest()).decode(),
            "exp": exp_ms if exp_ms is not None else int(time.time() * 1000) + 300_000,
        }
        iv = os.urandom(12)
        return base64.b64encode(iv + AESGCM(key).encrypt(iv, json.dumps(payload).encode(), None)).decode()


# --- grant -------------------------------------------------------------------------------


def test_grant_opens_to_the_call_key():
    svc = FakeService()
    assert svc.transit().open_call_storage_grant(CALL, svc.grant(), 3, WRAPPED) == svc.key


@pytest.mark.parametrize(
    "kwargs, version, wrapped, message",
    [
        ({"call_id": "room-other"}, 3, WRAPPED, "does not open"),  # sealed for another call's HKDF info
        ({"for_call": CALL, "call_id": "room-other"}, 3, WRAPPED, "another call"),  # right key, payload names another call
        ({}, 3, "ENC:v1|dek-1|other", "another wrapped key"),
        ({"exp_ms": 1}, 3, WRAPPED, "expired"),
        ({"info": b"call-ai-storage/v1"}, 3, WRAPPED, "does not open"),  # the egress proxy's grant
        ({}, 9, WRAPPED, "not pinned"),
        ({"k": b"short"}, 3, WRAPPED, "32 bytes"),
    ],
)
def test_grant_refused(kwargs, version, wrapped, message):
    svc = FakeService()
    with pytest.raises(AgentTransitError, match=message):
        svc.transit().open_call_storage_grant(CALL, svc.grant(**kwargs), version, wrapped)


@pytest.mark.parametrize("past_ms, opens", [(29_000, True), (31_000, False)])
def test_grant_expiry_allows_30s_of_clock_skew(past_ms, opens):
    svc = FakeService()
    grant = svc.grant(exp_ms=int(time.time() * 1000) - past_ms)
    if opens:
        assert svc.transit().open_call_storage_grant(CALL, grant, 3, WRAPPED) == svc.key
    else:
        with pytest.raises(AgentTransitError, match="expired"):
            svc.transit().open_call_storage_grant(CALL, grant, 3, WRAPPED)


def test_grant_for_another_agent_does_not_open():
    svc, other = FakeService(), FakeService()
    other.server = svc.server
    with pytest.raises(AgentTransitError, match="does not open"):
        svc.transit().open_call_storage_grant(CALL, other.grant(), 3, WRAPPED)


# --- sealed object -----------------------------------------------------------------------

ENTRIES = [
    {"user": "Asha", "text": "Hello there", "timestamp": 1000.0, "participant_identity": "u1"},
    {"user": "Asha", "text": "second part", "timestamp": 1010.5, "participant_identity": "u1"},
    {"user": "Ravi", "text": "Hi Asha", "timestamp": 1075.2, "participant_identity": "u2"},
    {"user": "Asha", "text": "much later", "timestamp": 4700.0, "participant_identity": "u1"},
]


def key(call=CALL) -> TranscriptKey:
    return TranscriptKey(call, WRAPPED, bytes(range(32)))


RAW_KEY = bytes(range(32))


def _plaintext(blob, object_id=CALL):
    return json.loads(file_container.open_container(AESGCM(RAW_KEY), blob, f"transcript:{object_id}"))


def test_seal_round_trip_and_no_plaintext():
    blob, stats = key().seal_transcript(ENTRIES)
    for word in (b"Hello", b"Asha", b"Ravi", b"much later"):
        assert word not in blob
    assert key().open_transcript(blob) == ENTRIES
    # The encryption service's file container, its key id naming the call.
    header, key_id, chunk_size = file_container.parse_header(blob)
    assert blob[:4] == b"XEF1" and key_id == "transcript:room-abc" and chunk_size == 64 * 1024
    assert stats == {
        "entryCount": 4,
        # Asha's first two lines are consolidated into one segment: three numbered segments.
        "segmentCount": 3,
        "speakerCount": 2,
        "charCount": len("Hello there") + len("second part") + len("Hi Asha") + len("much later"),
        "durationSeconds": 3700.0,
        "firstTimestamp": 1000.0,
        "lastTimestamp": 4700.0,
    }
    assert _plaintext(blob)["stats"] == stats
    assert key().object_metadata(stats) == {
        "xyne-transcript-stats": json.dumps(stats, separators=(",", ":")),
        "xyne-wrapped-key": WRAPPED,
    }


def test_segment_count_matches_the_numbered_lines():
    blob, stats = key().seal_transcript(ENTRIES)
    numbered = _plaintext(blob)["numbered"]
    assert stats["segmentCount"] == len([line for line in numbered.split("\n") if line.startswith("[")])
    assert stats["segmentCount"] < stats["entryCount"]


def test_sealed_plaintext_holds_formatted_and_numbered():
    blob, _ = key().seal_transcript(ENTRIES)
    plain = _plaintext(blob)
    assert plain["formatted"] == format_transcript(ENTRIES)
    assert plain["numbered"] == number_segments(plain["formatted"])


def test_a_long_transcript_spans_chunks_that_cannot_be_reordered_or_dropped():
    entries = [{"user": f"S{i % 3}", "text": "x" * 500, "timestamp": 1000.0 + i * 60} for i in range(400)]
    blob, _ = key().seal_transcript(entries)
    header, _, chunk_size = file_container.parse_header(blob)
    record = chunk_size + file_container.CHUNK_OVERHEAD
    assert len(blob) > len(header) + 2 * record  # three or more chunks
    assert key().open_transcript(blob) == entries
    first = blob[len(header) : len(header) + record]
    second = blob[len(header) + record : len(header) + 2 * record]
    swapped = header + second + first + blob[len(header) + 2 * record :]
    with pytest.raises(SealedTranscriptError, match="does not open"):
        key().open_transcript(swapped)
    with pytest.raises(SealedTranscriptError, match="does not open"):
        key().open_transcript(blob[: len(header) + 2 * record])  # the last chunks cut off


def test_tampered_or_other_call_or_key_refused():
    blob, _ = key().seal_transcript(ENTRIES)
    tampered = bytearray(blob)
    tampered[-20] ^= 1
    with pytest.raises(SealedTranscriptError, match="does not open"):
        key().open_transcript(bytes(tampered))
    with pytest.raises(SealedTranscriptError, match="another key id"):
        key("room-other").open_transcript(blob)
    with pytest.raises(SealedTranscriptError, match="another key id"):
        key().open_transcript(blob, f"{CALL}_identified")  # the identified transcript is its own object
    with pytest.raises(SealedTranscriptError, match="does not open"):
        TranscriptKey(CALL, WRAPPED, os.urandom(32)).open_transcript(blob)
    with pytest.raises(SealedTranscriptError, match="not an encrypted file container"):
        key().open_transcript(b'{"user":"Asha","text":"plain"}\n')


def test_cross_language_vector():
    """The vector the encryption service (Rust) and the viewer (TS) open too: tests/vectors."""
    with open(os.path.join(os.path.dirname(__file__), "vectors", "xef1_transcript.json")) as f:
        v = json.load(f)
    ivs = iter(bytes.fromhex(iv) for iv in v["ivs"])
    blob = file_container.seal(
        AESGCM(bytes.fromhex(v["key"])),
        v["keyId"],
        v["plaintext"].encode("utf-8"),
        chunk_size=v["chunkSize"],
        file_id=bytes.fromhex(v["fileId"]),
        iv_source=lambda n: next(ivs),
    )
    assert blob.hex() == v["container"]
    assert file_container.open_container(AESGCM(bytes.fromhex(v["key"])), blob, v["keyId"]).decode() == v["plaintext"]


def test_key_never_shows_in_repr_or_pickle():
    import pickle

    k = key()
    assert "TranscriptKey(call_id='room-abc')" == repr(k)
    with pytest.raises(TypeError):
        pickle.dumps(k)


def test_values_bound_to_purpose_and_call():
    sealed = key().seal_value('{"text":"secret"}', "history")
    assert "secret" not in sealed and sealed.startswith("XT1.")
    assert key().open_value(sealed, "history") == '{"text":"secret"}'
    with pytest.raises(SealedTranscriptError):
        key().open_value(sealed, "other")
    with pytest.raises(SealedTranscriptError):
        key("room-other").open_value(sealed, "history")


# --- formatting parity with the backend --------------------------------------------------


def test_format_matches_backend():
    # transcriptService.formatTranscript: 30 s same-speaker merge, offsets from the first entry,
    # hh:mm:ss past an hour.
    assert format_transcript(ENTRIES) == (
        "[00:00] Asha: Hello there second part\n"
        "[01:15] Ravi: Hi Asha\n"
        "[01:01:40] Asha: much later\n"
    )
    assert format_transcript([]) == "No transcript available."
    assert format_transcript([{"text": "x", "timestamp": 5}]) == "[00:00] Unknown: x\n"


def test_numbering_matches_backend():
    formatted = "[00:00] Asha: Hello\nnot a line\n[01:01:40] Ravi: a: b\n"
    assert number_segments(formatted) == "[1] [00:00] Asha: Hello\nnot a line\n[2] [01:01:40] Ravi: a: b\n"


def test_stats_empty():
    assert transcript_stats([])["entryCount"] == 0


# --- storage -----------------------------------------------------------------------------


class FakeBucket(StorageBucket):
    """In-memory bucket with versions and conditional writes, as GCS generations behave."""

    def __init__(self):
        self.objects = {}
        self.metadata = {}
        self.versions = {}
        self.deleted = []
        self.writes = 0
        self.read_failures = 0  # how many reads to fail before reading normally (-1: always)
        self._generation = 0

    @property
    def name(self):
        return "fake"

    def blob_exists(self, filename):
        return filename in self.objects

    def download_as_bytes(self, filename):
        return self.objects[filename]

    def read_object(self, filename):
        if self.read_failures:
            self.read_failures -= 1 if self.read_failures > 0 else 0
            raise ConnectionError("read failed")
        if filename not in self.objects:
            return None
        return VersionedObject(data=self.objects[filename], version=self._version(filename))

    def _version(self, filename):
        # Objects a test placed directly count as version "0".
        return self.versions.get(filename, "0") if filename in self.objects else None

    def put(self, filename, data):
        """An object written by someone else (another session of the call)."""
        self._generation += 1
        self.objects[filename] = data
        self.versions[filename] = str(self._generation)

    def upload_from_string(self, filename, content, content_type, if_version=ANY_VERSION, metadata=None):
        if if_version is not ANY_VERSION and self._version(filename) != if_version:
            raise ObjectChangedError(filename)
        self.writes += 1
        self.put(filename, content.encode() if isinstance(content, str) else content)
        self.metadata[filename] = dict(metadata or {})
        return self.versions[filename]

    def delete_blob(self, filename):
        self.deleted.append(filename)
        self.objects.pop(filename, None)

    def open_writer(self, filename, content_type):
        raise AssertionError("sealed storage never streams")


def storage(bucket, k=None, required=False, flush_every_n=0):
    return TranscriptionStorage(
        call_id=CALL, safe_call_id=CALL, bucket=bucket, use_buffer=bucket is not None,
        flush_every_n=flush_every_n, transcript_key=k, require_sealed=required,
    )


def run(coro):
    return asyncio.run(coro)


def test_sealed_storage_writes_only_the_sealed_object():
    bucket = FakeBucket()
    s = storage(bucket, key())

    async def go():
        for e in ENTRIES:
            await s.write(e)
        await s.flush()

    run(go())
    assert list(bucket.objects) == ["transcriptions/room-abc.sealed"]
    blob = bucket.objects["transcriptions/room-abc.sealed"]
    assert b"Hello" not in blob
    assert key().open_transcript(blob) == ENTRIES
    assert s.last_stats["entryCount"] == 4 and s.has_uploaded_entries()


def test_sealed_storage_incremental_flush_is_sealed():
    bucket = FakeBucket()
    s = storage(bucket, key(), flush_every_n=2)

    async def go():
        for e in ENTRIES[:2]:
            await s.write(e)
        await asyncio.gather(*list(s._flush_tasks))

    run(go())
    assert key().open_transcript(bucket.objects["transcriptions/room-abc.sealed"]) == ENTRIES[:2]


def test_rejoin_appends_to_the_sealed_object():
    bucket = FakeBucket()

    async def session(entries):
        s = storage(bucket, key())
        for e in entries:
            await s.write(e)
        await s.flush()

    run(session(ENTRIES[:2]))
    run(session(ENTRIES[2:]))
    assert key().open_transcript(bucket.objects["transcriptions/room-abc.sealed"]) == ENTRIES


def test_plaintext_from_before_sealing_is_folded_in_and_deleted():
    bucket = FakeBucket()
    bucket.objects["transcriptions/room-abc.jsonl"] = "".join(json.dumps(e) + "\n" for e in ENTRIES[:2]).encode()
    s = storage(bucket, key())

    async def go():
        for e in ENTRIES[2:]:
            await s.write(e)
        await s.flush()

    run(go())
    assert "transcriptions/room-abc.jsonl" not in bucket.objects
    assert bucket.deleted == ["transcriptions/room-abc.jsonl"]
    assert key().open_transcript(bucket.objects["transcriptions/room-abc.sealed"]) == ENTRIES


def test_sealed_object_that_does_not_open_is_never_overwritten():
    bucket = FakeBucket()
    foreign, _ = TranscriptKey(CALL, WRAPPED, os.urandom(32)).seal_transcript(ENTRIES)
    bucket.objects["transcriptions/room-abc.sealed"] = foreign
    s = storage(bucket, key())

    async def go():
        await s.write(ENTRIES[0])
        await s.flush()

    run(go())
    assert bucket.objects["transcriptions/room-abc.sealed"] == foreign
    assert not s.has_uploaded_entries()
    assert s.not_stored_reason == "base_unreadable"


SEALED = "transcriptions/room-abc.sealed"


def _prior(bucket):
    """An earlier session of the call stored ENTRIES[:2]."""
    async def go():
        s = storage(bucket, key())
        for e in ENTRIES[:2]:
            await s.write(e)
        await s.flush()
    run(go())


def test_reads_that_keep_failing_never_overwrite_and_report_not_stored():
    bucket = FakeBucket()
    _prior(bucket)
    before, writes = bucket.objects[SEALED], bucket.writes
    bucket.read_failures = -1
    s = TranscriptionStorage(call_id=CALL, safe_call_id=CALL, bucket=bucket, use_buffer=True, flush_every_n=1,
                             transcript_key=key(), base_load_max_retries=2, base_load_backoff_cap_s=0)

    async def go():
        for e in ENTRIES[2:]:
            await s.write(e)
            await asyncio.gather(*list(s._flush_tasks))
        await s.flush()

    run(go())
    assert bucket.objects[SEALED] == before and bucket.writes == writes
    assert s.not_stored_reason == "base_load_failed" and not s.has_uploaded_entries()


def test_a_read_that_recovers_at_a_later_flush_keeps_both_sessions():
    bucket = FakeBucket()
    _prior(bucket)
    bucket.read_failures = 2  # the first flush's two tries fail
    s = TranscriptionStorage(call_id=CALL, safe_call_id=CALL, bucket=bucket, use_buffer=True, flush_every_n=1,
                             transcript_key=key(), base_load_max_retries=2, base_load_backoff_cap_s=0)

    async def go():
        await s.write(ENTRIES[2])
        await asyncio.gather(*list(s._flush_tasks))
        assert s.not_stored_reason == "base_load_failed"
        await s.write(ENTRIES[3])
        await s.flush()

    run(go())
    assert key().open_transcript(bucket.objects[SEALED]) == ENTRIES
    assert s.not_stored_reason is None


def test_another_sessions_write_is_kept_and_ours_appended():
    bucket = FakeBucket()
    s = storage(bucket, key())

    async def go():
        await s.write(ENTRIES[0])
        await s._incremental_flush()
        theirs, _ = key().seal_transcript(ENTRIES[1:2])
        bucket.put(SEALED, theirs)  # an overlapping session of the same call
        await s.write(ENTRIES[2])
        await s.flush()

    run(go())
    # Their entry is kept, and ours are added after a re-read rather than dropped.
    assert key().open_transcript(bucket.objects[SEALED]) == [ENTRIES[1], ENTRIES[0], ENTRIES[2]]
    assert s.not_stored_reason is None


def test_entries_the_other_session_already_folded_in_are_not_stored_twice():
    bucket = FakeBucket()
    s = storage(bucket, key())

    async def go():
        await s.write(ENTRIES[0])
        await s._incremental_flush()
        # A rejoin read our version and appended its own entry.
        theirs, _ = key().seal_transcript(ENTRIES[0:2])
        bucket.put(SEALED, theirs)
        await s.write(ENTRIES[2])
        await s.flush()

    run(go())
    assert key().open_transcript(bucket.objects[SEALED]) == ENTRIES[0:3]
    assert s.not_stored_reason is None


def test_a_conflict_on_the_retry_too_is_reported_and_retried_next_flush():
    bucket = FakeBucket()
    s = storage(bucket, key())
    upload = bucket.upload_from_string
    racing = {"left": 2}

    def racing_upload(filename, content, content_type, if_version=ANY_VERSION, metadata=None):
        # Another session writes just before each of our next two writes.
        if racing["left"] > 0:
            racing["left"] -= 1
            theirs, _ = key().seal_transcript(ENTRIES[1:2])
            bucket.put(filename, theirs)
        return upload(filename, content, content_type, if_version, metadata)

    async def go():
        await s.write(ENTRIES[0])
        bucket.upload_from_string = racing_upload
        await s._incremental_flush()
        assert s.not_stored_reason == "write_conflict"
        await s.flush()

    run(go())
    assert key().open_transcript(bucket.objects[SEALED]) == [ENTRIES[1], ENTRIES[0]]
    assert s.not_stored_reason is None


def test_a_session_without_a_key_never_writes_plaintext_beside_a_sealed_object():
    bucket = FakeBucket()
    earlier, _ = key().seal_transcript(ENTRIES[:1])
    bucket.put(SEALED, earlier)
    s = storage(bucket)  # no key, sealing not required

    async def go():
        await s.write(ENTRIES[1])
        await s.flush()

    run(go())
    assert list(bucket.objects) == [SEALED] and bucket.objects[SEALED] == earlier
    assert s.not_stored_reason == "sealed_exists_no_key"


def test_a_new_object_is_only_created_if_still_absent():
    bucket = FakeBucket()
    s = storage(bucket, key())

    async def go():
        await s.write(ENTRIES[0])
        assert await s._ensure_base_loaded()  # nothing there yet
        theirs, _ = key().seal_transcript(ENTRIES[1:2])
        bucket.put(SEALED, theirs)  # created meanwhile
        await s.flush()

    run(go())
    # Created meanwhile: re-read and appended to, never overwritten.
    assert key().open_transcript(bucket.objects[SEALED]) == [ENTRIES[1], ENTRIES[0]]
    assert s.not_stored_reason is None


def test_required_without_key_stores_nothing(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    bucket = FakeBucket()

    async def go(b):
        s = storage(b, None, required=True)
        for e in ENTRIES:
            await s.write(e)
        await s.flush()

    run(go(bucket))
    run(go(None))
    assert bucket.objects == {}
    assert not (tmp_path / "transcriptions").exists()


def test_sealed_without_bucket_writes_no_local_file(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    s = storage(None, key())

    async def go():
        await s.write(ENTRIES[0])
        await s.flush()

    run(go())
    assert not (tmp_path / "transcriptions").exists()


def test_unsealed_default_keeps_legacy_behaviour():
    bucket = FakeBucket()
    s = storage(bucket)

    async def go():
        await s.write(ENTRIES[0])
        await s.flush()

    run(go())
    assert list(bucket.objects) == ["transcriptions/room-abc.jsonl"]


# --- Redis history -----------------------------------------------------------------------


class FakeRedis:
    def __init__(self):
        self.z = {}

    async def zadd(self, key, mapping):
        self.z.update(mapping)

    async def exists(self, key):
        return 1

    async def expire(self, key, ttl):
        pass

    async def zcard(self, key):
        return len(self.z)

    async def zrange(self, key, start, end, withscores=False):
        items = sorted(self.z.items(), key=lambda kv: kv[1])
        return items if withscores else [m for m, _ in items]

    async def zremrangebyrank(self, key, start, end):
        for m, _ in sorted(self.z.items(), key=lambda kv: kv[1])[start : end + 1]:
            del self.z[m]


def test_history_is_sealed_in_redis():
    from history.redis_store import ConversationStore

    r = FakeRedis()
    store = ConversationStore(redis_client=r, call_id=CALL, transcript_key=key())
    entry = {"user": "Asha", "text": "secret plan", "spoken_at": 1.0, "role": "user"}
    run(store.add_entry(entry))
    (member,) = r.z
    assert "secret" not in member and "Asha" not in member
    assert store._decode(member) == entry


def test_history_required_without_key_stores_nothing():
    from history.redis_store import ConversationStore

    r = FakeRedis()
    store = ConversationStore(redis_client=r, call_id=CALL, require_sealed=True)
    run(store.add_entry({"user": "Asha", "text": "secret", "spoken_at": 1.0}))
    assert r.z == {}


def test_sealed_history_never_compacts_through_an_llm():
    from history.redis_store import ConversationStore

    class Boom:
        def __getattr__(self, name):
            raise AssertionError("LLM must not be called for a sealed call")

    r = FakeRedis()
    store = ConversationStore(redis_client=r, call_id=CALL, max_history=2, openai_client=Boom(), transcript_key=key())
    for i in range(4):
        run(store.add_entry({"user": "A", "text": f"t{i}", "spoken_at": float(i)}))
    assert len(r.z) == 2


def test_transcript_report_for_sealed_call():
    from orchestration import cleanup  # noqa: F401

    s = storage(FakeBucket(), key())
    s.last_stats = transcript_stats(ENTRIES)
    report = _report(s)
    assert report["has_transcript"] is True
    assert report["sealed"] == {
        "path": "transcriptions/room-abc.sealed",
        "wrappedKey": WRAPPED,
        "stats": s.last_stats,
    }
    assert _report(storage(FakeBucket(), None, required=True)) == {"has_transcript": False}
    assert _report(storage(FakeBucket())) == {}


def test_transcript_report_says_when_this_session_was_not_stored():
    s = storage(FakeBucket(), key())
    s.not_stored_reason = "base_load_failed"
    assert _report(s) == {"has_transcript": False, "not_stored": {"reason": "base_load_failed"}}
    # Stored earlier in the session, then another session took the object over.
    s.last_stats = transcript_stats(ENTRIES)
    s.not_stored_reason = "write_conflict"
    report = _report(s)
    assert report["not_stored"] == {"reason": "write_conflict"} and report["sealed"]["path"] == SEALED


def _report(s):
    from orchestration import cleanup

    handler = object.__new__(cleanup.CleanupManager)
    handler.storage = s
    handler.additional_storages = []
    return handler._transcript_report()


# --- /session answer: the wrapped key travels base64-encoded --------------------------------


def test_session_answer_opens_the_transcript_key():
    from infra.call_session import _open_transcript_key

    svc = FakeService()
    data = {"transcriptKey": {
        "wrappedKeyBase64": base64.b64encode(WRAPPED.encode()).decode(),
        "grant": svc.grant(),
        "keyVersion": 3,
    }}
    k = _open_transcript_key(CALL, svc.transit(), data)
    assert k.wrapped_key == WRAPPED


@pytest.mark.parametrize("bad", [
    {"wrappedKey": WRAPPED},  # the old field: never accepted
    {"wrappedKeyBase64": "not base64!"},
])
def test_session_answer_with_a_bad_wrapped_key_is_refused(bad):
    from infra.call_session import CallSessionError, _open_transcript_key

    svc = FakeService()
    with pytest.raises(CallSessionError, match="invalid transcript key"):
        _open_transcript_key(CALL, svc.transit(), {"transcriptKey": {**bad, "grant": svc.grant(), "keyVersion": 3}})
