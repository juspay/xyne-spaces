# Xyne Colleague

A voice agent in every call: its own LiveKit worker (`colleague_main.py`, same image as Xyne
Automatic). One person at a time talks with it through the call bar's button; everyone hears it.
Real work (web search, Spaces) goes to a claw agent that runs as itself, never on behalf of whoever
spoke.

## How a turn flows

```
controller's mic ─► Silero turn ─► Ming realtime voice (its reply held) ─► the call
                        └─► transcribe + route (Ming text calls)
                              none  → the held reply plays
                              agent → reply dropped, "on it" line; backend /internal/xyne-colleague
                                      → claw-auth → claw agent (a turn while it works steers it)
                              stop  → work cancelled;  clear → asks first, then a fresh start
claw agent's NOTE: lines, progress labels, SAY: answer ─► line slots ─► said when nobody is talking
```

What it knows of the call: Xyne Automatic's transcript (Redis `call:<id>:conversation`), the
controller's turns, its own replies and its work. The agent gets the transcript with its first turn.

## Setup

- **Backend**: `XYNE_COLLEAGUE_AGENT_NAME` (unset: no call gets it), `XYNE_COLLEAGUE_CLAW_AGENT`
  (claw agent slug, default `xyne-colleague`), `TRANSCRIPTION_AGENT_API_KEY` (the worker's key).
- **Worker** (`.env.colleague`, or the file `COLLEAGUE_ENV_FILE` names): `LIVEKIT_URL`,
  `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `XYNE_COLLEAGUE_AGENT_NAME`, `MING_URL` (`ws://`; its chat
  endpoint is the same host over http), `MING_MODEL`, `MING_VOICE`, `BACKEND_URL`,
  `TRANSCRIPTION_AGENT_API_KEY`, `REDIS_*`, and `AGENT_TRANSIT_*` for service-issued call keys.
- **Claw agent** `xyne-colleague`: `agent-prompt.md` as its system prompt, open to everyone,
  Spaces tools picked under Xyne Spaces plus `web-search`, `config.planTracking: false`, Claude
  Sonnet with thinking Low (Sonnet refuses Off). Add it to each workspace (Register in Spaces).

Locally: `python colleague_main.py dev`. livekit-agents sends its LiveKit connection through
`HTTPS_PROXY`, so unset it for a local LiveKit.

## Review map

| Change | Files | Lines (+/−) |
|---|---|---|
| Turn flow (route, hand to the agent, stop, clear), what it knows of the call, the intent router, when its own lines are said | `conductor.py` | +531 |
| Voice session: reply gate, queue of lines, transcription and router calls (through the proxy), reconnects | `ming.py` | +351 / −101 |
| Call hooks: turns, early transcription at a pause, who is talking | `session.py`, `colleague_main.py` | +48 / −74 |
| Claw agent client: turn stream, NOTE/SAY lines, paced progress, steer, stop | `claw.py` | +363 |
| Words: voice persona, hidden lines, router prompt | `prompts.py` | +184 |
| Claw agent's system prompt | `agent-prompt.md` | +166 |
| Backend relay `/internal/xyne-colleague/:callId/{turn,stop,reset}` | `xyne-colleague.controller.ts`, spec `contract/internal-api/xyne-colleague`, `internal-routes.ts`, `claw-client.ts`, `env.ts` | +227 |
| claw-auth: the agent's conversation per call (agent-owned runs, steer, cancel) | `agent-conversation.ts`, `webhook.ts`, `agent-owned-run.ts` | +362 / −12 |
| This file | `README.md` | +51 |
