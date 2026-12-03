"""
AWS S3 storage bucket provider
"""
import logging
from typing import Dict, Optional

import boto3
from botocore.config import Config as BotoConfig
from botocore.exceptions import ClientError
from config import get_logger
from .storage_base import ObjectChangedError, StorageBucket, StoredObject

logger = get_logger(__name__)


class S3StorageBucket(StorageBucket):
    """S3 implementation of StorageBucket."""

    def __init__(self, s3_client, bucket_name: str):
        self._s3 = s3_client
        self._bucket_name = bucket_name

    @property
    def name(self) -> str:
        return self._bucket_name

    def read_object(self, filename: str) -> Optional[StoredObject]:
        try:
            response = self._s3.get_object(Bucket=self._bucket_name, Key=filename)
        except self._s3.exceptions.NoSuchKey:
            return None
        return StoredObject(
            data=response['Body'].read(), metadata=dict(response.get('Metadata') or {}), version=response.get('ETag')
        )

    def write_object(
        self, filename: str, data: bytes, content_type: str, metadata: Dict[str, str], expected_version: Optional[str]
    ) -> str:
        # S3 conditional writes: replace only the ETag last seen, or create only if absent.
        condition = {'IfMatch': expected_version} if expected_version else {'IfNoneMatch': '*'}
        try:
            response = self._s3.put_object(
                Bucket=self._bucket_name,
                Key=filename,
                Body=data,
                ContentType=content_type,
                Metadata=dict(metadata),
                **condition,
            )
        except ClientError as e:
            if e.response.get('Error', {}).get('Code') in ('PreconditionFailed', 'ConditionalRequestConflict'):
                raise ObjectChangedError(filename) from None
            raise
        return response['ETag']


class S3BucketProvider:
    """
    Lazy S3 bucket initialization provider.

    Reads AWS credentials from environment variables:
    - AWS_REGION (default: ap-south-1)
    - AWS_ACCESS_KEY_ID
    - AWS_SECRET_ACCESS_KEY
    - S3_BUCKET_NAME
    - S3_ENDPOINT (optional, for MinIO/LocalStack)
    """

    def __init__(
        self,
        bucket_name: Optional[str] = None,
        region: Optional[str] = None,
        access_key_id: Optional[str] = None,
        secret_access_key: Optional[str] = None,
        endpoint_url: Optional[str] = None,
    ):
        self.bucket_name = bucket_name
        self.region = region or 'ap-south-1'
        self.access_key_id = access_key_id
        self.secret_access_key = secret_access_key
        self.endpoint_url = endpoint_url
        self._bucket: Optional[StorageBucket] = None
        self._attempted = False

    def get_bucket(self) -> Optional[StorageBucket]:
        if self._attempted:
            return self._bucket

        self._attempted = True

        if not self.bucket_name:
            logger.warning("S3 not configured - bucket_name missing")
            return None

        try:
            logger.info(f"Initializing S3 client for region: {self.region}")
            kwargs = {
                'region_name': self.region,
                'config': BotoConfig(retries={'max_attempts': 3, 'mode': 'adaptive'}),
            }
            if self.access_key_id and self.secret_access_key:
                kwargs['aws_access_key_id'] = self.access_key_id
                kwargs['aws_secret_access_key'] = self.secret_access_key
            if self.endpoint_url:
                kwargs['endpoint_url'] = self.endpoint_url

            s3_client = boto3.client('s3', **kwargs)
            self._bucket = S3StorageBucket(s3_client, self.bucket_name)
            logger.info(f"S3 bucket ready: {self.bucket_name}")
        except Exception as e:
            logger.error(f"Failed to initialize S3 bucket: {e}", exc_info=True)
            self._bucket = None

        return self._bucket
