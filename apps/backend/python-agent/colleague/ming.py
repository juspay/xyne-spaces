"""
The Ming server (Ming-3.0-audio-flash on vLLM-Omni): one realtime voice session per call, and text calls
on its chat endpoint (transcribing a turn, routing it: conductor.py classify).

The realtime session speaks the OpenAI Realtime events but takes manual turns only (no server VAD), so the
call session decides when a turn ended and commits it here. Every committed turn's audio stays in the
session and the server refuses more than 20 clips, so after a few turns the session is replaced, carrying
the call so far in its instructions.

Replies are made one at a time, from a queue: a turn's reply (its audio is held until the turn's intent is
known: release or drop) and lines to say (a hidden instruction, then the reply). `on_said` reports each
reply's words as heard: all of it, or '' when it was dropped before any audio played.
"""
import asyncio
import base64
import io
import json
import os
import re
import time
import wave
from dataclasses import dataclass
from typing import Awaitable, Callable, List, Optional
from urllib.parse import urlparse
from urllib.request import proxy_bypass

import aiohttp

from colleague.prompts import NOTE, SAY, SAY_EXACT, instructions
from config.logging import get_logger

logger = get_logger(__name__)

SAMPLE_RATE = 24000  # Ming's PCM16 mono rate, both ways
MAX_AUDIO_TURNS = 8
CHAT_TIMEOUT = 20.0
RESPONSE_WATCHDOG = 15.0   # a response.create that never gets a response.created
RETRY_AFTER = 1.5          # a lost session with replies still to make is replaced after this

# ── Text calls ─────────────────────────────────────────────────────────────────

_http: Optional[aiohttp.ClientSession] = None


def _proxy_for(url: str) -> Optional[str]:
    """The proxy for Ming (its realtime socket and its chat endpoint), as the LiveKit SDK picks one: prod pods
    reach the internet only through HTTPS_PROXY, and aiohttp's trust_env would look for wss_proxy instead."""
    host = urlparse(url).hostname
    if not host or proxy_bypass(host):
        return None
    name = "HTTPS_PROXY" if url.startswith(("wss://", "https://")) else "HTTP_PROXY"
    return os.getenv(name) or os.getenv(name.lower()) or None


def _auth() -> dict:
    """Sent when the Ming server or a LiteLLM gateway in front of it wants a key (MING_API_KEY, else LITELLM_API_KEY)."""
    key = os.getenv("MING_API_KEY") or os.getenv("LITELLM_API_KEY")
    return {"Authorization": f"Bearer {key}"} if key else {}


def _chat_url() -> str:
    return re.sub(r"^ws", "http", os.getenv("MING_URL", "").rstrip("/")) + "/v1/chat/completions"


async def chat(messages: List[dict], max_tokens: int) -> Optional[str]:
    """One text reply. modalities text: otherwise the endpoint also speaks every answer (a WAV nobody hears)."""
    global _http
    if _http is None or _http.closed:
        _http = aiohttp.ClientSession()
    body = {"model": os.getenv("MING_MODEL", "Ming-3.0-audio-flash-NVFP4"), "temperature": 0, "modalities": ["text"],
            "max_tokens": max_tokens, "messages": messages}
    url = _chat_url()
    async with _http.post(url, json=body, headers=_auth(), timeout=aiohttp.ClientTimeout(total=CHAT_TIMEOUT), proxy=_proxy_for(url)) as res:
        if res.status >= 400:
            raise RuntimeError(f"chat {res.status}: {(await res.text())[:200]}")
        return ((await res.json()).get("choices") or [{}])[0].get("message", {}).get("content")


def _wav(pcm: bytes) -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SAMPLE_RATE)
        w.writeframes(pcm)
    return out.getvalue()


# The audio comes first and the reply is pre-started, so the model writes the words down instead of answering
# them (asked the other way round it answered one question in three). Told to output nothing for a noise, it
# does; any context about the call made it invent a request out of a noise instead.
_ASK = ("Transcribe the speech in this audio verbatim. Output only the words that were spoken. If it has no speech, "
        "only noise or music, output nothing.")
_NAMES = " Spell these names this way when you hear them: Xyne Colleague, Juspay, Xyne."
_NAMES_ECHO = re.compile(r"^(?:(?:colleague|juspay|xyne)[\s,.?!]*){3,}$", re.I)
_NAME_ALONE = re.compile(r"^(?:xyne[\s,.?!]+)?colleague[\s,.?!]*$", re.I)
_SAID = 'The speaker said: "'


async def _listen(audio: str, names: bool) -> str:
    reply = await chat([
        {"role": "user", "content": [{"type": "input_audio", "input_audio": {"data": audio, "format": "wav"}},
                                     {"type": "text", "text": _ASK + (_NAMES if names else "")}]},
        {"role": "assistant", "content": _SAID},
    ], max_tokens=200)
    out = re.sub(r'^the speaker said:\s*"?', "", (reply or "").strip(), flags=re.I)
    text = re.sub(r'"[^"]*$', "", out) if '"' in out else out
    return re.sub(r"^[A-Za-z]+\t", "", text.strip()).strip()   # it sometimes prefixes a language tag: "English\t…"


async def transcribe(pcm: bytes) -> str:
    """The turn's words. With the names hint a noise comes back as the names themselves: that is nothing.
    "Xyne Colleague" alone can be either, so it is asked again without the hint."""
    audio = base64.b64encode(_wav(pcm)).decode()
    text = await _listen(audio, True)
    if _NAMES_ECHO.match(text):
        return ""
    return await _listen(audio, False) if _NAME_ALONE.match(text) else text


# ── The realtime voice ─────────────────────────────────────────────────────────


@dataclass(eq=False)
class Reply:
    kind: str            # 'turn': the reply to a committed turn; 'say': a line to say
    text: str = ""       # say: its hidden instruction
    pcm: bytes = b""     # turn: its audio, asked again in a fresh session if this one is lost
    gate: str = ""       # turn: 'held' until its verdict ('released' | 'dropped'), '' once it is over
    released: bool = False   # turn: its verdict (or its timer) let it play
    timer: Optional[asyncio.TimerHandle] = None   # turn: plays anyway when its verdict is late
    at: float = 0.0      # when it was asked for (monotonic), for the timing logs
    sounded: bool = False
    audio: int = 0       # bytes of audio it came with


def _hidden(text: str) -> dict:
    return {"type": "conversation.item.create",
            "item": {"type": "message", "role": "system", "content": [{"type": "input_text", "text": text}]}}


class MingVoice:
    def __init__(self, url: str, model: str, voice: Optional[str], on_audio: Callable[[bytes], Awaitable[None]],
                 on_said: Callable[[Reply, str, bool], None], handoff: Callable[[], str], persona: str = ""):
        self._url = f"{url.rstrip('/')}/v1/realtime?model={model}"
        self._persona = persona
        self._model = model
        self._voice = voice
        self._on_audio = on_audio
        self._on_said = on_said
        self._handoff = handoff
        self._http: Optional[aiohttp.ClientSession] = None
        self._ws: Optional[aiohttp.ClientWebSocketResponse] = None
        self._reader: Optional[asyncio.Task] = None
        self._connecting: Optional[asyncio.Task] = None
        self._ready = False
        self._closed = False
        self._outbox: List[dict] = []
        self._audio_turns = 0
        self._last_turn: Optional[Reply] = None
        self._replay: List[Reply] = []       # turns a lost session was answering
        self._wants: List[Reply] = []        # replies to make, spoken turns first
        self._current: Optional[Reply] = None
        self._response_id: Optional[str] = None
        self._watchdog: Optional[asyncio.TimerHandle] = None
        self._cancel_next = False            # cancelled before the server named it
        self._cancelled: set = set()
        self._text = ""                      # the current reply's words so far
        self._audible = False                # some of it has played
        self._parked = False                 # it is done, but its gate is still held
        self._gated: List[bytes] = []        # the current turn reply's audio, held by its gate
        self._audio: "asyncio.Queue[bytes]" = asyncio.Queue()   # to the call, in order
        self._player: Optional[asyncio.Task] = None
        self._speaking_until = 0.0           # loop time when the audio handed out so far has played

    @property
    def busy(self) -> bool:
        """A reply is being made, or waits to be."""
        return self._current is not None or bool(self._wants)

    @property
    def speaking(self) -> bool:
        """Audible, or about to be: its audio is playing, or a reply that isn't held for a verdict is being made."""
        making = self._current is not None and self._current.gate != "held"
        return making or asyncio.get_running_loop().time() < self._speaking_until

    async def prepare(self) -> None:
        """Before a turn: connect, or start a fresh session when this one is full."""
        if self._ws is None or self._ws.closed:
            self._reconnect()
        elif self._audio_turns >= MAX_AUDIO_TURNS:
            self._reconnect(f"{self._audio_turns} turns")
        if self._connecting:
            await asyncio.shield(self._connecting)

    def commit_turn(self, pcm: bytes) -> Reply:
        """Sends a finished turn and asks for its reply, whose audio is held until release() or drop(). While the
        session is being replaced it waits behind the turns the next one replays, so they stay in spoken order."""
        reply = self._last_turn = Reply("turn", pcm=pcm, gate="held", at=time.monotonic())
        # Held at most what transcribing the turn (~0.4 s + 0.14 s per second of it) and routing it (~0.8 s) take,
        # plus a margin: then it plays anyway.
        hold = min(4.0, 1.8 + 0.14 * len(pcm) / 2 / SAMPLE_RATE)
        reply.timer = asyncio.get_running_loop().call_later(hold, self._gate_timeout, reply)
        if not self._ready:
            self._replay.append(reply)
            return reply
        self._commit(pcm)
        self._wants.append(reply)
        self._pump()
        return reply

    def say(self, text: str, exact: bool = False, instruct: bool = False) -> Reply:
        """Says `text` once the reply in progress is done: in the voice's own words, or as written with `exact`.
        With `instruct`, `text` is a whole hidden instruction (prompts.greeting, started...)."""
        reply = Reply("say", text=text if instruct else (SAY_EXACT if exact else SAY) + text, at=time.monotonic())
        self._wants.append(reply)
        if self._ws is None:
            self._reconnect()
        self._pump()
        return reply

    @property
    def remaining(self) -> float:
        """Seconds of audio made but still to play."""
        return max(0.0, self._speaking_until - asyncio.get_running_loop().time())

    def tell(self, note: str, carried: bool = False) -> None:
        """Silent background for the voice: no reply. `carried`: the handoff has it too, so with no session open it
        is not kept for the next one as well."""
        if carried and not self._ready:
            return
        self._send(_hidden(NOTE + note))

    def release(self, turn: Reply) -> bool:
        """Both return whether the gate was still held, so a caller can tell its verdict took effect."""
        if turn.gate == "held":
            logger.info(f"colleague_reply_released | ms={round((time.monotonic() - turn.at) * 1000)} sounded={turn.sounded}")
        return self._settle(turn, "released")

    def drop(self, turn: Reply, reason: str) -> bool:
        if turn.gate == "held":
            logger.info(f"colleague_reply_dropped | {reason}")
        return self._settle(turn, "dropped")

    def drop_held(self, reason: str) -> None:
        """Replies still held answer what was said before: dropped once new speech is long enough to be a turn
        (a cough or a click after a question must not delete its answer)."""
        for turn in [self._current, *self._wants, *self._replay]:
            if turn is not None and turn.gate == "held":
                self.drop(turn, reason)

    def drop_turns(self, reason: str) -> None:
        """Whoever spoke them no longer has control: no reply to a turn is started any more, not one whose verdict
        released it either. The reply being made is interrupt()'s."""
        self.drop_held(reason)
        self._wants = [w for w in self._wants if w.kind != "turn"]
        self._replay, self._last_turn = [], None

    def interrupt(self) -> None:
        """Someone talked over it: the reply stops, what was still to play is dropped, and lines not started yet
        are reported unheard. A turn reply still held for its verdict is left to it: nothing of it has played."""
        if self._current is not None and self._current.gate != "held":
            if self._response_id:
                self._cancel()
            else:
                self._cancel_next = True
        self._audio = asyncio.Queue()
        self._speaking_until = 0.0
        for want in [w for w in self._wants if w.kind == "say"]:
            self._on_said(want, "", True)
        self.hush()

    def hush(self) -> None:
        """After a stop: lines asked for but not started yet are not said."""
        self._wants = [w for w in self._wants if w.kind != "say"]

    async def close(self) -> None:
        self._closed = True
        for task in (self._reader, self._player):
            if task:
                task.cancel()
        if self._ws is not None:
            await self._ws.close()
        if self._http is not None:
            await self._http.close()

    # ── The verdict gate ───────────────────────────────────────────────────────

    def _gate_timeout(self, turn: Reply) -> None:
        if turn.gate == "held" and not self._closed:
            logger.info("colleague_reply_gate_timeout | releasing")
            self.release(turn)

    def _settle(self, turn: Reply, state: str) -> bool:
        if turn.gate != "held":
            return False
        turn.gate, turn.released = state, state == "released"
        if turn.timer:
            turn.timer.cancel()
        if turn is not self._current:
            if state == "dropped":   # not started yet: no reply is made at all
                self._wants = [w for w in self._wants if w is not turn]
                self._replay = [w for w in self._replay if w is not turn]
            return True
        audio, self._gated = self._gated, []
        if state == "released":
            for pcm in audio:
                self._play(pcm)
        elif not self._parked:
            self._cancel()
        if self._parked:
            self._finish(interrupted=state == "dropped")
        return True

    def _play(self, pcm: bytes) -> None:
        self._audible = True
        loop = asyncio.get_running_loop()
        self._speaking_until = max(loop.time(), self._speaking_until) + len(pcm) / 2 / SAMPLE_RATE
        self._audio.put_nowait(pcm)
        if self._player is None or self._player.done():
            self._player = asyncio.create_task(self._drain())

    async def _drain(self) -> None:
        while not self._audio.empty():
            await self._on_audio(self._audio.get_nowait())

    # ── Replies ────────────────────────────────────────────────────────────────

    def _pump(self) -> None:
        """Starts the next wanted reply once the one in progress is over: spoken turns first. A line to say has its
        hidden instruction first (a bare response.create has once run away)."""
        if self._current or not self._ready or not self._wants:
            return
        want = next((w for w in self._wants if w.kind == "turn"), self._wants[0])
        self._wants.remove(want)
        if want.kind == "say":
            self._send(_hidden(want.text))
        self._send({"type": "response.create"})
        self._current, self._response_id, self._text, self._audible, self._parked = want, None, "", False, False
        self._watchdog = asyncio.get_running_loop().call_later(RESPONSE_WATCHDOG, self._reconnect, "no response")

    def _finish(self, interrupted: bool) -> None:
        """The end of the current reply: report what was heard of it, then start the next one."""
        reply = self._current
        if reply is None:
            return
        gate, reply.gate = reply.gate, ""
        if reply.timer:
            reply.timer.cancel()
        heard = "" if gate == "dropped" or (interrupted and not self._audible) else self._text
        logger.info(f"ming_said | kind={reply.kind} gate={gate or '-'} interrupted={interrupted} "
                    f"heard={bool(heard)} ms={round((time.monotonic() - reply.at) * 1000)} "
                    f"audio_ms={round(reply.audio / 2 / SAMPLE_RATE * 1000)}: {self._text[:300]}")
        if self._text and (gate == "dropped" or interrupted):
            # The session keeps the whole reply, heard or not, and the model builds on it.
            self.tell("They talked over your last reply, so not all of it was heard." if heard else
                      "Nobody heard your last reply: it was never said, so don't build on it.")
        self._current, self._response_id, self._gated, self._parked = None, None, [], False
        self._stop_watchdog()
        if heard or reply.kind == "say":
            self._on_said(reply, heard, interrupted)
        self._pump()

    def _stop_watchdog(self) -> None:
        if self._watchdog:
            self._watchdog.cancel()

    def _cancel(self) -> None:
        if self._response_id:
            self._cancelled.add(self._response_id)
            if len(self._cancelled) > 20:
                self._cancelled.pop()
        self._send({"type": "response.cancel"})

    # ── The session ────────────────────────────────────────────────────────────

    def _commit(self, pcm: bytes) -> None:
        chunk = SAMPLE_RATE * 2 // 5  # 200 ms
        for i in range(0, len(pcm), chunk):
            self._send({"type": "input_audio_buffer.append", "audio": base64.b64encode(pcm[i:i + chunk]).decode()})
        self._send({"type": "input_audio_buffer.commit"})
        self._audio_turns += 1

    def _send(self, message: dict) -> None:
        if self._ready and self._ws is not None and not self._ws.closed:
            asyncio.ensure_future(self._ws.send_str(json.dumps(message)))
        else:
            self._outbox.append(message)

    def _reconnect(self, reason: str = "") -> None:
        """A new session, unless one is already on its way. Its own task: the reader may be the one asking."""
        if not self._connecting and not self._closed:
            self._connecting = asyncio.ensure_future(self._connect(reason))

    def _retry_soon(self) -> None:
        """Nothing else reconnects while replies wait (the narrator holds its lines while the voice is busy)."""
        if not self._closed and (self._wants or self._replay):
            asyncio.get_running_loop().call_later(RETRY_AFTER, self._reconnect, "replies waiting")

    async def _connect(self, reason: str = "") -> None:
        if reason:
            logger.info(f"ming_new_session | reason={reason}")
        if self._reader and self._reader is not asyncio.current_task():
            self._reader.cancel()
        if self._ws is not None and not self._ws.closed:
            await self._ws.close()
        self._lose_session()
        if self._http is None:
            self._http = aiohttp.ClientSession()
        try:
            self._ws = await self._http.ws_connect(self._url, heartbeat=20, headers=_auth(),
                                                   proxy=_proxy_for(self._url))
        except Exception as e:  # noqa: BLE001
            logger.warning(f"ming_connect_failed | error={e}")
            self._ws = None
            self._connecting = None
            self._retry_soon()
            return
        self._connecting = None
        self._reader = asyncio.create_task(self._read(self._ws))

    def _lose_session(self) -> None:
        """The session is gone: a turn it was answering or still had queued is asked again in the next one; the
        rest of its outbox (audio and notes for the old session) goes with it."""
        self._ready = False
        lost = [w for w in ([self._current] if self._current else []) + self._wants if w.kind == "turn"]
        self._replay += [w for w in lost if w not in self._replay and w.gate != "dropped"]
        self._wants = [w for w in self._wants if w.kind == "say"]
        if self._current and self._current.kind == "say":
            self._finish(interrupted=True)
        self._current, self._response_id, self._gated, self._parked = None, None, [], False
        self._cancel_next, self._cancelled = False, set()
        self._stop_watchdog()
        self._outbox = [m for m in self._outbox if m.get("type") == "conversation.item.create"]

    async def _read(self, ws: aiohttp.ClientWebSocketResponse) -> None:
        async for msg in ws:
            if msg.type != aiohttp.WSMsgType.TEXT:
                continue
            try:
                await self._on_event(json.loads(msg.data))
            except Exception as e:  # noqa: BLE001
                logger.warning(f"ming_event_failed | error={e}")
        if not self._closed and ws is self._ws:
            logger.info("ming_session_closed")
            self._ws = None
            self._lose_session()
            self._retry_soon()

    async def _on_event(self, m: dict) -> None:
        kind = m.get("type")
        if kind == "session.created" and self._ws is not None:
            session = {"type": "realtime", "model": self._model, "instructions": instructions(self._handoff(), persona=self._persona),
                       "audio": {"input": {"turn_detection": None}, "output": {"voice": self._voice}}}
            await self._ws.send_str(json.dumps({"type": "session.update", "session": session}))
            self._ready = True
            self._audio_turns = 0
            pending, self._outbox = self._outbox, []
            for message in pending:
                self._send(message)
            # Only turns still waiting for (or given) their verdict: a dropped one needs no reply.
            self._replay = [t for t in self._replay if t.gate in ("held", "released")]
            for turn in self._replay:
                self._commit(turn.pcm)
            self._wants[:0], self._replay = self._replay, []
            self._pump()
        elif kind == "response.created":
            self._stop_watchdog()
            self._response_id = (m.get("response") or {}).get("id")
            if self._cancel_next:
                self._cancel_next = False
                self._cancel()
        elif kind == "response.output_audio_transcript.delta":
            self._text += m.get("delta", "")
        elif kind == "response.output_audio.delta" and self._current and m.get("response_id") not in self._cancelled:
            pcm = base64.b64decode(m.get("delta", ""))
            self._current.audio += len(pcm)
            if not self._current.sounded:
                self._current.sounded = True
                logger.info(f"ming_first_audio | kind={self._current.kind} gate={self._current.gate or '-'} "
                            f"ms={round((time.monotonic() - self._current.at) * 1000)}")
            if self._current.gate == "held":
                self._gated.append(pcm)
            elif self._current.gate != "dropped":
                self._play(pcm)
        elif kind == "response.done" and self._current:
            response = m.get("response") or {}
            interrupted = response.get("status") == "cancelled" or response.get("id") in self._cancelled
            if self._current.gate == "held" and not interrupted:
                self._parked = True   # done before its verdict: release or drop finishes it
                return
            self._finish(interrupted)
        elif kind == "error":
            message = (m.get("error") or {}).get("message", "") or json.dumps(m)
            if "audio" in message and "at most" in message and self._last_turn:
                self._replay.append(self._last_turn)
                self._reconnect("audio limit")
                return
            if "cancel" not in message and "no active response" not in message:
                logger.warning(f"ming_server_error | message={message[:200]}")
                if "response" in message and self._current:
                    self._finish(interrupted=True)
