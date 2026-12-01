"""
Google Cloud Storage bucket provider
"""
import logging
from typing import Optional
import google.auth
from google.auth import load_credentials_from_file
from google.auth.transport.requests import Request as GoogleAuthRequest
from google.cloud import storage
from config import get_logger
from .storage_base import StorageBucket, BlobWriter, TranscriptUnreadableError

logger = get_logger(__name__)


class GCSBlobWriter(BlobWriter):
    """Wraps GCS blob.open() writer to implement BlobWriter interface."""

    def __init__(self, writer):
        self._writer = writer

    def write(self, data: str) -> None:
        self._writer.write(data)

    def flush(self) -> None:
        self._writer.flush()

    def close(self) -> None:
        self._writer.close()


# Object metadata the backend's SafeStorageService reads: a GCS CSEK object whose key the
# encryption service unwraps from `enc-wdek`.
_META_VERSION = "enc-v"
_META_WRAPPED_KEY = "enc-wdek"
_CSEK_VERSION = "1"


class GCSStorageBucket(StorageBucket):
    """GCS implementation of StorageBucket."""

    def __init__(self, bucket: storage.Bucket):
        self._bucket = bucket

    def with_object_key(self, key: bytes, wrapped_key: str) -> StorageBucket:
        return KeyedGCSStorageBucket(self._bucket, key, wrapped_key)

    @property
    def name(self) -> str:
        return self._bucket.name

    def blob_exists(self, filename: str) -> bool:
        return self._bucket.blob(filename).exists()

    def download_as_bytes(self, filename: str) -> bytes:
        return self._bucket.blob(filename).download_as_string()

    def upload_from_string(self, filename: str, content: str, content_type: str) -> None:
        self._bucket.blob(filename).upload_from_string(content, content_type=content_type)

    def open_writer(self, filename: str, content_type: str) -> BlobWriter:
        blob = self._bucket.blob(filename)
        writer = blob.open("w", content_type=content_type)
        return GCSBlobWriter(writer)


class KeyedGCSStorageBucket(GCSStorageBucket):
    """Writes every object with a customer-supplied key (CSEK) and the metadata that lets the
    backend unwrap it. Reads an existing object with the key only if it was written with one, so
    a rejoin still appends to a transcript written in clear before encryption was turned on."""

    def __init__(self, bucket: storage.Bucket, key: bytes, wrapped_key: str):
        super().__init__(bucket)
        self._key = key
        self._metadata = {_META_VERSION: _CSEK_VERSION, _META_WRAPPED_KEY: wrapped_key}

    def __repr__(self) -> str:
        return f"KeyedGCSStorageBucket({self._bucket.name})"

    def _keyed_blob(self, filename: str) -> storage.Blob:
        blob = self._bucket.blob(filename, encryption_key=self._key)
        blob.metadata = dict(self._metadata)
        return blob

    def download_as_bytes(self, filename: str) -> bytes:
        existing = self._bucket.get_blob(filename)  # metadata needs no key
        if existing is None:
            return self._bucket.blob(filename).download_as_bytes()  # raises NotFound as before
        # Same tags as the backend's SafeStorageService: untagged is clear, enc-v=1 is CSEK.
        version = (existing.metadata or {}).get(_META_VERSION)
        if version is None:
            return existing.download_as_bytes()
        if version != _CSEK_VERSION:  # e.g. a backend container (enc-v=2): never append to it
            raise TranscriptUnreadableError(f"transcript object has enc-v={version}")
        # One key per call, so a rejoin gets the same wrappedKey; any other was not ours to open.
        if existing.metadata.get(_META_WRAPPED_KEY) != self._metadata[_META_WRAPPED_KEY]:
            raise TranscriptUnreadableError("transcript object is under another storage key")
        return self._bucket.blob(filename, encryption_key=self._key).download_as_bytes()

    def upload_from_string(self, filename: str, content: str, content_type: str) -> None:
        self._keyed_blob(filename).upload_from_string(content, content_type=content_type)

    def open_writer(self, filename: str, content_type: str) -> BlobWriter:
        return GCSBlobWriter(self._keyed_blob(filename).open("w", content_type=content_type))


class GCSBucketProvider:
    """
    Lazy GCS bucket initialization provider.

    Avoids blocking worker init by deferring bucket connection
    until first use.

    ``credentials_path`` — path to a credentials JSON (ADC or service account).
    When provided, credentials are loaded explicitly and passed to the GCS
    client, bypassing the implicit ``google.auth.default()`` lookup chain.
    """

    def __init__(
        self,
        project_id: Optional[str] = None,
        bucket_name: Optional[str] = None,
        credentials_path: Optional[str] = None,
    ):
        self.project_id = project_id
        self.bucket_name = bucket_name
        self.credentials_path = credentials_path
        self._bucket: Optional[StorageBucket] = None
        self._attempted = False
        self._attempted = False

    def _load_credentials(self):
        """Load credentials explicitly from ``credentials_path``.

        Supports both ADC (OAuth2 user) and service-account JSON formats via
        ``google.auth.load_credentials_from_file``.
        Returns the credentials object, refreshed and ready to use.
        """
        creds, _ = load_credentials_from_file(
            self.credentials_path,
            scopes=['https://www.googleapis.com/auth/cloud-platform'],
        )
        if not creds.valid:
            creds.refresh(GoogleAuthRequest())
        return creds

    def get_bucket(self) -> Optional[StorageBucket]:
        if self._attempted:
            return self._bucket

        self._attempted = True

        if not self.project_id or not self.bucket_name:
            logger.warning(
                f"GCS not configured - project_id={'set' if self.project_id else 'missing'}, "
                f"bucket_name={'set' if self.bucket_name else 'missing'}"
            )
            return None

        try:
            logger.info(f"Initializing GCS client for project: {self.project_id}")
            if self.credentials_path:
                credentials, _ = google.auth.load_credentials_from_file(self.credentials_path)
                storage_client = storage.Client(project=self.project_id, credentials=credentials)
            else:
                # Fall back to ambient credentials (GOOGLE_APPLICATION_CREDENTIALS / metadata server)
                storage_client = storage.Client(project=self.project_id)
            self._bucket = GCSStorageBucket(storage_client.bucket(self.bucket_name))
            logger.info(f"GCS bucket ready: {self.bucket_name}")
        except Exception as e:
            logger.error(f"Failed to initialize GCS bucket: {e}", exc_info=True)
            self._bucket = None

        return self._bucket
