"""
Xyne Colleague's mind in one call, between the call session (colleague/session.py: who talks to it,
hearing them, playing its voice) and the rest: the voice model (ming.py) and its background agent (claw.py).

Each turn the controller speaks is committed to the voice at once, and its reply is held until the turn
is transcribed and routed: the voice answers by talking (none), or its reply is dropped and the turn goes
to the agent (a line that knows the work started takes its place), stops the work, or clears its memory.
Routing never waits behind an earlier turn; only what follows from it stays in spoken order.

What it knows of the call (CallContext), in the order it happened: what was said (Xyne Automatic's
transcript of everyone in Redis, unless it is sealed; the controller's turns it heard, its own replies) and
its work (what it was asked, what its agent found, when work was stopped). The voice, the router and the
agent each read their own view of it.

What a turn asks for (classify): its realtime voice can't call tools, so each turn it hears goes through
one text call for an intent: agent (work for the background agent), none (the voice answers by talking),
stop, or clear.

What it says out loud on its own, and when (line): lines wait in one slot per kind. Whatever is ready
when the floor is free goes out as ONE reply, most important first, so nothing queues up behind an older
line. Nothing starts while a person is talking or has just stopped, except an 'ack', the answer to the
controller's own turn: it only waits for the floor. And nothing is said while nobody has control: a result
that comes in then waits for whoever takes control next, and is said in place of their greeting.

What its work is doing is never said: it is shown on its tile (status: working, what on, a result waiting).
"""
import asyncio
import json
import math
import re
import time
from dataclasses import asdict, dataclass, field, replace
from typing import Awaitable, Callable, Dict, List, Optional, Tuple

import redis.asyncio as redis

from colleague import prompts
from colleague.claw import Backend, ClawAgent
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
RESULTS = ("failure", "say")       # what the work came to: kept for the next controller when nobody has control
INTENTS = ("agent", "none", "stop", "clear")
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
        self._sealed = False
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
            if str(item).startswith("XT1."):
                # Sealed (TRANSCRIPT_SEALING_ENABLED): no key for this worker, so it works from the turns it heard.
                if not self._sealed:
                    self._sealed = True
                    logger.info("colleague_transcript_sealed")
                continue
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

    def said(self, text: str, interrupted: bool) -> Optional[Line]:
        # A reply cut off is never said again (see _said): it stays here, marked, for the next reply to come back to.
        if text:
            return self._add(Line(time.time(), "talk", f"{text} (they talked over this, so not all of it was heard)" if interrupted else text, COLLEAGUE))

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


def parse(raw: str, text: str, state: RouterState) -> Intent:
    """The model's reply, pre-started with '{"intent":"' (it sometimes repeats that), as an Intent; anything else is none."""
    said = re.search(r'intent"\s*:\s*"(\w+)', raw) or re.match(r"^\W*(\w+)", raw)
    intent = said.group(1).lower() if said else "none"
    label = re.search(r'"label"\s*:\s*"([^"]*)', raw)
    # Without a label, the request itself on one line.
    return Intent(intent if intent in INTENTS else "none",
                  (label.group(1).strip() if label else "") or clip(" ".join(text.split()), 80), state)


async def classify(text: str, state: RouterState, base: str = "") -> Intent:
    reply = await chat([
        {"role": "system", "content": prompts.router(**asdict(state), base=base)},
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
    def __init__(self, call_id: str, memory: Optional[redis.Redis], backend: Backend, ming_url: str, ming_model: str,
                 ming_voice: Optional[str], play: Callable[[bytes], Awaitable[None]],
                 on_status: Callable[[dict], None], prompt_set: prompts.Prompts = prompts.Prompts()):
        self._backend = backend
        self.prompts = prompt_set
        self._on_status = on_status
        self._ming = (ming_url, ming_model, ming_voice, play)
        self.context = CallContext(call_id, memory)
        self.gen = 0
        self.voice = self._new_voice()
        self.agent = self._new_agent()
        self.controller: Optional[Person] = None
        self._controller_since = 0.0
        self.asked: Optional[tuple] = None              # the open question its answer ended with: (text, when)
        self._confirm_clear: Optional[float] = None     # when a clear by voice was asked about
        self._people_talking = False
        self._last_human = -math.inf                    # when someone last started or stopped talking
        self._slots: Dict[str, Optional[Pending]] = {}  # lines to say, one per kind
        self._inflight: Dict[Reply, List[Tuple[str, Pending]]] = {}
        # The results last said, their line in the transcript, and until when their audio plays.
        self._sounding: Tuple[List[Tuple[str, Pending]], Optional[Line], float] = ([], None, 0.0)
        self._spec: Optional["asyncio.Task[str]"] = None
        self._last_spec: Tuple[Optional["asyncio.Task[str]"], float] = (None, 0.0)
        self._chain: Optional[asyncio.Future] = None
        self._ticker: Optional[asyncio.Task] = None

    def _new_voice(self) -> MingVoice:
        url, model, voice, play = self._ming
        return MingVoice(url, model, voice, play, self._said, self.handoff, self.prompts.voice)

    def _new_agent(self) -> ClawAgent:
        return ClawAgent(self._backend, self, self.context.recent)

    def start(self) -> None:
        async def tick() -> None:
            while True:
                await asyncio.sleep(TICK)
                self._tick()
                self._publish()   # whatever changed since; the tile can be this late
        self._ticker = asyncio.create_task(tick())

    async def close(self) -> None:
        if self._ticker:
            self._ticker.cancel()
        self.unspeculate()
        self.agent.dispose()
        await self.voice.close()
        await self._backend.close()

    # ── The call ───────────────────────────────────────────────────────────────

    def on_controller(self, person: Optional[Person], previous: Optional[Person]) -> None:
        """Takes effect at once (nothing more is said once nobody has control); the greeting follows."""
        self.controller, self._controller_since = person, time.time()
        self.unspeculate()
        # Only a result outlives a change of control: an answer to the last controller's turn (a clear asked about,
        # too) is not the next one's to hear or to say yes to.
        self._slots = {key: self._slots.get(key) for key in RESULTS}
        self._confirm_clear = None
        if previous:
            self.voice.drop_turns("control changed")
        # A result that waited for someone to take control is what they took it to hear; one only waiting for the
        # floor is not. Decided now: the ticker may have said it by the time the greeting would be.
        hears_result = person is not None and previous is None and self._result_waiting()
        # And told now, in the order it happened: before anything is said to them.
        if person is None:
            self._keep_cut()
            if previous:
                self.voice.tell(f"{previous.name} stopped talking with you. Nobody is talking with you now.")
        elif hears_result:
            self.voice.tell(f"{person.name} is talking with you now, to hear what your background work came to.")
        self._publish()
        if person:
            asyncio.ensure_future(self._welcome(person, previous, hears_result))

    async def _welcome(self, person: Person, previous: Optional[Person], hears_result: bool) -> None:
        await self.voice.prepare()
        await self._refresh()
        if self.controller is not person:
            return
        if hears_result:   # they took control to hear it: it is said in place of the greeting
            self._tick()
        else:
            self.voice.say(prompts.greeting(person.name, previous.name if previous else None), instruct=True)

    def _keep_cut(self) -> None:
        """Control was let go while a result was being said: it was not heard out, so it waits for whoever takes
        control next, like one that came in with nobody there."""
        cut = [pair for batch in self._inflight.values() for pair in batch]
        results, line, until = self._sounding
        if time.monotonic() < until:
            cut += results
            if line:
                line.text += " (cut off when they stopped talking with you, so not all of it was heard)"
        self._inflight, self._sounding = {}, ([], None, 0.0)
        for key, pending in cut:
            if key in RESULTS:
                self._again(key, pending)

    def _result_waiting(self) -> bool:
        return any(self._slots.get(key) for key in RESULTS)

    def status(self) -> dict:
        """What its tile shows: work in hand and what it is doing, and a result waiting for someone to take control."""
        run = self.agent.run if self.agent.running else None
        return {"working": bool(run), "activity": run.label if run else "",
                "ready": self.controller is None and self._result_waiting()}

    def _publish(self) -> None:
        self._on_status(self.status())

    def people_talking(self, talking: bool) -> None:
        """Whether anyone in the call is speaking (LiveKit's active speakers): lines wait for the floor."""
        self._people_talking, self._last_human = talking, time.monotonic()

    async def _refresh(self) -> None:
        """New lines of the call's transcript; what others said reaches the voice as a note."""
        new = await self.context.refresh(self.controller.identity if self.controller else None, self._controller_since)
        if new:
            self.voice.tell("From the call's transcript, what others said:\n" + "\n".join(l.talk() for l in new[-OTHERS_TOLD:]),
                            carried=True)

    def handoff(self) -> str:
        """What a fresh voice session carries: the call so far, the work in it, the work in hand and who has control."""
        working = f'\nYou are working on this now: "{self.agent.request}".' if self.agent.running else ""
        carried = self.context.for_voice() + working
        if not carried:
            return ""
        return carried + (f"\n{self.controller.name} is talking with you now." if self.controller
                          else "\nNobody is talking with you now.")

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
        who = self.controller   # whose turn it is, whoever has control by the time it is answered
        await self.voice.prepare()
        await self._refresh()
        if not who or self.controller != who:   # control changed meanwhile: a reply now would be to someone else, or nobody
            logger.info("colleague_turn_dropped | control changed")
            if spec:
                spec.cancel()
            return
        voice = self.voice   # the verdict goes to the voice that made the reply, even after a clear
        reply = voice.commit_turn(pcm)
        line = self.context.heard(who.name)
        heard = asyncio.ensure_future(self._hear(spec, pcm))
        intent = asyncio.ensure_future(self._intent(heard, line, gen))
        played = asyncio.ensure_future(self._verdict(voice, reply, heard, intent, gen, who))
        self._chain = asyncio.ensure_future(self._handle(self._chain, heard, intent, played, line, gen, who))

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
            return await classify(text, self.router_state(line), self.prompts.router)
        except Exception as e:  # noqa: BLE001
            logger.warning(f"colleague_intent_failed | error={e}")
            return None

    async def _verdict(self, voice: MingVoice, reply: Reply, heard: "asyncio.Future[str]", intent: "asyncio.Future[Optional[Intent]]",
                       gen: int, who: Person) -> bool:
        """The voice's own reply was made before anything happened, so it plays only for a turn answered by talking.
        A turn that starts work gets a line that knows it; a stop or a clear says itself once it took effect.
        Whether the voice's own reply played."""
        text = await heard
        decided = await intent if text else None
        theirs = gen == self.gen and self.controller == who   # not cleared since, and still theirs to be answered
        if text and theirs and (not decided or decided.intent == "none"):
            voice.release(reply)
            return reply.released   # not when it was dropped meanwhile: they went on talking, or let go of control
        voice.drop(reply, "heard nothing" if not text else "cleared" if gen != self.gen else
                   "control changed" if not theirs else f"intent {decided.intent}")
        if reply.released:
            return True   # the hold ran out and it has played
        if decided and decided.intent == "agent" and theirs:
            self.line("ack", prompts.started(decided.label), instruct=True, must=False, ttl=4.0)
        return False

    async def _handle(self, prev: Optional[asyncio.Future], heard: "asyncio.Future[str]", intent: "asyncio.Future[Optional[Intent]]",
                      played: "asyncio.Future[bool]", line: Line, gen: int, who: Person) -> None:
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
                await self._route(text, line, decided, played, who)
        except asyncio.CancelledError:
            self.context.drop(line)
        except Exception as e:  # noqa: BLE001
            logger.warning(f"colleague_turn_failed | error={e}")

    def router_state(self, line: Optional[Line] = None) -> RouterState:
        now = time.monotonic()
        return RouterState(
            busy=self.agent.request,
            asked=self.asked[0] if self.asked and now - self.asked[1] < ASKED_FOR else "",
            confirming=bool(self._confirm_clear and now - self._confirm_clear < CONFIRM_FOR),
            recent=self.context.recent(RECENT_LINES, line),
        )

    async def _route(self, text: str, line: Line, decided: Intent, played: "asyncio.Future[bool]", who: Person) -> None:
        """Work asked for is started and a stop stops it even when `who` asked has let go of control since; but
        nothing is answered to whoever has it now, and their memory is not cleared on someone else's word."""
        state = self.router_state(line)
        # Classified while other work was (or wasn't) running: that changes what the words mean ("stop this and ...").
        same = (decided.state.busy, decided.state.asked, decided.state.confirming) == (state.busy, state.asked, state.confirming)
        intent = decided if same else await classify(text, state, self.prompts.router)
        self._confirm_clear = None   # the question gets one answer
        logger.info(f"colleague_routed | intent={intent.intent} label={intent.label}")
        if intent.intent == "agent":
            self.asked = None
            self.context.work("asked", text)
            self.agent.turn(text, line.who, state.recent, intent.label)
            # Known even when the line that says so is never said (control changed, or the floor stayed taken).
            self.voice.tell(f'Your background agent has started on this for {line.who}: "{intent.label}". Nothing has come back yet.',
                            carried=True)
        elif intent.intent == "stop":
            stopping = asyncio.ensure_future(self.agent.stop())
            # Only the answer to this turn is left, and nothing cut off before it is said again.
            self._slots, self._inflight = {"ack": self._slots.get("ack")}, {}
            self.voice.hush()   # nothing queued before the stop is said after it
            was, ok = await stopping
            if was:
                self.context.work("stopped")
            if self.controller != who:
                return
            if was and not ok:
                self._ack(prompts.STOP_FAILED, 8.0)   # even after its own "Okay.", which was not true
            elif not await played:
                self._ack("Okay, stopped." if was else "Okay.", 5.0)
        elif intent.intent == "clear" and self.controller == who:
            # A clear by voice is asked about first: talk about clearing something else must never wipe its memory.
            if not state.confirming:
                self._confirm_clear = time.monotonic()
                self._ack(prompts.CONFIRM_CLEAR, 8.0)
            else:
                await self.clear()

    async def clear(self) -> None:
        """Forgets its own memory of the call: the work in hand stops, and the agent's conversation (a new
        generation on the backend), the voice session and what it heard, said and did start over. What it knows
        after is the call's own transcript, as anyone in the call can read it."""
        was = self.agent.running
        try:
            await self.agent.reset()
        except Exception as e:  # noqa: BLE001
            logger.warning(f"colleague_clear_failed | error={e}")
            if was:   # reset() stops the work first, so that part did happen
                self.context.work("stopped")
            self._ack(prompts.CLEAR_FAILED_STOPPED if was else prompts.CLEAR_FAILED, 8.0)
            return
        self.gen += 1
        self.agent.dispose()
        self.unspeculate()
        old, self.voice = self.voice, self._new_voice()
        asyncio.ensure_future(old.close())
        self.context.forget_own()
        self._slots, self._inflight = {}, {}
        self.asked = self._confirm_clear = None
        self._controller_since = time.time()
        self.agent = self._new_agent()
        logger.info("colleague_cleared")
        await self.voice.prepare()
        await self._refresh()
        if self.controller:   # whoever asked may have let go of control meanwhile
            self.voice.say(prompts.CLEARED, instruct=True)

    # ── What the agent's current run streams (claw.py; a disposed agent says nothing) ──

    def finding(self, text: str) -> None:
        """Never said: kept for follow-up questions."""
        self.context.work("found", text)
        self.voice.tell(f"What your background work has found so far, for when you are asked how it is going: {text}",
                        carried=True)

    def activity(self) -> None:
        """What the run is doing now (its label) is never said: it is shown on the tile, at once."""
        self._publish()

    def _moot_started(self) -> None:
        """A started line still waiting is moot once the answer or the failure is in, and must not merge with it
        ("has started, don't give results" beside the result). An exact ack (a stop or a clear) stays."""
        if (ack := self._slots.get("ack")) and ack.instruct:
            self._slots["ack"] = None

    def answer(self, spoken: str, full: str) -> None:
        self._moot_started()
        self.context.work("found", full)
        self.asked = (spoken, time.monotonic()) if spoken.endswith("?") else None
        self.voice.tell(f"What your background work found, in full, for follow-up questions (say only what is asked): {full}",
                        carried=True)
        self.line("say", spoken, exact=True, answers_turn=True)

    def failure(self, reason: str) -> None:
        self._moot_started()
        self.line("failure", prompts.failed(plain_reason(reason)))

    # ── Speaking ───────────────────────────────────────────────────────────────

    def line(self, key: str, text: str, *, exact: bool = False, instruct: bool = False, must: bool = True,
             ttl: Optional[float] = None, answers_turn: bool = False) -> None:
        """A line to say when the floor is free. A second line of the same kind joins the first (not an ack: each
        answers its own turn)."""
        old = None if key == "ack" else self._slots.get(key)
        if not instruct and old:
            text = f"{old.text} {text}"[-MERGED_CHARS:]
        self._slots[key] = Pending(text, exact, instruct, must, time.monotonic() + ttl if ttl else math.inf,
                                   answers_turn=answers_turn)
        self._tick()

    def _ack(self, text: str, ttl: float) -> None:
        """An answer to the controller's own turn, said at once like a reply."""
        self.line("ack", text, exact=True, must=False, ttl=ttl)

    def _tick(self) -> None:
        if not self.controller:   # nobody to speak to: a result waits for whoever takes control
            self._note_wait("nobody in control")
            return
        now = time.monotonic()
        blocked = ("voice busy" if self.voice.busy else "voice speaking" if self.voice.speaking
                   else "people talking" if self._people_talking else "")
        if blocked:   # the floor isn't free
            self._note_wait(blocked)
            return
        ready: List[Tuple[str, Pending]] = []
        for key in ORDER:
            line = self._slots.get(key)
            if line and now > line.expires:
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
            if key == "say" and self.asked:   # its closing question is open from when it is said: it may have waited
                self.asked = (self.asked[0], now)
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
        line = self.context.said(text, interrupted)
        sent = self._inflight.pop(reply, None)
        if sent and text and not interrupted:   # made in full, but heard only once its audio has played: _keep_cut
            self._sounding = ([pair for pair in sent if pair[0] in RESULTS], line, time.monotonic() + self.voice.remaining)
        if not sent or not interrupted or text:
            return
        for key, line in sent:
            if not line.must or line.unheard >= MAX_UNHEARD:
                continue
            self._again(key, replace(line, unheard=line.unheard + 1))
            logger.info(f"colleague_line_unheard | {key}, saying it again")

    def _again(self, key: str, line: Pending) -> None:
        """Back in its slot, ahead of a newer line of its kind waiting there."""
        queued = self._slots.get(key)
        if queued and (queued.instruct or line.instruct):
            return   # two instructions don't join into one: the newer one goes
        self._slots[key] = replace(line, text=f"{line.text} {queued.text}") if queued else line
