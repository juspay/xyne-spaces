"""Answers to "@xyne …" questions asked in a Meet bot's chat.

The agent is the only place that sees the meeting (transcript and chat) in plaintext, so it
asks: it seals an *ask* document under the call's transcript key (the question, the transcript
so far and the chat so far, as `formatted`, the field the encryption service fills prompts
from) and hands it to the backend, which cannot open it
(`POST /internal/transcription-agent/:callId/meet-chat-answer`). The encryption service fills it
into the prompt, the egress proxy calls the model and seals the answer under the same key as an
`XT1.` value (`replyValue`, purpose `meet-chat-answer`), and only this agent opens it. The bot
posts it in the meeting's chat (`REPLY_TOPIC`, under the chat key).

About the meeting from the meeting; anything else from the model's own knowledge. No tools,
no web search, no workspace data. Never without sealing (the ask would
be plaintext). One question at a time; the backend limits them per meeting too. Logs carry
counts and statuses only, never a question or an answer.
"""
import asyncio
import base64
import re
from typing import Any, Awaitable, Callable, Dict, Optional

import aiohttp

from config import get_logger
from transcription.sealed import SealedTranscriptError, TranscriptKey

logger = get_logger(__name__)

PURPOSE = "meet-chat-answer"
# "@xyne" as its own word, anywhere in the message (not inside an email address or "@xyne2").
ASK_PATTERN = re.compile(r"(?<![\w@.])@xyne(?![\w-])", re.IGNORECASE)
# What the ask carries of the meeting: its latest part, so a long meeting stays one request.
MAX_TRANSCRIPT_CHARS = 60_000
MAX_CHAT_CHARS = 20_000
MAX_ANSWER_CHARS = 1_500
# Questions waiting while one is answered; more are dropped (the backend spaces them anyway).
MAX_PENDING = 3
# The backend answers one question per meeting this often.
SPACING_S = 5.0
REQUEST_TIMEOUT_S = 90


def is_question(message: Dict[str, Any]) -> bool:
    """A chat message that asks Xyne something: mentions @xyne and isn't the bot's own."""
    return not message.get("own") and bool(ASK_PATTERN.search(message.get("text") or ""))


def _tail(text: str, max_chars: int) -> str:
    if len(text) <= max_chars:
        return text
    cut = text[-max_chars:]
    newline = cut.find("\n")
    return "…\n" + (cut[newline + 1 :] if 0 <= newline < 200 else cut)


def ask_document(question: Dict[str, Any], transcript: str, chat: str) -> Dict[str, Any]:
    """What the model is given, as the transcript fields the encryption service fills prompts
    from (`formatted`; `numbered` unused). The meeting's own words, then the question."""
    formatted = (
        "Meeting transcript so far:\n"
        f"{_tail(transcript.strip(), MAX_TRANSCRIPT_CHARS) or '(nothing has been said yet)'}\n\n"
        "Meeting chat so far:\n"
        f"{_tail(chat.strip(), MAX_CHAT_CHARS) or '(no messages)'}\n\n"
        f"Question from {question.get('sender') or 'a participant'} in the chat:\n"
        f"{question.get('text') or ''}\n"
    )
    return {"formatted": formatted, "numbered": "", "stats": {}}


class MeetChatAnswerer:
    """Answers each "@xyne" question once, one at a time, and hands the answer to `send_reply`."""

    def __init__(
        self,
        *,
        call_id: str,
        backend_url: str,
        api_key: str,
        transcript_key: Optional[TranscriptKey],
        transcript_text: Callable[[], str],
        chat_text: Callable[[], str],
        send_reply: Callable[[Dict[str, Any], str], Awaitable[None]],
        enabled: bool = True,
    ):
        self.call_id = call_id
        self._url = f"{backend_url.rstrip('/')}/internal/transcription-agent/{call_id}/meet-chat-answer"
        self._api_key = api_key
        self._key = transcript_key
        self._transcript_text = transcript_text
        self._chat_text = chat_text
        self._send_reply = send_reply
        # Never without a transcript key: the ask would have to go out in plaintext.
        self.enabled = enabled and transcript_key is not None and bool(backend_url) and bool(api_key)
        self._queue: "asyncio.Queue[Dict[str, Any]]" = asyncio.Queue(maxsize=MAX_PENDING)
        self._worker: Optional[asyncio.Task] = None
        self._last_asked = 0.0
        self.answered = 0

    def consider(self, message: Dict[str, Any]) -> bool:
        """Queues `message` if it is a question for Xyne. False when it isn't one, or is dropped."""
        if not self.enabled or not is_question(message):
            return False
        try:
            self._queue.put_nowait(message)
        except asyncio.QueueFull:
            logger.warning(f"meet_chat_answer_dropped | reason=busy, pending={self._queue.qsize()}")
            return False
        if self._worker is None or self._worker.done():
            self._worker = asyncio.create_task(self._run())
        return True

    async def close(self) -> None:
        """Stops answering: a question still waiting is not answered after the meeting."""
        self.enabled = False
        if self._worker is not None:
            self._worker.cancel()
            try:
                await self._worker
            except (asyncio.CancelledError, Exception):
                pass

    async def _run(self) -> None:
        loop = asyncio.get_running_loop()
        while not self._queue.empty():
            question = self._queue.get_nowait()
            wait = self._last_asked + SPACING_S - loop.time()
            if wait > 0:
                await asyncio.sleep(wait)
            self._last_asked = loop.time()
            try:
                await self._answer(question)
            except asyncio.CancelledError:
                raise
            except Exception as e:  # one question failing never stops the next
                logger.error(f"meet_chat_answer_failed | stage=unexpected, error={type(e).__name__}")

    async def _answer(self, question: Dict[str, Any]) -> None:
        assert self._key is not None
        document = ask_document(question, self._transcript_text(), self._chat_text())
        try:
            ask = base64.b64encode(self._key.seal_document(document)).decode("ascii")
        except SealedTranscriptError as e:
            logger.error(f"meet_chat_answer_failed | stage=seal, error={e}")
            return
        status, sealed_answer = await self._post({"questionId": question["id"], "ask": ask})
        if status != 200 or not isinstance(sealed_answer, str):
            logger.warning(f"meet_chat_answer_failed | stage=backend, status={status}")
            if status == 403:
                # Off for this deployment, or not a Meet bot's call: don't ask again this meeting.
                self.enabled = False
            return
        try:
            answer = self._key.open_value(sealed_answer, PURPOSE).strip()
        except SealedTranscriptError:
            logger.error("meet_chat_answer_failed | stage=open, reason=does_not_open")
            return
        if not answer:
            logger.warning("meet_chat_answer_failed | stage=open, reason=empty")
            return
        await self._send_reply(question, answer[:MAX_ANSWER_CHARS])
        self.answered += 1
        logger.info(f"meet_chat_answered | answered={self.answered}, answer_chars={len(answer)}")

    async def _post(self, payload: Dict[str, Any]) -> "tuple[int, Any]":
        headers = {"x-api-key": self._api_key, "Content-Type": "application/json"}
        try:
            async with aiohttp.ClientSession() as session:
                async with session.post(
                    self._url, headers=headers, json=payload, timeout=aiohttp.ClientTimeout(total=REQUEST_TIMEOUT_S)
                ) as response:
                    body = await response.json(content_type=None) if response.status == 200 else None
                    return response.status, (body or {}).get("answer") if isinstance(body, dict) else None
        except (aiohttp.ClientError, asyncio.TimeoutError, ValueError) as e:
            logger.warning(f"meet_chat_answer_failed | stage=request, error={type(e).__name__}")
            return 0, None
