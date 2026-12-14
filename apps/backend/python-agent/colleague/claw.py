"""
Xyne Colleague's background agent: the call's claw conversation, reached through the backend
(/internal/xyne-colleague/:callId/{turn,stop,reset}, the agent key). The agent runs as itself, whoever spoke.

One run per call at a time: a turn while one runs steers it (claw-auth interrupts the earlier run, whose
stream then ends), so the earlier run is superseded and its answer is never said. What the current run
streams reaches the conductor (its `events`): finding (a NOTE line), activity (what it is doing, paced),
answer and failure. How the agent writes those lines is its prompt's business (agent-prompt.md).
"""
import asyncio
import codecs
import json
import re
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Tuple

import aiohttp

from colleague.text import clip, spoken_reply
from config.logging import get_logger

logger = get_logger(__name__)

QUIET = 10.0          # a progress label is said after this much quiet about the run...
UPDATE_EVERY = 15.0   # ...then at most this often
NOTE_SETTLE = 0.6     # a NOTE with nothing after it is shared once the stream pauses this long
NOTE_CHARS, MESSAGE_CHARS, RECENT_CHARS = 240, 4000, 3000
# Refusals as the call hears them (narrator.plain_reason words the rest).
REFUSED = {403: "I'm not allowed to do work in this call", 409: "my background agent is busy with something else",
           503: "my background agent isn't reachable right now"}

MARKER = re.compile(r"\s*⟦[^⟧]*⟧")   # claw's ref markers: revealed in `done`, never read out
# A line the agent writes before a tool call to share what the last step showed, however the model dresses it.
NOTE_LINE = re.compile(r"^[\s>•*_-]*note[\s*_]*:[\s*_]*(.*)$", re.I)
# The answer's line for the call, dressed the same ways ("**SAY:** It's 1.9." was spoken label and all). Spaces,
# not \s: over the whole message \s would reach back across the blank line above it.
SAY_LINE = re.compile(r"^[ \t>•*_-]*say[ \t*_]*:[ \t*_]*(.+)$", re.I | re.M)
# claw labels only subagent tools; the rest come as "Executing tools...", so the tool's name says what is going on.
GENERIC_LABEL = re.compile(r"^\W*(?:executing|running|calling) tools?\b", re.I)
ACTIVITIES = ((r"web-?search|deep-?research", "searching the web"), (r"web-?fetch", "reading a web page"),
              (r"ticket|board", "going through tickets in Spaces"), (r"message|channel|thread|email", "reading messages in Spaces"),
              (r"call|meeting", "going through calls in Spaces"), (r"spaces", "looking in Spaces"))
_LINK = re.compile(r"\[([^\]]*)\]\([^)]*\)")


def parse_frames(text: str) -> Tuple[List[Tuple[str, Dict[str, Any]]], str]:
    """Complete SSE frames as (event, data), and the unfinished rest. Comments (": ping") and torn frames are dropped."""
    *blocks, rest = re.split(r"\r?\n\r?\n", text)
    frames = []
    for block in blocks:
        event = re.search(r"^event: ?(.*?)\r?$", block, re.M)
        try:
            frames.append((event.group(1) if event else "message", json.loads("\n".join(re.findall(r"^data: ?(.*?)\r?$", block, re.M)))))
        except ValueError:
            pass   # a comment (no data) or a torn frame
    return frames, rest


def shareable(text: str) -> str:
    """Something the agent wrote for the call, as one plain line: whole sentences while they fit, no markdown, links or ids."""
    plain = _LINK.sub(r"\1", MARKER.sub("", text))
    plain = re.sub(r"https?://\S+|\b[0-9a-f]{8}-[0-9a-f-]{27}\b|\b[a-z0-9_-]{20,}\b", "", plain, flags=re.I)
    plain = re.sub(r"\s+", " ", re.sub(r"[*_`#]", "", plain)).strip()
    if len(plain) <= NOTE_CHARS:
        return plain
    whole = re.match(r"^.*[.!?](?=\s)", plain[:NOTE_CHARS])
    return whole.group(0) if whole else plain[: plain.rfind(" ", 0, NOTE_CHARS - 1)] + "…"


def note_of(line: str) -> Optional[str]:
    m = NOTE_LINE.match(line)
    return None if m is None else shareable(m.group(1))


def may_be_note(partial: str) -> bool:
    """Whether text with no line break yet may still turn out to be a NOTE line."""
    head = re.sub(r"[\s*_]", "", re.sub(r"^[\s>•-]+", "", partial))[:5].lower()
    return "note:".startswith(head)


def answer_of(content: str) -> Tuple[str, str]:
    """A finished run's text as (spoken: its SAY: line, else its last paragraph, trimmed for the call; full: all of
    it without NOTE lines, for "tell me more")."""
    text = "\n".join(l for l in MARKER.sub("", content).split("\n") if note_of(l) is None).strip()
    says = SAY_LINE.findall(text)
    paragraphs = [p.strip() for p in re.split(r"\n{2,}", text) if p.strip()]
    last = says[-1] if says else (paragraphs[-1] if paragraphs else "")
    return spoken_reply(last), SAY_LINE.sub(r"\1", text)


def activity_of(tool: str) -> str:
    """What a tool call is doing, as the call would say it, or "" for a tool with no words here."""
    name = tool.rsplit("__", 1)[-1].lower()
    return next((words for pattern, words in ACTIVITIES if re.search(pattern, name)), "")


class ClawError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


class Backend:
    """The backend's routes for the colleague, as this call's worker (TRANSCRIPTION_AGENT_API_KEY)."""

    def __init__(self, url: str, api_key: str, call_id: str):
        self._base = f"{url.rstrip('/')}/internal/xyne-colleague/{call_id}"
        self._http = aiohttp.ClientSession(headers={"x-api-key": api_key})

    @staticmethod
    async def _answer(res: aiohttp.ClientResponse, path: str) -> dict:
        data = (await res.json(content_type=None) if res.content_type == "application/json" else None) or {}
        if res.status >= 400:
            raise ClawError(res.status, data.get("error") or f"{path} answered {res.status}")
        return data

    async def post(self, path: str) -> dict:
        async with self._http.post(f"{self._base}/{path}", json={}, timeout=aiohttp.ClientTimeout(total=15)) as res:
            return await self._answer(res, path)

    async def stream(self, body: dict):
        """The turn's SSE body, chunk by chunk. claw-auth pings every 15 s, so a minute of silence is a dead stream."""
        timeout = aiohttp.ClientTimeout(total=None, sock_connect=15, sock_read=60)
        async with self._http.post(f"{self._base}/turn", json=body, timeout=timeout, headers={"Accept": "text/event-stream"}) as res:
            if res.status >= 400:
                await self._answer(res, "turn")
            async for chunk in res.content.iter_any():
                yield chunk

    async def close(self) -> None:
        await self._http.close()


@dataclass(eq=False)
class Run:
    request: str
    topic: str = ""             # the request that started the work, kept through steers
    session_id: str = ""
    ended: bool = False
    superseded: bool = False
    stopped: bool = False
    task: Optional[asyncio.Task] = None
    begun: asyncio.Event = field(default_factory=asyncio.Event)   # its `started` frame, or its end
    text: str = ""            # since the last tool call
    scanned: int = 0          # how far `text` was read line by line
    shared: int = -1          # where the last shared NOTE started
    note: Optional[Tuple[str, int]] = None   # a NOTE held until it is clear what follows it
    found: str = ""           # the last NOTE shared
    label: str = ""           # the latest progress label, not said yet
    said_at: float = 0.0
    updated_at: float = float("-inf")
    note_timer: Optional[asyncio.TimerHandle] = None
    pace_timer: Optional[asyncio.TimerHandle] = None


class ClawAgent:
    """`events`: finding(text, run), activity(label, run), answer(spoken, full) and failure(reason). `context()`: the
    call's transcript so far, sent with this agent's first turn (a clear makes a new agent)."""

    def __init__(self, backend: Backend, events: Any, context: Callable[[], str]):
        self._backend = backend
        self._on = events
        self._context = context
        self._seeded = False
        self.run: Optional[Run] = None
        self._runs: List[Run] = []
        self.disposed = False

    @property
    def running(self) -> bool:
        return bool(self.run and not self.run.ended and not self.run.stopped)   # a stopped run is never steered

    @property
    def request(self) -> str:
        return self.run.request if self.running and self.run else ""

    def turn(self, said: str, by: str, recent: str, label: str) -> None:
        """A request from the call: `said` (their words), `by` (who said it), `recent` (the talk before it),
        `label` (it in a few words). While a run is in hand this steers it."""
        if self.disposed:
            return
        prev = self.run if self.running else None
        said_line = f'Said by {by}: "{clip(said, 800)}"'
        head = f'Follow-up while you work on "{clip(prev.request, 200)}". {said_line}' if prev else said_line
        if recent:
            head += f"\nRecent conversation on the call, oldest first:\n{recent[-RECENT_CHARS:]}"
        if prev:
            prev.superseded = True
            self._quiet(prev)
        # The first request and the newest label: a steer's correction must not be clipped off the end.
        topic = prev.topic if prev else label
        run = Run(f"{clip(topic, 60)}; {clip(label, 60)}" if prev else label, topic=topic, said_at=time.monotonic())
        self.run = run
        self._runs = [run, *self._runs][:10]
        logger.info(f"colleague_agent_{'steer' if prev else 'turn'} | {clip(said, 200)}")
        run.task = asyncio.create_task(self._stream(run, clip(head, MESSAGE_CHARS), prev))

    async def stop(self) -> Tuple[bool, bool]:
        """Ends the run in hand: (whether there was one, whether the backend took the cancel). Its stream is
        dropped at once too, which also covers a turn not yet started and a cancel that fails."""
        was = self._halt()
        try:
            cancelled = (await self._backend.post("stop")).get("cancelled", 0)
            logger.info(f"colleague_agent_stop | cancelled={cancelled}")
            return was, True
        except Exception as e:  # noqa: BLE001
            logger.warning(f"colleague_agent_stop_failed | error={e}")
            return was, False

    async def reset(self) -> None:
        """A new conversation for the call (a clear): the backend moves to a new generation and cancels the old one."""
        self._halt()
        try:
            await self._backend.post("reset")
        except Exception as e:  # noqa: BLE001 — once more, then it fails
            logger.warning(f"colleague_agent_reset_retry | error={e}")
            await self._backend.post("reset")

    def dispose(self) -> None:
        """The call ended or was cleared: streams are dropped, which ends their runs on the backend too."""
        self.disposed = True
        self._halt()

    def _halt(self) -> bool:
        was = self.running
        for run in self._runs:
            if not run.ended:
                run.stopped = True
                self._quiet(run)
                if run.task:
                    run.task.cancel()
        return was

    async def _stream(self, run: Run, message: str, prev: Optional[Run]) -> None:
        buffer, decoder = "", codecs.getincrementaldecoder("utf-8")("replace")   # a character can span two chunks
        try:
            if prev:
                await prev.begun.wait()   # the first turn carries the transcript: a steer sent sooner could start first
            context = "" if self._seeded else self._context()[-40_000:]
            async for chunk in self._backend.stream({"text": message, **({"context": context} if context else {})}):
                frames, buffer = parse_frames(buffer + decoder.decode(chunk))
                for event, data in frames:
                    self._on_event(run, event, data)
            self._end(run, "failed", error="the stream ended without a result")
        except asyncio.CancelledError:
            self._end(run, "failed", error="dropped")
        except ClawError as e:
            self._end(run, "failed", error=REFUSED.get(e.status, str(e)))
        except Exception as e:  # noqa: BLE001
            self._end(run, "failed", error=str(e) or type(e).__name__)

    def _muted(self, run: Run) -> bool:
        """Said nothing about: a run superseded by a steer, stopped, or of a call that is over."""
        return run.ended or run.superseded or run.stopped or self.disposed

    def _on_event(self, run: Run, event: str, data: Dict[str, Any]) -> None:
        if run.ended:
            return
        if event == "started":
            run.session_id = str(data.get("sessionId") or "")
            self._seeded = True
            run.begun.set()
            logger.info(f"colleague_agent_run | session={run.session_id} steered={bool(data.get('steered'))}")
        elif event == "text":
            run.text += str(data.get("delta") or "")
            self._scan(run)
        elif event == "label":
            label = clip(" ".join(MARKER.sub("", str(data.get("text") or "")).split()), 80)
            if label and not GENERIC_LABEL.match(label):
                run.label = label
                self._pace(run)
        elif event == "tool" and data.get("status") == "running":
            # Text before a tool call was not the answer: a NOTE in it is shared now, even one with no final punctuation.
            if run.shared != run.scanned:
                note = note_of(run.text[run.scanned:])
                if note is not None:
                    run.note = (note, run.scanned)
            self._share_note(run)
            run.text, run.scanned, run.shared = "", 0, -1
            activity = activity_of(str(data.get("name") or ""))
            if activity:
                run.label = activity
                self._pace(run)
        elif event == "done":
            self._end(run, str(data.get("status") or "failed"), text=data.get("text"), error=data.get("error"))
        elif event == "error":
            self._end(run, "failed", error=data.get("message"))

    def _end(self, run: Run, status: str, text: Optional[str] = None, error: Optional[str] = None) -> None:
        if run.ended:
            return
        run.ended = True
        run.begun.set()
        self._quiet(run)   # a NOTE still held is dropped: the answer says it
        why = "superseded by a steer" if run.superseded else "stopped" if run.stopped else "the call is over" if self.disposed else ""
        logger.info(f"colleague_agent_end | run={run.session_id or '-'} status={status}{f' ({why}, not said)' if why else ''}"
                    f"{f': {error}' if error else ''}")
        spoken, full = answer_of(text or run.text) if status == "completed" else ("", "")
        if why:
            return
        if spoken:
            self._on.answer(spoken, full)
        else:
            self._on.failure(error or ("the work ended without a result" if status == "completed" else
                                       "the work was stopped before it finished" if status == "cancelled" else "the work failed"))

    def _quiet(self, run: Run) -> None:
        for timer in (run.note_timer, run.pace_timer):
            if timer:
                timer.cancel()
        run.note_timer = run.pace_timer = None
        run.note = None

    def _scan(self, run: Run) -> None:
        """Reads the text since the last tool call a line at a time. A NOTE is held until it is clear what follows
        it: nothing (the stream pauses, or a tool starts) shares it; more text means the answer is coming."""
        text = run.text
        while (nl := text.find("\n", run.scanned)) >= 0:
            if run.shared != run.scanned:   # shared before its line break
                note = note_of(text[run.scanned:nl])
                if note is not None:
                    run.note = (note, run.scanned)
                elif text[run.scanned:nl].strip():
                    run.note = None
            run.scanned = nl + 1
        rest = text[run.scanned:]
        if rest.strip() and run.shared != run.scanned:
            note = note_of(rest)
            # A model writes no line break before a tool call: a NOTE that reads as finished counts already.
            if note is not None and re.search(r"[.!?][\"')]?\s*$", rest):
                run.note = (note, run.scanned)
            elif note is None and not may_be_note(rest):
                run.note = None
        if run.note_timer:
            run.note_timer.cancel()
        run.note_timer = asyncio.get_running_loop().call_later(NOTE_SETTLE, self._share_note, run) if run.note else None

    def _share_note(self, run: Run) -> None:
        if run.note_timer:
            run.note_timer.cancel()
        note, run.note, run.note_timer = run.note, None, None
        if not note or self._muted(run):
            return
        run.shared = note[1]
        if not note[0] or note[0] == run.found:
            return
        run.found, run.said_at = note[0], time.monotonic()
        self._on.finding(note[0], run)

    def _pace(self, run: Run) -> None:
        """The latest label is said only after QUIET with nothing said about the run, then at most every UPDATE_EVERY."""
        if run.pace_timer or self._muted(run):
            return
        due = max(run.said_at + QUIET, run.updated_at + UPDATE_EVERY)
        run.pace_timer = asyncio.get_running_loop().call_later(max(0.0, due - time.monotonic()), self._paced, run)

    def _paced(self, run: Run) -> None:
        run.pace_timer = None
        if self._muted(run) or not run.label:
            return
        if time.monotonic() < max(run.said_at + QUIET, run.updated_at + UPDATE_EVERY):
            self._pace(run)   # a finding was said meanwhile
            return
        label, run.label = run.label, ""
        run.updated_at = run.said_at = time.monotonic()
        self._on.activity(label, run)
