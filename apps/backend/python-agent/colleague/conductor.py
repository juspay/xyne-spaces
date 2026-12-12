"""
Xyne Colleague's mind in one call, between the call session (colleague/session.py: who talks to it,
hearing them, playing its voice) and the rest: the voice model (ming.py) and its web lookups (search.py).

Each turn the controller speaks is committed to the voice at once, and its reply is held until the turn
is transcribed and routed: the voice answers by talking (none), or its reply is dropped and a web lookup
answers instead, or the lookup in hand stops, or it clears its memory. Routing never waits behind an
earlier turn; only what follows from it stays in spoken order.

What it knows of the call (CallContext), in the order it happened: what was said (Xyne Automatic's
transcript of everyone in Redis, the controller's turns it heard, its own replies) and its work (what it
was asked, what its lookups found, when one was stopped). The voice, the router and the lookups each read
their own view of it.

What a turn asks for (classify): its realtime voice can't call tools, so each turn it hears goes through
one text call for an intent: agent (a web lookup, with its query and whether it is quick or deep), none
(the voice answers by talking), stop, or clear.

What it says out loud on its own, and when (line): lines wait in one slot per kind. Whatever is ready
when the floor is free goes out as ONE reply, most important first, so nothing queues up behind an older
line. Nothing starts while a person is talking or has just stopped, except an 'ack', the answer to the
controller's own turn: it only waits for the floor.
"""
import asyncio
import json
import math
import re
import time
from dataclasses import asdict, dataclass, field, replace
from typing import Awaitable, Callable, Dict, List, Optional, Tuple

import redis.asyncio as redis

from colleague import prompts, search
from colleague.text import clip
from colleague.ming import MingVoice, Reply, chat, transcribe
from config.logging import get_logger

logger = get_logger(__name__)

RECENT_LINES = 6
OTHERS_TOLD = 60          # lines of others' talk told to the voice at most at once
ASKED_FOR = 60.0          # a question its answer ended with is open this long
CONFIRM_FOR = 30.0        # so is the clear question
SPEC_GAP = 1.0            # a pause this soon after a transcription still out doesn't start another
TICK = 0.5
HUMAN_GAP = 1.5
MERGED_CHARS = 600
MAX_UNHEARD = 5           # a must line dropped unheard this often is given up on
ORDER = ("ack", "failure", "say")   # most important first
INTENTS = ("agent", "none", "stop", "clear")
# Its own lookup says "one sec" only when the answer isn't back by then: quick ones are back in ~2.5 s, and the
# voice's short line holds the floor for seconds (measured 2026-12-12), so for those it would only delay the answer.
LOOKUP_ACK_AFTER = 1.5
QUICK_LOOKUP_ACK_AFTER = 3.0
LOOKUP_ACKS = ("One sec.", "Let me check.", "Checking.", "One moment.")
COLLEAGUE = "Xyne Colleague"
LINES_KEPT = 600
TEXT_CHARS = 1500         # an answer is kept whole for "tell me more"
VOICE_CHARS = 12000       # what a fresh voice session carries


@dataclass(frozen=True)
class Person:
    identity: str
    name: str


def _ok(task: "asyncio.Task[str]") -> bool:
    """A transcription that came back: an aborted one may still be decoding on the server."""
    return task.done() and not task.cancelled() and task.exception() is None


# ── What it knows of the call ──────────────────────────────────────────────────


@dataclass(eq=False)
class Line:
    at: float           # epoch seconds
    kind: str           # 'talk', or the work: 'asked' | 'found' | 'stopped'
    text: str
    who: str = ""       # for talk: a person's name, or COLLEAGUE

    def talk(self) -> str:
        return f"{self.who}: {self.text}"


class CallContext:
    def __init__(self, call_id: str, memory: Optional[redis.Redis]):
        self._memory = memory
        self._key = f"call:{call_id}:conversation"
        self._seen = 0.0   # spoken_at of the last transcript line read
        self.lines: List[Line] = []

    def _add(self, line: Line) -> Line:
        self.lines.append(line)
        self.lines.sort(key=lambda l: l.at)
        del self.lines[:-LINES_KEPT]
        return line

    async def refresh(self, controller: Optional[str], since: float) -> List[Line]:
        """New lines of Xyne Automatic's transcript (best effort), returned so the voice can be told. The
        controller's own lines since `since` are left out: those are the turns the colleague heard itself."""
        if self._memory is None:
            return []
        try:
            raw = await self._memory.zrangebyscore(self._key, f"({self._seen}", "+inf", withscores=True)
        except Exception as e:  # noqa: BLE001
            logger.warning(f"colleague_memory_unavailable | error={e}")
            return []
        new = []
        for item, score in raw:
            at = float(score)
            self._seen = max(self._seen, at)
            try:
                entry = json.loads(str(item))
            except ValueError:
                continue
            text = (entry.get("text") or "").strip()
            if not text or entry.get("source") == "ai" or (entry.get("participant_identity") == controller and at >= since):
                continue
            new.append(self._add(Line(at, "talk", " ".join(text.split()), entry.get("user") or "Someone")))
        return new

    def heard(self, who: str) -> Line:
        """A turn the colleague heard, in the transcript from when it ended; its text is filled in once transcribed."""
        return self._add(Line(time.time(), "talk", "", who))

    def said(self, text: str, interrupted: bool) -> None:
        # A reply cut off is never said again (see _said): it stays here, marked, for the next reply to come back to.
        if text:
            self._add(Line(time.time(), "talk", f"{text} (they talked over this, so not all of it was heard)" if interrupted else text, COLLEAGUE))

    def work(self, kind: str, text: str = "") -> None:
        self._add(Line(time.time(), kind, " ".join(text.split())[:TEXT_CHARS]))

    def drop(self, line: Line) -> None:
        if line in self.lines:
            self.lines.remove(line)

    def forget_own(self) -> None:
        """A clear: everything goes, and the next refresh reads the call's own transcript again from the start
        (what anyone in the call can read), the controller's lines too."""
        self.lines, self._seen = [], 0.0

    def recent(self, n: int = LINES_KEPT, before: Optional[Line] = None) -> str:
        """The last n spoken lines before `before` (the router's and the agent's view); all of them for the agent's
        first turn."""
        spoken = [l for l in self.lines if l.kind == "talk" and l.text and (before is None or l.at < before.at)]
        return "\n".join(l.talk() for l in spoken[-n:])

    def for_voice(self) -> str:
        """What a fresh voice session carries: the talk and the work, the newest VOICE_CHARS of it."""
        kept: List[str] = []
        size = 0
        for line in reversed([l for l in self.lines if l.text or l.kind == "stopped"]):
            text = line.talk() if line.kind == "talk" else prompts.WORK[line.kind].format(line.text)
            if size + len(text) > VOICE_CHARS:
                break
            kept.append(text)
            size += len(text) + 1
        return "\n".join(reversed(kept))


# ── What a turn asks for ───────────────────────────────────────────────────────


@dataclass(frozen=True)
class RouterState:
    """What changes what the words mean: the work in hand, the agent's open question, a clear asked about, the talk before."""
    busy: str = ""
    asked: str = ""
    confirming: bool = False
    recent: str = ""


@dataclass(frozen=True)
class Intent:
    intent: str
    label: str
    state: RouterState   # what it was classified against
    deep: bool = False   # for a lookup: it needs reasons or weighing up (search.py runs the deep loop)


def parse(raw: str, text: str, state: RouterState) -> Intent:
    """The model's reply, pre-started with '{"intent":"' (it sometimes repeats that), as an Intent; anything else is none."""
    said = re.search(r'intent"\s*:\s*"(\w+)', raw) or re.match(r"^\W*(\w+)", raw)
    intent = said.group(1).lower() if said else "none"
    label = re.search(r'"label"\s*:\s*"([^"]*)', raw)
    depth = re.search(r'"depth"\s*:\s*"(\w*)', raw)
    # Without a label, the request itself on one line. A lookup goes deep when the router says so, or doesn't say,
    # or the words themselves ask for reasons (search.needs_depth: the router is a small model).
    deep = (depth is None or depth.group(1).lower() != "quick") or search.needs_depth(text)
    return Intent(intent if intent in INTENTS else "none",
                  (label.group(1).strip() if label else "") or clip(" ".join(text.split()), 80), state, deep)


async def classify(text: str, state: RouterState) -> Intent:
    reply = await chat([
        {"role": "system", "content": prompts.router(**asdict(state))},
        {"role": "user", "content": text},
        {"role": "assistant", "content": '{"intent":"'},
    ], max_tokens=100)
    return parse((reply or "").strip(), text, state)


# ── What it says on its own ────────────────────────────────────────────────────


@dataclass
class Pending:
    text: str
    exact: bool = False      # said word for word
    instruct: bool = False   # text is a whole hidden instruction
    must: bool = True        # said again when it was dropped before any of it was heard
    expires: float = math.inf
    valid: Optional[Callable[[], bool]] = None   # checked again right before it is said
    unheard: int = 0
    since: float = field(default_factory=time.monotonic)   # when it was ready, for the timing logs
    answers_turn: bool = False   # the answer to the controller's own request: waits for the floor, not for a pause
    waited: str = ""         # the first reason it waited for the floor, logged once


def plain_reason(reason: object) -> str:
    """A failure reason a person can hear: no ids, links or transport errors."""
    text = re.sub(r"^that failed:\s*", "", str(reason or ""), flags=re.I)
    text = re.sub(r"\s+", " ", re.sub(r"https?://\S+", "a link", text)).strip()
    if re.search(r"context length", text, re.I):
        return "it got too long for me to keep track of"
    if not text or re.match(r"^(chat \d+|fetch failed|terminated|the operation was|the stream ended|.*(ECONN|ETIMEDOUT|socket|timeout))", text, re.I):
        return "I lost the connection to my tools"
    return clip(text, 200)


# ── The conductor ──────────────────────────────────────────────────────────────


class Conductor:
    def __init__(self, call_id: str, memory: Optional[redis.Redis], ming_url: str, ming_model: str,
                 ming_voice: Optional[str], play: Callable[[bytes], Awaitable[None]]):
        self._ming = (ming_url, ming_model, ming_voice, play)
        self.context = CallContext(call_id, memory)
        self.gen = 0
        self.voice = self._new_voice()
        self.controller: Optional[Person] = None
        self._controller_since = 0.0
        self.asked: Optional[tuple] = None              # the open question its answer ended with: (text, when)
        self._confirm_clear: Optional[float] = None     # when a clear by voice was asked about
        self._people_talking = False
        self._last_human = -math.inf                    # when someone last started or stopped talking
        self._slots: Dict[str, Optional[Pending]] = {}  # lines to say, one per kind
        self._inflight: Dict[Reply, List[Tuple[str, Pending]]] = {}
        self._spec: Optional["asyncio.Task[str]"] = None
        self._last_spec: Tuple[Optional["asyncio.Task[str]"], float] = (None, 0.0)
        self._chain: Optional[asyncio.Future] = None
        self._ticker: Optional[asyncio.Task] = None
        self._lookup: Optional[asyncio.Task] = None     # its own web lookup in hand (search.py)
        self._looking_for = ""                          # what that lookup was asked
        self._acks = 0                                  # which of LOOKUP_ACKS is next

    def _new_voice(self) -> MingVoice:
        url, model, voice, play = self._ming
        return MingVoice(url, model, voice, play, self._said, self.handoff)

    def start(self) -> None:
        async def tick() -> None:
            while True:
                await asyncio.sleep(TICK)
                self._tick()
        self._ticker = asyncio.create_task(tick())

    async def close(self) -> None:
        if self._ticker:
            self._ticker.cancel()
        self.unspeculate()
        self._cancel_lookup()
        await self.voice.close()

    # ── The call ───────────────────────────────────────────────────────────────

    async def on_controller(self, person: Optional[Person], previous: Optional[Person]) -> None:
        self.controller, self._controller_since = person, time.time()
        self.unspeculate()
        if person:
            await self.voice.prepare()
            await self._refresh()
            self.voice.say(prompts.greeting(person.name, previous.name if previous else None), instruct=True)
        elif previous:
            self.voice.tell(f"{previous.name} stopped talking with you. Nobody is talking with you now.")

    def people_talking(self, talking: bool) -> None:
        """Whether anyone in the call is speaking (LiveKit's active speakers): lines wait for the floor."""
        self._people_talking, self._last_human = talking, time.monotonic()

    async def _refresh(self) -> None:
        """New lines of the call's transcript; what others said reaches the voice as a note."""
        new = await self.context.refresh(self.controller.identity if self.controller else None, self._controller_since)
        if new:
            self.voice.tell("From the call's transcript, what others said:\n" + "\n".join(l.talk() for l in new[-OTHERS_TOLD:]))

    def handoff(self) -> str:
        """What a fresh voice session carries: the call so far, the work in it and the work in hand."""
        working = f'\nYou are looking this up now: "{self._looking_for}".' if self._looking_for else ""
        return self.context.for_voice() + working

    # ── Turns ──────────────────────────────────────────────────────────────────

    def speculate(self, pcm: bytes) -> None:
        """A pause in the controller's turn: its words so far are transcribed now, usually back before the reply is
        ready. An aborted request may still be decoding on the server, so a long turn's many pauses don't each start one."""
        last, at = self._last_spec
        if last and not _ok(last) and time.monotonic() - at < SPEC_GAP:
            return
        self.unspeculate()
        self._spec = asyncio.create_task(transcribe(pcm))
        self._last_spec = (self._spec, time.monotonic())

    def unspeculate(self) -> None:
        """They kept talking: that transcription is of half a turn."""
        if self._spec:
            self._spec.cancel()
        self._spec = None

    async def turn(self, pcm: bytes) -> None:
        gen, spec, self._spec = self.gen, self._spec, None
        await self.voice.prepare()
        await self._refresh()
        voice = self.voice   # the verdict goes to the voice that made the reply, even after a clear
        reply = voice.commit_turn(pcm)
        line = self.context.heard(self.controller.name if self.controller else "Someone")
        heard = asyncio.ensure_future(self._hear(spec, pcm))
        intent = asyncio.ensure_future(self._intent(heard, line, gen))
        played = asyncio.ensure_future(self._verdict(voice, reply, heard, intent, gen))
        self._chain = asyncio.ensure_future(self._handle(self._chain, heard, intent, played, line, gen))

    async def _hear(self, spec: Optional["asyncio.Task[str]"], pcm: bytes) -> str:
        """The turn's words: the early transcription when it came back, else the whole turn's ('' when that fails)."""
        if spec:
            await asyncio.wait({spec})
            if _ok(spec):
                return spec.result()
        try:
            return await transcribe(pcm)
        except Exception as e:  # noqa: BLE001
            logger.warning(f"colleague_transcription_failed | error={e}")
            return ""

    async def _intent(self, heard: "asyncio.Future[str]", line: Line, gen: int) -> Optional[Intent]:
        text = await heard
        if not text or gen != self.gen:
            return None
        line.text = text
        try:
            return await classify(text, self.router_state(line))
        except Exception as e:  # noqa: BLE001
            logger.warning(f"colleague_intent_failed | error={e}")
            return None

    async def _verdict(self, voice: MingVoice, reply: Reply, heard: "asyncio.Future[str]", intent: "asyncio.Future[Optional[Intent]]",
                       gen: int) -> bool:
        """The voice's own reply was made before anything happened, so it plays only for a turn answered by talking.
        A turn that starts work gets a line that knows it; a stop or a clear says itself once it took effect.
        Whether the voice's own reply played."""
        if not await heard:
            return not voice.drop(reply, "heard nothing")
        decided = await intent
        if gen != self.gen:
            return not voice.drop(reply, "cleared")
        if not decided or decided.intent == "none":
            voice.release(reply)
            return True
        if not voice.drop(reply, f"intent {decided.intent}"):
            return True   # the hold ran out and it has played
        if decided.intent == "agent" and search.available():
            # A lookup is back in seconds: a spoken start line would only hold the answer up.
            asyncio.get_running_loop().call_later(LOOKUP_ACK_AFTER if decided.deep else QUICK_LOOKUP_ACK_AFTER,
                                                  self._lookup_ack, gen)
        return False

    async def _handle(self, prev: Optional[asyncio.Future], heard: "asyncio.Future[str]", intent: "asyncio.Future[Optional[Intent]]",
                      played: "asyncio.Future[bool]", line: Line, gen: int) -> None:
        if prev:
            await asyncio.gather(prev, return_exceptions=True)
        try:
            text = await heard
            if not text:
                self.context.drop(line)
                logger.info("colleague_heard_nothing")
                return
            decided = await intent
            if decided and gen == self.gen:
                logger.info(f"colleague_heard | {text}")
                await self._route(text, line, decided, played)
        except asyncio.CancelledError:
            self.context.drop(line)
        except Exception as e:  # noqa: BLE001
            logger.warning(f"colleague_turn_failed | error={e}")

    def router_state(self, line: Optional[Line] = None) -> RouterState:
        now = time.monotonic()
        return RouterState(
            busy=self._looking_for,
            asked=self.asked[0] if self.asked and now - self.asked[1] < ASKED_FOR else "",
            confirming=bool(self._confirm_clear and now - self._confirm_clear < CONFIRM_FOR),
            recent=self.context.recent(RECENT_LINES, line),
        )

    async def _route(self, text: str, line: Line, decided: Intent, played: "asyncio.Future[bool]") -> None:
        state = self.router_state(line)
        # Classified while other work was (or wasn't) running: that changes what the words mean ("stop this and ...").
        same = (decided.state.busy, decided.state.asked, decided.state.confirming) == (state.busy, state.asked, state.confirming)
        intent = decided if same else await classify(text, state)
        self._confirm_clear = None   # the question gets one answer
        logger.info(f"colleague_routed | intent={intent.intent} deep={intent.deep} label={intent.label}")
        if intent.intent == "agent":
            self.asked = None
            self.context.work("asked", text)
            if search.available():
                self._look_up(text, line.who, state.recent, intent.label, intent.deep)
            else:
                self.failure("web search isn't set up here")
        elif intent.intent == "stop":
            was = self._cancel_lookup()
            # Only the answer to this turn is left, and nothing cut off before it is said again.
            self._slots, self._inflight = {"ack": self._slots.get("ack")}, {}
            self.voice.hush()   # nothing queued before the stop is said after it
            if was:
                self.context.work("stopped")
            if not await played:
                self._ack("Okay, stopped." if was else "Okay.", 5.0)
        elif intent.intent == "clear":
            # A clear by voice is asked about first: talk about clearing something else must never wipe its memory.
            if not state.confirming:
                self._confirm_clear = time.monotonic()
                self._ack(prompts.CONFIRM_CLEAR, 8.0)
            else:
                await self.clear()

    # ── Its own web lookups (search.py) ─────────────────────────────────────────

    def _look_up(self, text: str, who: str, recent: str, query: str, deep: bool) -> None:
        """A web lookup (search.py) whose answer is said for the controller. A newer request replaces it; one that
        fails is said to have failed."""
        self._cancel_lookup()
        self._slots["say"] = None   # an earlier answer not said yet: this request replaces it
        self._looking_for, gen = text, self.gen

        async def run() -> None:
            try:
                found = await search.look_up(text, who, recent, query, deep)
            except search.SearchError as e:
                if gen == self.gen:
                    logger.info(f"colleague_lookup_failed | reason={e.reason}")
                    self.failure(search.REASONS.get(e.reason, "I couldn't reach the web just now"))
                return
            except Exception as e:  # noqa: BLE001 — one failed lookup must not take the colleague down
                if gen == self.gen:
                    logger.warning(f"colleague_lookup_failed | error={type(e).__name__}")
                    self.failure("I couldn't reach the web just now")
                return
            finally:
                if self._lookup is asyncio.current_task():
                    self._lookup, self._looking_for = None, ""
            if gen == self.gen:
                self._slots["ack"] = None   # never "one sec" after the answer, nor merged into it
                self.answer(found.spoken, found.full, answers_turn=True)

        self._lookup = asyncio.ensure_future(run())

    def _lookup_ack(self, gen: int) -> None:
        """A short line, said as written, while its own lookup is still out."""
        if gen == self.gen and self._lookup is not None and not self._lookup.done():
            self._acks += 1
            self._ack(LOOKUP_ACKS[self._acks % len(LOOKUP_ACKS)], 2.0)

    def _cancel_lookup(self) -> bool:
        """Whether a lookup was in hand (it is dropped, and nothing of it is said)."""
        task, self._lookup, self._looking_for = self._lookup, None, ""
        if task and not task.done():
            task.cancel()
            return True
        return False

    async def clear(self) -> None:
        """Forgets its own memory of the call: the lookup in hand stops, and the voice session and what it heard,
        said and did start over. What it knows after is the call's own transcript, as anyone in the call can read it."""
        self.gen += 1
        self._cancel_lookup()
        self.unspeculate()
        old, self.voice = self.voice, self._new_voice()
        asyncio.ensure_future(old.close())
        self.context.forget_own()
        self._slots, self._inflight = {}, {}
        self.asked = self._confirm_clear = None
        self._controller_since = time.time()
        logger.info("colleague_cleared")
        await self.voice.prepare()
        await self._refresh()
        self.voice.say(prompts.CLEARED, instruct=True)

    # ── What its lookups bring back ────────────────────────────────────────────

    def answer(self, spoken: str, full: str, answers_turn: bool = False) -> None:
        self.context.work("found", full)
        self.asked = (spoken, time.monotonic()) if spoken.endswith("?") else None
        self.voice.tell(f"What your background work found, in full, for follow-up questions (say only what is asked): {full}")
        self.line("say", spoken, exact=True, answers_turn=answers_turn)

    def failure(self, reason: str) -> None:
        self.line("failure", prompts.failed(plain_reason(reason)))

    # ── Speaking ───────────────────────────────────────────────────────────────

    def line(self, key: str, text: str, *, exact: bool = False, instruct: bool = False, must: bool = True,
             ttl: Optional[float] = None, valid: Optional[Callable[[], bool]] = None, answers_turn: bool = False) -> None:
        """A line to say when the floor is free. A second line of the same kind joins the first (not an ack: each
        answers its own turn)."""
        old = None if key == "ack" else self._slots.get(key)
        if not instruct and old:
            text = f"{old.text} {text}"[-MERGED_CHARS:]
        self._slots[key] = Pending(text, exact, instruct, must, time.monotonic() + ttl if ttl else math.inf, valid,
                                   answers_turn=answers_turn)
        self._tick()

    def _ack(self, text: str, ttl: float) -> None:
        """An answer to the controller's own turn, said at once like a reply."""
        self.line("ack", text, exact=True, must=False, ttl=ttl)

    def _tick(self) -> None:
        now = time.monotonic()
        blocked = ("voice busy" if self.voice.busy else "voice speaking" if self.voice.speaking
                   else "people talking" if self._people_talking else "")
        if blocked:   # the floor isn't free
            self._note_wait(blocked)
            return
        ready: List[Tuple[str, Pending]] = []
        for key in ORDER:
            line = self._slots.get(key)
            if line and (now > line.expires or (line.valid and not line.valid())):
                self._slots[key] = line = None
            if line:
                ready.append((key, line))
        if not ready or (now - self._last_human < HUMAN_GAP and ready[0][0] != "ack" and not ready[0][1].answers_turn):
            self._note_wait("someone just talked")
            return
        # An exact ack (the answer to a stop or a clear) is said as written, on its own.
        batch = ready[:1] if ready[0][0] == "ack" and ready[0][1].exact else ready
        for key, _ in batch:
            self._slots[key] = None
        first = batch[0][1]
        if len(batch) == 1:
            reply = self.voice.say(first.text, exact=first.exact, instruct=first.instruct)
        else:
            reply = self.voice.say(prompts.together([l.text if l.instruct else f"Say: {l.text}" for _, l in batch]), instruct=True)
        self._inflight[reply] = batch
        if len(self._inflight) > 20:
            self._inflight.pop(next(iter(self._inflight)))
        logger.info(f"colleague_saying | {'+'.join(k for k, _ in batch)} waited_ms={round((now - first.since) * 1000)}"
                    f"{' (' + first.waited + ')' if first.waited else ''}: {' | '.join(l.text for _, l in batch)[:200]}")

    def _note_wait(self, reason: str) -> None:
        """Logs, once per line, why a line ready to be said is waiting."""
        for key in ORDER:
            line = self._slots.get(key)
            if line and not line.waited:
                line.waited = reason
                logger.info(f"colleague_line_waiting | {key} reason={reason}")

    def _said(self, reply: Reply, text: str, interrupted: bool) -> None:
        """The voice finished a reply. One cut off after it was partly heard is never said again (the transcript
        keeps it, marked). One dropped before any audio (a cough, a failed response) goes out again, a few times."""
        self.context.said(text, interrupted)
        sent = self._inflight.pop(reply, None)
        if not sent or not interrupted or text:
            return
        for key, line in sent:
            if not line.must or line.unheard >= MAX_UNHEARD:
                continue
            queued = self._slots.get(key)
            if queued and (queued.instruct or line.instruct):
                continue   # two instructions don't join into one: the newer one goes
            merged = f"{line.text} {queued.text}" if queued else line.text
            self._slots[key] = replace(queued or line, text=merged, unheard=line.unheard + 1)
            logger.info(f"colleague_line_unheard | {key}, saying it again")
