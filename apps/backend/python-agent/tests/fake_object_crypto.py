"""A stand-in for the private `xyne_object_crypto` package in these tests. It is NOT encryption.

The real package (the private build installs it into the image) opens the encryption service's
grant and seals the transcript object and the Redis history. Its own tests, in the private repo,
cover the cryptography and the cross-language vectors. These tests cover the agent around it:
storage, rejoin, conflicts, history, the session answer. For that, this stand-in keeps the
package's interface and its rules about what opens with what (the call, the key, the key id),
nothing more. Its output is plainly labelled and only base64-encoded.

conftest.py puts it in place of the package, whether or not the real one is installed.
"""
import base64
import json

AVAILABLE = True

_CONTAINER = b"TEST-ONLY-NOT-ENCRYPTED:"
_VALUE = "XT1.TEST-ONLY:"


class ObjectCryptoError(ValueError):
    pass


class ObjectKey:
    __slots__ = ("_id",)

    def __init__(self, key_id: bytes):
        object.__setattr__(self, "_id", bytes(key_id))

    def __repr__(self) -> str:
        return "ObjectKey(<redacted>)"

    def __reduce__(self):
        raise TypeError("ObjectKey is never pickled")


def make_key(raw: bytes) -> ObjectKey:
    """A key for the tests (the real package only makes one from a grant)."""
    return ObjectKey(raw)


def make_grant(call_id: str, wrapped_key: str, raw_key: bytes) -> str:
    """What `call_storage_key_from_grant` below accepts (the real grant is the encryption service's)."""
    body = {"call": call_id, "wk": wrapped_key, "k": raw_key.hex()}
    return base64.b64encode(json.dumps(body).encode()).decode()


def call_storage_key_from_grant(agent_private_key: bytes, server_point: bytes, grant: str, call_id: str, wrapped_key: str) -> ObjectKey:
    if len(agent_private_key) != 32 or len(server_point) != 65:
        raise ObjectCryptoError("call storage key grant agent or server key is wrong")
    try:
        body = json.loads(base64.b64decode(grant, validate=True))
        raw = bytes.fromhex(body["k"])
    except (ValueError, KeyError, TypeError):
        raise ObjectCryptoError("call storage key grant does not open") from None
    if body.get("call") != call_id:
        raise ObjectCryptoError("call storage key grant is for another call")
    if body.get("wk") != wrapped_key:
        raise ObjectCryptoError("call storage key grant is for another wrapped key")
    return ObjectKey(raw)


def transcript_key_id(object_id: str) -> str:
    if not object_id:
        raise ObjectCryptoError("transcript object id is empty")
    return f"transcript:{object_id}"


def _key(key) -> bytes:
    if not isinstance(key, ObjectKey):
        raise TypeError("key must be an ObjectKey")
    return key._id


def seal_container(key: ObjectKey, key_id: str, plaintext: bytes) -> bytes:
    body = {"keyId": key_id, "key": _key(key).hex(), "plaintext": base64.b64encode(bytes(plaintext)).decode()}
    return _CONTAINER + base64.b64encode(json.dumps(body).encode())


def open_container(key: ObjectKey, data: bytes, expected_key_id: str) -> bytes:
    data = bytes(data)
    if not data.startswith(_CONTAINER):
        raise ObjectCryptoError("not an encrypted file container")
    body = json.loads(base64.b64decode(data[len(_CONTAINER):]))
    if body["keyId"] != expected_key_id:
        raise ObjectCryptoError("file container is under another key id")
    if body["key"] != _key(key).hex():
        raise ObjectCryptoError("file chunk 0 failed to authenticate")
    return base64.b64decode(body["plaintext"])


def is_container(data: bytes) -> bool:
    return bytes(data).startswith(_CONTAINER)


def seal_value(key: ObjectKey, value: str, purpose: str, call_id: str) -> str:
    body = {"key": _key(key).hex(), "purpose": purpose, "call": call_id, "value": value}
    return _VALUE + base64.b64encode(json.dumps(body).encode()).decode()


def open_value(key: ObjectKey, sealed, purpose: str, call_id: str) -> str:
    if not is_sealed_value(sealed):
        raise ObjectCryptoError("not a sealed value")
    try:
        body = json.loads(base64.b64decode(sealed[len(_VALUE):]))
    except ValueError:
        raise ObjectCryptoError("sealed value does not open") from None
    if (body["key"], body["purpose"], body["call"]) != (_key(key).hex(), purpose, call_id):
        raise ObjectCryptoError("sealed value does not open")
    return body["value"]


def is_sealed_value(value) -> bool:
    return isinstance(value, str) and value.startswith(_VALUE)
