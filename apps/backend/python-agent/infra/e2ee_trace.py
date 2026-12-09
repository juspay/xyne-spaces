"""One checkpoint of a call's end-to-end encryption trace (same format as the backend's callE2eeTrace.ts).

    [<call_id>] call_e2ee_trace step=<step> status=<ok|failed|skipped> component=agent k=v ...

Search the logs for `call_e2ee_trace` and the call id to follow one call from start to summary.
Never pass key material or content: only booleans, versions, counts, ids and provider names.
"""
import json
import logging
from typing import Optional, Union

# A plain logger, not the context-aware adapter: the line carries its own [call_id] prefix.
_logger = logging.getLogger("call_e2ee_trace")

TraceValue = Optional[Union[str, int, float, bool]]


def _format(value: TraceValue) -> str:
    if isinstance(value, bool):
        text = "true" if value else "false"
    else:
        text = str(value)
    return json.dumps(text) if any(c.isspace() or c == '"' for c in text) else text


def trace_call_e2ee(call_id: Optional[str], step: str, status: str = "ok", **fields: TraceValue) -> None:
    """Writes one trace line. Never raises: tracing must not break the call."""
    try:
        pairs = " ".join(f"{key}={_format(value)}" for key, value in fields.items() if value is not None)
        message = f"[{call_id or 'unknown'}] call_e2ee_trace step={step} status={status} component=agent"
        if pairs:
            message = f"{message} {pairs}"
        if status == "failed":
            _logger.warning(message)
        else:
            _logger.info(message)
    except Exception:  # noqa: BLE001
        pass
