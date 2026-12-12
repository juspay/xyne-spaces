"""Text helpers for what Xyne Colleague says: clipping a line, and an answer as the call hears it."""
import re

_LINK = re.compile(r"\[([^\]]*)\]\([^)]*\)")


def clip(text: str, n: int) -> str:
    return text if len(text) <= n else text[: n - 1] + "…"


def spoken_reply(content: str, max_words: int = 45) -> str:
    """What the call hears of an answer: markdown stripped, whole sentences up to max_words (the first kept whole
    even when longer). A question keeps its last two sentences."""
    plain = _LINK.sub(r"\1", content)
    plain = re.sub(r"^\s*(?:[-*•]|\d+[.)])\s+", "", plain, flags=re.M)
    plain = re.sub(r"\s+", " ", re.sub(r"[*_`#>]", "", plain)).strip()
    sentences = re.split(r"(?<=[.!?])\s+", plain)
    asks = plain.endswith("?")
    kept = sentences[-2:] if asks else list(sentences)
    while len(kept) > 1 and len(" ".join(kept).split(" ")) > max_words:
        kept.pop(0 if asks else -1)
    return " ".join(kept)
