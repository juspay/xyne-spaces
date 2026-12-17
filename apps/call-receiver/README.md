# call-receiver

Joins calls as the transcription worker **without the call key** and forwards each speaker's
still-encrypted Opus frames to the audio pool. It cannot hear a call or read its chat, so it
holds no secret beyond its LiveKit API key, and one pod carries hundreds of calls (no decode,
no VAD).

```
LiveKit ──encrypted RTP──► call-receiver ──WebSocket /calls/{callId}──► audio-pool
        ◄──encrypted captions (data packets)──┘ ◄──────────────────────────┘
```

- **Dispatch.** It registers with LiveKit as an agent worker (`AGENT_NAME`), so the backend's
  dispatch, claim check, fallback and redispatch work unchanged. Route users to it by config
  alone: a `transcription_agent_roles` entry in CAC, `{ agentName, url: http://<service>/health }`,
  and the `transcription_agent_role` flag.
- **Forwarding.** Audio frames are sent as they arrive; when the pool is slow its outbox (6000 frames,
  about 2 minutes of one speaker) fills and frames are dropped and counted, so the room is never held up.
  If the pool connection drops it redials and restates the call (start, tracks).
- **End.** The room closing (or the job ending) sends `end`: the pool stores the transcript and
  reports it. A receiver restart sends no `end`; the pool keeps what it has.

| Variable | Default | |
|---|---|---|
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | required | |
| `AGENT_NAME` | required | the name the backend dispatches |
| `AUDIO_POOL_URL` | required | `ws://audio-pool:8090` |
| `AUDIO_POOL_TOKEN` | required | shared with the pool |
| `MAX_CALLS` | `200` | calls per pod; beyond it the pod reports itself full |
| `PORT` | `8080` | `/health`: 200 only while registered with LiveKit |

Network: LiveKit (signal and media) and the pool. Nothing else.

```
go vet ./... && go build .
docker build -f apps/call-receiver/Dockerfile .   # from the repo root
```
