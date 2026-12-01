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


class StorageBucket(abc.ABC):
    """Abstract cloud storage bucket interface: whole-object reads and writes."""

    @property
    @abc.abstractmethod
    def name(self) -> str:
        ...

    @abc.abstractmethod
    def read_object(self, filename: str) -> StoredObject | None:
        """The object and its custom metadata; None when it does not exist."""
        ...

    @abc.abstractmethod
    def write_object(self, filename: str, data: bytes, content_type: str, metadata: dict[str, str]) -> None:
        """Replace the object in one atomic PUT."""
        ...
