# call-agent-backend

Transcribes calls as a LiveKit agent worker. It decides what happens in a call and asks the other
services for the output. It holds no call key and sees no audio or text, only what those services
encrypted.

```
LiveKit ── encrypted audio ──► call-agent-backend ── encrypted captions ──► LiveKit
                                  │  1. media service:       where is the speech? cut this utterance
                                  │  2. gateway:             have it transcribed (Google)
                                  │  3. encryption service:  caption packet, sealed transcript
                                  └► backend: session, transcript-ready     bucket: transcripts
```

- **Dispatch.** It registers with LiveKit under `AGENT_NAME`. Route users to it by config: a
  `transcription_agent_roles` entry in CAC, `{ agentName, url: http://<service>/health }`, and the
  `transcription_agent_role` flag. Everyone else stays on the transcription agent.
- **Session.** `POST /internal/transcription-agent/:callId/session` with `keyRole: "media"` answers
  with the call key for the media service, the recogniser for the gateway and a grant for the
  encryption service. This needs `CALL_E2EE_KEY_SOURCE=encryption-service` and
  `TRANSCRIPT_SEALING_ENABLED=true` in the backend; other calls are refused (409) and go untranscribed.
- **Transcript.** The same sealed object as the transcription agent writes
  (`transcriptions/<call>.sealed`), stored every 5 s while there are new lines. Two agents on one call
  keep each other's lines: a write that loses the race reloads and merges.
- **When something fails.** Frames stay here (about two minutes of a speaker) until the media service
  has searched them. Each request is retried; an utterance is given up after its retries.
- **Stopping.** On SIGTERM it finishes the speech in hand, stores it and leaves, and the backend
  dispatches another agent, which continues the transcript. Give the pod a 60 s grace period. An agent
  that dies instead loses what it had not yet stored and what is said until LiveKit drops it (about
  15 s) and the backend dispatches another.

| Variable | Default | |
|---|---|---|
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | required | |
| `AGENT_NAME` | required | the name the backend dispatches |
| `BACKEND_URL`, `TRANSCRIPTION_AGENT_API_KEY` | required | |
| `MEDIA_SERVICE_URL`, `MEDIA_SERVICE_TOKEN` | required | |
| `GATEWAY_URL` | required | the egress proxy |
| `ENCRYPTION_SERVICE_URL` | required | only the routes a grant opens are called |
| `TRANSCRIPTION_BUCKET_NAME` | required | written with the pod's Google identity |
| `STORAGE_EMULATOR_HOST` | none | local only |
| `MAX_CALLS` | `200` | calls per pod; beyond it the pod reports itself full |
| `PORT` | `8080` | `/health`: 200 only while registered with LiveKit |

Network out: LiveKit, the four services above, GCS and the metadata server.

```
go vet ./... && go test ./...
docker build -f apps/call-agent-backend/Dockerfile .   # from the repo root
```
