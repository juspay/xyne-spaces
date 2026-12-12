# Xyne Colleague

A voice agent in every call: its own LiveKit worker (`colleague_main.py`, same image as Xyne
Automatic). One person at a time talks with it through the call bar's button; everyone hears it.
It answers by talking, and looks things up on the web when a question needs it.

## How a turn flows

```
controller's mic ─► Silero turn ─► Ming realtime voice (its reply held) ─► the call
                        └─► transcribe + route (Ming text calls): intent, search query, quick|deep
                              none  → the held reply plays (talk, explanations, summaries)
                              agent → reply dropped; a web lookup (search.py) answers instead
                              stop  → the lookup in hand is cancelled
                              clear → asks first, then a fresh start
lookup's SAY line ─► line slots ─► said as written once the floor is free
```

### Lookups (`search.py`)

The router also says how deep a lookup goes; words that ask for reasons (compare, why, best, cost
to...) make it deep whatever the router said, and so does a missing answer.

| | quick: one fact (weather, a score, the latest release) | deep: reasons or weighing up |
|---|---|---|
| Searches | the fast model picks them, at most 2 rounds | the fast model picks at least 2 at once (the router's query joins a lone one) |
| Search | Parallel, 10 results × 1,500 chars, all at once | same |
| Answer | the fast model | `open-large` from the results as text (≤30k chars); the fast model if it takes over 10 s |
| Said | ≤70 words | 2–3 sentences, ≤65 words |
| Time (measured) | median ~1.9 s | median ~4.4 s |

A lookup sees the conversation so far, so follow-ups ("in rupees?", "this game") resolve. It says
"one sec" only when the answer isn't back after 1.5 s (deep) or 3 s (quick), and its answer is never
merged into another line. A newer request replaces an answer not said yet; one that fails is said to
have failed. The voice itself never promises to look something up: a lookup's answer replaces its
reply, so a promise from the voice would be left hanging.

What it knows of the call: Xyne Automatic's transcript (Redis `call:<id>:conversation`), the
controller's turns, its own replies, and what its lookups found.

## Setup

- **Backend**: `XYNE_COLLEAGUE_AGENT_NAME` (unset: no call gets it), `TRANSCRIPTION_AGENT_API_KEY`
  (the worker's key).
- **Worker** (the python-agent `.env`, or the file `COLLEAGUE_ENV_FILE` names): `LIVEKIT_URL`,
  `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `XYNE_COLLEAGUE_AGENT_NAME`, `MING_URL` (`wss://`; its chat
  endpoint is the same host over https), `MING_MODEL`, `MING_VOICE`, `MING_API_KEY`, `BACKEND_URL`,
  `TRANSCRIPTION_AGENT_API_KEY`, `REDIS_*`, `AGENT_TRANSIT_*` for service-issued call keys.
- **Lookups**: `PARALLEL_API_KEY` (web search) and `LITELLM_API_KEY` (the grid models). Optional:
  `COLLEAGUE_SEARCH_MODEL` (default `glm-flash-experimental`), `COLLEAGUE_SEARCH_DEEP_MODEL` (default
  `open-large`), `COLLEAGUE_SEARCH_LLM_URL` (default `https://grid.ai.juspay.net/v1`),
  `COLLEAGUE_SEARCH_LLM_KEY` (default `LITELLM_API_KEY`). Without the keys a lookup says web search
  isn't set up. Prod pods reach Parallel and the grid through `HTTPS_PROXY`: both need Squid allows.

Locally: `python colleague_main.py dev`. livekit-agents sends its LiveKit connection through
`HTTPS_PROXY`, so unset it for a local LiveKit.

Logs: `colleague_routed` (intent, deep, query), `colleague_lookup` (each step's time, never the
words), `colleague_line_waiting` (why a line waits), `ming_said` (what the voice said, and if it was cut).
