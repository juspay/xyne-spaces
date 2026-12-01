"""
Abstract storage provider interface for transcript storage.
Supports both GCS and S3 backends.
"""
import abc
import io
from typing import Optional


class TranscriptUnreadableError(Exception):
    """An existing object this bucket can never read (another format or key). Not transient:
    callers must neither retry nor start fresh, which would overwrite it."""


class BlobWriter(abc.ABC):
    """Abstract writer for streaming writes to cloud storage."""

    @abc.abstractmethod
    def write(self, data: str) -> None:
        ...

    @abc.abstractmethod
    def flush(self) -> None:
        ...

    @abc.abstractmethod
    def close(self) -> None:
        ...


class StorageBucket(abc.ABC):
    """Abstract cloud storage bucket interface."""

    @property
    @abc.abstractmethod
    def name(self) -> str:
        ...

    @abc.abstractmethod
    def blob_exists(self, filename: str) -> bool:
        ...

    @abc.abstractmethod
    def download_as_bytes(self, filename: str) -> bytes:
        ...

    @abc.abstractmethod
    def upload_from_string(self, filename: str, content: str, content_type: str) -> None:
        ...

    @abc.abstractmethod
    def open_writer(self, filename: str, content_type: str) -> BlobWriter:
        """Open a streaming writer for the given file."""
        ...

    def with_object_key(self, key: bytes, wrapped_key: str) -> Optional["StorageBucket"]:
        """This bucket, writing every object encrypted under `key` with `wrapped_key` beside it.
        None when the provider can't (only GCS can, as only GCS buckets are decrypted on read)."""
        return None
