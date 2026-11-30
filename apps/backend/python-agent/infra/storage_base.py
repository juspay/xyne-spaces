"""
Abstract storage provider interface for transcript storage.
Supports both GCS and S3 backends.
"""
import abc
import io
from dataclasses import dataclass, field
from typing import Optional


@dataclass(frozen=True)
class ObjectKey:
    """A customer-supplied key the agent encrypts its objects with, and its wrapped form, which
    is stored beside each object (`enc-wdek`) so the backend can unwrap it. Never log `key`."""
    key: bytes = field(repr=False)
    wrapped_key: str = field(repr=False)


class ObjectKeyError(Exception):
    """An encrypted object this agent has no key for (another key, or another format)."""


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
