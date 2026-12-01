"""Forkserver preload (WorkerOptions.preload_modules): decrypts the agent's transit key once per pod.

Job processes fork from the forkserver and inherit it in memory, so no call join waits on KMS.
"""
from infra.agent_transit import load_at_startup

load_at_startup()
