"""The encrypted file container (XEF1): the layout of the encryption service's
`apps/encryption-rust/src/file_container.rs` (private repo) and of the public
`packages/shared/src/crypto/file-container.ts`. Keep the three in step.

    header  = magic "XEF1" (4) | keyIdLength u8 | keyId (ASCII) | chunkSize u32 BE | fileId (16)
    chunk i = iv (12) | AES-256-GCM ciphertext | tag (16)
    AAD i   = header | i u32 BE | last u8 (1 on the final chunk, else 0)

Every chunk but the last holds exactly `chunkSize` plaintext bytes; the last holds 0..chunkSize,
so chunks can be neither reordered nor dropped from the end. Errors carry no content.
"""
import os
import struct
from typing import Optional, Tuple

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

MAGIC = b"XEF1"
FILE_ID_LENGTH = 16
IV_LENGTH = 12
TAG_LENGTH = 16
CHUNK_OVERHEAD = IV_LENGTH + TAG_LENGTH
MIN_CHUNK_SIZE = 4 * 1024
MAX_CHUNK_SIZE = 4 * 1024 * 1024
_FIXED_HEADER_LENGTH = len(MAGIC) + 1 + 4 + FILE_ID_LENGTH


class FileContainerError(ValueError):
    """Bytes that are not a container, or a container that does not open under this key."""


def encode_header(key_id: str, chunk_size: int, file_id: bytes) -> bytes:
    try:
        key_id_bytes = key_id.encode("ascii")
    except UnicodeEncodeError:
        raise FileContainerError("file container key id must be ASCII") from None
    if not 1 <= len(key_id_bytes) <= 255:
        raise FileContainerError("file container key id must be 1-255 bytes")
    if not MIN_CHUNK_SIZE <= chunk_size <= MAX_CHUNK_SIZE:
        raise FileContainerError(f"file container chunk size out of range: {chunk_size}")
    if len(file_id) != FILE_ID_LENGTH:
        raise FileContainerError("file container file id must be 16 bytes")
    return MAGIC + bytes([len(key_id_bytes)]) + key_id_bytes + struct.pack(">I", chunk_size) + file_id


def parse_header(data: bytes) -> Tuple[bytes, str, int]:
    """(header bytes, key id, chunk size) of the container `data` starts with."""
    if len(data) < len(MAGIC) + 1 or data[: len(MAGIC)] != MAGIC:
        raise FileContainerError("not an encrypted file container")
    key_id_length = data[len(MAGIC)]
    length = _FIXED_HEADER_LENGTH + key_id_length
    if key_id_length == 0 or len(data) < length:
        raise FileContainerError("file container header is truncated")
    start = len(MAGIC) + 1
    try:
        key_id = data[start : start + key_id_length].decode("ascii")
    except UnicodeDecodeError:
        raise FileContainerError("file container key id is not ASCII") from None
    (chunk_size,) = struct.unpack(">I", data[start + key_id_length : start + key_id_length + 4])
    if not MIN_CHUNK_SIZE <= chunk_size <= MAX_CHUNK_SIZE:
        raise FileContainerError(f"file container chunk size out of range: {chunk_size}")
    return bytes(data[:length]), key_id, chunk_size


def chunk_aad(header: bytes, index: int, last: bool) -> bytes:
    return header + struct.pack(">I", index) + (b"\x01" if last else b"\x00")


def seal(
    aead: AESGCM,
    key_id: str,
    plaintext: bytes,
    chunk_size: int = 64 * 1024,
    file_id: Optional[bytes] = None,
    iv_source=os.urandom,
) -> bytes:
    """`plaintext` as one container under `aead`. `file_id` and `iv_source` are for test vectors."""
    header = encode_header(key_id, chunk_size, file_id if file_id is not None else os.urandom(FILE_ID_LENGTH))
    chunks = max(1, -(-len(plaintext) // chunk_size))
    out = [header]
    for i in range(chunks):
        iv = iv_source(IV_LENGTH)
        last = i == chunks - 1
        out.append(iv + aead.encrypt(iv, plaintext[i * chunk_size : (i + 1) * chunk_size], chunk_aad(header, i, last)))
    return b"".join(out)


def plaintext_length(header_length: int, chunk_size: int, container_length: int) -> Optional[int]:
    """Plaintext length of a container this long; None when no layout fits (as the TS reader)."""
    body = container_length - header_length
    record = chunk_size + CHUNK_OVERHEAD
    if body < CHUNK_OVERHEAD:
        return None
    full, rest = divmod(body, record)
    if rest == 0:
        return full * chunk_size
    if rest < CHUNK_OVERHEAD:
        return None
    return full * chunk_size + rest - CHUNK_OVERHEAD


def open_container(aead: AESGCM, data: bytes, expected_key_id: str) -> bytes:
    """The plaintext of a container under `aead` whose header names `expected_key_id`."""
    header, key_id, chunk_size = parse_header(data)
    if key_id != expected_key_id:
        raise FileContainerError("file container is under another key id")
    if plaintext_length(len(header), chunk_size, len(data)) is None:
        raise FileContainerError("file container has an invalid length")
    record = chunk_size + CHUNK_OVERHEAD
    out = []
    at = len(header)
    index = 0
    while at < len(data):
        end = min(at + record, len(data))
        last = end == len(data)
        try:
            plain = aead.decrypt(data[at : at + IV_LENGTH], data[at + IV_LENGTH : end], chunk_aad(header, index, last))
        except Exception:  # noqa: BLE001 - InvalidTag
            raise FileContainerError(f"file chunk {index} failed to authenticate") from None
        if len(plain) > chunk_size or (not last and len(plain) != chunk_size):
            raise FileContainerError(f"file chunk {index} has the wrong length")
        out.append(plain)
        at = end
        index += 1
    return b"".join(out)
