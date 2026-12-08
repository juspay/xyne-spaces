"""
Abstract storage provider interface for transcript storage.
Supports both GCS and S3 backends.
"""
import abc
import io
from dataclasses import dataclass
from typing import Dict, Optional, Union


@dataclass(frozen=True)
class VersionedObject:
    """An object's bytes and which version they are (GCS generation, S3 ETag)."""

    data: bytes
    version: str


class ObjectChangedError(Exception):
    """A conditional write found the object changed (or created) since this writer last saw it."""


class _AnyVersion:
    def __repr__(self) -> str:
        return "ANY_VERSION"


# `upload_from_string(..., if_version=ANY_VERSION)`: write unconditionally.
ANY_VERSION = _AnyVersion()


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
    def read_object(self, filename: str) -> Optional[VersionedObject]:
        """The object and its version, read as one consistent pair; None when it does not exist."""
        ...

    @abc.abstractmethod
    def upload_from_string(
        self,
        filename: str,
        content: Union[str, bytes],
        content_type: str,
        if_version: Union[str, None, _AnyVersion] = ANY_VERSION,
        metadata: Optional[Dict[str, str]] = None,
    ) -> Optional[str]:
        """Replace the object in one PUT (text as UTF-8, or bytes), with `metadata` as its custom
        metadata. With `if_version`, only if the object is still that version (None: only if it
        does not exist), else ObjectChangedError. Returns the new version when the backend
        reports one."""
        ...

    @abc.abstractmethod
    def delete_blob(self, filename: str) -> None:
        """Delete the object; no error if it is already gone."""
        ...

    @abc.abstractmethod
    def open_writer(self, filename: str, content_type: str) -> BlobWriter:
        """Open a streaming writer for the given file."""
        ...
