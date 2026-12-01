"""Transcript storage key: the agent opens a grant sealed exactly as the encryption service
seals it (transit_keys.rs / crypto::encrypt_aes_gcm), the keyed GCS bucket writes CSEK objects
tagged the way the backend's SafeStorageService reads them, and a rejoin never overwrites a
prior transcript it cannot read.

Plain test_* functions, so pytest collects them as-is. Until python-agent has a runner, run
from python-agent/:  python checks/transcript_key_check.py
Needs cryptography, google-cloud-storage and aiohttp (requirements.txt)."""
import asyncio
import base64
import hashlib
import json
import logging
import os
import sys
import time
import types
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def _stub_heavy_deps() -> None:
    """config / livekit / aiofiles pull in the whole agent; stub what these modules import."""
    cfg = types.ModuleType("config")
    cfg.get_logger = logging.getLogger
    cfg.set_call_id = lambda *_: None
    cfg_log = types.ModuleType("config.logging")
    cfg_log.get_logger = logging.getLogger
    livekit = types.ModuleType("livekit")
    livekit.rtc = types.SimpleNamespace(E2EEOptions=object, KeyProviderOptions=object)
    for name, module in {"config": cfg, "config.logging": cfg_log, "livekit": livekit}.items():
        sys.modules.setdefault(name, module)
    sys.modules.setdefault("aiofiles", types.ModuleType("aiofiles"))


_stub_heavy_deps()

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from google.auth.credentials import AnonymousCredentials
from google.cloud import storage
from google.cloud.storage.blob import _get_encryption_headers

from infra import call_session as cs
from infra.agent_transit import AgentTransit, AgentTransitError
from infra.gcs import GCSStorageBucket
from infra.storage_base import TranscriptUnreadableError


def _load_storage_module():
    """transcription/__init__ imports the LiveKit publisher; load storage.py on its own."""
    import importlib.util
    path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "transcription", "storage.py")
    spec = importlib.util.spec_from_file_location("transcription_storage_under_check", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


TranscriptionStorage = _load_storage_module().TranscriptionStorage

SERVER_VERSION = 3
SERVER = ec.generate_private_key(ec.SECP256R1())
AGENT = ec.generate_private_key(ec.SECP256R1())
RAW = os.urandom(32)
WRAPPED = "ENC:v1|ws-storage-key|abc"
OBJECT = "transcriptions/room-1.jsonl"


def _point(key: ec.EllipticCurvePrivateKey) -> bytes:
    return key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)


TRANSIT = AgentTransit(7, AGENT, {SERVER_VERSION: _point(SERVER)})


def _service_key(info: bytes) -> bytes:
    """transit_keys.rs hkdf(): salt = client point || server point."""
    shared = SERVER.exchange(ec.ECDH(), AGENT.public_key())
    return HKDF(hashes.SHA256(), 32, _point(AGENT) + _point(SERVER), info).derive(shared)


def _service_seal(key: bytes, plain: str) -> str:
    """crypto::encrypt_aes_gcm: base64(iv || ct || tag)."""
    iv = os.urandom(12)
    return base64.b64encode(iv + AESGCM(key).encrypt(iv, plain.encode(), None)).decode()


def _grant(call_id="room-1", wrapped=WRAPPED, exp_ms=None, call_in_payload=None) -> str:
    wk = base64.b64encode(hashlib.sha256(wrapped.encode()).digest()).decode()
    exp = exp_ms if exp_ms is not None else int(time.time() * 1000) + 5 * 60 * 1000
    plain = json.dumps({"k": base64.b64encode(RAW).decode(), "call": call_in_payload or call_id, "wk": wk, "exp": exp})
    return _service_seal(_service_key(b"call-storage/v1" + call_id.encode()), plain)


def _rejects(*args) -> bool:
    try:
        TRANSIT.open_call_storage_grant(*args)
    except AgentTransitError:
        return True
    return False


def test_opens_grant():
    assert TRANSIT.open_call_storage_grant("room-1", _grant(), WRAPPED, SERVER_VERSION) == RAW


def test_rejects_bad_grants():
    now_ms = int(time.time() * 1000)
    assert _rejects("room-2", _grant(), WRAPPED, SERVER_VERSION), "another room (derived key differs)"
    assert _rejects("room-1", _grant(call_in_payload="room-9"), WRAPPED, SERVER_VERSION), "payload names another call"
    assert _rejects("room-1", _grant(), WRAPPED + "x", SERVER_VERSION), "another wrapped key"
    assert _rejects("room-1", _grant(exp_ms=now_ms - 60_000), WRAPPED, SERVER_VERSION), "expired"
    assert _rejects("room-1", _grant(), WRAPPED, 99), "unpinned server version"


def test_tolerates_small_clock_skew():
    just_expired = int(time.time() * 1000) - 5_000
    assert TRANSIT.open_call_storage_grant("room-1", _grant(exp_ms=just_expired), WRAPPED, SERVER_VERSION) == RAW


def _transit_field() -> str:
    sealed = _service_seal(_service_key(b"transit/v1"), json.dumps({"callId": "room-1", "key": "ck"}))
    return f"ENC:v1|tk-{SERVER_VERSION}|{sealed}"


def test_transit_field_still_opens():
    assert TRANSIT.open_call_key("room-1", _transit_field()) == "ck"


class _Resp:
    status = 200

    def __init__(self, data):
        self._data = data

    async def json(self):
        return self._data

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        return False


class _Session:
    def __init__(self, data):
        self._data = data

    def post(self, *_, **__):
        return _Resp(self._data)

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        return False


def _fetch(data):
    with mock.patch.object(cs, "agent_transit", lambda: TRANSIT), \
            mock.patch.object(cs.aiohttp, "ClientSession", lambda: _Session(data)):
        return asyncio.run(cs.fetch_call_session("http://b", "k", "room-1", "d-1"))


def test_session_carries_both_keys_and_hides_them():
    storage_key = {"wrappedKey": WRAPPED, "grant": _grant(), "keyVersion": SERVER_VERSION}
    session = _fetch({"success": True, "encrypted": True, "encryptedKey": _transit_field(), "storageKey": storage_key})
    assert session.call_key == "ck"
    assert session.transcript_key.key == RAW and session.transcript_key.wrapped_key == WRAPPED
    assert "ck" not in repr(session) and RAW.hex() not in repr(session.transcript_key)


def test_session_without_storage_key():
    session = _fetch({"success": True, "encrypted": False})
    assert session.transcript_key is None and session.call_key is None


def test_bad_grant_means_not_joining():
    storage_key = {"wrappedKey": WRAPPED, "grant": _grant(exp_ms=1), "keyVersion": SERVER_VERSION}
    try:
        _fetch({"success": True, "encrypted": True, "encryptedKey": _transit_field(), "storageKey": storage_key})
    except cs.CallSessionError:
        return
    raise AssertionError("joined with an expired grant")


def _keyed_bucket():
    client = storage.Client(project="p", credentials=AnonymousCredentials())
    return client, GCSStorageBucket(client.bucket("b")).with_object_key(RAW, WRAPPED)


def test_upload_is_csek_with_backend_metadata():
    _, bucket = _keyed_bucket()
    sent = {}

    def fake_upload(blob, data, content_type=None, **_):
        sent.update(key=blob._encryption_key, metadata=blob.metadata)

    with mock.patch.object(storage.Blob, "upload_from_string", fake_upload):
        bucket.upload_from_string(OBJECT, "{}\n", "application/x-ndjson")
    assert sent["key"] == RAW
    assert sent["metadata"] == {"enc-v": "1", "enc-wdek": WRAPPED}
    expected = base64.b64encode(hashlib.sha256(RAW).digest()).decode()
    assert _get_encryption_headers(RAW)["X-Goog-Encryption-Key-Sha256"] == expected


def _read_existing(metadata):
    """Read OBJECT through the keyed bucket with that metadata on the stored object; returns
    the key the download used, or the exception it raised."""
    client, bucket = _keyed_bucket()
    existing = storage.Blob(OBJECT, client.bucket("b"))
    if metadata is not None:
        existing._properties["metadata"] = metadata
    used = []

    def fake_download(blob, *_, **__):
        used.append(blob._encryption_key)
        return b"x"

    with mock.patch.object(storage.Bucket, "get_blob", lambda *_: existing), \
            mock.patch.object(storage.Blob, "download_as_bytes", fake_download):
        try:
            bucket.download_as_bytes(OBJECT)
        except TranscriptUnreadableError as e:
            return e
    return used[0]


def test_rejoin_reads_by_object_tag():
    assert _read_existing(None) is None, "plaintext prior object is read without the key"
    assert _read_existing({"enc-v": "1", "enc-wdek": WRAPPED}) == RAW, "CSEK object is read with the key"


def test_rejoin_refuses_objects_it_cannot_read():
    assert isinstance(_read_existing({"enc-v": "2"}), TranscriptUnreadableError), "backend container"
    other = _read_existing({"enc-v": "1", "enc-wdek": "ENC:v1|ws-storage-key|other"})
    assert isinstance(other, TranscriptUnreadableError), "object under another storage key"


def test_unreadable_prior_transcript_is_never_overwritten():
    bucket = mock.Mock()
    bucket.blob_exists.return_value = True
    bucket.download_as_bytes.side_effect = TranscriptUnreadableError("enc-v=2")

    async def run():
        store = TranscriptionStorage("room-1", "room-1", bucket=bucket, use_buffer=True, flush_every_n=0)
        store.storage_buffer.append("{}\n")
        await store._upload_current(stage="incremental")
        await store._upload_current(stage="final")

    asyncio.run(run())
    assert bucket.download_as_bytes.call_count == 1, "deterministic: read once, no retries"
    bucket.upload_from_string.assert_not_called()


if __name__ == "__main__":
    tests = [(name, fn) for name, fn in sorted(globals().items()) if name.startswith("test_")]
    for name, fn in tests:
        fn()
        print("ok", name)
    print(f"\n{len(tests)} checks passed")
