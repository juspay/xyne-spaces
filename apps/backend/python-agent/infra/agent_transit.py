"""Opens call keys the encryption service encrypted to the agent's pinned transit key.

The encryption service pins the agent's P-256 public key (PROXY_TRANSCRIPTION_CLIENT_KEYS) and
encrypts each service-issued call key to it; the backend only relays the ciphertext.
Same scheme as the transit proxies (encryption-rust `transit_keys.rs`):
ECDH(P-256) -> HKDF-SHA256(salt = clientPoint || serverPoint, info "transit/v1") -> AES-256-GCM,
as `ENC:v1|tk-<server version>|base64(iv(12) || ciphertext || tag(16))`.
A call's transcript storage key comes as a grant under a sibling key of the same exchange
(info "call-storage/v1" || callId), so the transit decrypt route never opens it.

Env, as for the transit proxies:
  AGENT_TRANSIT_CLIENT_KEY   `<version>:<64 hex P-256 scalar>`. In production a KMS-encrypted
                             file in /etc/secrets/kms/, decrypted at startup when
                             SECRETS_KMS_KEY_NAME is set. Never log it.
  AGENT_TRANSIT_SERVER_KEYS  `<version>:<base64 point>,...`: the public halves of the encryption
                             service's PROXY_TRANSIT_SERVER_KEYS.
"""
import base64
import binascii
import hashlib
import json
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
# Must match CALL_STORAGE_INFO in encryption-rust transit_keys.rs.
_CALL_STORAGE_INFO = b"call-storage/v1"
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

    def _derive(self, server_point: bytes, info: bytes) -> bytes:
        server_key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), server_point)
        shared = self._private_key.exchange(ec.ECDH(), server_key)
        # The agent's own point is only the salt's first half: derived, never configured.
        salt = _point(self._private_key) + server_point
        return HKDF(algorithm=hashes.SHA256(), length=32, salt=salt, info=info).derive(shared)

    def _decrypt(self, key: bytes, raw: bytes) -> bytes:
        if len(raw) < _IV_LENGTH + _TAG_LENGTH:
            raise AgentTransitError("ciphertext too short")
        try:
            return AESGCM(key).decrypt(raw[:_IV_LENGTH], raw[_IV_LENGTH:], None)
        except Exception:  # noqa: BLE001 - InvalidTag; never echo key material
            raise AgentTransitError("ciphertext does not open with the agent key") from None

    def open(self, value: str) -> str:
        match = _FIELD.match(value)
        if not match:
            raise AgentTransitError("not transit ciphertext")
        server_point = self._server_points.get(int(match.group(1)))
        if server_point is None:
            raise AgentTransitError(f"server key tk-{match.group(1)} is not pinned")
        raw = base64.b64decode(match.group(2))
        return self._decrypt(self._derive(server_point, _DERIVE_INFO), raw).decode("utf-8")

    def open_call_storage_grant(self, call_id: str, grant: str, wrapped_key: str, key_version: int) -> bytes:
        """The call's storage key from a `{"k", "call", "wk", "exp"}` grant (encryption-rust
        `call_storage_key_grant`), refused for another call, another wrapped key, or once expired."""
        server_point = self._server_points.get(key_version)
        if server_point is None:
            raise AgentTransitError(f"server key tk-{key_version} is not pinned")
        try:
            raw = base64.b64decode(grant, validate=True)
        except (binascii.Error, ValueError):
            raise AgentTransitError("grant is not base64") from None
        plain = self._decrypt(self._derive(server_point, _CALL_STORAGE_INFO + call_id.encode("utf-8")), raw)
        try:
            payload = json.loads(plain)
        except json.JSONDecodeError:
            raise AgentTransitError("grant payload is not JSON") from None
        if not isinstance(payload, dict) or payload.get("call") != call_id:
            raise AgentTransitError("grant is for another call")
        wk = base64.b64encode(hashlib.sha256(wrapped_key.encode("utf-8")).digest()).decode("ascii")
        if payload.get("wk") != wk:
            raise AgentTransitError("grant is for another wrapped key")
        exp = payload.get("exp")
        if not isinstance(exp, (int, float)) or exp <= time.time() * 1000:
            raise AgentTransitError("grant has expired")
        try:
            key = base64.b64decode(payload.get("k") or "", validate=True)
        except (binascii.Error, ValueError):
            key = b""
        if len(key) != _STORAGE_KEY_LENGTH:
            raise AgentTransitError("grant has no 32-byte key")
        return key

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


def _client_key_text(env: Mapping[str, str], kms_dir: Path) -> str:
    kms_key_name = env.get("SECRETS_KMS_KEY_NAME", "").strip()
    if not kms_key_name:
        raw = env.get(_CLIENT_KEY_ENV, "")
        if not raw.strip():
            raise AgentTransitError(f"{_CLIENT_KEY_ENV} is required")
        return raw
    # Same precedence as the encryption service: a mounted ciphertext file wins over the env var.
    path = kms_dir / _CLIENT_KEY_ENV
    ciphertext = path.read_text().strip() if path.is_file() else env.get(_CLIENT_KEY_ENV, "").strip()
    if not ciphertext:
        raise AgentTransitError(f"{_CLIENT_KEY_ENV} is required (KMS ciphertext)")
    return _kms_decrypt(kms_key_name, ciphertext)


def load_agent_transit(env: Optional[Mapping[str, str]] = None, kms_dir: Path = KMS_CIPHERTEXT_DIR) -> AgentTransit:
    env = os.environ if env is None else env
    version, private_key = parse_client_key(_client_key_text(env, kms_dir))
    return AgentTransit(version, private_key, parse_server_keys(env.get(_SERVER_KEYS_ENV, "")))


_loaded: Optional[AgentTransit] = None


def agent_transit() -> AgentTransit:
    """Loaded once per process (one KMS call); raises AgentTransitError when not configured."""
    global _loaded
    if _loaded is None:
        _loaded = load_agent_transit()
    return _loaded
