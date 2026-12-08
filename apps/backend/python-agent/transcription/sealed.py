"""Sealed (end-to-end encrypted) call transcripts.

Only the transcription agent, the egress proxy (in memory, for one LLM request) and the call's
viewers may read a transcript. The agent gets the call's transcript key as a grant (encryption
service `/transcription/storage-key`, relayed by the backend in `/session`), and everything it
stores for the call goes through `TranscriptKey`: the transcript object in the bucket, the Redis
conversation history. The backend only ever sees the envelope below and the plain stats in its
header.

Transcript object (`transcriptions/<call>.sealed`): the encryption service's file container
(XEF1, see file_container.py), the same format as every encrypted file, under the call's own
transcript key (never the workspace storage key: a leak of it opens one call's transcript, not a
workspace's files).

  key id     `transcript:<object id>` (the call id, or `<call>_identified`). It is part of every
             chunk's AAD, so an object cannot be moved to another call or swapped for the
             identified transcript.
  plaintext  UTF-8 JSON {"entries": [<transcription events, as the agent wrote them to the old .jsonl>],
              "formatted": "[mm:ss] Speaker: text\\n...", "numbered": "[1] [mm:ss] Speaker: text\\n...",
              "stats": {...}}
             `formatted` and `numbered` are exactly what the backend built before (transcriptService
             formatTranscript, callDocumentService numberTranscriptSegments), so prompts and
             citations stay the same.
  metadata   The object's custom metadata, for readers that cannot open it (the backend):
             `xyne-transcript-stats` (the stats as JSON) and `xyne-wrapped-key` (the transcript key
             under the workspace storage key, so the object stays recoverable). Not authenticated:
             the stats only decide skips, dedup and the citation bound; the copy inside is.
  stats      Counts only, no content: entryCount, segmentCount (numbered lines after
             same-speaker consolidation: the bound for citations), speakerCount, charCount,
             durationSeconds, firstTimestamp, lastTimestamp.

Short values (Redis history entries) are `XT1.<base64 iv || ct || tag>` with AAD
"xyne.sealed-value.v1|<purpose>|<callId>".
"""
import base64
import json
import math
import os
import re
from typing import Any, Dict, List, Optional, Tuple

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from transcription import file_container

CONTENT_TYPE = "application/octet-stream"
KEY_ID_PREFIX = "transcript:"
STATS_METADATA = "xyne-transcript-stats"
WRAPPED_KEY_METADATA = "xyne-wrapped-key"
_VALUE_PREFIX = "XT1."
_VALUE_AAD = "xyne.sealed-value.v1"
_IV_LENGTH = 12
_TAG_LENGTH = 16
# Same as the backend's TRANSCRIPT_CONSOLIDATION_GAP_SECONDS.
CONSOLIDATION_GAP_SECONDS = 30
NO_TRANSCRIPT = "No transcript available."


class SealedTranscriptError(Exception):
    """A sealed object that doesn't open, or is for another call. Messages carry no content."""


def sealed_path(safe_call_id: str) -> str:
    return f"transcriptions/{safe_call_id}.sealed"


def legacy_path(safe_call_id: str) -> str:
    return f"transcriptions/{safe_call_id}.jsonl"


class TranscriptKey:
    """A call's transcript key, held only in this process's memory. Never log, pickle or copy it."""

    __slots__ = ("call_id", "wrapped_key", "_aead")

    def __init__(self, call_id: str, wrapped_key: str, key: bytes):
        if len(key) != 32:
            raise SealedTranscriptError("transcript key must be 32 bytes")
        self.call_id = call_id
        self.wrapped_key = wrapped_key
        self._aead = AESGCM(key)

    def __repr__(self) -> str:
        return f"TranscriptKey(call_id={self.call_id!r})"

    def __reduce__(self):
        raise TypeError("TranscriptKey holds a key and is never pickled")

    # --- transcript objects -------------------------------------------------------------

    def seal_transcript(self, entries: List[Dict[str, Any]], object_id: Optional[str] = None) -> Tuple[bytes, Dict[str, Any]]:
        """The object to store for these entries (an XEF1 container), and its stats. `object_id`
        names the object in its key id: this call's by default, or `<call>_identified`."""
        stats = transcript_stats(entries)
        formatted = format_transcript(entries) if entries else ""
        numbered = number_segments(formatted) if formatted else ""
        stats["segmentCount"] = count_segments(formatted) if formatted else 0
        plaintext = json.dumps(
            {"entries": entries, "formatted": formatted, "numbered": numbered, "stats": stats},
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
        try:
            container = file_container.seal(self._aead, self.key_id(object_id), plaintext)
        except file_container.FileContainerError as e:
            raise SealedTranscriptError(str(e)) from None
        return container, stats

    def open_transcript(self, blob: bytes, object_id: Optional[str] = None) -> List[Dict[str, Any]]:
        """The entries of an object this call's key sealed; refused for another call or key."""
        try:
            plaintext = file_container.open_container(self._aead, bytes(blob), self.key_id(object_id))
        except file_container.FileContainerError as e:
            raise SealedTranscriptError(f"sealed transcript does not open: {e}") from None
        try:
            entries = json.loads(plaintext).get("entries")
        except Exception:  # noqa: BLE001
            raise SealedTranscriptError("sealed transcript plaintext is not JSON") from None
        if not isinstance(entries, list):
            raise SealedTranscriptError("sealed transcript has no entries")
        return entries

    def key_id(self, object_id: Optional[str] = None) -> str:
        return KEY_ID_PREFIX + (object_id or self.call_id)

    def object_metadata(self, stats: Dict[str, Any]) -> Dict[str, str]:
        """What the backend reads without opening the object: counts and the wrapped key."""
        return {
            STATS_METADATA: json.dumps(stats, separators=(",", ":")),
            WRAPPED_KEY_METADATA: self.wrapped_key,
        }

    # --- short values (Redis) -----------------------------------------------------------

    def seal_value(self, value: str, purpose: str) -> str:
        iv = os.urandom(_IV_LENGTH)
        ct = self._aead.encrypt(iv, value.encode("utf-8"), self._value_aad(purpose))
        return _VALUE_PREFIX + base64.b64encode(iv + ct).decode("ascii")

    def open_value(self, sealed: str, purpose: str) -> str:
        if not isinstance(sealed, str) or not sealed.startswith(_VALUE_PREFIX):
            raise SealedTranscriptError("not a sealed value")
        try:
            raw = base64.b64decode(sealed[len(_VALUE_PREFIX):], validate=True)
            return self._aead.decrypt(raw[:_IV_LENGTH], raw[_IV_LENGTH:], self._value_aad(purpose)).decode("utf-8")
        except Exception:  # noqa: BLE001
            raise SealedTranscriptError("sealed value does not open with this call's key") from None

    def _value_aad(self, purpose: str) -> bytes:
        return f"{_VALUE_AAD}|{purpose}|{self.call_id}".encode("utf-8")


def parse_jsonl(content: str) -> List[Dict[str, Any]]:
    """Entries of a legacy plaintext .jsonl transcript (malformed lines skipped, as the backend did)."""
    entries = []
    for line in content.splitlines():
        if not line.strip():
            continue
        try:
            entry = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(entry, dict):
            entries.append(entry)
    return entries


# --- formatting: a line-for-line port of the backend's transcriptService / callDocumentService ---


def _timestamp(entry: Dict[str, Any]) -> float:
    value = entry.get("timestamp")
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else 0.0


def consolidate(entries: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Merge consecutive entries from the same speaker within CONSOLIDATION_GAP_SECONDS."""
    if not entries:
        return []
    out: List[Dict[str, Any]] = []
    current = dict(entries[0])
    for entry in entries[1:]:
        same_user = entry.get("user") == current.get("user")
        if same_user and _timestamp(entry) - _timestamp(current) <= CONSOLIDATION_GAP_SECONDS:
            current["text"] = f"{current.get('text') or ''} {entry.get('text') or ''}".strip()
        else:
            out.append(current)
            current = dict(entry)
    out.append(current)
    return out


def format_timestamp(seconds_from_start: float) -> str:
    hours = math.floor(seconds_from_start / 3600)
    minutes = math.floor((seconds_from_start % 3600) / 60)
    seconds = math.floor(seconds_from_start % 60)
    if hours > 0:
        return f"{hours:02d}:{minutes:02d}:{seconds:02d}"
    return f"{minutes:02d}:{seconds:02d}"


def format_transcript(entries: List[Dict[str, Any]]) -> str:
    """`[mm:ss] Speaker: text` lines, as transcriptService.formatTranscript."""
    if not entries:
        return NO_TRANSCRIPT
    consolidated = consolidate(entries)
    first = _timestamp(consolidated[0])
    lines = []
    for entry in consolidated:
        speaker = entry.get("user") or "Unknown"
        text = entry.get("text") or ""
        lines.append(f"[{format_timestamp(_timestamp(entry) - first)}] {speaker}: {text}\n")
    return "".join(lines)


_LINE = re.compile(r"^\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*(.+?):\s*([\s\S]*)$")


def number_segments(formatted: str) -> str:
    """Each transcript line prefixed by its segment number, as callDocumentService.numberTranscriptSegments."""
    out = []
    n = 0
    for raw in formatted.split("\n"):
        m = _LINE.match(raw.rstrip())
        if not m:
            out.append(raw)
            continue
        n += 1
        timestamp, speaker, text = m.groups()
        out.append(f"[{n}] [{timestamp}] {speaker}: {text}")
    return "\n".join(out)


def count_segments(formatted: str) -> int:
    """How many lines number_segments numbers: the segment numbers a citation may name."""
    return sum(1 for raw in formatted.split("\n") if _LINE.match(raw.rstrip()))


def transcript_stats(entries: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Counts only: nothing here says what was said or by whom."""
    timestamps = [_timestamp(e) for e in entries if isinstance(e.get("timestamp"), (int, float))]
    first: Optional[float] = min(timestamps) if timestamps else None
    last: Optional[float] = max(timestamps) if timestamps else None
    return {
        "entryCount": len(entries),
        "speakerCount": len({e.get("user") for e in entries if e.get("user")}),
        "charCount": sum(len(e.get("text") or "") for e in entries),
        "durationSeconds": round(last - first, 3) if first is not None and last is not None else 0,
        "firstTimestamp": first,
        "lastTimestamp": last,
    }
