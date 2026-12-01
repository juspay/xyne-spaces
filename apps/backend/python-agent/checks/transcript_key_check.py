"""Transcript storage key: the agent opens a grant sealed exactly as the encryption service
seals it (transit_keys.rs / crypto::encrypt_aes_gcm), and the keyed GCS bucket writes CSEK
objects tagged the way the backend's SafeStorageService reads them.

No test runner in python-agent yet; run from python-agent/:  python checks/transcript_key_check.py
Needs cryptography, google-cloud-storage and aiohttp (requirements.txt)."""
import asyncio
import base64
import hashlib
import json
import os
import sys
import time
import types
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
# config.logging / livekit are heavy agent deps; stub what call_session imports.
cfg = types.ModuleType("config"); cfg_log = types.ModuleType("config.logging")
import logging
cfg_log.get_logger = logging.getLogger; cfg.get_logger = logging.getLogger
sys.modules.update({"config": cfg, "config.logging": cfg_log})
lk = types.ModuleType("livekit"); lk.rtc = types.SimpleNamespace(E2EEOptions=object, KeyProviderOptions=object)
sys.modules["livekit"] = lk

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from infra.agent_transit import AgentTransit, AgentTransitError

pt = lambda k: k.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
server = ec.generate_private_key(ec.SECP256R1()); agent = ec.generate_private_key(ec.SECP256R1())
SERVER_VERSION = 3
transit = AgentTransit(7, agent, {SERVER_VERSION: pt(server)})


def es_key(info_parts):  # transit_keys.rs hkdf(): salt = client point || server point, info concatenated
    shared = server.exchange(ec.ECDH(), agent.public_key())
    return HKDF(hashes.SHA256(), 32, pt(agent) + pt(server), b"".join(info_parts)).derive(shared)


def es_seal(key, plain: str) -> str:  # crypto::encrypt_aes_gcm: base64(iv || ct || tag)
    iv = os.urandom(12)
    return base64.b64encode(iv + AESGCM(key).encrypt(iv, plain.encode(), None)).decode()


def es_grant(call_id, raw, wrapped, exp_ms=None, call_in_payload=None):
    wk = base64.b64encode(hashlib.sha256(wrapped.encode()).digest()).decode()
    exp = exp_ms if exp_ms is not None else int(time.time() * 1000) + 5 * 60 * 1000
    plain = json.dumps({"k": base64.b64encode(raw).decode(), "call": call_in_payload or call_id, "wk": wk, "exp": exp})
    return es_seal(es_key([b"call-storage/v1", call_id.encode()]), plain)


raw = os.urandom(32); wrapped = "ENC:v1|ws-storage-key|abc"
ok = 0
def check(name, cond):
    global ok
    assert cond, name; ok += 1; print("ok", name)

check("opens grant", transit.open_call_storage_grant("room-1", es_grant("room-1", raw, wrapped), wrapped, SERVER_VERSION) == raw)
for name, args in [
    ("rejects grant for another room (derived key differs)", ("room-2", es_grant("room-1", raw, wrapped), wrapped, SERVER_VERSION)),
    ("rejects payload naming another call", ("room-1", es_grant("room-1", raw, wrapped, call_in_payload="room-9"), wrapped, SERVER_VERSION)),
    ("rejects another wrapped key", ("room-1", es_grant("room-1", raw, wrapped), wrapped + "x", SERVER_VERSION)),
    ("rejects expired grant", ("room-1", es_grant("room-1", raw, wrapped, exp_ms=int(time.time() * 1000) - 1), wrapped, SERVER_VERSION)),
    ("rejects unpinned server version", ("room-1", es_grant("room-1", raw, wrapped), wrapped, 99)),
]:
    try:
        transit.open_call_storage_grant(*args); check(name, False)
    except AgentTransitError:
        check(name, True)

# a transit grant key is not the transit field key: open() must not open a grant and vice versa
field = "ENC:v1|tk-%d|%s" % (SERVER_VERSION, es_seal(es_key([b"transit/v1"]), json.dumps({"callId": "room-1", "key": "ck"})))
check("transit field still opens (refactor kept open())", transit.open_call_key("room-1", field) == "ck")

# call_session: storageKey in the /session response becomes CallSession.transcript_key
from infra import call_session as cs
class Resp:
    status = 200
    def __init__(self, data): self._d = data
    async def json(self): return self._d
    async def __aenter__(self): return self
    async def __aexit__(self, *a): return False
class Sess:
    def __init__(self, data): self._d = data
    def post(self, *a, **k): return Resp(self._d)
    async def __aenter__(self): return self
    async def __aexit__(self, *a): return False
data = {"success": True, "encrypted": True, "encryptedKey": field,
        "storageKey": {"wrappedKey": wrapped, "grant": es_grant("room-1", raw, wrapped), "keyVersion": SERVER_VERSION}}
with mock.patch.object(cs, "agent_transit", lambda: transit), mock.patch.object(cs.aiohttp, "ClientSession", lambda: Sess(data)):
    s = asyncio.run(cs.fetch_call_session("http://b", "k", "room-1", "d-1"))
check("session carries call key + transcript key", s.call_key == "ck" and s.transcript_key.key == raw and s.transcript_key.wrapped_key == wrapped)
check("repr hides keys", "ck" not in repr(s) and raw.hex() not in repr(s.transcript_key))
data_plain = {"success": True, "encrypted": False}
with mock.patch.object(cs, "agent_transit", lambda: transit), mock.patch.object(cs.aiohttp, "ClientSession", lambda: Sess(data_plain)):
    s = asyncio.run(cs.fetch_call_session("http://b", "k", "room-1", "d-1"))
check("no storageKey -> no transcript key", s.transcript_key is None and s.call_key is None)
data_bad = dict(data, storageKey={"wrappedKey": wrapped, "grant": es_grant("room-1", raw, wrapped, exp_ms=1), "keyVersion": SERVER_VERSION})
with mock.patch.object(cs, "agent_transit", lambda: transit), mock.patch.object(cs.aiohttp, "ClientSession", lambda: Sess(data_bad)):
    try:
        asyncio.run(cs.fetch_call_session("http://b", "k", "room-1", "d-1")); check("bad grant -> not joining", False)
    except cs.CallSessionError:
        check("bad grant -> not joining", True)

# keyed GCS bucket: CSEK headers + SafeStorageService metadata on upload, keyed read only for CSEK objects
from google.cloud import storage
from google.auth.credentials import AnonymousCredentials
from infra.gcs import GCSStorageBucket
client = storage.Client(project="p", credentials=AnonymousCredentials())
gb = GCSStorageBucket(client.bucket("b")).with_object_key(raw, wrapped)
sent = {}
def fake_upload(self, data, content_type=None, **kw):
    sent.update(key=self._encryption_key, metadata=self.metadata, content_type=content_type)
with mock.patch.object(storage.Blob, "upload_from_string", fake_upload):
    gb.upload_from_string("transcriptions/room-1.jsonl", "{}\n", "application/x-ndjson")
check("upload uses CSEK key", sent["key"] == raw)
check("upload tags enc-v=1 + enc-wdek", sent["metadata"] == {"enc-v": "1", "enc-wdek": wrapped})
# CSEK headers actually reach the request
from google.cloud.storage.blob import _get_encryption_headers
h = _get_encryption_headers(raw)
check("CSEK headers carry sha256 of key", h["X-Goog-Encryption-Key-Sha256"] == base64.b64encode(hashlib.sha256(raw).digest()).decode())

reads = []
def fake_download(self, *a, **k):
    reads.append(self._encryption_key); return b"x"
for meta in (None, {"enc-v": "1", "enc-wdek": wrapped}):
    existing = storage.Blob("transcriptions/room-1.jsonl", client.bucket("b"))
    if meta: existing._properties["metadata"] = meta
    with mock.patch.object(storage.Bucket, "get_blob", lambda self, n: existing), mock.patch.object(storage.Blob, "download_as_bytes", fake_download):
        gb.download_as_bytes("transcriptions/room-1.jsonl")
check("plaintext prior object read without key, CSEK one with it", reads == [None, raw])
container = storage.Blob("transcriptions/room-1.jsonl", client.bucket("b"))
container._properties["metadata"] = {"enc-v": "2"}
with mock.patch.object(storage.Bucket, "get_blob", lambda self, n: container):
    try:
        gb.download_as_bytes("transcriptions/room-1.jsonl"); check("refuses to append to a backend container (enc-v=2)", False)
    except ValueError:
        check("refuses to append to a backend container (enc-v=2)", True)
print(f"\n{ok} checks passed")
