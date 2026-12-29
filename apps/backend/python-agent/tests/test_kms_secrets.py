"""KMS secrets decrypted in the process (config.kms_secrets): what is read, and that no plaintext
reaches the environment, a log or an error."""
import base64
import logging
import os
import sys
import types

import pytest

from config import Config, kms_secrets
from config.kms_secrets import KmsSecretError, get_secret, kms_decrypt, load_kms_secrets

KEY = "projects/p/locations/l/keyRings/r/cryptoKeys/k"


class _Response:
    def __init__(self, status_code, plaintext=None):
        self.status_code = status_code
        self._plaintext = plaintext

    def json(self):
        return {"plaintext": base64.b64encode(self._plaintext.encode()).decode()}


@pytest.fixture(autouse=True)
def _fresh(monkeypatch):
    monkeypatch.setattr(kms_secrets, "_decrypted", None)
    monkeypatch.setattr(kms_secrets.time, "sleep", lambda _s: None)
    monkeypatch.delenv("SECRETS_KMS_KEY_NAME", raising=False)


@pytest.fixture
def kms(monkeypatch):
    """Google auth replaced: `answers` are returned (or raised) in turn, then "opened <ciphertext>"."""
    state = types.SimpleNamespace(calls=[], answers=[])

    class Session:
        def __init__(self, _credentials):
            pass

        def post(self, url, json, timeout):
            state.calls.append((url, json["ciphertext"]))
            answer = state.answers.pop(0) if state.answers else _Response(200, f"opened {json['ciphertext']}\n")
            if isinstance(answer, Exception):
                raise answer
            return answer

    auth = types.ModuleType("google.auth")
    auth.default = lambda scopes: (object(), "p")
    requests = types.ModuleType("google.auth.transport.requests")
    requests.AuthorizedSession = Session
    google = types.ModuleType("google")
    google.auth = auth
    monkeypatch.setitem(sys.modules, "google", google)
    monkeypatch.setitem(sys.modules, "google.auth", auth)
    monkeypatch.setitem(sys.modules, "google.auth.transport", types.ModuleType("google.auth.transport"))
    monkeypatch.setitem(sys.modules, "google.auth.transport.requests", requests)
    return state


def _mount(tmp_path, **files):
    """As the kubelet mounts a Secret: symlinks into a dated directory behind ..data."""
    data = tmp_path / "..2026_12_29"
    data.mkdir()
    (tmp_path / "..data").symlink_to(data.name)
    for name, text in files.items():
        (data / name).write_text(text)
        (tmp_path / name).symlink_to(f"..data/{name}")


def test_without_kms_secrets_are_env_vars(kms, tmp_path, monkeypatch):
    monkeypatch.setenv("REDIS_PASSWORD", "plain")
    _mount(tmp_path, REDIS_PASSWORD="ct")
    load_kms_secrets(kms_dir=tmp_path)
    assert get_secret("REDIS_PASSWORD") == "plain"
    assert kms.calls == []


def test_config_gets_the_decrypted_values_and_the_env_does_not(kms, tmp_path, monkeypatch, caplog):
    monkeypatch.setenv("SECRETS_KMS_KEY_NAME", KEY)
    monkeypatch.setenv("REDIS_PASSWORD", "stale")
    monkeypatch.setenv("DEEPGRAM_API_KEY", "not mounted")
    names = ["LIVEKIT_API_KEY", "LIVEKIT_API_SECRET", "TRANSCRIPTION_AGENT_API_KEY", "REDIS_PASSWORD"]
    _mount(tmp_path, **{name: f"ct-{name}\n" for name in names})
    with caplog.at_level(logging.INFO):
        load_kms_secrets(kms_dir=tmp_path)
    config = Config.load()
    assert config.livekit_api_key == "opened ct-LIVEKIT_API_KEY"
    assert config.livekit_api_secret == "opened ct-LIVEKIT_API_SECRET"
    assert config.transcription_agent_api_key == "opened ct-TRANSCRIPTION_AGENT_API_KEY"
    assert config.redis_password == "opened ct-REDIS_PASSWORD"
    assert config.deepgram_api_key == "not mounted"
    assert len(kms.calls) == 4  # once each: Config.load does not decrypt again
    assert {url for url, _ in kms.calls} == {f"https://cloudkms.googleapis.com/v1/{KEY}:decrypt"}
    assert not any("opened" in value for value in os.environ.values())
    assert "count=4" in caplog.text and "opened" not in caplog.text


def test_the_transit_key_is_left_to_agent_transit(kms, tmp_path):
    _mount(tmp_path, AGENT_TRANSIT_CLIENT_KEY="ct", LIVEKIT_API_KEY="ct2")
    load_kms_secrets({"SECRETS_KMS_KEY_NAME": KEY}, tmp_path)
    assert [ciphertext for _, ciphertext in kms.calls] == ["ct2"]


def test_an_empty_ciphertext_is_refused(kms, tmp_path):
    _mount(tmp_path, LIVEKIT_API_KEY=" \n")
    with pytest.raises(KmsSecretError, match="LIVEKIT_API_KEY is empty"):
        load_kms_secrets({"SECRETS_KMS_KEY_NAME": KEY}, tmp_path)


def test_a_failure_leaves_nothing_loaded_and_can_be_retried(kms, tmp_path):
    _mount(tmp_path, A="ct-a", B="ct-b")
    kms.answers = [_Response(200, "a"), _Response(403)]
    with pytest.raises(KmsSecretError, match="B failed: status=403"):
        load_kms_secrets({"SECRETS_KMS_KEY_NAME": KEY}, tmp_path)
    assert kms_secrets._decrypted is None
    load_kms_secrets({"SECRETS_KMS_KEY_NAME": KEY}, tmp_path)
    assert kms_secrets._decrypted == {"A": "opened ct-a", "B": "opened ct-b"}


def test_kms_outages_are_retried(kms):
    kms.answers = [_Response(503), ConnectionError("secret detail"), _Response(200, "value")]
    assert kms_decrypt(KEY, "X", "ct") == "value"
    assert len(kms.calls) == 3


def test_a_refusal_is_not_retried_and_errors_carry_no_detail(kms):
    kms.answers = [_Response(403)]
    with pytest.raises(KmsSecretError, match="X failed: status=403"):
        kms_decrypt(KEY, "X", "ct")
    assert len(kms.calls) == 1
    kms.answers = [ConnectionError("secret detail")] * 3
    with pytest.raises(KmsSecretError) as e:
        kms_decrypt(KEY, "X", "ct")
    assert str(e.value) == "KMS decrypt of X failed: ConnectionError"
