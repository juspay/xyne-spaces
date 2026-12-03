"""
Transcription storage: the call's formatted transcript, written to cloud storage (GCS/S3) as the
call runs, or to local disk when no bucket is configured.

Each entry is formatted as it arrives (transcription/formatter.py), so the stored object is the
finished transcript the backend uses as is. Every flush replaces the whole object in one atomic
PUT, conditional on the version this session last read or wrote: an object it never read, or one
another session changed, is never overwritten. When the call has a storage key (infra/transcript_crypto) every flush is sealed with it,
so the bucket, and the backend reading it, only ever see ciphertext.

Object: transcriptions/<safe call id>[_identified].txt
Metadata: transcript-start (first entry's epoch seconds, so a rejoin continues the timeline),
transcript-end, transcript-entries, transcript-participants and transcript-bytes (counts and the
text's size only, never names),
and the sealer's enc-v / enc-wdek when sealed.
"""
import asyncio
import os

import aiofiles

from config import get_logger
from infra.storage_base import ObjectChangedError, StorageBucket, StoredObject
from infra.transcript_crypto import (
    FORMAT_VERSION,
    TranscriptCryptoError,
    TranscriptSealer,
)
from transcription.formatter import TranscriptFormatter

logger = get_logger(__name__)

CONTENT_TYPE = "text/plain; charset=utf-8"
META_START = "transcript-start"
META_ENTRIES = "transcript-entries"
META_END = "transcript-end"
META_PARTICIPANTS = "transcript-participants"
# Size of the transcript text in bytes, so readers need not know how a sealed object is laid out.
META_BYTES = "transcript-bytes"
META_VERSION = "enc-v"
META_WRAPPED_KEY = "enc-wdek"


class TranscriptUnreadableError(Exception):
    """An existing object this session can never read (another format or key). Not transient:
    neither retry nor start fresh, which would overwrite it."""


def transcript_path(safe_call_id: str, identified: bool = False) -> str:
    return f"transcriptions/{safe_call_id}{'_identified' if identified else ''}.txt"


class TranscriptionStorage:
    def __init__(
        self,
        call_id: str,
        safe_call_id: str,
        bucket: StorageBucket | None = None,
        sealer: TranscriptSealer | None = None,
        identified: bool = False,
        flush_every_n: int = 5,
        base_load_max_retries: int = 5,
        base_load_backoff_cap_s: float = 5.0,
    ):
        """
        Args:
            call_id: Original call/room ID
            safe_call_id: Sanitized call ID for object and file names
            bucket: StorageBucket instance (None = local file only)
            sealer: The call's storage key; every object is sealed with it when set
            identified: The speaker-identified transcript (its own object)
            flush_every_n: Upload the transcript every N entries. 0 = only at the end.
            base_load_max_retries: On rejoin, how many times to retry reading the prior
                transcript when the read errors (transient failure) before accepting data
                loss and overwriting it. A definitive "does not exist" never retries.
            base_load_backoff_cap_s: Upper bound on the backoff between those retries.
        """
        if sealer is not None and bucket is None:
            raise ValueError("an encrypted transcript needs a bucket: it is never written to local disk")
        self.call_id = call_id
        self.bucket = bucket
        self.storage_filename = transcript_path(safe_call_id, identified)
        self._sealer = sealer

        # Entries wait here until the prior session's transcript (if any) is loaded, so their
        # times are relative to the call's first entry, not this session's.
        self._pending: list[tuple[str | None, str | None, float]] = []
        self._formatter: TranscriptFormatter | None = None
        self._has_uploaded = False
        # Once flush() runs (cleanup/shutdown) the storage stops accepting entries.
        self._closed = False

        self._flush_every_n = flush_every_n
        self._events_since_flush = 0
        # Single-flight + coalescing: one upload at a time; a trigger mid-upload re-runs it.
        self._flush_lock = asyncio.Lock()
        self._flush_dirty = False
        self._flush_tasks: set[asyncio.Task] = set()
        # Set when the prior object can never be read: stop writing rather than overwrite it.
        self._base_unreadable = False
        # Version of the object as this session last read or wrote it (None: it did not exist).
        self._version: str | None = None
        # Set when another writer changed the object: stop writing rather than overwrite it.
        self._write_conflict = False
        self._base_load_max_retries = max(1, base_load_max_retries)
        self._base_load_backoff_cap_s = base_load_backoff_cap_s

        mode = "cloud" if bucket is not None else "local"
        logger.info(
            f"storage_ready | mode={mode}, file={self.storage_filename}, encrypted={sealer is not None}"
        )

    @property
    def encrypted(self) -> bool:
        return self._sealer is not None

    @property
    def entry_count(self) -> int:
        return (self._formatter.entry_count if self._formatter else 0) + len(self._pending)

    async def write(self, event: dict):
        """Add one transcript entry (`user`, `text`, `timestamp` epoch seconds)."""
        if self._closed:
            logger.warning(f"transcription_write_after_close | call_id={self.call_id}, dropped=true")
            return
        timestamp = event.get("timestamp")
        if not isinstance(timestamp, (int, float)) or isinstance(timestamp, bool) or timestamp <= 0:
            # Lines are timed relative to the first entry: a missing time would skew them all.
            logger.warning(f"transcription_entry_dropped | call_id={self.call_id}, reason=no_timestamp")
            return
        entry = (event.get("user"), event.get("text"), float(timestamp))
        if self._formatter is not None:
            self._formatter.add(*entry)
        else:
            self._pending.append(entry)

        if self._flush_every_n > 0:
            self._events_since_flush += 1
            if self._events_since_flush >= self._flush_every_n:
                self._events_since_flush = 0
                task = asyncio.create_task(self._incremental_flush())
                self._flush_tasks.add(task)
                task.add_done_callback(self._on_flush_task_done)

    async def flush(self):
        """Final upload. Called during cleanup when the call ends."""
        self._closed = True
        async with self._flush_lock:
            self._flush_dirty = False
            try:
                await self._upload_current(stage="final")
            except Exception as e:  # noqa: BLE001 - logged; cleanup must go on to notify the backend
                logger.error(f"transcript_flush_failed | file={self.storage_filename}, error={type(e).__name__}: {e}")
                return
        if self._base_unreadable:
            logger.error(f"transcript_flush_skipped | reason=base_unreadable, file={self.storage_filename}")
        elif self._write_conflict:
            logger.error(f"transcript_flush_skipped | reason=write_conflict, file={self.storage_filename}")
        elif self._formatter is None:
            logger.error(
                f"transcript_flush_skipped | reason=base_load_failed, file={self.storage_filename}, "
                f"entries_not_written={len(self._pending)}"
            )
        elif self._has_uploaded:
            logger.info(
                f"transcript_flush_completed | file={self.storage_filename}, entries={self.entry_count}, "
                f"encrypted={self.encrypted}"
            )

    def ready_payload(self) -> dict | None:
        """What the transcript-ready webhook reports for this object; None if nothing was stored.
        Only where it is: the backend reads entries and times from the object's own metadata."""
        if not self._has_uploaded or self._base_unreadable or self._write_conflict:
            return None
        return {"path": self.storage_filename, "encrypted": self.encrypted}

    async def _ensure_base_loaded(self) -> bool:
        """Load the transcript an earlier session of this call stored (rejoin), exactly once,
        then format the entries that waited for it. Returns whether it is loaded.

        A read error may be transient: it is retried, and if it keeps failing the entries keep
        waiting and the next flush tries again. The object is never treated as empty, which
        would overwrite the earlier session's transcript. An object this session can never
        read (another format or key) is never written over.
        """
        if self._formatter is not None:
            return True

        last_error: Exception | None = None
        for attempt in range(1, self._base_load_max_retries + 1):
            try:
                if self.bucket is None:
                    self._start_formatter(TranscriptFormatter())
                    return True
                existing = await asyncio.to_thread(self.bucket.read_object, self.storage_filename)
                if existing is None:
                    logger.info(f"[STORAGE:APPEND] no prior transcript | file={self.storage_filename}")
                    self._start_formatter(TranscriptFormatter())
                    return True
                formatter = self._open_prior(existing)
                self._version = existing.version
                logger.info(
                    f"[STORAGE:APPEND] prior transcript loaded | file={self.storage_filename}, "
                    f"entries={formatter.entry_count}, attempt={attempt}/{self._base_load_max_retries}"
                )
                self._start_formatter(formatter)
                return True
            except TranscriptUnreadableError as e:
                logger.error(
                    f"[STORAGE:APPEND] base_unreadable | file={self.storage_filename}, reason={e}, action=not_writing"
                )
                self._base_unreadable = True
                self._start_formatter(TranscriptFormatter())
                return True
            except Exception as e:  # noqa: BLE001 - any read error may be transient: retried, then logged
                last_error = e
                if attempt < self._base_load_max_retries:
                    backoff = min(2 ** (attempt - 1), self._base_load_backoff_cap_s)
                    logger.warning(
                        f"[STORAGE:APPEND] base_load_failed | attempt={attempt}/{self._base_load_max_retries}, "
                        f"retry_in={backoff}s, error={type(e).__name__}"
                    )
                    await asyncio.sleep(backoff)

        logger.error(
            f"[STORAGE:APPEND] base_load_deferred | retries={self._base_load_max_retries}, "
            f"pending={len(self._pending)}, action=retry_next_flush, last_error={type(last_error).__name__}"
        )
        return False

    def _open_prior(self, existing: StoredObject) -> TranscriptFormatter:
        meta = existing.metadata
        version = meta.get(META_VERSION)
        if version is None:
            text = existing.data.decode("utf-8")
        elif version != FORMAT_VERSION:
            raise TranscriptUnreadableError(f"enc-v={version}")
        elif self._sealer is None:
            raise TranscriptUnreadableError("prior transcript is encrypted and this session has no key")
        elif meta.get(META_WRAPPED_KEY) != self._sealer.wrapped_key:
            # One key per call: the service returns the same stored wrapped key every time.
            raise TranscriptUnreadableError("prior transcript is under another storage key")
        else:
            try:
                text = self._sealer.open(existing.data)
            except TranscriptCryptoError as e:
                raise TranscriptUnreadableError(str(e)) from None
        try:
            start = float(meta[META_START]) if META_START in meta else None
            end = float(meta[META_END]) if META_END in meta else start
            entries = int(meta.get(META_ENTRIES, "0"))
            participants = int(meta.get(META_PARTICIPANTS, "0"))
        except ValueError:
            raise TranscriptUnreadableError("prior transcript metadata is malformed") from None
        if text and start is None:
            raise TranscriptUnreadableError("prior transcript has no start time")
        return TranscriptFormatter(
            prior=text, start=start, prior_entries=entries, prior_end=end, prior_participants=participants
        )

    def _start_formatter(self, formatter: TranscriptFormatter) -> None:
        for entry in self._pending:
            formatter.add(*entry)
        self._pending.clear()
        self._formatter = formatter

    async def _upload_current(self, stage: str):
        """Replace the object with the whole transcript so far, sealed when there is a key."""
        if not await self._ensure_base_loaded() or self._base_unreadable or self._write_conflict:
            return
        text = self._formatter.render()
        if not text:
            return
        if self.bucket is None:
            os.makedirs(os.path.dirname(self.storage_filename), exist_ok=True)
            async with aiofiles.open(self.storage_filename, "w") as f:
                await f.write(text)
            self._has_uploaded = True
            return

        f = self._formatter
        metadata = {
            META_START: repr(f.start),
            META_END: repr(f.end),
            META_ENTRIES: str(f.entry_count),
            META_PARTICIPANTS: str(f.participant_count),
            META_BYTES: str(len(text.encode("utf-8"))),
        }
        if self._sealer is not None:
            data = await asyncio.to_thread(self._sealer.seal, text)
            metadata.update(self._sealer.metadata)
        else:
            data = text.encode("utf-8")
        try:
            self._version = await asyncio.to_thread(
                self.bucket.write_object, self.storage_filename, data, CONTENT_TYPE, metadata, self._version
            )
        except ObjectChangedError:
            # Another session of this call wrote it since: never overwrite what it stored.
            self._write_conflict = True
            logger.error(f"transcript_write_conflict | file={self.storage_filename}, action=not_writing")
            return
        self._has_uploaded = True
        logger.info(
            f"transcript_uploaded | stage={stage}, file={self.storage_filename}, "
            f"entries={self._formatter.entry_count}, encrypted={self.encrypted}"
        )

    def _on_flush_task_done(self, task: "asyncio.Task") -> None:
        self._flush_tasks.discard(task)
        if task.cancelled():
            return
        exc = task.exception()
        if exc is not None:
            logger.error("flush_task_unexpected_exception", exc_info=exc)

    async def _incremental_flush(self):
        """Upload the transcript so far (single-flight + coalescing)."""
        self._flush_dirty = True
        if self._flush_lock.locked():
            return
        async with self._flush_lock:
            while self._flush_dirty and not self._closed:
                self._flush_dirty = False
                try:
                    await self._upload_current(stage="incremental")
                except Exception as e:  # noqa: BLE001 - logged; the next flush retries
                    logger.error(f"incremental_flush_failed | error={type(e).__name__}: {e}")

    def has_uploaded_entries(self) -> bool:
        return self._has_uploaded

    def release(self) -> None:
        """Drop the transcript text and the key reference once the call is over. Idempotent;
        runs after the final flush."""
        self._closed = True
        self._pending.clear()
        self._formatter = None
        self._sealer = None
