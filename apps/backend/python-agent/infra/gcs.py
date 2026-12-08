"""
Google Cloud Storage bucket provider
"""
import logging
from typing import Optional
import google.auth
from google.auth import load_credentials_from_file
from google.auth.transport.requests import Request as GoogleAuthRequest
from google.api_core.exceptions import NotFound, PreconditionFailed
from google.cloud import storage
from config import get_logger
from .storage_base import ANY_VERSION, BlobWriter, ObjectChangedError, StorageBucket, VersionedObject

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


class GCSStorageBucket(StorageBucket):
    """GCS implementation of StorageBucket."""

    def __init__(self, bucket: storage.Bucket):
        self._bucket = bucket

    @property
    def name(self) -> str:
        return self._bucket.name

    def blob_exists(self, filename: str) -> bool:
        return self._bucket.blob(filename).exists()

    def download_as_bytes(self, filename: str) -> bytes:
        return self._bucket.blob(filename).download_as_string()

    def read_object(self, filename: str) -> Optional[VersionedObject]:
        blob = self._bucket.get_blob(filename)
        if blob is None:
            return None
        # The bytes of the generation just looked up; an error (retried by the caller) if it changed.
        data = blob.download_as_bytes(if_generation_match=blob.generation)
        return VersionedObject(data=data, version=str(blob.generation))

    def upload_from_string(self, filename: str, content, content_type: str, if_version=ANY_VERSION, metadata=None) -> Optional[str]:
        blob = self._bucket.blob(filename)
        if metadata:
            # Custom metadata (x-goog-meta-*), sent with the upload itself: one atomic write.
            blob.metadata = dict(metadata)
        kwargs = {}
        if if_version is not ANY_VERSION:
            # Generation 0: only if the object does not exist yet.
            kwargs["if_generation_match"] = int(if_version) if if_version is not None else 0
        try:
            blob.upload_from_string(content, content_type=content_type, **kwargs)
        except PreconditionFailed:
            raise ObjectChangedError(filename) from None
        return str(blob.generation) if blob.generation is not None else None

    def delete_blob(self, filename: str) -> None:
        try:
            self._bucket.blob(filename).delete()
        except NotFound:
            pass

    def open_writer(self, filename: str, content_type: str) -> BlobWriter:
        blob = self._bucket.blob(filename)
        writer = blob.open("w", content_type=content_type)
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
