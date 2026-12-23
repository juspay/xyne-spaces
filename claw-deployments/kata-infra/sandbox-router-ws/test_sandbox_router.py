"""Run: pip install -r requirements.txt pytest && pytest"""

import json
import os
import time

import httpx
import jwt
import pytest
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
