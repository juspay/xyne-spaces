"""Sealed (end-to-end encrypted) call transcripts.

Only the transcription agent, the encryption service, the egress proxy (in memory, for one LLM
request) and the call's viewers may read a transcript. The agent gets the call's transcript key
as a grant (encryption service `/transcription/storage-key`, relayed by the backend in
`/session`), and everything it stores for the call goes through `TranscriptKey`: the transcript
object in the bucket and the Redis conversation history.

The encryption itself (opening the grant, the object's container, sealed values) is the private
`xyne_object_crypto` package, which the private build installs into the image (vendor/*.whl, see
the Dockerfile). Without it `AVAILABLE` is False: an open-source build stores plaintext, and
`TRANSCRIPT_SEALING_REQUIRED=true` refuses to start.

Transcript object (`transcriptions/<call>.sealed`): the encryption service's file container, the
format every encrypted file uses, under the call's own transcript key.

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
"""
import json
import math
import re
from typing import Any, Dict, List, Optional, Tuple

try:
    import xyne_object_crypto as _crypto

    AVAILABLE = bool(getattr(_crypto, "AVAILABLE", False))
except ImportError:  # an open-source build
    _crypto = None
    AVAILABLE = False

CONTENT_TYPE = "application/octet-stream"
STATS_METADATA = "xyne-transcript-stats"
WRAPPED_KEY_METADATA = "xyne-wrapped-key"
# Same as the backend's TRANSCRIPT_CONSOLIDATION_GAP_SECONDS.
CONSOLIDATION_GAP_SECONDS = 30
NO_TRANSCRIPT = "No transcript available."


class SealedTranscriptError(Exception):
    """A sealed object that doesn't open, or is for another call. Messages carry no content."""


def sealed_path(safe_call_id: str) -> str:
    return f"transcriptions/{safe_call_id}.sealed"


def legacy_path(safe_call_id: str) -> str:
    return f"transcriptions/{safe_call_id}.jsonl"


def is_sealed_value(value: Any) -> bool:
    """Whether a stored value is sealed (never true without the package: nothing could seal it)."""
    return _crypto is not None and _crypto.is_sealed_value(value)


class TranscriptKey:
    """A call's transcript key (the package's opaque `ObjectKey`), held only in this process's
    memory. Never log, pickle or copy it."""

    __slots__ = ("call_id", "wrapped_key", "_key")

    def __init__(self, call_id: str, wrapped_key: str, key: Any):
        if _crypto is None:
            raise SealedTranscriptError("xyne_object_crypto is not installed")
        if not isinstance(key, _crypto.ObjectKey):
            raise SealedTranscriptError("transcript key must come from the grant")
        self.call_id = call_id
        self.wrapped_key = wrapped_key
        self._key = key

    def __repr__(self) -> str:
        return f"TranscriptKey(call_id={self.call_id!r})"

    def __reduce__(self):
        raise TypeError("TranscriptKey holds a key and is never pickled")

    # --- transcript objects -------------------------------------------------------------

    def seal_transcript(self, entries: List[Dict[str, Any]], object_id: Optional[str] = None) -> Tuple[bytes, Dict[str, Any]]:
        """The object to store for these entries, and its stats. `object_id` names the object:
        this call's by default, or `<call>_identified`."""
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
            container = _crypto.seal_container(self._key, self._key_id(object_id), plaintext)
        except _crypto.ObjectCryptoError as e:
            raise SealedTranscriptError(str(e)) from None
        return container, stats

    def open_transcript(self, blob: bytes, object_id: Optional[str] = None) -> List[Dict[str, Any]]:
        """The entries of an object this call's key sealed; refused for another call or key."""
        try:
            plaintext = _crypto.open_container(self._key, bytes(blob), self._key_id(object_id))
        except _crypto.ObjectCryptoError as e:
            raise SealedTranscriptError(f"sealed transcript does not open: {e}") from None
        try:
            entries = json.loads(plaintext).get("entries")
        except Exception:  # noqa: BLE001
            raise SealedTranscriptError("sealed transcript plaintext is not JSON") from None
        if not isinstance(entries, list):
            raise SealedTranscriptError("sealed transcript has no entries")
        return entries

    # --- the call's other objects (the Meet chat), under the same key ------------------

    def seal_document(self, document: Dict[str, Any]) -> bytes:
        """Another object of this call (the Meet chat, transcription.meet_chat) as JSON, under the
        call's transcript key: it opens wherever the transcript does, for the same viewers."""
        plaintext = json.dumps(document, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        try:
            return _crypto.seal_container(self._key, self._key_id(None), plaintext)
        except _crypto.ObjectCryptoError as e:
            raise SealedTranscriptError(str(e)) from None

    def open_document(self, blob: bytes) -> Dict[str, Any]:
        """A JSON object seal_document sealed for this call; refused for another call or key."""
        try:
            plaintext = _crypto.open_container(self._key, bytes(blob), self._key_id(None))
        except _crypto.ObjectCryptoError as e:
            raise SealedTranscriptError(f"sealed object does not open: {e}") from None
        try:
            document = json.loads(plaintext)
        except Exception:  # noqa: BLE001
            raise SealedTranscriptError("sealed object plaintext is not JSON") from None
        if not isinstance(document, dict):
            raise SealedTranscriptError("sealed object is not a JSON object")
        return document

    def _key_id(self, object_id: Optional[str]) -> str:
        return _crypto.transcript_key_id(object_id or self.call_id)

    def object_metadata(self, stats: Dict[str, Any]) -> Dict[str, str]:
        """What the backend reads without opening the object: counts and the wrapped key."""
        return {
            STATS_METADATA: json.dumps(stats, separators=(",", ":")),
            WRAPPED_KEY_METADATA: self.wrapped_key,
        }

    # --- short values (Redis) -----------------------------------------------------------

    def seal_value(self, value: str, purpose: str) -> str:
        return _crypto.seal_value(self._key, value, purpose, self.call_id)

    def open_value(self, sealed: str, purpose: str) -> str:
        try:
            return _crypto.open_value(self._key, sealed, purpose, self.call_id)
        except _crypto.ObjectCryptoError:
            raise SealedTranscriptError("sealed value does not open with this call's key") from None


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
