"""Tool calls the claw data plane sends to a sandbox, sealed to this router.

The runtime carries them: it asks the data plane for a call, posts it here with its own
X-Sandbox-Token, and hands the answer back. Both ways it carries ciphertext.

  call    a JWT the data plane signs (typ claw-sandbox-call+jwt, a minute at most) for one
          sandbox, naming the call (jti) and holding `epk` and `box`: AES-256-GCM of
          { tool, args, timeoutSeconds, replyKey } under HKDF-SHA256(ECDH(epk, this router's
          key), salt = epk || router point, info)
  answer  AES-256-GCM of { result } or { error } under the call's replyKey, which only the
          data plane and this router know

The router doesn't know the tools: the workspace server in the sandbox runs them (POST /tool,
agent-workspace/src/tools.ts), and `result` is its JSON answer, as it came. It gets the call itself
too: it can check the data plane's signature, and takes a call once.

A file to deliver that is too large for an answer goes as a stream of records instead
(`file_records`), each sealed under the call's replyKey, so nobody holds the whole file:

  record  last u8 | length u32 BE | box, with last and the record's number in the box's AAD
  first   { name, mimeType, size }, or { error } or { told } (the sandbox's words for the model) as the last record
  then    the file in FILE_CHUNK_BYTES pieces, the last one marked (an empty one for no bytes)

A stream that stops early has no last record, so it never passes for a whole file.

A box is iv || ciphertext || tag, base64url. The data plane's half is
apps/claw-encryption/src/plane/sandbox_calls.rs; the two must agree byte for byte.
"""

import asyncio
import base64
import json
import os
import struct
import time
import weakref
from typing import NamedTuple

import httpx
import jwt
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat, load_pem_private_key

CALL_TYP = "claw-sandbox-call+jwt"
CALL_ISSUER = "xyne-claw-data-plane"
CALL_AUDIENCE = "xyne-sandbox-router"
CALL_INFO = b"claw-sandbox-call/v1"
ANSWER_INFO = b"claw-sandbox-answer/v1"
FILE_INFO = b"claw-sandbox-file/v1"
MAX_CALL_SECONDS = 120
CLOCK_SKEW_SECONDS = 30
MAX_COMMAND_SECONDS = 290
# The workspace server's JSON answer, read whole. In base64 it fits the data plane's 16 MiB body.
MAX_ANSWER_BYTES = 12_500_000
FILE_TOOL = "stream"
FILE_CHUNK_BYTES = 1024 * 1024
MAX_FILE_BYTES = 100 * 1024 * 1024


class CallRefused(Exception):
    pass


class Call(NamedTuple):
    """A sealed call, opened."""
    signed: str
    id: str
    sandbox: str
    namespace: str
    work: dict  # { tool, args }
    timeout: int
    reply_key: bytes

    def aad(self, info: bytes) -> bytes:
        return _aad(info, self.id, self.namespace, self.sandbox)


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _aad(info: bytes, call_id: str, namespace: str, sandbox_id: str) -> bytes:
    return b"|".join([info, call_id.encode(), namespace.encode(), sandbox_id.encode()])


class SealedCalls:
    def __init__(self, private_key_pem: str, data_plane_keys: dict):
        if not private_key_pem.strip():
            raise ValueError("SANDBOX_ROUTER_PRIVATE_KEY is not set")
        key = load_pem_private_key(private_key_pem.replace("\\n", "\n").encode(), password=None)
        if not isinstance(key, ec.EllipticCurvePrivateKey) or not isinstance(key.curve, ec.SECP256R1):
            raise ValueError("SANDBOX_ROUTER_PRIVATE_KEY is not a P-256 key")
        self._key = key
        self._point = key.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
        self._data_plane_keys = data_plane_keys
        # Calls this process has run, until they expire. The sandbox knows those of every replica.
        self._used = {}

    def open(self, call: str, sandbox_id: str, namespace: str) -> Call:
        """A call for this sandbox, once; else CallRefused."""
        try:
            header = jwt.get_unverified_header(call)
            key = self._data_plane_keys.get(header.get("kid"))
            if key is None or header.get("typ") != CALL_TYP:
                raise CallRefused("not a data plane call")
            claims = jwt.decode(
                call, key, algorithms=["ES256"], audience=CALL_AUDIENCE, issuer=CALL_ISSUER,
                leeway=CLOCK_SKEW_SECONDS, options={"require": ["iat", "exp", "iss", "aud", "jti"]})
        except jwt.PyJWTError as e:
            raise CallRefused(type(e).__name__)
        if (claims.get("sbx"), claims.get("ns")) != (sandbox_id, namespace):
            raise CallRefused("for another sandbox")
        if claims["exp"] - claims["iat"] > MAX_CALL_SECONDS:
            raise CallRefused("signed for too long")
        call_id = claims["jti"]
        try:
            epk = _unb64(claims["epk"])
            shared = self._key.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), epk))
            secret = HKDF(algorithm=hashes.SHA256(), length=32, salt=epk + self._point, info=CALL_INFO).derive(shared)
            box = _unb64(claims["box"])
            body = json.loads(AESGCM(secret).decrypt(box[:12], box[12:], _aad(CALL_INFO, call_id, namespace, sandbox_id)))
            work = {"tool": body["tool"], "args": body["args"]}
            timeout, reply_key = int(body["timeoutSeconds"]), _unb64(body["replyKey"])
            if not isinstance(work["tool"], str) or not isinstance(work["args"], dict) or len(reply_key) != 32:
                raise ValueError
        except (InvalidTag, KeyError, ValueError, TypeError):
            raise CallRefused("unreadable")
        now = time.time()
        self._used = {i: until for i, until in self._used.items() if until > now}
        if call_id in self._used:
            raise CallRefused("already used")
        self._used[call_id] = claims["exp"] + CLOCK_SKEW_SECONDS
        return Call(call, call_id, sandbox_id, namespace, work, max(1, min(timeout, MAX_COMMAND_SECONDS)), reply_key)

    @staticmethod
    def seal_answer(answer, call: Call) -> str:
        """Seal { error }, or { result } around the JSON the workspace server gave: the data plane parses it."""
        iv = os.urandom(12)
        plain = json.dumps(answer).encode() if isinstance(answer, dict) else b'{"result":' + answer + b"}"
        return _b64(iv + AESGCM(call.reply_key).encrypt(iv, plain, call.aad(ANSWER_INFO)))


# One sandbox has this many answers in the router's memory at once.
MAX_ANSWERS_READ = 2
_reading = weakref.WeakValueDictionary()


def _well_formed(answer: bytes) -> bytes:
    """The answer without half a character: an older workspace server cuts a long output anywhere, and the data plane takes no such JSON."""
    if b"\\ud" not in answer:
        return answer
    try:
        return json.dumps(json.loads(answer), ensure_ascii=False, separators=(",", ":")).encode(errors="replace")
    except (ValueError, RecursionError):
        return answer


async def run_tool(client: httpx.AsyncClient, url: str, headers: dict, call: Call):
    """The workspace server's JSON answer to one tool call, or { error }, whole within its time. Connection failures are the caller's."""
    try:
        return await asyncio.wait_for(_run_tool(client, url, {**headers, "accept-encoding": "identity"}, call), call.timeout)
    except asyncio.TimeoutError:
        return {"error": "timeout"}


async def _run_tool(client: httpx.AsyncClient, url: str, headers: dict, call: Call):
    work = {**call.work, "timeoutSeconds": call.timeout, "call": call.signed}
    reading = _reading.setdefault((call.sandbox, call.namespace), asyncio.Semaphore(MAX_ANSWERS_READ))
    async with client.stream("POST", url, headers=headers, json=work, timeout=httpx.Timeout(call.timeout, connect=10)) as resp:
        if resp.status_code == 404:
            return {"error": "sandbox-outdated"}  # an image from before POST /tool
        # The limit below is on what is held, so an answer comes as it is.
        if resp.status_code != 200 or "content-encoding" in resp.headers:
            return {"error": "sandbox-error"}
        body = bytearray()
        async with reading:
            async for chunk in resp.aiter_raw():
                body += chunk
                if len(body) > MAX_ANSWER_BYTES:
                    return {"error": "output-too-large"}
        return _well_formed(bytes(body))


def _seal_record(call: Call, index: int, last: bool, plain: bytes) -> bytes:
    iv = os.urandom(12)
    aad = call.aad(FILE_INFO) + b"|" + struct.pack(">IB", index, last)
    box = iv + AESGCM(call.reply_key).encrypt(iv, plain, aad)
    return struct.pack(">BI", last, len(box)) + box


async def _within(deadline: float, step):
    return await asyncio.wait_for(step, max(0.001, deadline - time.monotonic()))


def _file_about(resp: httpx.Response) -> dict:
    """What the workspace server says the file is; ValueError when it doesn't."""
    about = json.loads(_unb64(resp.headers["x-file"]))
    name, mime, size = about["name"], about["mimeType"], about["size"]
    if not isinstance(name, str) or not isinstance(mime, str) or type(size) is not int or not 0 <= size <= MAX_FILE_BYTES:
        raise ValueError
    return {"name": name, "mimeType": mime, "size": size}


async def _read_at_most(resp: httpx.Response, most: int) -> bytes:
    body = bytearray()
    async for chunk in resp.aiter_raw():
        body += chunk
        if len(body) > most:
            raise ValueError
    return bytes(body)


async def open_file(client: httpx.AsyncClient, url: str, headers: dict, call: Call) -> tuple:
    """(open response or None, the first record's JSON, deadline). Connection failures are the caller's."""
    deadline = time.monotonic() + call.timeout
    request = client.build_request("POST", url, headers={**headers, "accept-encoding": "identity"}, json={**call.work["args"], "call": call.signed}, timeout=httpx.Timeout(call.timeout, connect=10))
    try:
        resp = await _within(deadline, client.send(request, stream=True))
    except asyncio.TimeoutError:
        return None, {"error": "timeout"}, deadline
    try:
        if resp.status_code == 200 and "content-encoding" not in resp.headers:
            return resp, _file_about(resp), deadline
        first = {"error": "sandbox-outdated" if resp.status_code == 404 else "sandbox-error"}
        if resp.status_code == 422:
            told = json.loads(await _within(deadline, _read_at_most(resp, 64 * 1024)))["error"]
            first = {"told": told} if isinstance(told, str) else first
    except asyncio.TimeoutError:
        first = {"error": "timeout"}
    except (KeyError, TypeError, ValueError, RecursionError, httpx.HTTPError):
        first = {"error": "sandbox-error"}
    except BaseException:
        await resp.aclose()
        raise
    await resp.aclose()
    return None, first, deadline


async def file_records(resp, first: dict, deadline: float, call: Call):
    """The sealed records of a file `open_file` opened. Stops without a last record when the file can't be read whole."""
    head = json.dumps(first, ensure_ascii=False).encode(errors="replace")
    yield _seal_record(call, 0, resp is None, head)
    if resp is None:
        return
    try:
        # Pieces of exactly FILE_CHUNK_BYTES, but for what is left at the end.
        left, index, pieces = first["size"], 1, resp.aiter_raw(FILE_CHUNK_BYTES)
        while True:
            piece = await _within(deadline, anext(pieces)) if left else b""
            left -= len(piece)
            if left < 0 or (left and len(piece) != FILE_CHUNK_BYTES):
                return  # not the size it said
            yield _seal_record(call, index, not left, piece)
            if not left:
                return
            index += 1
    except (StopAsyncIteration, asyncio.TimeoutError, httpx.HTTPError) as e:
        print(f"File from sandbox {call.sandbox!r} not sent whole: {type(e).__name__}")
    finally:
        await resp.aclose()
