"""
Google Cloud Storage bucket provider
"""
import logging
from typing import Dict, Optional
import google.auth
from google.auth import load_credentials_from_file
from google.auth.transport.requests import Request as GoogleAuthRequest
from google.api_core.exceptions import PreconditionFailed
from google.cloud import storage
from config import get_logger
from .storage_base import ObjectChangedError, StorageBucket, StoredObject

logger = get_logger(__name__)


class GCSStorageBucket(StorageBucket):
    """GCS implementation of StorageBucket."""

    def __init__(self, bucket: storage.Bucket):
        self._bucket = bucket

    @property
    def name(self) -> str:
        return self._bucket.name

    def read_object(self, filename: str) -> Optional[StoredObject]:
        blob = self._bucket.get_blob(filename)
        if blob is None:
            return None
        # The bytes of the generation whose metadata was read, or an error (retried) if it changed.
        data = blob.download_as_bytes(if_generation_match=blob.generation)
        return StoredObject(data=data, metadata=dict(blob.metadata or {}), version=str(blob.generation))

    def write_object(
        self, filename: str, data: bytes, content_type: str, metadata: Dict[str, str], expected_version: Optional[str]
    ) -> str:
        blob = self._bucket.blob(filename)
        blob.metadata = dict(metadata)
        try:
            # Generation 0: only if the object does not exist yet.
            blob.upload_from_string(
                data, content_type=content_type, if_generation_match=int(expected_version) if expected_version else 0
            )
        except PreconditionFailed:
            raise ObjectChangedError(filename) from None
        return str(blob.generation)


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
