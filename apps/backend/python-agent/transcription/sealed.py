"""Sealed (end-to-end encrypted) call transcripts.

Only the transcription agent, the egress proxy (in memory, for one LLM request) and the call's
viewers may read a transcript. The agent gets the call's transcript key as a grant (encryption
service `/transcription/storage-key`, relayed by the backend in `/session`), and everything it
stores for the call goes through `TranscriptKey`: the transcript object in the bucket, the Redis
conversation history. The backend only ever sees the envelope below and the plain stats in its
header.

Transcript object (`transcriptions/<call>.sealed.json`), UTF-8 JSON:

    {"header": "<header JSON, as a string>", "iv": "<base64 12 bytes>", "ciphertext": "<base64 ct || tag>"}

  header     {"format": "xyne.sealed-transcript.v1", "callId", "wrappedKey", "stats"}. Kept as the
             exact string that was authenticated: AES-256-GCM's AAD is its UTF-8 bytes, so a
             reader never has to re-serialise JSON to check it, and nobody can swap the stats or
             move the object to another call.
  plaintext  {"entries": [<transcription events, as the agent wrote them to the old .jsonl>],
              "formatted": "[mm:ss] Speaker: text\\n...", "numbered": "[1] [mm:ss] Speaker: text\\n..."}
             `formatted` and `numbered` are exactly what the backend built before (transcriptService
             formatTranscript, callDocumentService numberTranscriptSegments), so prompts and
             citations stay the same.
  stats      Counts only, no content: entryCount, segmentCount (numbered lines after
             same-speaker consolidation: the bound for citations), speakerCount, charCount,
             durationSeconds, firstTimestamp, lastTimestamp. What the backend needs to decide whether there is a
             transcript to summarise, without reading it.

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

FORMAT = "xyne.sealed-transcript.v1"
CONTENT_TYPE = "application/json"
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
    return f"transcriptions/{safe_call_id}.sealed.json"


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

    def seal_transcript(self, entries: List[Dict[str, Any]]) -> Tuple[str, Dict[str, Any]]:
        """The object to store for these entries, and its stats."""
        stats = transcript_stats(entries)
        formatted = format_transcript(entries) if entries else ""
        numbered = number_segments(formatted) if formatted else ""
        stats["segmentCount"] = count_segments(formatted) if formatted else 0
        header = json.dumps(
            {"format": FORMAT, "callId": self.call_id, "wrappedKey": self.wrapped_key, "stats": stats},
            separators=(",", ":"),
        )
        plaintext = json.dumps(
            {"entries": entries, "formatted": formatted, "numbered": numbered},
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
        iv = os.urandom(_IV_LENGTH)
        ciphertext = self._aead.encrypt(iv, plaintext, header.encode("utf-8"))
        envelope = json.dumps(
            {
                "header": header,
                "iv": base64.b64encode(iv).decode("ascii"),
                "ciphertext": base64.b64encode(ciphertext).decode("ascii"),
            },
            separators=(",", ":"),
        )
        return envelope, stats

    def open_transcript(self, blob: bytes) -> List[Dict[str, Any]]:
        """The entries of an object this call's key sealed; refused for another call or key."""
        try:
            envelope = json.loads(blob)
            header_text = envelope["header"]
            header = json.loads(header_text)
            iv = base64.b64decode(envelope["iv"], validate=True)
            ciphertext = base64.b64decode(envelope["ciphertext"], validate=True)
        except Exception:  # noqa: BLE001
            raise SealedTranscriptError("not a sealed transcript") from None
        if header.get("format") != FORMAT:
            raise SealedTranscriptError("unknown sealed transcript format")
        if header.get("callId") != self.call_id:
            raise SealedTranscriptError("sealed transcript is for another call")
        if len(iv) != _IV_LENGTH or len(ciphertext) < _TAG_LENGTH:
            raise SealedTranscriptError("sealed transcript is truncated")
        try:
            plaintext = self._aead.decrypt(iv, ciphertext, header_text.encode("utf-8"))
        except Exception:  # noqa: BLE001 - InvalidTag
            raise SealedTranscriptError("sealed transcript does not open with this call's key") from None
        entries = json.loads(plaintext).get("entries")
        if not isinstance(entries, list):
            raise SealedTranscriptError("sealed transcript has no entries")
        return entries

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
