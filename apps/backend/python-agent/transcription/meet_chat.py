"""The Google Meet chat of a meeting the Meet bot attends (xyne-spaces apps/meet-bot).

The bot reads each chat message off the Meet page and sends it into the call's LiveKit room as a
data message on TOPIC, encrypted with a key derived from the call's end-to-end key (which only the
call's participants hold), so LiveKit relays only ciphertext. This agent opens it, keeps the
meeting's messages, and stores them as one object beside the transcript:

  transcriptions/<call>.chat.sealed  with a transcript key: sealed under it (TranscriptKey.seal_document),
                                     so it opens for the same viewers, the same way, as the transcript
  transcriptions/<call>.chat.json    without (transcript sealing off): plain JSON

  {"messages": [{"id", "sender", "text", "timestamp"}], "formatted": "[mm:ss] Sender: text\\n...",
   "stats": {"messageCount": n}}

`timestamp` is epoch seconds, as a transcript entry's; `formatted` counts from the transcript's
first entry (else the first message), in the transcript's own line format, so the chat can be
handed to an LLM beside it. Like the transcript, the object is rewritten whole on each upload,
merged with what an earlier session of the call stored, and only over the version last seen.

Message text is never logged, only counts.
"""
import asyncio
import base64
import binascii
import json
import os
from typing import Any, Callable, Dict, List, Optional

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from config import get_logger
from infra.storage_base import ObjectChangedError, StorageBucket
from transcription.sealed import (
    CONTENT_TYPE as SEALED_CONTENT_TYPE,
    WRAPPED_KEY_METADATA,
    SealedTranscriptError,
    TranscriptKey,
    format_timestamp,
)

logger = get_logger(__name__)

# The bot's data messages; the same names are in apps/meet-bot/src/meetChat.ts.
TOPIC = "xyne.meet-chat"
_INFO = b"xyne-meet-chat:v1"
# The agent's answers to "@xyne" questions, for the bot to post (same key, its own label).
REPLY_TOPIC = "xyne.meet-chat.reply"
_REPLY_INFO = b"xyne-meet-chat-reply:v1"
# Only the bot's own participants send chat (the backend names them so; no person or agent can be).
BOT_IDENTITY_PREFIX = "meet-bot-"

STATS_METADATA = "xyne-meet-chat-stats"
PLAIN_CONTENT_TYPE = "application/json"
MAX_MESSAGES = 5000
MAX_TEXT_CHARS = 8000
MAX_SENDER_CHARS = 200
MAX_ID_CHARS = 200
# Coalesces a burst of messages into one upload.
UPLOAD_DELAY_S = 2.0


class ChatPacketError(Exception):
    """A chat data message that doesn't open or isn't well formed. Messages carry no content."""


def chat_path(safe_call_id: str, sealed: bool) -> str:
    return f"transcriptions/{safe_call_id}.chat.{'sealed' if sealed else 'json'}"


def chat_key(call_key: str) -> bytes:
    """The key chat messages travel under: HKDF-SHA256 of the call's end-to-end key (its UTF-8
    string, as LiveKit takes it), no salt, info `xyne-meet-chat:v1`."""
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=_INFO).derive(call_key.encode("utf-8"))


def _aad(room_name: str, info: bytes = _INFO) -> bytes:
    return info + b"|" + room_name.encode("utf-8")


def seal_reply(key: bytes, room_name: str, reply: Dict[str, Any]) -> bytes:
    """An answer for the bot to post: the same envelope as a chat message, under the same key
    with the reply label (`xyne-meet-chat-reply:v1|<room>`), over `{"inReplyTo", "to", "text"}`."""
    nonce = os.urandom(12)
    sealed = AESGCM(key).encrypt(nonce, json.dumps(reply).encode("utf-8"), _aad(room_name, _REPLY_INFO))
    envelope = {"v": 1, "n": base64.b64encode(nonce).decode("ascii"), "c": base64.b64encode(sealed).decode("ascii")}
    return json.dumps(envelope).encode("utf-8")


def open_chat_packet(key: bytes, room_name: str, data: bytes) -> Dict[str, Any]:
    """One chat message from the bot: `{"v": 1, "n": base64 nonce (12), "c": base64 ciphertext+tag}`,
    AES-256-GCM with this room's name as associated data, over
    `{"id", "sender", "text", "sentAt" (epoch ms), "own"?}`. Refused for another room or key.
    `own`: the bot posted it itself (an answer): kept, never taken for a question."""
    try:
        envelope = json.loads(data.decode("utf-8"))
        if not isinstance(envelope, dict) or envelope.get("v") != 1:
            raise ChatPacketError("unknown envelope")
        nonce = base64.b64decode(envelope["n"], validate=True)
        ciphertext = base64.b64decode(envelope["c"], validate=True)
    except ChatPacketError:
        raise
    except (ValueError, KeyError, TypeError, binascii.Error, UnicodeDecodeError):
        raise ChatPacketError("malformed envelope") from None
    if len(nonce) != 12:
        raise ChatPacketError("bad nonce")
    try:
        plaintext = AESGCM(key).decrypt(nonce, ciphertext, _aad(room_name))
    except InvalidTag:
        raise ChatPacketError("does not open with this call's key") from None
    try:
        message = json.loads(plaintext.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        raise ChatPacketError("plaintext is not JSON") from None
    if not isinstance(message, dict):
        raise ChatPacketError("plaintext is not an object")
    message_id, sender, text, sent_at = message.get("id"), message.get("sender"), message.get("text"), message.get("sentAt")
    if not isinstance(message_id, str) or not 0 < len(message_id) <= MAX_ID_CHARS:
        raise ChatPacketError("bad id")
    if not isinstance(sender, str) or not isinstance(text, str) or not text.strip():
        raise ChatPacketError("bad sender or text")
    if not isinstance(sent_at, (int, float)) or isinstance(sent_at, bool) or sent_at <= 0:
        raise ChatPacketError("bad sentAt")
    opened = {
        "id": message_id,
        "sender": sender.strip()[:MAX_SENDER_CHARS] or "Unknown",
        "text": text[:MAX_TEXT_CHARS],
        "timestamp": round(float(sent_at) / 1000.0, 3),
    }
    if message.get("own") is True:
        opened["own"] = True
    return opened


def format_chat(messages: List[Dict[str, Any]], start: Optional[float]) -> str:
    """`[mm:ss] Sender: text` lines (one line per message), counted from `start`."""
    if not messages:
        return ""
    zero = start if start is not None else messages[0]["timestamp"]
    lines = []
    for message in messages:
        text = " ".join(message["text"].split())
        lines.append(f"[{format_timestamp(max(0.0, message['timestamp'] - zero))}] {message['sender']}: {text}\n")
    return "".join(lines)


class MeetChatStore:
    """A call's Meet chat, in this process's memory until it is stored (see the module doc)."""

    def __init__(
        self,
        call_id: str,
        safe_call_id: str,
        bucket: Optional[StorageBucket],
        transcript_key: Optional[TranscriptKey] = None,
        require_sealed: bool = False,
        start_time: Callable[[], Optional[float]] = lambda: None,
    ):
        self.call_id = call_id
        self.bucket = bucket
        self.transcript_key = transcript_key
        self.sealed = transcript_key is not None
        # Never stored in plaintext where sealing is required; never stored without a bucket.
        self.enabled = bucket is not None and (self.sealed or not require_sealed)
        self.path = chat_path(safe_call_id, self.sealed)
        self._start_time = start_time
        self._messages: Dict[str, Dict[str, Any]] = {}
        self._base_loaded = False
        self._version: Optional[str] = None
        self._lock = asyncio.Lock()
        self._dirty = False
        self._pending: Optional[asyncio.Task] = None
        self._closed = False
        self._dropped = 0
        # Messages in the object as last stored (None: nothing stored), for transcript-ready.
        self.stored_count: Optional[int] = None

    def add(self, message: Dict[str, Any]) -> bool:
        """Keeps a message (once per id); True when it is new. Its upload is scheduled."""
        if self._closed or not self.enabled or message["id"] in self._messages:
            return False
        if len(self._messages) >= MAX_MESSAGES:
            self._dropped += 1
            if self._dropped == 1:
                logger.warning(f"meet_chat_full | max={MAX_MESSAGES}, action=dropping_new_messages")
            return False
        self._messages[message["id"]] = message
        self._dirty = True
        if self._pending is None or self._pending.done():
            self._pending = asyncio.create_task(self._upload_later())
        return True

    async def _upload_later(self) -> None:
        # Until everything that arrived meanwhile is stored too (or the final flush takes over).
        while self._dirty and not self._closed:
            await asyncio.sleep(UPLOAD_DELAY_S)
            try:
                await self._upload(stage="incremental")
            except Exception:  # noqa: BLE001
                logger.error("meet_chat_upload_failed | stage=incremental", exc_info=True)
                return

    async def flush(self) -> None:
        """The final upload; the store takes no more messages after it. An upload already running
        finishes first (never cut off midway)."""
        self._closed = True
        if self._pending is not None and not self._pending.done():
            try:
                await self._pending
            except Exception:  # noqa: BLE001
                pass
        await self._upload(stage="final")

    def report(self) -> Optional[Dict[str, Any]]:
        """What transcript-ready says about the chat: counts only, never text."""
        if not self.stored_count:
            return None
        return {"path": self.path, "sealed": self.sealed, "stats": {"messageCount": self.stored_count}}

    @property
    def message_count(self) -> int:
        return len(self._messages)

    def formatted_so_far(self) -> str:
        """The chat so far as `[mm:ss] Sender: text` lines (for an answer about the meeting)."""
        return format_chat(self._ordered(), self._start_time())

    def release(self) -> None:
        self._messages = {}

    def _ordered(self) -> List[Dict[str, Any]]:
        return sorted(self._messages.values(), key=lambda m: m["timestamp"])

    def _document(self) -> Dict[str, Any]:
        messages = self._ordered()
        return {
            "messages": messages,
            "formatted": format_chat(messages, self._start_time()),
            "stats": {"messageCount": len(messages)},
        }

    async def _load_base(self) -> bool:
        """Merges in what an earlier session of this call stored; False when it can't be read
        (then nothing is written over it: retried on the next upload)."""
        if self._base_loaded:
            return True
        try:
            existing = await asyncio.to_thread(self.bucket.read_object, self.path)
        except Exception as e:  # noqa: BLE001
            logger.warning(f"meet_chat_base_load_failed | error={type(e).__name__}, action=retry_next_upload")
            return False
        if existing is not None:
            try:
                if self.sealed:
                    document = self.transcript_key.open_document(existing.data)
                else:
                    document = json.loads(existing.data.decode("utf-8"))
                earlier = document.get("messages") if isinstance(document, dict) else None
            except (SealedTranscriptError, ValueError, UnicodeDecodeError) as e:
                logger.error(f"meet_chat_base_unreadable | file={self.path}, reason={type(e).__name__}, action=not_writing")
                return False
            for message in earlier if isinstance(earlier, list) else []:
                if isinstance(message, dict) and isinstance(message.get("id"), str) and message["id"] not in self._messages:
                    self._messages[message["id"]] = message
            logger.info(f"meet_chat_base_loaded | messages={len(earlier) if isinstance(earlier, list) else 0}")
        self._version = existing.version if existing is not None else None
        self._base_loaded = True
        return True

    async def _upload(self, stage: str) -> None:
        if not self.enabled:
            return
        async with self._lock:
            if not self._dirty:
                return
            for attempt in (1, 2):
                if not await self._load_base():
                    return
                # Snapshot on the event loop: messages keep arriving meanwhile.
                document = self._document()
                count = document["stats"]["messageCount"]
                if self.sealed:
                    content: Any = await asyncio.to_thread(self.transcript_key.seal_document, document)
                    content_type = SEALED_CONTENT_TYPE
                    metadata: Optional[Dict[str, str]] = {
                        STATS_METADATA: json.dumps(document["stats"], separators=(",", ":")),
                        WRAPPED_KEY_METADATA: self.transcript_key.wrapped_key,
                    }
                else:
                    content = json.dumps(document, ensure_ascii=False, separators=(",", ":"))
                    content_type = PLAIN_CONTENT_TYPE
                    metadata = None
                try:
                    self._version = await asyncio.to_thread(
                        self.bucket.upload_from_string, self.path, content, content_type, self._version, metadata
                    )
                except ObjectChangedError:
                    # Another session of this call wrote it meanwhile: re-read, merge, write once more.
                    logger.warning(f"meet_chat_write_conflict | attempt={attempt}, action=reread_and_merge")
                    self._base_loaded = False
                    continue
                if count == len(self._messages):
                    self._dirty = False
                self.stored_count = count
                logger.info(f"meet_chat_uploaded | stage={stage}, sealed={self.sealed}, messages={count}")
                if self.sealed:
                    logger.info(f"e2ee: agent_sealed_meet_chat | messages={count}, plaintext_written=false")
                return
            logger.error("meet_chat_write_conflict | action=retry_next_upload")
