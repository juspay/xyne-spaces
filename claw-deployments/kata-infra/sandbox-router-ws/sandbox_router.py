# Forked from upstream kubernetes-sigs/agent-sandbox sandbox_router.py
# (clients/python/agentic-sandbox-client/sandbox-router/sandbox_router.py)
# with a new @app.websocket("/{full_path:path}") proxy route added so that
# Chromium-CDP / Playwright-MCP / any other WS protocol can be routed
# through the same X-Sandbox-* header contract that HTTP already uses.
#
# Every call carries X-Sandbox-Token: a JWT the claw runtime signs for one port
# of one sandbox (apps/xyne-claw/src/service-assertion.ts, signSandboxCall).
# CLAW_RUNTIME_PUBLIC_KEYS holds the runtime's public keys; without one the
# router doesn't start.
#
# POST /sealed/tool makes a tool call the claw data plane sealed to this router
# (sealed_calls.py), and POST /sealed/file one that sends a large file. SANDBOX_ROUTER_PRIVATE_KEY (P-256, PKCS#8) and
# CLAW_DATA_PLANE_PUBLIC_KEYS are for it; without them the router doesn't start.

import asyncio
import json
import os
import re
import traceback
from urllib.parse import urlsplit

import httpx
import jwt
import websockets
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import load_pem_public_key
from fastapi import FastAPI, Request, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse, StreamingResponse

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
# Each call is signed on its own. A runtime that connects to the browser itself
# gets its headers once and reconnects with them, so that port allows longer.
BROWSER_PORT = 9223
MAX_CALL_SECONDS = 120
MAX_BROWSER_SECONDS = 12 * 60 * 60
# Chromium's /json/version and /json/list answers, which are read whole.
MAX_DISCOVERY_BYTES = 1024 * 1024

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
# The workspace server, the browser's CDP forwarder and the Playwright MCP server.
ALLOWED_PORTS = {int(p) for p in _csv("SANDBOX_PORTS", "8888,9223,8931")}
# The namespaces sandboxes run in. Empty: any namespace the runtime signed for.
ALLOWED_NAMESPACES = _csv("SANDBOX_NAMESPACES")


class Refused(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


def _unauthorized(sandbox_id: str, reason: str) -> Refused:
    print(f"Refused a call for sandbox {sandbox_id!r}: {reason}")
    return Refused(401, "Unauthorized")


def _check_token(token: str, sandbox_id: str, namespace: str, port: int) -> None:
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
    limit = MAX_BROWSER_SECONDS if port == BROWSER_PORT else MAX_CALL_SECONDS
    if claims["exp"] - claims["iat"] > limit:
        raise _unauthorized(sandbox_id, "signed for too long")


def _target(headers) -> tuple:
    """The sandbox, namespace and port a call may go to, or Refused."""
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
    _check_token(headers.get(TOKEN_HEADER, ""), sandbox_id, namespace, port)
    if port not in ALLOWED_PORTS or (ALLOWED_NAMESPACES and namespace not in ALLOWED_NAMESPACES):
        raise Refused(403, "Port or namespace not allowed.")
    return sandbox_id, namespace, port


class BadAnswer(Exception):
    """The sandbox answered with something the router doesn't pass on."""


async def _discovery(resp: httpx.Response, netloc: str):
    """Chromium's discovery JSON, with each webSocketDebuggerUrl on this router.

    Chromium reports the address it was asked on, 127.0.0.1:<port>, which is the
    client's own pod to the client. The path stays, so the client's WebSocket comes
    back through proxy_websocket with the same X-Sandbox-* headers.
    """
    body = b""
    async for chunk in resp.aiter_raw():
        body += chunk
        if len(body) > MAX_DISCOVERY_BYTES:
            raise BadAnswer("discovery answer too large")
    try:
        data = json.loads(body)
        for entry in data if isinstance(data, list) else [data]:
            if entry.get("webSocketDebuggerUrl") is not None:
                url = urlsplit(entry["webSocketDebuggerUrl"])
                entry["webSocketDebuggerUrl"] = url._replace(scheme="ws", netloc=netloc).geturl()
    except (ValueError, TypeError, AttributeError, RecursionError):
        raise BadAnswer("discovery answer is not Chromium's")
    return data


class _Connect(websockets.connect):
    # The first try only: a redirect ends the connection.
    MAX_REDIRECTS_ALLOWED = 1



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

print(f"Sandbox router (WS-capable) configured with proxy timeout: {proxy_timeout}s")


@app.get("/healthz")
async def health_check():
    return {"status": "ok"}


async def _sealed_call(request: Request) -> Call:
    """The sealed call for the sandbox the request names, opened."""
    try:
        sandbox_id, namespace, port = _target(request.headers)
    except Refused as e:
        raise HTTPException(status_code=e.status, detail=e.detail)
    if port != DEFAULT_SANDBOX_PORT:
        raise HTTPException(status_code=403, detail="Port or namespace not allowed.")
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_SEALED_CALL_BYTES:
            raise HTTPException(status_code=413, detail="Call too large.")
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


def _workspace(call: Call, path: str) -> tuple:
    """The URL and headers of a request to the sandbox's workspace server."""
    port = DEFAULT_SANDBOX_PORT
    return f"http://{call.sandbox}.{call.namespace}.svc.cluster.local:{port}{path}", {"host": f"127.0.0.1:{port}"}


@app.post("/sealed/tool")
async def sealed_tool(request: Request):
    call = await _sealed_call(request)
    try:
        answer = await run_tool(client, *_workspace(call, "/tool"), call.work, call.timeout)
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
    try:
        resp, first, deadline = await open_file(client, *_workspace(call, "/file"), call.work["args"], call.timeout)
    except (httpx.ConnectError, httpx.ConnectTimeout):
        raise HTTPException(status_code=502, detail=f"Could not connect to the backend sandbox: {call.sandbox}")
    except httpx.HTTPError as e:
        print(f"Sealed file from sandbox {call.sandbox!r} failed: {type(e).__name__}")
        resp, first, deadline = None, {"error": "sandbox-error"}, 0
    return StreamingResponse(file_records(resp, first, deadline, call), media_type="application/octet-stream")


@app.api_route("/{full_path:path}", methods=['GET', 'POST', 'PUT', 'DELETE', 'PATCH'])
async def proxy_request(request: Request, full_path: str):
    try:
        sandbox_id, namespace, port = _target(request.headers)
    except Refused as e:
        raise HTTPException(status_code=e.status, detail=e.detail)

    target_host = f"{sandbox_id}.{namespace}.svc.cluster.local"
    target_url = str(
        request.url.replace(scheme="http", hostname=target_host, port=port)
    )

    print(f"Proxying request for sandbox '{sandbox_id}' to URL: {target_url}")

    try:
        headers = {key: value for (key, value) in request.headers.items() if key.lower() not in ('host', TOKEN_HEADER)}
        # Override Host so the upstream sees a "loopback-shaped" hostname.
        # Reason: Chrome DevTools (CDP) refuses HTTP requests whose Host
        # isn't localhost or an IP (DNS-rebinding protection). httpx would
        # otherwise auto-generate Host=<pod-fqdn>:<port> from the target URL.
        # Setting Host=127.0.0.1:<port> is also accepted by Vite's
        # server.allowedHosts default (loopback always allowed) and is a
        # no-op for services that don't care about Host (workspace server,
        # nix process-compose dashboards, etc.).
        headers["host"] = f"127.0.0.1:{port}"

        req = client.build_request(
            method=request.method,
            url=target_url,
            headers=headers,
            content=await request.body(),
        )

        resp = await client.send(req, stream=True)

        # A call goes to the sandbox it was signed for and nowhere else.
        is_cdp_discovery = full_path.rstrip("/") in ("json/version", "json", "json/list")
        try:
            if 300 <= resp.status_code < 400:
                raise BadAnswer(f"redirect ({resp.status_code})")
            if is_cdp_discovery and resp.is_success:
                data = await _discovery(resp, request.url.netloc)
                await resp.aclose()
                return JSONResponse(data, status_code=resp.status_code)
        except BadAnswer as e:
            await resp.aclose()
            print(f"Refused an answer from sandbox {sandbox_id!r}: {e}")
            raise HTTPException(status_code=502, detail=f"The sandbox's answer was refused: {e}")

        return StreamingResponse(
            content=resp.aiter_raw(),
            status_code=resp.status_code,
            headers=resp.headers,
        )
    except HTTPException:
        raise
    except httpx.ConnectError as e:
        print(f"ERROR: Connection to sandbox at {target_url} failed. Error: {e}")
        raise HTTPException(
            status_code=502, detail=f"Could not connect to the backend sandbox: {sandbox_id}")
    except Exception as e:
        print(f"An unexpected error occurred for {target_url}: {type(e).__name__}: {e}")
        traceback.print_exc()
        raise HTTPException(
            status_code=500, detail=f"An internal error occurred in the proxy: {type(e).__name__}: {e}")


# WS upgrades go through Starlette's separate websocket router and don't
# conflict with the HTTP catch-all above. Same X-Sandbox-* header contract.
@app.websocket("/{full_path:path}")
async def proxy_websocket(websocket: WebSocket, full_path: str):
    try:
        sandbox_id, namespace, port = _target(websocket.headers)
    except Refused as e:
        await websocket.close(code=1008, reason=e.detail)
        return

    target_host = f"{sandbox_id}.{namespace}.svc.cluster.local"
    path = "/" + full_path
    if websocket.url.query:
        path += f"?{websocket.url.query}"
    target = f"ws://{target_host}:{port}{path}"

    print(f"WS proxy '{sandbox_id}' -> {target}")
    await websocket.accept()

    # Strip hop-by-hop, WS-handshake, and Origin headers; the websockets
    # library will generate fresh handshake headers, and we override
    # Origin below so chromium's DNS-rebinding-origin check accepts it.
    skip = {b"host", b"connection", b"upgrade", b"origin",
            b"sec-websocket-key", b"sec-websocket-version",
            b"sec-websocket-extensions", b"sec-websocket-accept",
            b"sec-websocket-protocol", TOKEN_HEADER.encode()}
    forward_headers = [
        (k.decode("ascii", "replace"), v.decode("latin-1", "replace"))
        for (k, v) in websocket.headers.raw
        if k.lower() not in skip
    ]
    # Force Origin to a loopback value. Chromium with --remote-allow-origins
    # set will accept this; without overriding, Origin from the proxied
    # client (or absent) would fail chromium's CDP origin check.
    forward_headers.append(("Origin", f"http://127.0.0.1:{port}"))

    connect_kwargs = dict(max_size=None, ping_interval=None,
                          open_timeout=10, close_timeout=10)
    # websockets 12.x still uses `extra_headers`; the rename to
    # `additional_headers` happened in 13. Stick with `extra_headers`
    # here since the requirements pin is 12. NOTE: the earlier
    # try-additional-then-fallback pattern doesn't work because the
    # TypeError is raised inside `__aenter__` (when create_connection
    # is invoked), not at the websockets.connect() call itself.
    upstream_ctx = _Connect(
        target, extra_headers=forward_headers, **connect_kwargs)

    try:
        async with upstream_ctx as upstream:

            async def client_to_upstream():
                try:
                    while True:
                        msg = await websocket.receive()
                        if msg.get("type") == "websocket.disconnect":
                            return
                        if msg.get("bytes") is not None:
                            await upstream.send(msg["bytes"])
                        elif msg.get("text") is not None:
                            await upstream.send(msg["text"])
                except WebSocketDisconnect:
                    return
                except Exception as e:
                    print(f"WS c2u error for {sandbox_id}: {e}")

            async def upstream_to_client():
                try:
                    async for frame in upstream:
                        if isinstance(frame, (bytes, bytearray)):
                            await websocket.send_bytes(bytes(frame))
                        else:
                            await websocket.send_text(frame)
                except websockets.ConnectionClosed:
                    return
                except Exception as e:
                    print(f"WS u2c error for {sandbox_id}: {e}")

            # When one side ends, so does the other.
            tasks = [asyncio.create_task(client_to_upstream()), asyncio.create_task(upstream_to_client())]
            try:
                await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            finally:
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)

    except websockets.InvalidHandshake as e:
        print(f"WS upstream handshake failed for {sandbox_id}: {e}")
    except (OSError, asyncio.TimeoutError) as e:
        print(f"WS upstream connect failed for {sandbox_id}: {e}")
    except Exception as e:
        print(f"WS proxy unexpected error for {sandbox_id}: {e}")
    finally:
        try:
            await websocket.close()
        except Exception:
            pass
