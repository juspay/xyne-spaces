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
from google.api_core.exceptions import NotFound
from .storage_base import StorageBucket, BlobWriter, ObjectKey, ObjectKeyError

logger = get_logger(__name__)

# Custom metadata SafeStorageService reads: `enc-v` 1 is a GCS customer-supplied key (CSEK),
# wrapped in `enc-wdek` under the workspace's storage key.
META_VERSION = "enc-v"
META_WRAPPED_KEY = "enc-wdek"
CSEK_VERSION = "1"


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


class GCSStorageBucket(StorageBucket):
    """GCS implementation of StorageBucket.

    With an object key (`with_object_key`), every object it writes is encrypted with that key
    (CSEK) and carries `enc-v`/`enc-wdek`, as SafeStorageService reads it; an object encrypted
    with that key reads back, any other encrypted object raises ObjectKeyError. Without one it
    reads and writes plaintext, as before.
    """

    def __init__(self, bucket: storage.Bucket, object_key: Optional[ObjectKey] = None):
        self._bucket = bucket
        self._object_key = object_key

    def with_object_key(self, object_key: ObjectKey) -> "GCSStorageBucket":
        return GCSStorageBucket(self._bucket, object_key)

    @property
    def name(self) -> str:
        return self._bucket.name

    def _blob(self, filename: str) -> storage.Blob:
        if self._object_key is None:
            return self._bucket.blob(filename)
        blob = self._bucket.blob(filename, encryption_key=self._object_key.key)
        blob.metadata = {META_VERSION: CSEK_VERSION, META_WRAPPED_KEY: self._object_key.wrapped_key}
        return blob

    def blob_exists(self, filename: str) -> bool:
        return self._bucket.blob(filename).exists()

    def download_as_bytes(self, filename: str) -> bytes:
        # Metadata reads need no key; it says how the object is encrypted.
        current = self._bucket.get_blob(filename)
        if current is None:
            raise NotFound(f"gs://{self._bucket.name}/{filename}")
        metadata = current.metadata or {}
        version = metadata.get(META_VERSION)
        if version is None:
            return current.download_as_bytes()
        if version != CSEK_VERSION:
            raise ObjectKeyError(f"{filename} is stored as enc-v {version}, which the agent cannot read")
        if self._object_key is None or metadata.get(META_WRAPPED_KEY) != self._object_key.wrapped_key:
            raise ObjectKeyError(f"{filename} is encrypted with a key this call does not have")
        return self._blob(filename).download_as_bytes()

    def upload_from_string(self, filename: str, content: str, content_type: str) -> None:
        self._blob(filename).upload_from_string(content, content_type=content_type)

    def open_writer(self, filename: str, content_type: str) -> BlobWriter:
        writer = self._blob(filename).open("w", content_type=content_type)
        return GCSBlobWriter(writer)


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
