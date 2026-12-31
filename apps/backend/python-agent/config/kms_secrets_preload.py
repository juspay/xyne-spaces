"""Forkserver preload (WorkerOptions.preload_modules): job processes fork from the forkserver and
inherit the decrypted secrets in memory, so no call join waits on KMS.

Never raises: that would kill the forkserver and every job. A failure is logged, and each job
process then decrypts for itself (Config.load).
"""
import logging

from config.kms_secrets import KmsSecretError, load_kms_secrets

try:
    load_kms_secrets()
except KmsSecretError as e:
    logging.getLogger(__name__).error("kms_secrets_preload_failed | %s", e)
