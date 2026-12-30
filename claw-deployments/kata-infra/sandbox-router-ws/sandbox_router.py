# Forked from upstream kubernetes-sigs/agent-sandbox sandbox_router.py
# (clients/python/agentic-sandbox-client/sandbox-router/sandbox_router.py)
# with signed and sealed calls.
#
# Every call carries X-Sandbox-Token: a JWT the claw runtime signs for one request to
# one port of one sandbox (apps/xyne-claw/src/service-assertion.ts, signSandboxCall).
# It goes on to the sandbox, whose workspace server can check it too, and takes it once and
# with the body it was signed for (agent-workspace/src/callers.ts). CLAW_RUNTIME_PUBLIC_KEYS holds the runtime's public
# keys and SANDBOX_NAMESPACES the namespaces of the sandboxes; without them the router
# doesn't start.
#
# POST /sealed/tool makes a tool call the claw data plane sealed to this router
# (sealed_calls.py), and POST /sealed/file one that sends a large file. SANDBOX_ROUTER_PRIVATE_KEY (P-256, PKCS#8) and
# CLAW_DATA_PLANE_PUBLIC_KEYS are for it; without them the router doesn't start.
#
# UVICORN_SSL_CERTFILE and UVICORN_SSL_KEYFILE, which uvicorn reads, make it serve HTTPS.

import base64
import contextlib
import hashlib
import json
import os
import re
from collections import Counter

import httpx
import jwt
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import load_pem_public_key
from fastapi import FastAPI, Request, HTTPException
from fastapi.responses import StreamingResponse

from sealed_calls import FILE_TOOL, Call, CallRefused, SealedCalls, file_records, open_file, run_tool

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

DEFAULT_SANDBOX_PORT = 8888
DEFAULT_NAMESPACE = "default"
DEFAULT_PROXY_TIMEOUT = 180.0

TOKEN_HEADER = "x-sandbox-token"
TOKEN_TYP = "xyne-sandbox+jwt"
TOKEN_ISSUER = "xyne-claw"
TOKEN_AUDIENCE = "xyne-sandbox-router"
CLOCK_SKEW_SECONDS = 30
MAX_CALL_SECONDS = 120
# As much as the workspace server takes.
MAX_BODY_BYTES = 50 * 1024 * 1024
# Of one sandbox, at once.
MAX_OPEN_CALLS = 200

DNS_LABEL = re.compile(r"[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?")


def _load_public_keys(name: str) -> dict:
    """The setting `name`, {"<kid>": "<P-256 public key PEM>"}, as in claw-auth."""
    raw = os.environ.get(name, "")
    keys = {}
    for kid, pem in (json.loads(raw) if raw.strip() else {}).items():
        key = load_pem_public_key(pem.replace("\\n", "\n").encode())
        if not isinstance(key, ec.EllipticCurvePublicKey) or not isinstance(key.curve, ec.SECP256R1):
            raise ValueError(f"{name} entry {kid} is not a P-256 key")
        keys[kid] = key
    if not keys:
        raise ValueError(f"{name} is not set")
    return keys


def _csv(name: str, default: str = "") -> set:
    return {v.strip() for v in (os.environ.get(name) or default).split(",") if v.strip()}


def _secret(name: str) -> str:
    path = os.environ.get(f"{name}_FILE", "").strip()
    if path:
        with open(path, encoding="utf-8") as f:
            return f.read()
    return os.environ.get(name, "")


PUBLIC_KEYS = _load_public_keys("CLAW_RUNTIME_PUBLIC_KEYS")
SEALED_CALLS = SealedCalls(_secret("SANDBOX_ROUTER_PRIVATE_KEY"), _load_public_keys("CLAW_DATA_PLANE_PUBLIC_KEYS"))
MAX_SEALED_CALL_BYTES = 2 * 1024 * 1024
# The workspace server and the browser tools.
ALLOWED_PORTS = {int(p) for p in _csv("SANDBOX_PORTS", "8888,8931")}
# The namespaces sandboxes run in.
ALLOWED_NAMESPACES = _csv("SANDBOX_NAMESPACES")
if not ALLOWED_NAMESPACES:
    raise ValueError("SANDBOX_NAMESPACES is not set")


class Refused(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


def _unauthorized(sandbox_id: str, reason: str) -> Refused:
    print(f"Refused a call for sandbox {sandbox_id!r}: {reason}")
    return Refused(401, "Unauthorized")


def _check_token(request: Request, sandbox_id: str, namespace: str, port: int) -> dict:
    token = request.headers.get(TOKEN_HEADER, "")
    try:
        header = jwt.get_unverified_header(token)
        key = PUBLIC_KEYS.get(header.get("kid"))
        if header.get("typ") != TOKEN_TYP:
            raise _unauthorized(sandbox_id, "wrong token type")
        if key is None:
            raise _unauthorized(sandbox_id, "key id not in CLAW_RUNTIME_PUBLIC_KEYS")
        claims = jwt.decode(
            token,
            key,
            algorithms=["ES256"],
            audience=TOKEN_AUDIENCE,
            issuer=TOKEN_ISSUER,
            leeway=CLOCK_SKEW_SECONDS,
            options={"require": ["iat", "exp", "iss", "aud"]},
        )
    except jwt.PyJWTError as e:
        raise _unauthorized(sandbox_id, type(e).__name__)
    if (claims.get("sbx"), claims.get("ns"), claims.get("port")) != (sandbox_id, namespace, port):
        raise _unauthorized(sandbox_id, "signed for another sandbox, namespace or port")
    # A runtime from before it signed the method and path leaves them out.
    asked = (request.method, request.scope["raw_path"].decode())
    if (claims.get("htm", asked[0]), claims.get("htu", asked[1])) != asked:
        raise _unauthorized(sandbox_id, "signed for another request")
    if claims["exp"] - claims["iat"] > MAX_CALL_SECONDS:
        raise _unauthorized(sandbox_id, "signed for too long")
    return claims


def _target(request: Request) -> tuple:
    """The sandbox, namespace and port a call may go to, and its token's claims, or Refused."""
    headers = request.headers
    sandbox_id = headers.get("X-Sandbox-ID")
    if not sandbox_id:
        raise Refused(400, "X-Sandbox-ID header is required.")
    if not DNS_LABEL.fullmatch(sandbox_id):
        raise Refused(400, "Invalid sandbox id format.")
    namespace = headers.get("X-Sandbox-Namespace", DEFAULT_NAMESPACE)
    if not DNS_LABEL.fullmatch(namespace):
        raise Refused(400, "Invalid namespace format.")
    try:
        port = int(headers.get("X-Sandbox-Port", DEFAULT_SANDBOX_PORT))
    except ValueError:
        raise Refused(400, "Invalid port format.")
    claims = _check_token(request, sandbox_id, namespace, port)
    if port not in ALLOWED_PORTS or namespace not in ALLOWED_NAMESPACES:
        raise Refused(403, "Port or namespace not allowed.")
    return sandbox_id, namespace, port, claims


class _OpenCall:
    """One of the calls a sandbox may have at once, until it is closed."""
    _open = Counter()

    def __init__(self, sandbox_id: str, namespace: str):
        self._sandbox = (sandbox_id, namespace)
        if self._open[self._sandbox] >= MAX_OPEN_CALLS:
            raise HTTPException(status_code=429, detail="Too many calls to this sandbox at once.")
        self._open[self._sandbox] += 1

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self._open[self._sandbox] -= 1
        if not self._open[self._sandbox]:
            del self._open[self._sandbox]


class _Streamed(StreamingResponse):
    """An answer passed on as it comes; the call is open until it was, or the caller left."""

    def __init__(self, open_call: _OpenCall, resp, **kwargs):
        super().__init__(**kwargs)
        self._open_call, self._resp = open_call, resp

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            self._open_call.__exit__()
            if self._resp is not None:
                await self._resp.aclose()


def _get_proxy_timeout() -> float:
    raw = os.environ.get("PROXY_TIMEOUT_SECONDS")
    if raw is None:
        return DEFAULT_PROXY_TIMEOUT
    try:
        value = float(raw)
    except (ValueError, TypeError):
        print(f"WARNING: Invalid PROXY_TIMEOUT_SECONDS='{raw}', "
              f"falling back to {DEFAULT_PROXY_TIMEOUT}s")
        return DEFAULT_PROXY_TIMEOUT
    if value <= 0:
        print(f"WARNING: PROXY_TIMEOUT_SECONDS must be positive, got {value}, "
              f"falling back to {DEFAULT_PROXY_TIMEOUT}s")
        return DEFAULT_PROXY_TIMEOUT
    return value


proxy_timeout = _get_proxy_timeout()
# A command holds its connection until it ends: a call must not wait for another sandbox's.
client = httpx.AsyncClient(timeout=proxy_timeout, limits=httpx.Limits(max_connections=None, max_keepalive_connections=20))

print(f"Sandbox router configured with proxy timeout: {proxy_timeout}s")


@app.get("/healthz")
async def health_check():
    return {"status": "ok"}


async def _sealed_call(request: Request) -> Call:
    """The sealed call for the sandbox the request names, opened."""
    try:
        sandbox_id, namespace, port, claims = _target(request)
    except Refused as e:
        raise HTTPException(status_code=e.status, detail=e.detail)
    if port != DEFAULT_SANDBOX_PORT:
        raise HTTPException(status_code=403, detail="Port or namespace not allowed.")
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_SEALED_CALL_BYTES:
            raise HTTPException(status_code=413, detail="Call too large.")
    # The sandbox gets another body than this one, so it is checked here. A runtime from before it signed the body leaves it out.
    if "bh" in claims and claims["bh"] != base64.urlsafe_b64encode(hashlib.sha256(body).digest()).rstrip(b"=").decode():
        print(f"Refused a sealed call for sandbox {sandbox_id!r}: signed for another body")
        raise HTTPException(status_code=401, detail="Unauthorized")
    try:
        call = json.loads(body)["call"]
        if not isinstance(call, str):
            raise TypeError
    except (ValueError, KeyError, TypeError, RecursionError):
        raise HTTPException(status_code=400, detail="Expected { call }.")
    try:
        return SEALED_CALLS.open(call, sandbox_id, namespace)
    except CallRefused as e:
        print(f"Refused a sealed call for sandbox {sandbox_id!r}: {e}")
        raise HTTPException(status_code=403, detail="Call refused.")


def _workspace(request: Request, call: Call, path: str) -> tuple:
    """The URL and headers of a request to the sandbox's workspace server."""
    port = DEFAULT_SANDBOX_PORT
    return f"http://{call.sandbox}.{call.namespace}.svc.cluster.local:{port}{path}", {"host": f"127.0.0.1:{port}", TOKEN_HEADER: request.headers[TOKEN_HEADER]}


@app.post("/sealed/tool")
async def sealed_tool(request: Request):
    call = await _sealed_call(request)
    with _OpenCall(call.sandbox, call.namespace):
        try:
            answer = await run_tool(client, *_workspace(request, call, "/tool"), call)
        except (httpx.ConnectError, httpx.ConnectTimeout):
            raise HTTPException(status_code=502, detail=f"Could not connect to the backend sandbox: {call.sandbox}")
        except httpx.TimeoutException:
            answer = {"error": "timeout"}
        except httpx.HTTPError as e:
            print(f"Sealed call to sandbox {call.sandbox!r} failed: {type(e).__name__}")
            answer = {"error": "sandbox-error"}
    return {"answer": SealedCalls.seal_answer(answer, call)}


@app.post("/sealed/file")
async def sealed_file(request: Request):
    """A file too large for an answer, as sealed records (sealed_calls.py file_records)."""
    call = await _sealed_call(request)
    if call.work["tool"] != FILE_TOOL:
        raise HTTPException(status_code=403, detail="Call refused.")
    with contextlib.ExitStack() as opening:
        open_call = opening.enter_context(_OpenCall(call.sandbox, call.namespace))
        try:
            resp, first, deadline = await open_file(client, *_workspace(request, call, "/file"), call)
        except (httpx.ConnectError, httpx.ConnectTimeout):
            raise HTTPException(status_code=502, detail=f"Could not connect to the backend sandbox: {call.sandbox}")
        except httpx.HTTPError as e:
            print(f"Sealed file from sandbox {call.sandbox!r} failed: {type(e).__name__}")
            resp, first, deadline = None, {"error": "sandbox-error"}, 0
        answer = _Streamed(open_call, resp, content=file_records(resp, first, deadline, call), media_type="application/octet-stream")
        opening.pop_all()
    return answer


async def _body(request: Request):
    """The caller's body as it comes, up to MAX_BODY_BYTES."""
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_BODY_BYTES:
            raise HTTPException(status_code=413, detail="Call too large.")
        yield chunk


@app.api_route("/{full_path:path}", methods=['GET', 'POST', 'PUT', 'DELETE', 'PATCH'])
async def proxy_request(request: Request, full_path: str):
    try:
        sandbox_id, namespace, port, _ = _target(request)
    except Refused as e:
        raise HTTPException(status_code=e.status, detail=e.detail)

    target_url = str(
        request.url.replace(scheme="http", hostname=f"{sandbox_id}.{namespace}.svc.cluster.local", port=port)
    )
    headers = {key: value for (key, value) in request.headers.items() if key.lower() != 'host'}
    # A loopback Host: the Playwright MCP server takes no other from an address it
    # doesn't know, and the workspace server doesn't care.
    headers["host"] = f"127.0.0.1:{port}"
    has_body = "content-length" in headers or "transfer-encoding" in headers

    with contextlib.ExitStack() as opening:
        open_call = opening.enter_context(_OpenCall(sandbox_id, namespace))
        try:
            req = client.build_request(
                method=request.method,
                url=target_url,
                headers=headers,
                content=_body(request) if has_body else None,
            )
            resp = await client.send(req, stream=True)
        except HTTPException:
            raise
        except httpx.ConnectError:
            print(f"Could not connect to sandbox {sandbox_id!r} on port {port}")
            raise HTTPException(status_code=502, detail=f"Could not connect to the backend sandbox: {sandbox_id}")
        except Exception as e:
            print(f"A call to sandbox {sandbox_id!r} on port {port} failed: {type(e).__name__}")
            raise HTTPException(status_code=500, detail=f"An internal error occurred in the proxy: {type(e).__name__}")

        print(f"{request.method} to sandbox {sandbox_id!r} on port {port}: {resp.status_code}")
        # A call goes to the sandbox it was signed for and nowhere else.
        if 300 <= resp.status_code < 400:
            await resp.aclose()
            raise HTTPException(status_code=502, detail=f"The sandbox's answer was refused: redirect ({resp.status_code})")
        answer = _Streamed(open_call, resp, content=resp.aiter_raw(), status_code=resp.status_code, headers=resp.headers)
        opening.pop_all()
    return answer
