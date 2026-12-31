"""The agent's KMS-encrypted secrets, decrypted in the process (as the backend's kmsSecrets.ts).

With SECRETS_KMS_KEY_NAME set, every file /etc/secrets/kms/<NAME> holds base64 KMS ciphertext and
replaces the env var <NAME>. Without it nothing is decrypted and secrets are plain env vars.

The plaintext is kept in this module; the agent never writes it to os.environ, a file or a log
(livekit-agents itself puts the LiveKit key pair in the worker's os.environ). Read a secret with
get_secret(), not os.getenv(). The main process decrypts at startup and stops if it
can't; job processes inherit the forkserver's copy (kms_secrets_preload).
"""
import base64
import logging
import os
import time
from pathlib import Path
from typing import Dict, Mapping, Optional

KMS_CIPHERTEXT_DIR = Path("/etc/secrets/kms")
_ATTEMPTS = 3
# infra.agent_transit decrypts this one itself and keeps only the parsed key.
_LOADED_ELSEWHERE = {"AGENT_TRANSIT_CLIENT_KEY"}

_decrypted: Optional[Dict[str, str]] = None


class KmsSecretError(Exception):
    """A secret that can't be decrypted. The message names the secret, never its value."""


def kms_decrypt(key_name: str, name: str, ciphertext_b64: str) -> str:
    """GCP KMS decrypt over REST with the pod's credentials (no extra dependency)."""
    try:
        import google.auth
        from google.auth.transport.requests import AuthorizedSession

        credentials, _ = google.auth.default(scopes=["https://www.googleapis.com/auth/cloudkms"])
        session = AuthorizedSession(credentials)
    except Exception as e:
        raise KmsSecretError(f"KMS decrypt of {name} failed: {type(e).__name__}") from None

    reason = ""
    for attempt in range(_ATTEMPTS):
        if attempt:
            time.sleep(attempt)
        try:
            response = session.post(
                f"https://cloudkms.googleapis.com/v1/{key_name}:decrypt",
                json={"ciphertext": ciphertext_b64},
                timeout=10,
            )
        except Exception as e:  # credentials or transport: the type only, never the body
            reason = type(e).__name__
            continue
        if response.status_code == 200:
            try:
                return base64.b64decode(response.json()["plaintext"]).decode("utf-8")
            except Exception as e:
                raise KmsSecretError(f"KMS decrypt of {name} failed: {type(e).__name__}") from None
        reason = f"status={response.status_code}"
        if response.status_code < 500:
            break
    raise KmsSecretError(f"KMS decrypt of {name} failed: {reason}")


def load_kms_secrets(env: Optional[Mapping[str, str]] = None, kms_dir: Path = KMS_CIPHERTEXT_DIR) -> None:
    """Decrypts every mounted secret, once per process. Raises KmsSecretError if one fails."""
    global _decrypted
    if _decrypted is not None:
        return
    env = os.environ if env is None else env
    key_name = env.get("SECRETS_KMS_KEY_NAME", "").strip()
    if not key_name:
        return
    secrets: Dict[str, str] = {}
    # A mounted Secret also has ..data and a dated directory: not secrets.
    paths = sorted(p for p in kms_dir.glob("*") if not p.name.startswith(".") and p.is_file())
    for path in paths:
        if path.name in _LOADED_ELSEWHERE:
            continue
        try:
            ciphertext = "".join(path.read_text().split())
        except (OSError, UnicodeDecodeError) as e:
            raise KmsSecretError(f"cannot read the ciphertext of {path.name}: {type(e).__name__}") from None
        if not ciphertext:
            raise KmsSecretError(f"the ciphertext of {path.name} is empty")
        secrets[path.name] = kms_decrypt(key_name, path.name, ciphertext).strip()
    _decrypted = secrets
    logging.getLogger(__name__).info("kms_secrets_loaded | count=%d, names=%s", len(secrets), ",".join(secrets))


def get_secret(name: str, default: Optional[str] = None) -> Optional[str]:
    """The decrypted secret, else the env var."""
    load_kms_secrets()
    if _decrypted is not None and name in _decrypted:
        return _decrypted[name]
    return os.getenv(name, default)
