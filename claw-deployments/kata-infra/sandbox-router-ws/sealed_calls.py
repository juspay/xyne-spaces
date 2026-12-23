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
agent-workspace/src/tools.ts), and `result` is its JSON answer.

A box is iv || ciphertext || tag, base64url. The data plane's half is
apps/claw-encryption/src/plane/sandbox_calls.rs; the two must agree byte for byte.
"""

import asyncio
import base64
import json
import os
import time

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
MAX_CALL_SECONDS = 120
CLOCK_SKEW_SECONDS = 30
MAX_COMMAND_SECONDS = 290
# The workspace server's JSON answer, read whole. In base64 it fits the data plane's 16 MiB body.
MAX_ANSWER_BYTES = 12_500_000


class CallRefused(Exception):
    pass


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
        # Calls this process has run, until they expire. Another replica could run one again.
        self._used = {}

    def open(self, call: str, sandbox_id: str, namespace: str) -> tuple:
        """(call id, { tool, args }, timeout, reply key) of a call for this sandbox, once; else CallRefused."""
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
        return call_id, work, max(1, min(timeout, MAX_COMMAND_SECONDS)), reply_key

    @staticmethod
    def seal_answer(answer: dict, reply_key: bytes, call_id: str, sandbox_id: str, namespace: str) -> str:
        iv = os.urandom(12)
        plain = json.dumps(answer, ensure_ascii=False).encode(errors="replace")
        return _b64(iv + AESGCM(reply_key).encrypt(iv, plain, _aad(ANSWER_INFO, call_id, namespace, sandbox_id)))


async def run_tool(client: httpx.AsyncClient, url: str, headers: dict, work: dict, timeout: float) -> dict:
    """The workspace server's answer to one tool call, whole within `timeout`. Connection failures are the caller's."""
    try:
        return await asyncio.wait_for(_run_tool(client, url, {**headers, "accept-encoding": "identity"}, work, timeout), timeout)
    except asyncio.TimeoutError:
        return {"error": "timeout"}


async def _run_tool(client: httpx.AsyncClient, url: str, headers: dict, work: dict, timeout: float) -> dict:
    async with client.stream("POST", url, headers=headers, json=work, timeout=httpx.Timeout(timeout, connect=10)) as resp:
        if resp.status_code == 404:
            return {"error": "sandbox-outdated"}  # an image from before POST /tool
        # The limit below is on what is held, so an answer comes as it is.
        if resp.status_code != 200 or "content-encoding" in resp.headers:
            return {"error": "sandbox-error"}
        body = bytearray()
        async for chunk in resp.aiter_raw():
            body += chunk
            if len(body) > MAX_ANSWER_BYTES:
                return {"error": "output-too-large"}
    try:
        result = json.loads(body)
    except (ValueError, RecursionError):
        return {"error": "sandbox-error"}
    return {"result": result} if isinstance(result, dict) else {"error": "sandbox-error"}
