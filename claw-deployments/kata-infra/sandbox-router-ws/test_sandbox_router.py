"""Run: pip install -r requirements.txt && pip install pytest && pytest"""

import asyncio
import contextlib
import gzip
import json
import os
import struct
import socket
import threading
import time

import httpx
import jwt
import pytest
import uvicorn
import websockets
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect


def pem(key):
    return key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()


KEY = ec.generate_private_key(ec.SECP256R1())
os.environ["CLAW_RUNTIME_PUBLIC_KEYS"] = json.dumps({"runtime-1": pem(KEY)})
os.environ["SANDBOX_NAMESPACES"] = "sandboxes"
ROUTER_KEY = ec.generate_private_key(ec.SECP256R1())
DATA_PLANE_KEY = ec.generate_private_key(ec.SECP256R1())
os.environ["SANDBOX_ROUTER_PRIVATE_KEY"] = ROUTER_KEY.private_bytes(
    serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
os.environ["CLAW_DATA_PLANE_PUBLIC_KEYS"] = json.dumps({"data-plane-1": pem(DATA_PLANE_KEY)})

import sandbox_router as router  # noqa: E402  (reads the environment)
import sealed_calls  # noqa: E402


def headers(key=KEY, kid="runtime-1", typ="xyne-sandbox+jwt", sandbox="box-1", ns="sandboxes", port=8888, life=60, **claims):
    now = int(time.time())
    token = jwt.encode(
        {"iss": "xyne-claw", "aud": "xyne-sandbox-router", "iat": now, "exp": now + life,
         "sbx": "box-1", "ns": ns, "port": port, **claims},
        key, algorithm="ES256", headers={"kid": kid, "typ": typ})
    return {"X-Sandbox-ID": sandbox, "X-Sandbox-Namespace": ns, "X-Sandbox-Port": str(port), "X-Sandbox-Token": token}


class Unread(httpx.AsyncByteStream):
    """A body as the network gives it, not read yet."""
    def __init__(self, body):
        self.body = body

    async def __aiter__(self):
        yield self.body


def unread(status, body, **more):
    return httpx.Response(status, headers={"content-length": str(len(body)), **more}, stream=Unread(body))


@pytest.fixture
def sent(monkeypatch):
    calls = []

    def answer(request):
        calls.append(request)
        return unread(200, b"ok")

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


def test_a_browser_tool_call_reaches_the_mcp_server(sent):
    assert http.post("/mcp", headers=headers(port=8931), content=b"{}").status_code == 200
    assert str(sent[0].url) == "http://box-1.sandboxes.svc.cluster.local:8931/mcp"
    assert sent[0].headers["host"] == "127.0.0.1:8931"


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
    (401, headers(port=8931, life=3600)),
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
def test_no_usable_key_stops_the_start(raw, monkeypatch):
    monkeypatch.setenv("KEYS", raw)
    with pytest.raises(ValueError):
        router._load_public_keys("KEYS")


def test_the_router_needs_its_own_key():
    p384 = ec.generate_private_key(ec.SECP384R1()).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    for bad in ("", " ", p384):
        with pytest.raises(ValueError, match="SANDBOX_ROUTER_PRIVATE_KEY"):
            sealed_calls.SealedCalls(bad, {})


def test_the_router_key_may_come_from_a_file(tmp_path, monkeypatch):
    path = tmp_path / "router.pem"
    path.write_text(os.environ["SANDBOX_ROUTER_PRIVATE_KEY"])
    monkeypatch.delenv("SANDBOX_ROUTER_PRIVATE_KEY")
    monkeypatch.setenv("SANDBOX_ROUTER_PRIVATE_KEY_FILE", str(path))
    assert router._secret("SANDBOX_ROUTER_PRIVATE_KEY") == path.read_text()
    sealed_calls.SealedCalls(router._secret("SANDBOX_ROUTER_PRIVATE_KEY"), {})


def test_the_key_file_wins_over_the_variable(tmp_path, monkeypatch):
    path = tmp_path / "router.pem"
    path.write_text("from-file")
    monkeypatch.setenv("SANDBOX_ROUTER_PRIVATE_KEY_FILE", str(path))
    assert router._secret("SANDBOX_ROUTER_PRIVATE_KEY") == "from-file"


def test_a_missing_key_file_stops_the_start(tmp_path, monkeypatch):
    monkeypatch.setenv("SANDBOX_ROUTER_PRIVATE_KEY_FILE", str(tmp_path / "absent.pem"))
    with pytest.raises(FileNotFoundError):
        router._secret("SANDBOX_ROUTER_PRIVATE_KEY")


def test_a_key_may_come_with_escaped_newlines(monkeypatch):
    monkeypatch.setenv("KEYS", json.dumps({"a": pem(KEY).replace("\n", "\\n")}))
    assert "a" in router._load_public_keys("KEYS")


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


REPLY_KEY = os.urandom(32)


def sealed_call(tool="run", args=None, key=DATA_PLANE_KEY, kid="data-plane-1", typ="claw-sandbox-call+jwt", timeout=60, life=60, sealed_for="box-1", **claims):
    """A call as the data plane makes one (plane/sandbox_calls.rs)."""
    now, call_id, ephemeral = int(time.time()), os.urandom(8).hex(), ec.generate_private_key(ec.SECP256R1())
    point = lambda k: k.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    epk = point(ephemeral)
    secret = HKDF(algorithm=hashes.SHA256(), length=32, salt=epk + point(ROUTER_KEY), info=b"claw-sandbox-call/v1").derive(
        ephemeral.exchange(ec.ECDH(), ROUTER_KEY.public_key()))
    body = json.dumps({"tool": tool, "args": {"command": "echo hi"} if args is None else args, "timeoutSeconds": timeout, "replyKey": sealed_calls._b64(REPLY_KEY)}).encode()
    iv = os.urandom(12)
    box = iv + AESGCM(secret).encrypt(iv, body, f"claw-sandbox-call/v1|{call_id}|sandboxes|{sealed_for}".encode())
    return jwt.encode(
        {"iss": "xyne-claw-data-plane", "aud": "xyne-sandbox-router", "iat": now, "exp": now + life, "jti": call_id,
         "sbx": "box-1", "ns": "sandboxes", "epk": sealed_calls._b64(epk), "box": sealed_calls._b64(box), **claims},
        key, algorithm="ES256", headers={"kid": kid, "typ": typ})


def opened(call, response):
    call_id = jwt.decode(call, options={"verify_signature": False})["jti"]
    sealed = sealed_calls._unb64(response.json()["answer"])
    return json.loads(AESGCM(REPLY_KEY).decrypt(sealed[:12], sealed[12:], f"claw-sandbox-answer/v1|{call_id}|sandboxes|box-1".encode()))


def workspace(monkeypatch, answer):
    seen = []

    def handle(request):
        seen.append(request)
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(router, "client", httpx.AsyncClient(transport=httpx.MockTransport(handle)))
    return seen


def test_a_sealed_call_runs_once_and_its_result_is_sealed(monkeypatch):
    seen = workspace(monkeypatch, unread(200, json.dumps({"content": "the output \u2713", "any": [1]}).encode()))
    call = sealed_call("read", {"path": "notes.txt"})
    r = http.post("/sealed/tool", headers=headers(), json={"call": call})
    assert r.status_code == 200 and "the output" not in r.text
    assert opened(call, r) == {"result": {"content": "the output \u2713", "any": [1]}}
    assert str(seen[0].url) == "http://box-1.sandboxes.svc.cluster.local:8888/tool"
    assert json.loads(seen[0].content) == {"tool": "read", "args": {"path": "notes.txt"}}
    assert "x-sandbox-token" not in seen[0].headers
    assert http.post("/sealed/tool", headers=headers(), json={"call": call}).status_code == 403
    assert len(seen) == 1


@pytest.mark.parametrize("call", [
    lambda: sealed_call(key=KEY),
    lambda: sealed_call(kid="runtime-1"),
    lambda: sealed_call(typ="xyne-sandbox+jwt"),
    lambda: sealed_call(aud="xyne-claw"),
    lambda: sealed_call(iss="xyne-claw"),
    lambda: sealed_call(sbx="box-2"),
    lambda: sealed_call(ns="other"),
    lambda: sealed_call(sealed_for="box-2"),
    lambda: sealed_call(life=3600),
    lambda: sealed_call(iat=int(time.time()) - 200, exp=int(time.time()) - 100),
    lambda: sealed_call(epk="AAAA"),
    lambda: sealed_call(tool=1),
    lambda: sealed_call(args="ls"),
    lambda: "not a call",
])
def test_a_call_that_isnt_the_data_planes_for_this_sandbox_is_refused(sent, call):
    assert http.post("/sealed/tool", headers=headers(), json={"call": call()}).status_code == 403
    assert sent == []


def test_a_sealed_call_needs_the_runtimes_token_and_the_command_port(sent):
    assert http.post("/sealed/tool", json={"call": sealed_call()}).status_code in (400, 401, 403)
    assert http.post("/sealed/tool", headers=headers(port=9223), json={"call": sealed_call()}).status_code == 403
    for bad in (b"[]", b"{}", b'{"call": 1}', b"x"):
        assert http.post("/sealed/tool", headers=headers(), content=bad).status_code == 400
    assert sent == []


@pytest.mark.parametrize("answer,error", [
    (httpx.ReadTimeout("slow"), "timeout"),
    (httpx.ReadError("reset"), "sandbox-error"),
    (httpx.Response(500, text="words from the sandbox"), "sandbox-error"),
    (unread(200, b"[]"), "sandbox-error"),
    (httpx.Response(404, text="Cannot POST /tool"), "sandbox-outdated"),
    (unread(200, json.dumps({"data": "A" * 12_500_000}).encode()), "output-too-large"),
    (unread(200, gzip.compress(b"{}"), **{"content-encoding": "gzip"}), "sandbox-error"),
])
def test_a_call_without_a_result_says_why(monkeypatch, answer, error):
    workspace(monkeypatch, answer)
    call = sealed_call()
    assert opened(call, http.post("/sealed/tool", headers=headers(), json={"call": call})) == {"error": error}


def test_the_longest_result_fits_the_data_plane(monkeypatch):
    workspace(monkeypatch, unread(200, json.dumps({"data": "A" * 12_499_000}).encode()))
    r = http.post("/sealed/tool", headers=headers(), json={"call": sealed_call()})
    assert r.status_code == 200 and len(r.content) < 16 * 1024 * 1024 - 1024


def test_a_gone_sandbox_is_named_as_for_a_plain_call(monkeypatch):
    workspace(monkeypatch, httpx.ConnectError("no such host"))
    r = http.post("/sealed/tool", headers=headers(), json={"call": sealed_call()})
    assert r.status_code == 502 and "Could not connect to the backend sandbox: box-1" in r.text


class Trickle(httpx.AsyncByteStream):
    async def __aiter__(self):
        while True:
            yield b" "
            await asyncio.sleep(0.05)


def test_an_answer_that_never_ends_times_out(monkeypatch):
    workspace(monkeypatch, httpx.Response(200, stream=Trickle()))
    call = sealed_call(timeout=1)
    assert opened(call, http.post("/sealed/tool", headers=headers(), json={"call": call})) == {"error": "timeout"}


@pytest.mark.parametrize("asked,given", [(0, 1), (60, 60), (10_000, 290)])
def test_a_calls_timeout_is_bounded(asked, given):
    assert router.SEALED_CALLS.open(sealed_call(timeout=asked), "box-1", "sandboxes").timeout == given


def test_a_call_over_the_size_limit_is_refused(sent):
    body = b'{"call": "' + b"a" * router.MAX_SEALED_CALL_BYTES + b'"}'
    assert http.post("/sealed/tool", headers=headers(), content=body).status_code == 413
    assert sent == []


def test_a_plain_answer_is_passed_on_as_it_came(monkeypatch):
    packed = gzip.compress(b"hello")
    workspace(monkeypatch, unread(200, packed, **{"content-encoding": "gzip"}))
    r = http.get("/files", headers=headers())
    assert r.text == "hello" and int(r.headers["content-length"]) == len(packed)


class Pieces(httpx.AsyncByteStream):
    def __init__(self, *pieces):
        self.pieces = pieces

    async def __aiter__(self):
        for piece in self.pieces:
            if isinstance(piece, Exception):
                raise piece
            yield piece


def a_file(size, *pieces, **about):
    said = {"name": "report \u2713.zip", "mimeType": "application/zip", "size": size, **about}
    return httpx.Response(200, headers={"x-file": sealed_calls._b64(json.dumps(said).encode())}, stream=Pieces(*pieces))


def records(call, body):
    """The records of a file, opened as the data plane does: [(last, bytes)]."""
    call_id, out = jwt.decode(call, options={"verify_signature": False})["jti"], []
    while body:
        last, length = struct.unpack(">BI", body[:5])
        box, body = body[5:5 + length], body[5 + length:]
        aad = f"claw-sandbox-file/v1|{call_id}|sandboxes|box-1|".encode() + struct.pack(">IB", len(out), last)
        out.append((last, AESGCM(REPLY_KEY).decrypt(box[:12], box[12:], aad)))
    return out


def fetch(call):
    return http.post("/sealed/file", headers=headers(), json={"call": call})


MIB = 1024 * 1024


@pytest.mark.parametrize("size,pieces", [(0, [0]), (5, [5]), (MIB, [MIB]), (2 * MIB + 9, [MIB, MIB, 9])])
def test_a_large_file_comes_as_sealed_records(monkeypatch, size, pieces):
    data = os.urandom(size)
    seen = workspace(monkeypatch, a_file(size, data[:1000], data[1000:]))
    call = sealed_call("stream", {"path": "/workspace/report.zip"})
    r = fetch(call)
    first, *rest = records(call, r.content)
    assert first[0] == 0 and json.loads(first[1]) == {"name": "report \u2713.zip", "mimeType": "application/zip", "size": size}
    assert [len(b) for _, b in rest] == pieces and [last for last, _ in rest] == [0] * (len(pieces) - 1) + [1]
    assert b"".join(b for _, b in rest) == data
    assert str(seen[0].url).endswith(":8888/file") and json.loads(seen[0].content) == {"path": "/workspace/report.zip"}
    assert "x-sandbox-token" not in seen[0].headers
    assert fetch(call).status_code == 403


@pytest.mark.parametrize("size,pieces", [(10, [b"short"]), (3, [b"more than it said"]), (10, [b"abc", httpx.ReadError("reset")])])
def test_a_file_not_read_whole_has_no_last_record(monkeypatch, size, pieces):
    workspace(monkeypatch, a_file(size, *pieces))
    call = sealed_call("stream", {"path": "a"})
    assert all(last == 0 for last, _ in records(call, fetch(call).content))


@pytest.mark.parametrize("answer,first", [
    (lambda: unread(422, b'{"error": "a.zip is too large"}'), {"told": "a.zip is too large"}),
    (lambda: unread(404, b"Cannot POST /file"), {"error": "sandbox-outdated"}),
    (lambda: unread(500, b"words"), {"error": "sandbox-error"}),
    (lambda: unread(200, b"no header"), {"error": "sandbox-error"}),
    (lambda: a_file(100 * MIB + 1), {"error": "sandbox-error"}),
    (lambda: a_file("9"), {"error": "sandbox-error"}),
    (lambda: httpx.ReadError("reset"), {"error": "sandbox-error"}),
])
def test_no_file_is_one_record_that_says_why(monkeypatch, answer, first):
    workspace(monkeypatch, answer())
    call = sealed_call("stream", {"path": "a"})
    [(last, said)] = records(call, fetch(call).content)
    assert last == 1 and json.loads(said) == first


def test_a_refusal_that_never_ends_is_a_timeout():
    class Slow(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'{"error": '
            await asyncio.sleep(30)

    async def open_slow():
        client = httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(422, stream=Slow())))
        return await sealed_calls.open_file(client, "http://sandbox.test/file", {}, {}, 0.2)

    resp, first, _ = asyncio.run(open_slow())
    assert resp is None and first == {"error": "timeout"}


def test_only_a_files_call_gets_a_file(monkeypatch, sent):
    assert fetch(sealed_call("deliver", {"path": "a"})).status_code == 403
    assert sent == []
    workspace(monkeypatch, httpx.ConnectError("no such host"))
    assert fetch(sealed_call("stream", {"path": "a"})).status_code == 502
