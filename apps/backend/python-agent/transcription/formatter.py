"""Formats the transcript line by line as the call runs, so nothing reformats it afterwards.

The output is exactly what the backend's `transcriptService.formatTranscript` produced from the
raw JSONL, which the backend's citation numbering (`numberTranscriptSegments`) and the
dashboard's transcript parser (`transcriptCache.ts`) both read:

  [MM:SS] Speaker: text            (HH:MM:SS from an hour in), time relative to the first entry

Consecutive entries from the same speaker within 30 s of the *first* entry of their block are
merged into one line (keeping that first timestamp), so only the last line can still change;
everything before it is final.
"""
import math
from dataclasses import dataclass

# transcriptService TRANSCRIPT_CONSOLIDATION_GAP_SECONDS
CONSOLIDATION_GAP_SECONDS = 30


def format_timestamp(seconds_from_start: float) -> str:
    hours = math.floor(seconds_from_start / 3600)
    minutes = math.floor((seconds_from_start % 3600) / 60)
    seconds = math.floor(seconds_from_start % 60)
    if hours > 0:
        return f"{hours:02d}:{minutes:02d}:{seconds:02d}"
    return f"{minutes:02d}:{seconds:02d}"


@dataclass
class _Block:
    user: str
    text: str
    timestamp: float


class TranscriptFormatter:
    """`prior` is the formatted text an earlier session of this call already stored and
    `start` its first entry's timestamp: new lines continue it (a rejoin starts a new block)."""

    def __init__(
        self,
        prior: str = "",
        start: float | None = None,
        prior_entries: int = 0,
        prior_end: float | None = None,
        prior_participants: int = 0,
    ):
        self._final: list[str] = [prior] if prior else []
        self._start = start
        self._block: _Block | None = None
        self.entry_count = prior_entries
        self._end = prior_end
        # Names stay in memory only; a rejoin carries the earlier session's count, not its names.
        self._speakers: set[str] = set()
        self._prior_participants = prior_participants

    @property
    def start(self) -> float | None:
        return self._start

    @property
    def end(self) -> float | None:
        return self._end

    @property
    def duration_seconds(self) -> int:
        """As the backend computed it: last entry minus first, rounded."""
        if self._start is None or self._end is None:
            return 0
        return round(self._end - self._start)

    @property
    def participant_count(self) -> int:
        """Distinct named speakers; across a rejoin, the larger of the two sessions' counts."""
        return max(len(self._speakers), self._prior_participants)

    def add(self, user: str | None, text: str | None, timestamp: float) -> None:
        user = user or ""
        text = text or ""
        self.entry_count += 1
        if self._start is None:
            self._start = timestamp
        self._end = timestamp
        if user:
            self._speakers.add(user)
        block = self._block
        if block is not None and block.user == user and timestamp - block.timestamp <= CONSOLIDATION_GAP_SECONDS:
            block.text = f"{block.text} {text}".strip()
            return
        if block is not None:
            self._final.append(self._line(block))
        self._block = _Block(user=user, text=text, timestamp=timestamp)

    def render(self) -> str:
        """The whole transcript so far; empty before the first entry."""
        tail = [self._line(self._block)] if self._block is not None else []
        return "".join(self._final + tail)

    def _line(self, block: _Block) -> str:
        start = block.timestamp if self._start is None else self._start
        time = format_timestamp(block.timestamp - start)
        return f"[{time}] {block.user or 'Unknown'}: {block.text}\n"
