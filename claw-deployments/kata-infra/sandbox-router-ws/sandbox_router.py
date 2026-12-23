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

import asyncio
import json
import os
import re
import traceback

import httpx
import jwt
import websockets
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import load_pem_public_key
from fastapi import FastAPI, Request, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import StreamingResponse

app = FastAPI()

DEFAULT_SANDBOX_PORT = 8888
DEFAULT_NAMESPACE = "default"
DEFAULT_PROXY_TIMEOUT = 180.0

TOKEN_HEADER = "x-sandbox-token"
TOKEN_TYP = "xyne-sandbox+jwt"
TOKEN_ISSUER = "xyne-claw"
TOKEN_AUDIENCE = "xyne-sandbox-router"
CLOCK_SKEW_SECONDS = 30
# A call to the workspace server is signed on its own. The browser client gets
# its headers once and reconnects with them, so its port allows longer.
MAX_CALL_SECONDS = 120
MAX_BROWSER_SECONDS = 12 * 60 * 60

DNS_LABEL = re.compile(r"[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?")


def _load_public_keys(raw: str) -> dict:
    """CLAW_RUNTIME_PUBLIC_KEYS, {"<kid>": "<P-256 public key PEM>"}, as in claw-auth."""
    keys = {}
    for kid, pem in (json.loads(raw) if raw.strip() else {}).items():
        key = load_pem_public_key(pem.replace("\\n", "\n").encode())
        if not isinstance(key, ec.EllipticCurvePublicKey) or not isinstance(key.curve, ec.SECP256R1):
            raise ValueError(f"CLAW_RUNTIME_PUBLIC_KEYS entry {kid} is not a P-256 key")
        keys[kid] = key
    if not keys:
        raise ValueError("CLAW_RUNTIME_PUBLIC_KEYS is not set")
    return keys


def _csv(name: str, default: str = "") -> set:
    return {v.strip() for v in (os.environ.get(name) or default).split(",") if v.strip()}


PUBLIC_KEYS = _load_public_keys(os.environ.get("CLAW_RUNTIME_PUBLIC_KEYS", ""))
# The workspace server and the browser's CDP forwarder.
ALLOWED_PORTS = {int(p) for p in _csv("SANDBOX_PORTS", "8888,9223")}
# The namespaces sandboxes run in. Empty: any namespace the runtime signed for.
ALLOWED_NAMESPACES = _csv("SANDBOX_NAMESPACES")


class Refused(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


def _check_token(token: str, sandbox_id: str, namespace: str, port: int) -> None:
    try:
        header = jwt.get_unverified_header(token)
        key = PUBLIC_KEYS.get(header.get("kid"))
        if header.get("typ") != TOKEN_TYP or key is None:
            raise Refused(401, "Unauthorized")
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
        print(f"Refused a call for sandbox {sandbox_id!r}: {type(e).__name__}")
        raise Refused(401, "Unauthorized")
    if (claims.get("sbx"), claims.get("ns"), claims.get("port")) != (sandbox_id, namespace, port):
        raise Refused(401, "Unauthorized")
    limit = MAX_CALL_SECONDS if port == DEFAULT_SANDBOX_PORT else MAX_BROWSER_SECONDS
    if claims["exp"] - claims["iat"] > limit:
        raise Refused(401, "Unauthorized")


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
client = httpx.AsyncClient(timeout=proxy_timeout)

print(f"Sandbox router (WS-capable) configured with proxy timeout: {proxy_timeout}s")


@app.get("/healthz")
async def health_check():
    return {"status": "ok"}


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

        # CDP-discovery rewrite. Chromium's /json/version + /json + /json/list
        # endpoints embed the URL the upstream sees ITSELF as in the
        # `webSocketDebuggerUrl` field of the returned JSON. Since we rewrite
        # the upstream Host to "127.0.0.1:<port>" (DNS-rebinding workaround
        # above), chromium reports `ws://127.0.0.1:<port>/devtools/...`.
        # Playwright clients parse that URL and connect directly — but
        # 127.0.0.1 from the client's perspective is its own pod, not the
        # sandbox. So we have to swap the URL back to the client-facing
        # address (this router) before returning. We keep the path so the
        # router's @app.websocket route picks it up on the subsequent WS
        # upgrade and forwards (with the same X-Sandbox-* headers the client
        # supplied — playwright-mcp's --cdp-header propagates them to both
        # discovery and WS).
        path_normalized = full_path.rstrip("/")
        is_cdp_discovery = path_normalized in ("json/version", "json", "json/list")
        if is_cdp_discovery and resp.status_code == 200:
            body = await resp.aread()
            try:
                # Use the client's view of us as the new prefix. request.url.netloc
                # is e.g. "sandbox-router-test-svc:8080" — exactly what the client
                # used to reach us, so any subsequent ws:// URL parsed from this
                # response will hit us too.
                client_netloc = request.url.netloc
                inner_prefix = f"ws://127.0.0.1:{port}"
                outer_prefix = f"ws://{client_netloc}"
                text = body.decode("utf-8", errors="replace")
                rewritten = text.replace(inner_prefix, outer_prefix)
                # Also handle the localhost variant chromium sometimes reports.
                rewritten = rewritten.replace(
                    f"ws://localhost:{port}", outer_prefix
                )
                # Drop content-length so FastAPI/uvicorn computes the new one.
                resp_headers = {
                    k: v for (k, v) in resp.headers.items()
                    if k.lower() not in ("content-length", "transfer-encoding")
                }
                return StreamingResponse(
                    content=iter([rewritten.encode("utf-8")]),
                    status_code=resp.status_code,
                    headers=resp_headers,
                )
            except Exception as e:
                print(f"WARN: failed to rewrite CDP discovery response: {e}")
                # Fall through to passthrough below.

        return StreamingResponse(
            content=resp.aiter_bytes(),
            status_code=resp.status_code,
            headers=resp.headers,
        )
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
    upstream_ctx = websockets.connect(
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

            await asyncio.gather(
                client_to_upstream(),
                upstream_to_client(),
                return_exceptions=True,
            )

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
