"""Opens call keys the encryption service encrypted to the agent's pinned transit key.

The encryption service pins the agent's P-256 public key (PROXY_TRANSCRIPTION_CLIENT_KEYS) and
encrypts each service-issued call key to it; the backend only relays the ciphertext.
Same scheme as the transit proxies (encryption-rust `transit_keys.rs`):
ECDH(P-256) -> HKDF-SHA256(salt = clientPoint || serverPoint, info "transit/v1") -> AES-256-GCM,
as `ENC:v1|tk-<server version>|base64(iv(12) || ciphertext || tag(16))`.

Env, as for the transit proxies:
  AGENT_TRANSIT_CLIENT_KEY   `<version>:<64 hex P-256 scalar>`. In production a KMS-encrypted
                             file in /etc/secrets/kms/, decrypted when SECRETS_KMS_KEY_NAME is set.
                             Never log it. The agent sends its version with each /session request.
  AGENT_TRANSIT_SERVER_KEYS  `<version>:<base64 point>,...`: the public halves of the encryption
                             service's PROXY_TRANSIT_SERVER_KEYS.
Neither set (a deploy without the encryption service): nothing loads, derived call keys only.

The same key also opens the call's transcript storage key grant (`open_call_storage_grant`):
the service encrypts `{k, call, wk, exp}` under a sibling key, HKDF info "call-storage/v1" || call id,
so the transit-decrypt route never opens it.

The key is decrypted once per pod, in the forkserver (agent_transit_preload), and kept only in that
memory, which job processes inherit; see load_at_startup.
"""
import base64
import binascii
import hashlib
import json
import logging
import os
import re
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, Mapping, Optional

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

KMS_CIPHERTEXT_DIR = Path("/etc/secrets/kms")
_CLIENT_KEY_ENV = "AGENT_TRANSIT_CLIENT_KEY"
_SERVER_KEYS_ENV = "AGENT_TRANSIT_SERVER_KEYS"
_DERIVE_INFO = b"transit/v1"
_CALL_STORAGE_INFO = b"call-storage/v1"
# The service gives a grant 5 minutes; tolerate clock skew between it and agent pods.
_GRANT_CLOCK_SKEW_MS = 30_000
_STORAGE_KEY_LENGTH = 32
_FIELD = re.compile(r"^ENC:v1\|tk-(\d+)\|([A-Za-z0-9+/]+={0,2})$")
_IV_LENGTH = 12
_TAG_LENGTH = 16
_POINT_LENGTH = 65


class AgentTransitError(Exception):
    """Agent transit keys missing or malformed, or a ciphertext that doesn't open."""


def _point(private_key: ec.EllipticCurvePrivateKey) -> bytes:
    return private_key.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )


@dataclass(frozen=True)
class AgentTransit:
    version: int
    _private_key: ec.EllipticCurvePrivateKey = field(repr=False)
    _server_points: Dict[int, bytes] = field(repr=False)

    def open(self, value: str) -> str:
        match = _FIELD.match(value)
        if not match:
            raise AgentTransitError("not transit ciphertext")
        key = self._derive(int(match.group(1)), _DERIVE_INFO)
        return _decrypt(key, match.group(2))

    def _derive(self, server_version: int, info: bytes) -> bytes:
        server_point = self._server_points.get(server_version)
        if server_point is None:
            raise AgentTransitError(f"server key tk-{server_version} is not pinned")
        server_key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), server_point)
        shared = self._private_key.exchange(ec.ECDH(), server_key)
        # The agent's own point is only the salt's first half: derived, never configured.
        salt = _point(self._private_key) + server_point
        return HKDF(algorithm=hashes.SHA256(), length=32, salt=salt, info=info).derive(shared)

    def open_call_key(self, room_name: str, encrypted_key: str) -> str:
        """The call key from a service-issued `{"callId", "key"}`, refused for any other room."""
        try:
            payload = json.loads(self.open(encrypted_key))
        except json.JSONDecodeError:
            raise AgentTransitError("call key payload is not JSON") from None
        if not isinstance(payload, dict) or payload.get("callId") != room_name:
            raise AgentTransitError("call key is for another call")
        key = payload.get("key")
        if not isinstance(key, str) or not key:
            raise AgentTransitError("call key payload has no key")
        return key

    def open_call_storage_grant(self, room_name: str, grant: str, wrapped_key: str, server_version: int) -> bytes:
        """The raw transcript storage key from a `/transcription/storage-key` grant, refused for any
        other room, any other wrapped key, or once expired."""
        key = self._derive(server_version, _CALL_STORAGE_INFO + room_name.encode("utf-8"))
        try:
            payload = json.loads(_decrypt(key, grant))
        except json.JSONDecodeError:
            raise AgentTransitError("storage key grant is not JSON") from None
        if not isinstance(payload, dict) or payload.get("call") != room_name:
            raise AgentTransitError("storage key grant is for another call")
        wk = base64.b64encode(hashlib.sha256(wrapped_key.encode("utf-8")).digest()).decode("ascii")
        if payload.get("wk") != wk:
            raise AgentTransitError("storage key grant is for another wrapped key")
        exp = payload.get("exp")
        if not isinstance(exp, (int, float)) or exp + _GRANT_CLOCK_SKEW_MS <= time.time() * 1000:
            raise AgentTransitError("storage key grant has expired")
        try:
            raw = base64.b64decode(payload.get("k") or "", validate=True)
        except binascii.Error:
            raw = b""
        if len(raw) != _STORAGE_KEY_LENGTH:
            raise AgentTransitError("storage key grant has no 32-byte key")
        return raw

    def __reduce__(self):
        raise TypeError("AgentTransit holds a private key and is never pickled")


def _decrypt(key: bytes, b64: str) -> str:
    try:
        raw = base64.b64decode(b64, validate=True)
    except binascii.Error:
        raise AgentTransitError("ciphertext is not base64") from None
    if len(raw) < _IV_LENGTH + _TAG_LENGTH:
        raise AgentTransitError("ciphertext too short")
    try:
        return AESGCM(key).decrypt(raw[:_IV_LENGTH], raw[_IV_LENGTH:], None).decode("utf-8")
    except Exception:  # noqa: BLE001 - InvalidTag; never echo key material
        raise AgentTransitError("ciphertext does not open with the agent key") from None


def parse_client_key(raw: str) -> "tuple[int, ec.EllipticCurvePrivateKey]":
    version, sep, hex_scalar = raw.strip().partition(":")
    if not sep or not version.isdigit() or int(version) < 1 or not re.fullmatch(r"[0-9a-fA-F]{64}", hex_scalar):
        raise AgentTransitError(f"{_CLIENT_KEY_ENV} must be <version>:<64 hex P-256 scalar>")
    try:
        return int(version), ec.derive_private_key(int(hex_scalar, 16), ec.SECP256R1())
    except ValueError:
        raise AgentTransitError(f"{_CLIENT_KEY_ENV} is not a valid P-256 scalar") from None


def parse_server_keys(raw: str) -> Dict[int, bytes]:
    points: Dict[int, bytes] = {}
    for entry in filter(None, (e.strip() for e in raw.split(","))):
        version, sep, b64 = entry.partition(":")
        if not sep or not version.isdigit() or int(version) < 1:
            raise AgentTransitError(f"{_SERVER_KEYS_ENV} must be <version>:<base64 point>,...")
        try:
            point = base64.b64decode(b64, validate=True)
            ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), point)
        except (binascii.Error, ValueError):
            raise AgentTransitError(f"{_SERVER_KEYS_ENV} version {version} is not a P-256 point") from None
        if len(point) != _POINT_LENGTH or int(version) in points:
            raise AgentTransitError(f"{_SERVER_KEYS_ENV} version {version} is invalid or repeated")
        points[int(version)] = point
    if not points:
        raise AgentTransitError(f"{_SERVER_KEYS_ENV} is required")
    return points


def _kms_decrypt(key_name: str, ciphertext_b64: str) -> str:
    """GCP KMS decrypt over REST with the pod's credentials (no extra dependency)."""
    try:
        import google.auth
        from google.auth.transport.requests import AuthorizedSession

        credentials, _ = google.auth.default(scopes=["https://www.googleapis.com/auth/cloudkms"])
        response = AuthorizedSession(credentials).post(
            f"https://cloudkms.googleapis.com/v1/{key_name}:decrypt",
            json={"ciphertext": ciphertext_b64},
            timeout=10,
        )
        if response.status_code != 200:
            raise AgentTransitError(f"KMS decrypt of {_CLIENT_KEY_ENV} failed: status={response.status_code}")
        return base64.b64decode(response.json()["plaintext"]).decode("utf-8")
    except AgentTransitError:
        raise
    except Exception as e:  # credentials, transport, malformed response: name only, never the body
        raise AgentTransitError(f"KMS decrypt of {_CLIENT_KEY_ENV} failed: {type(e).__name__}") from None


def is_configured(env: Optional[Mapping[str, str]] = None, kms_dir: Path = KMS_CIPHERTEXT_DIR) -> bool:
    """Whether this deployment uses service-issued call keys at all (a public-only deploy doesn't)."""
    env = os.environ if env is None else env
    return bool(
        env.get(_SERVER_KEYS_ENV, "").strip()
        or env.get(_CLIENT_KEY_ENV, "").strip()
        or (kms_dir / _CLIENT_KEY_ENV).is_file()
    )


def _client_key_source(env: Mapping[str, str], kms_dir: Path) -> "tuple[Optional[str], str]":
    """(KMS key name or None, the client key text: plaintext without KMS, ciphertext with it)."""
    kms_key_name = env.get("SECRETS_KMS_KEY_NAME", "").strip() or None
    if not kms_key_name:
        raw = env.get(_CLIENT_KEY_ENV, "").strip()
        if not raw:
            raise AgentTransitError(f"{_CLIENT_KEY_ENV} is required")
        return None, raw
    # Same precedence as the encryption service: a mounted ciphertext file wins over the env var.
    path = kms_dir / _CLIENT_KEY_ENV
    ciphertext = path.read_text().strip() if path.is_file() else env.get(_CLIENT_KEY_ENV, "").strip()
    if not ciphertext:
        raise AgentTransitError(f"{_CLIENT_KEY_ENV} is required (KMS ciphertext)")
    return kms_key_name, ciphertext


def check_config(env: Optional[Mapping[str, str]] = None, kms_dir: Path = KMS_CIPHERTEXT_DIR) -> None:
    """Worker startup check, without KMS: a broken config stops the pod instead of the first call."""
    env = os.environ if env is None else env
    if not is_configured(env, kms_dir):
        return
    parse_server_keys(env.get(_SERVER_KEYS_ENV, ""))
    kms_key_name, text = _client_key_source(env, kms_dir)
    if kms_key_name is None:
        parse_client_key(text)


def load_agent_transit(env: Optional[Mapping[str, str]] = None, kms_dir: Path = KMS_CIPHERTEXT_DIR) -> AgentTransit:
    env = os.environ if env is None else env
    server_points = parse_server_keys(env.get(_SERVER_KEYS_ENV, ""))
    kms_key_name, text = _client_key_source(env, kms_dir)
    if kms_key_name is not None:
        text = _kms_decrypt(kms_key_name, text)
    version, private_key = parse_client_key(text)
    del text  # the plaintext lives on only inside the OpenSSL key object
    return AgentTransit(version, private_key, server_points)


# The decrypted key, for the life of the process. Like the encryption service's kmsSecrets: held
# only here, never written to os.environ, a file or a log, and AgentTransit refuses to pickle.
_loaded: Optional[AgentTransit] = None


def _disable_core_dumps() -> None:
    try:
        import resource

        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    except (ImportError, ValueError, OSError):
        pass


def load_at_startup() -> None:
    """One KMS decrypt per pod: run in the forkserver (see agent_transit_preload), whose memory every
    job process inherits. Never raises: a preload error would kill the forkserver and every job,
    including calls that don't need this key. A failure is logged; jobs then retry it themselves."""
    global _loaded
    _disable_core_dumps()
    if _loaded is not None or not is_configured():
        return
    try:
        _loaded = load_agent_transit()
    except Exception as e:  # noqa: BLE001 - messages carry no key material
        reason = str(e) if isinstance(e, AgentTransitError) else type(e).__name__
        logging.getLogger(__name__).error("agent_transit_startup_load_failed | %s", reason)


def agent_transit() -> Optional[AgentTransit]:
    """The pod's agent key; None when this deployment has none configured. Loads in this process
    only when the startup load didn't happen (`spawn` start method, i.e. local dev) or failed."""
    global _loaded
    if _loaded is None and is_configured():
        _disable_core_dumps()
        _loaded = load_agent_transit()
    return _loaded
