"""
Abstract storage provider interface for transcript storage.
Supports both GCS and S3 backends.
"""
import abc
from dataclasses import dataclass, field


@dataclass(frozen=True)
class StoredObject:
    data: bytes
    metadata: dict[str, str] = field(default_factory=dict)
    # Which version of the object this is (GCS generation, S3 ETag). A write passes it back so
    # it replaces only this exact object.
    version: str | None = None


class ObjectChangedError(Exception):
    """A conditional write found the object changed (or created) since it was last seen."""


class StorageBucket(abc.ABC):
    """Abstract cloud storage bucket interface: whole-object reads and conditional writes."""

    @property
    @abc.abstractmethod
    def name(self) -> str:
        ...

    @abc.abstractmethod
    def read_object(self, filename: str) -> StoredObject | None:
        """The object, its custom metadata and version; None when it does not exist."""
        ...

    @abc.abstractmethod
    def write_object(
        self, filename: str, data: bytes, content_type: str, metadata: dict[str, str], expected_version: str | None
    ) -> str:
        """Replace the object in one atomic PUT, only if it is still `expected_version` (None:
        only if it does not exist yet). Returns the new version; raises ObjectChangedError
        when the object is not as expected."""
        ...
