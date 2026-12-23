"""Run: pip install -r requirements.txt pytest && pytest"""

import asyncio
import contextlib
import json
import os
import socket
import threading
import time

import httpx
import jwt
import pytest
import uvicorn
import websockets
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect


def pem(key):
    return key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()


KEY = ec.generate_private_key(ec.SECP256R1())
os.environ["CLAW_RUNTIME_PUBLIC_KEYS"] = json.dumps({"runtime-1": pem(KEY)})
os.environ["SANDBOX_NAMESPACES"] = "sandboxes"

import sandbox_router as router  # noqa: E402  (reads the environment)


def headers(key=KEY, kid="runtime-1", typ="xyne-sandbox+jwt", sandbox="box-1", ns="sandboxes", port=8888, life=60, **claims):
    now = int(time.time())
    token = jwt.encode(
        {"iss": "xyne-claw", "aud": "xyne-sandbox-router", "iat": now, "exp": now + life,
         "sbx": "box-1", "ns": ns, "port": port, **claims},
        key, algorithm="ES256", headers={"kid": kid, "typ": typ})
    return {"X-Sandbox-ID": sandbox, "X-Sandbox-Namespace": ns, "X-Sandbox-Port": str(port), "X-Sandbox-Token": token}


@pytest.fixture
def sent(monkeypatch):
    calls = []

    def answer(request):
        calls.append(request)
        return httpx.Response(200, text="ok")

    monkeypatch.setattr(router, "client", httpx.AsyncClient(transport=httpx.MockTransport(answer)))
    return calls


http = TestClient(router.app)


def test_a_signed_call_reaches_its_sandbox_without_the_token(sent):
    assert http.post("/execute?x=1", headers=headers(), content=b"hi").status_code == 200
    assert str(sent[0].url) == "http://box-1.sandboxes.svc.cluster.local:8888/execute?x=1"
    assert sent[0].content == b"hi"
    assert "x-sandbox-token" not in sent[0].headers


def test_the_browser_port_takes_a_longer_token(sent):
    assert http.get("/x", headers=headers(port=9223, life=12 * 3600)).status_code == 200


OTHER = ec.generate_private_key(ec.SECP256R1())
NOW = int(time.time())


@pytest.mark.parametrize("status,h", [
    (401, {k: v for k, v in headers().items() if k != "X-Sandbox-Token"}),
    (401, {**headers(), "X-Sandbox-Token": "junk"}),
    (401, headers(key=OTHER)),
    (401, headers(kid="runtime-2")),
    (401, headers(typ="xyne-service+jwt")),
    (401, headers(aud="xyne-claw-auth")),
    (401, headers(iss="xyne-claw-auth")),
    (401, headers(sandbox="box-2")),
    (401, {**headers(), "X-Sandbox-Port": "9223"}),
    (401, {**headers(), "X-Sandbox-Namespace": "other"}),
    (401, headers(iat=NOW - 200, exp=NOW - 100)),
    (401, headers(life=3600)),
    (401, headers(port=9223, life=13 * 3600)),
    (403, headers(ns="other")),
    (403, headers(port=5432)),
    (400, headers(sandbox="box-1.other.svc/")),
    (400, {}),
])
def test_other_calls_are_refused(sent, status, h):
    assert http.get("/x", headers=h).status_code == status
    assert sent == []


def test_a_websocket_is_checked_too():
    with pytest.raises(WebSocketDisconnect):
        with http.websocket_connect("/devtools", headers=headers(key=OTHER, port=9223)):
            pass


def test_health_needs_no_token():
    assert http.get("/healthz").status_code == 200


@pytest.mark.parametrize("raw", ["", "{}", json.dumps({"a": pem(ec.generate_private_key(ec.SECP384R1()))})])
def test_no_usable_key_stops_the_start(raw):
    with pytest.raises(ValueError):
        router._load_public_keys(raw)


def test_a_key_may_come_with_escaped_newlines():
    assert "a" in router._load_public_keys(json.dumps({"a": pem(KEY).replace("\n", "\\n")}))


def answering(monkeypatch, response):
    monkeypatch.setattr(router, "client", httpx.AsyncClient(transport=httpx.MockTransport(lambda _request: response)))


def streamed(body):
    return httpx.Response(200, stream=httpx.ByteStream(body))


@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
def test_a_redirect_is_not_passed_on(monkeypatch, status):
    answering(monkeypatch, httpx.Response(status, headers={"location": "http://elsewhere/"}))
    answer = http.get("/x", headers=headers(), follow_redirects=False)
    assert answer.status_code == 502
    assert "location" not in answer.headers


@pytest.mark.parametrize("url", ["ws://127.0.0.1:9223/devtools/browser/a", "ws://localhost/devtools/browser/a", "wss://elsewhere:1/devtools/browser/a"])
@pytest.mark.parametrize("path,wrap", [("/json/version", lambda e: e), ("/json/list", lambda e: [e])])
def test_the_browser_address_is_always_the_router(monkeypatch, url, path, wrap):
    answering(monkeypatch, streamed(json.dumps(wrap({"Browser": "Chrome", "webSocketDebuggerUrl": url})).encode()))
    answer = http.get(path, headers=headers(port=9223))
    assert answer.json() == wrap({"Browser": "Chrome", "webSocketDebuggerUrl": "ws://testserver/devtools/browser/a"})


@pytest.mark.parametrize("body", [b"not json", b'"text"', b'{"webSocketDebuggerUrl": 5}', b"{}" + b" " * router.MAX_DISCOVERY_BYTES])
def test_other_discovery_answers_are_refused(monkeypatch, body):
    answering(monkeypatch, streamed(body))
    assert http.get("/json/version", headers=headers(port=9223)).status_code == 502


def test_the_reason_for_a_refusal_is_logged(sent, capsys):
    http.get("/x", headers=headers(kid="runtime-2"))
    assert "key id not in CLAW_RUNTIME_PUBLIC_KEYS" in capsys.readouterr().out


@contextlib.asynccontextmanager
async def routed(monkeypatch, sandbox, **serve):
    """The real router in front of `sandbox`, a WebSocket handler on this machine."""
    async with websockets.serve(sandbox, "127.0.0.1", 0, **serve) as upstream:
        port = upstream.sockets[0].getsockname()[1]
        real = router._Connect

        def connect(target, **kwargs):
            assert target.startswith("ws://box-1.sandboxes.svc.cluster.local:9223/")
            return real(f"ws://127.0.0.1:{port}/" + target.split("/", 3)[3], **kwargs)

        monkeypatch.setattr(router, "_Connect", connect)
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            free = s.getsockname()[1]
        server = uvicorn.Server(uvicorn.Config(router.app, host="127.0.0.1", port=free, log_level="error"))
        thread = threading.Thread(target=server.run, daemon=True)
        thread.start()
        while not server.started:
            await asyncio.sleep(0.02)
        try:
            yield websockets.connect(f"ws://127.0.0.1:{free}/devtools?a=1", extra_headers=headers(port=9223))
        finally:
            server.should_exit = True
            await asyncio.to_thread(thread.join, 10)


def test_a_signed_websocket_carries_frames_without_the_token(monkeypatch):
    seen = {}

    async def echo(ws):
        seen.update(path=ws.path, headers=ws.request_headers)
        async for frame in ws:
            await ws.send(frame)

    async def run():
        async with routed(monkeypatch, echo) as connect, connect as client:
            for frame in ("text", b"bytes"):
                await client.send(frame)
                assert await asyncio.wait_for(client.recv(), 5) == frame

    asyncio.run(run())
    assert seen["path"] == "/devtools?a=1"
    assert "x-sandbox-token" not in seen["headers"]


def test_either_side_closing_closes_the_other(monkeypatch):
    async def run():
        closed = asyncio.Event()

        async def wait(ws):
            await ws.wait_closed()
            closed.set()

        async with routed(monkeypatch, wait) as connect:
            async with connect:
                pass
            await asyncio.wait_for(closed.wait(), 3)

        async def leave(ws):
            await ws.close()

        monkeypatch.undo()
        async with routed(monkeypatch, leave) as connect, connect as client:
            await asyncio.wait_for(client.wait_closed(), 3)

    asyncio.run(run())


def test_a_websocket_redirect_is_not_followed(monkeypatch):
    async def run():
        reached = asyncio.Event()

        async def elsewhere(ws):
            reached.set()

        async with websockets.serve(elsewhere, "127.0.0.1", 0) as other:
            to = f"ws://127.0.0.1:{other.sockets[0].getsockname()[1]}/"

            async def redirect(_path, _headers):
                return 302, {"Location": to}, b""

            async with routed(monkeypatch, elsewhere, process_request=redirect) as connect, connect as client:
                await asyncio.wait_for(client.wait_closed(), 5)
        assert not reached.is_set()

    asyncio.run(run())
