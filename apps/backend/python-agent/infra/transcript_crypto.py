"""Encrypts the call transcript the agent stores, with the call's storage key.

The key comes from the encryption service (`/internal/encryption/transcription/storage-key`),
one per call, as a grant only the agent's pinned transit key opens; the backend only relays it.
Opening the grant and sealing each flush are done by the private `xyne_object_crypto` package,
which the private build installs into the image (vendor/*.whl). Without it (an open-source
build) AVAILABLE is False: the agent asks for no key and stores the transcript in plaintext.

The key is opened once per call and held as the package's opaque `ObjectKey`: it has no
readable repr, no attribute holding the key bytes, and is never pickled or copied.
"""
from dataclasses import dataclass, field
from typing import Any

from infra.agent_transit import AgentTransit, AgentTransitError

try:
    import xyne_object_crypto as _crypto

    AVAILABLE = bool(getattr(_crypto, "AVAILABLE", False))
except ImportError:
    _crypto = None
    AVAILABLE = False

# Object metadata: `enc-v` names the format, `enc-wdek` the wrapped key the encryption
# service opens it with (never by the backend).
FORMAT_VERSION = "3"


class TranscriptCryptoError(Exception):
    """A grant or object that does not open. Messages carry no key material or text."""


@dataclass(frozen=True)
class TranscriptSealer:
    """Seals and opens one call's transcript objects under the call's storage key."""

    wrapped_key: str
    _context: str = field(repr=False)
    _key: Any = field(repr=False)

    def __repr__(self) -> str:
        return "TranscriptSealer(<redacted>)"

    def __reduce__(self):
        raise TypeError("TranscriptSealer holds a key and is never pickled")

    @property
    def metadata(self) -> dict:
        return {"enc-v": FORMAT_VERSION, "enc-wdek": self.wrapped_key}

    def seal(self, text: str) -> bytes:
        try:
            return _crypto.seal_object(self._key, self._context, text.encode("utf-8"))
        except ValueError as e:
            raise TranscriptCryptoError(str(e)) from None

    def open(self, sealed: bytes) -> str:
        try:
            return _crypto.open_object(self._key, self._context, sealed).decode("utf-8")
        except ValueError as e:
            raise TranscriptCryptoError(str(e)) from None


def is_sealed(data: bytes) -> bool:
    return _crypto is not None and _crypto.is_sealed(data)


def sealer_from_grant(transit: AgentTransit, room_name: str, storage_key: dict) -> TranscriptSealer:
    """The sealer for `room_name` from the backend's `/session` `storageKey`
    (`{wrappedKey, grant, keyVersion}`): checked for this call, its wrapped key and its expiry."""
    if not AVAILABLE:
        raise TranscriptCryptoError("xyne_object_crypto is not installed")
    try:
        wrapped_key = storage_key["wrappedKey"]
        grant = storage_key["grant"]
        version = int(storage_key["keyVersion"])
    except (KeyError, TypeError, ValueError):
        raise TranscriptCryptoError("storageKey is malformed") from None
    try:
        key = transit.open_with_key(
            version,
            lambda scalar, server_point: _crypto.call_storage_key_from_grant(
                scalar, server_point, grant, room_name, wrapped_key
            ),
        )
    except (ValueError, AgentTransitError) as e:
        raise TranscriptCryptoError(str(e)) from None
    return TranscriptSealer(wrapped_key=wrapped_key, _context=_crypto.transcript_context(room_name), _key=key)
