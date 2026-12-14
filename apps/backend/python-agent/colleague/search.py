"""
Xyne Colleague's own web lookups, a search loop like a claw agent's run in the worker. A fast text model on the grid
(COLLEAGUE_SEARCH_MODEL, glm-flash-experimental by default) decides what to search, Parallel runs those searches
at once, and the answer comes back as a SAY line, which the voice says. Two depths, picked by the router
(conductor.py) with needs_depth() as a backstop:
  quick  one fact (weather, a score, the latest release): the fast model searches, at most MAX_ROUNDS rounds,
         and answers itself (~2.5 s)
  deep   reasons or weighing up (compare, why, best, a cost): the fast model runs at least two searches, then a
         stronger model (COLLEAGUE_SEARCH_DEEP_MODEL, open-large by default) writes the answer (~5-6 s); measured
         2026-12-12, the fast model's own answers to these were thin

Run here rather than as a claw agent: an agent run spends its own setup (3-4 s) and slower model calls on the
same work (about 2 s here against 6-27 s there, measured 2026-12-12). When a lookup fails (no key, the grid or
Parallel down, out of time) the conductor says so (REASONS).

Parallel is the search Claw's web-search tool uses (packages/xyne-claw-shared/src/tools/web-search). It returns
excerpts, so no page is fetched. Prod pods reach Parallel and the grid through HTTPS_PROXY, like Ming.
"""
import asyncio
import json
import os
import re
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import List, Optional, Tuple

import aiohttp

from colleague import prompts
from colleague.ming import _proxy_for
from colleague.text import spoken_reply
from config.logging import get_logger

logger = get_logger(__name__)

SEARCH_URL = "https://api.parallel.ai/v1/search"
SEARCH_TIMEOUT = 8.0
MAX_RESULTS = 10        # as Claw's web-search tool
EXCERPT_CHARS = 1500
RESULT_CHARS = 16000     # one search's results, as the model reads them
MAX_ROUNDS = 2           # rounds of searching before it must answer
MAX_QUERIES = 4          # searches in one round
MODEL_TIMEOUT = 15.0
DEEP_MODEL_TIMEOUT = 10.0   # past this the fast model answers from the same results instead (~1 s)
LOOKUP_TIMEOUT = 25.0    # past this the agent gets the turn
ANSWER_TOKENS = 700
DEEP_ANSWER_TOKENS = 2000   # the deep model thinks before it answers
DEEP_INPUT_CHARS = 30000    # all of a deep lookup's results together: three full searches took it 14.5 s
SPOKEN_WORDS = 70
DEEP_SPOKEN_WORDS = 65
# Words that ask for reasons or weighing up: a lookup with any of them goes deep whatever the router said.
DEPTH_WORDS = re.compile(
    r"\b(compar\w*|vs\.?|versus|why|how (?:does|do|is|are|come|much would|much will)|best|better|which (?:one|should)|"
    r"recommend\w*|pros|cons|differen\w*|worth|cost (?:of|to)|estimate\w*|calculat\w*|explain\w*|on what basis|"
    r"should i|trade-?offs?)\b", re.I)
RETRY_DELAY = 0.5
TOOLS = [{"type": "function", "function": {
    "name": "web_search", "description": "Search the web. Returns titles and excerpts of the top results.",
    "parameters": {"type": "object", "properties": {"query": {"type": "string", "description": "A short search query"}},
                   "required": ["query"]}}}]

_http: Optional[aiohttp.ClientSession] = None


# What the call is told when a lookup fails, by SearchError reason (prompts.failed words it).
REASONS = {
    "no_key": "web search isn't set up here",
    "refused": "the search service refused the request",
    "unavailable": "I couldn't reach the web just now",
    "timeout": "the search took too long",
    "no_answer": "the search didn't come back with an answer",
}


class SearchError(Exception):
    """Why a lookup can't be answered here: no_key, refused, unavailable, timeout, no_answer."""

    def __init__(self, reason: str, detail: str = ""):
        super().__init__(f"{reason}: {detail}" if detail else reason)
        self.reason = reason


@dataclass(frozen=True)
class Result:
    title: str
    url: str
    excerpt: str


@dataclass(frozen=True)
class Found:
    spoken: str     # what the call hears
    full: str       # kept for "tell me more": the model's notes and answer


def _model(deep: bool = False) -> Tuple[str, str, str]:
    """(chat completions URL, model, key): the grid with the colleague's LiteLLM key by default. `deep`: the model
    that writes a deep answer."""
    base = os.getenv("COLLEAGUE_SEARCH_LLM_URL", "https://grid.ai.juspay.net/v1").rstrip("/")
    key = os.getenv("COLLEAGUE_SEARCH_LLM_KEY") or os.getenv("LITELLM_API_KEY", "")
    model = (os.getenv("COLLEAGUE_SEARCH_DEEP_MODEL", "open-large") if deep
             else os.getenv("COLLEAGUE_SEARCH_MODEL", "glm-flash-experimental"))
    return f"{base}/chat/completions", model, key


def needs_depth(text: str) -> bool:
    return bool(DEPTH_WORDS.search(text or ""))


def available() -> bool:
    return bool(os.getenv("PARALLEL_API_KEY")) and bool(_model()[2])


def _session() -> aiohttp.ClientSession:
    global _http
    if _http is None or _http.closed:
        _http = aiohttp.ClientSession()
    return _http


async def search(query: str) -> List[Result]:
    key = os.getenv("PARALLEL_API_KEY", "")
    if not key:
        raise SearchError("no_key")
    body = {"search_queries": [query], "mode": "fast",
            "advanced_settings": {"max_results": MAX_RESULTS, "excerpt_settings": {"max_chars_per_result": EXCERPT_CHARS}}}
    headers = {"x-api-key": key, "Content-Type": "application/json", "Accept": "application/json"}
    data: dict = {}
    for attempt in range(2):
        try:
            async with _session().post(SEARCH_URL, json=body, headers=headers, proxy=_proxy_for(SEARCH_URL),
                                       timeout=aiohttp.ClientTimeout(total=SEARCH_TIMEOUT)) as res:
                if res.status == 200:
                    data = await res.json(content_type=None)
                    break
                if (res.status == 429 or res.status >= 500) and attempt == 0:
                    await asyncio.sleep(RETRY_DELAY)
                    continue
                raise SearchError("refused" if res.status < 500 else "unavailable", str(res.status))
        except (aiohttp.ClientError, asyncio.TimeoutError) as e:
            if attempt == 0:
                continue
            raise SearchError("unavailable", type(e).__name__) from None
    results = []
    for item in data.get("results") or []:
        url = item.get("url") if isinstance(item, dict) else None
        if isinstance(url, str) and url.startswith(("http://", "https://")):
            excerpts = [e for e in item.get("excerpts") or [] if isinstance(e, str)]
            results.append(Result(" ".join(str(item.get("title") or "").split()), url, " … ".join(excerpts)))
    return results[:MAX_RESULTS]


def _results_text(results: List[Result]) -> str:
    if not results:
        return "No results."
    return "\n\n".join(f"[{i}] {r.title}\n{r.excerpt}" for i, r in enumerate(results, 1))[:RESULT_CHARS]


async def _search_text(query: str) -> str:
    """One search as the model reads it; a failed search is told to it, not raised (the others may have worked)."""
    try:
        return _results_text(await search(query))
    except SearchError as e:
        if e.reason == "no_key":
            raise
        return f"The search failed ({e.reason})."


async def _complete(messages: List[dict], tools: bool, deep_answer: bool = False,
                    timeout: float = MODEL_TIMEOUT) -> dict:
    url, model, key = _model(deep_answer)
    body = {"model": model, "messages": messages, "max_tokens": DEEP_ANSWER_TOKENS if deep_answer else ANSWER_TOKENS,
            "temperature": 0.2}
    if tools:
        body["tools"] = TOOLS
    async with _session().post(url, json=body, headers={"Authorization": f"Bearer {key}"}, proxy=_proxy_for(url),
                               timeout=aiohttp.ClientTimeout(total=timeout)) as res:
        if res.status != 200:
            raise SearchError("refused" if res.status < 500 else "unavailable", f"model {res.status}")
        data = await res.json(content_type=None)
    return ((data.get("choices") or [{}])[0].get("message")) or {}


def _queries(calls: List[dict]) -> List[str]:
    out = []
    for call in calls:
        try:
            query = json.loads((call.get("function") or {}).get("arguments") or "{}").get("query")
        except (ValueError, AttributeError):
            query = None
        out.append(query.strip() if isinstance(query, str) and query.strip() else "")
    return out


def _answer(text: str, words: int) -> Found:
    says = re.findall(r"^\s*SAY:\s*(.+)$", text, flags=re.I | re.M)
    paragraphs = [p.strip() for p in re.split(r"\n{2,}", text) if p.strip()]
    spoken = spoken_reply(re.sub(r"https?://\S+", "", says[-1] if says else (paragraphs[-1] if paragraphs else "")),
                          words).strip()
    if not spoken:
        raise SearchError("no_answer")
    return Found(spoken, re.sub(r"^[ \t]*SAY:[ \t]*", "", text.strip(), flags=re.I | re.M))


def _hint(hint: str, question: str) -> str:
    """The router's query without a year nobody said (it doesn't know the date, and an old year finds old pages)."""
    said = set(re.findall(r"\b(?:19|20)\d{2}\b", question))
    return " ".join(w for w in hint.split() if not re.fullmatch(r"(?:19|20)\d{2}", w) or w in said).strip()


async def _loop(question: str, who: str, recent: str, hint: str, deep: bool) -> Tuple[Found, str]:
    """quick: the fast model searches (at most MAX_ROUNDS rounds) and answers. deep: it picks the searches once
    (at least two: the router's query joins a lone one), then the deep model answers from the results as text."""
    today = datetime.now(timezone.utc).strftime("%A %d %B %Y")
    hint = _hint(hint, question)
    user = (f"Conversation so far on the call:\n{recent}\n\n" if recent else "") + f'Said by {who}: "{question}"'
    system = prompts.search_agent(today, deep)
    messages: List[dict] = [{"role": "system", "content": system},
                {"role": "user", "content": user + (f"\n(A first search to consider: {hint})" if hint else "")}]
    steps, found_text = [], []
    rounds = 1 if deep else MAX_ROUNDS
    for round_ in range(rounds):
        started = time.monotonic()
        message = await _complete(messages, tools=True)
        calls = [c for c in message.get("tool_calls") or [] if isinstance(c, dict) and c.get("id")][:MAX_QUERIES]
        steps.append(f"model:{round((time.monotonic() - started) * 1000)}")
        queries = _queries(calls)
        if deep and round_ == 0 and hint and len([q for q in queries if q]) < 2 and hint.lower() not in (q.lower() for q in queries):
            queries.append(hint)   # a deep question needs more than one search
        if not queries:
            if deep:
                break
            return _answer(message.get("content") or "", SPOKEN_WORDS), " ".join(steps)
        started = time.monotonic()
        texts = await asyncio.gather(*(_search_text(q) if q else asyncio.sleep(0, "No query given.") for q in queries))
        steps.append(f"search:{len(queries)}x{round((time.monotonic() - started) * 1000)}")
        found_text += [f"Search: {q}\n{t}" for q, t in zip(queries, texts) if q]
        if calls:
            messages.append({"role": "assistant", "content": message.get("content") or "", "tool_calls": calls})
            messages += [{"role": "tool", "tool_call_id": c["id"], "content": t} for c, t in zip(calls, texts)]
    started = time.monotonic()
    if deep:
        # The results as plain text and no tools: given the tool transcript, the deep model asks for more searches.
        answer_messages = [{"role": "system", "content": system}, {"role": "user", "content": (
            user + "\n\nWhat your searches found:\n\n"
            + "\n\n".join(t[:DEEP_INPUT_CHARS // max(len(found_text), 1)] for t in found_text or ["Nothing."])
            + "\n\nAnswer now from these results; there are no more searches.")}]
        try:
            message = await _complete(answer_messages, tools=False, deep_answer=True, timeout=DEEP_MODEL_TIMEOUT)
            steps.append(f"deep:{round((time.monotonic() - started) * 1000)}")
        except (asyncio.TimeoutError, aiohttp.ClientError, SearchError) as e:
            # The deep model is slow or down: the fast model answers from the same results, not the agent from scratch.
            steps.append(f"deep_failed:{round((time.monotonic() - started) * 1000)}({type(e).__name__})")
            started = time.monotonic()
            message = await _complete(answer_messages, tools=False)
            steps.append(f"model:{round((time.monotonic() - started) * 1000)}")
    else:
        message = await _complete(messages, tools=False)
        steps.append(f"model:{round((time.monotonic() - started) * 1000)}")
    return _answer(message.get("content") or "", DEEP_SPOKEN_WORDS if deep else SPOKEN_WORDS), " ".join(steps)


async def look_up(question: str, who: str = "Someone", recent: str = "", hint: str = "", deep: bool = False) -> Found:
    """The search loop for one question from the call. Logs timings and counts, never the words."""
    started = time.monotonic()
    try:
        found, steps = await asyncio.wait_for(_loop(question, who, recent, hint, deep), LOOKUP_TIMEOUT)
    except asyncio.TimeoutError:
        raise SearchError("timeout") from None
    except aiohttp.ClientError as e:
        raise SearchError("unavailable", type(e).__name__) from None
    logger.info(f"colleague_lookup | deep={deep} ms={round((time.monotonic() - started) * 1000)} steps={steps}")
    return found


async def close() -> None:
    if _http is not None and not _http.closed:
        await _http.close()
