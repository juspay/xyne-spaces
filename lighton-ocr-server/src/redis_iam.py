"""Memorystore IAM auth: the Redis password is a short-lived access token."""

import asyncio
import threading

import google.auth
from google.auth.transport.requests import Request
from redis.credentials import CredentialProvider

_SCOPES = ["https://www.googleapis.com/auth/cloud-platform"]


class IamCredentialProvider(CredentialProvider):
    """Returns the workload's Google access token as the password for each new connection."""

    def __init__(self) -> None:
        self._credentials = None
        self._lock = threading.Lock()

    def get_credentials(self) -> tuple:
        # google-auth caches the token and reports it invalid shortly before it expires.
        with self._lock:
            if self._credentials is None:
                self._credentials, _ = google.auth.default(scopes=_SCOPES)
            if not self._credentials.valid:
                self._credentials.refresh(Request())
            return (self._credentials.token,)

    async def get_credentials_async(self) -> tuple:
        return await asyncio.to_thread(self.get_credentials)
