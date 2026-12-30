# call-agent-backend

Transcribes calls as a LiveKit agent worker. It decides what happens in a call and asks the other
services for the output. It holds no call key and sees no audio or text, only what those services
encrypted.

```
LiveKit ── encrypted audio ──► call-agent-backend ── encrypted captions ──► LiveKit
                                  │  1. media service:       a stream per participant: audio in, utterances out
                                  │  2. gateway:             have it transcribed
                                  │  3. encryption service:  captions, transcript
                                  └► backend: session, transcript-ready     bucket: transcripts
```

- **Dispatch.** It registers with LiveKit under `AGENT_NAME`, `xyne-transcriber`. The backend's
  `TRANSCRIPTION_AGENT_NAME` must name it. The backend health-checks `PYTHON_AGENT_URL` before it dispatches.
- **Registering.** `POST /internal/transcription-agent/worker-token` gives a LiveKit token for each
  connection, which allows registering as a worker and nothing else. LiveKit gives the token for each
  call. This service holds no LiveKit key.
- **Session.** `POST /internal/transcription-agent/:callId/session` answers this agent's dispatches
  with what it passes on to the media service, the gateway and the encryption service for the call.
  It also gives a token for this call, which `transcript-ready` must carry (`x-agent-session`), and a
  scope token sent as `x-scope-token` with the agent's requests to the encryption service for this call,
  for as long as it runs (it is not refreshed). Every request to the backend and to the encryption
  service is signed with the agent's own key (`x-service-assertion`), so deploy this and the backend
  together. This needs `CALL_E2EE_KEY_SOURCE=encryption-service` and
  `TRANSCRIPT_SEALING_ENABLED=true` in the backend; other calls are refused (409) and go untranscribed.
- **Transcript.** One sealed object (`transcriptions/<call>.sealed`), stored every 5 s while there are new lines. Two agents on one call
  keep each other's lines: a write that loses the race reloads and merges.
- **Audio.** A WebSocket to the media service for each participant, from when they are heard until
  they fall silent (mute). New frames go out every 200 ms.
- **When something fails.** Frames stay here (about two minutes of a speaker) until the media service
  has answered for them; after a lost connection the next one, to any pod, gets them again. Requests
  to the other services are retried; an utterance is given up after its retries.
- **Scribe recordings without a room.** `GET /recordings/{callId}` is a WebSocket the backend opens
  for one recording, with `x-api-key: TRANSCRIPTION_AGENT_API_KEY`, and relays the recorder's
  browser over it. It counts towards `MAX_CALLS`; a full or stopping pod answers `503`.

  | | |
  |---|---|
  | backend | `{type:"start", ticket, speaker:{name, identity}}` first: `ticket` stands in for the LiveKit dispatch at `/session` |
  | agent | `{type:"ready"}`: its session is open and the transcript loaded; no audio is sent before it |
  | backend | `{type:"frames", id, age, frames:[{seq, ts, payload}]}`: the frames as the media service takes them, encrypted with the call key, and how many ms ago they were recorded |
  | agent | `{type:"ack", id}`: it has those frames, and transcribes them even if its pod is stopping |
  | backend | `{type:"stop"}`: the recording is over |
  | agent | `{type:"packet", packet:{iv, value}}`: a caption or state packet, encrypted with the call key |
  | agent | `{type:"done"}`: after a stop, the transcript is stored and `transcript-ready` sent |

  A connection lost without a stop is not the recording's end: the agent stores what it has, and
  the backend connects again, to any pod, with a new ticket, and sends what was not acknowledged.
  Up to 75 s of audio may come at once, which is what a browser and the backend hold meanwhile.
- **Stopping.** On SIGTERM it finishes the speech in hand, stores it and leaves, and the backend
  dispatches another agent, which continues the transcript. Give the pod a 60 s grace period. An agent
  that dies instead loses what it had not yet stored and what is said until LiveKit drops it (about
  15 s) and the backend dispatches another.

| Variable | Default | |
|---|---|---|
| `LIVEKIT_URL` | required | |
| `AGENT_NAME` | required | `xyne-transcriber`, the name the backend dispatches |
| `BACKEND_URL` | required | |
| `MEDIA_SERVICE_URL`, `MEDIA_SERVICE_TOKEN` | required | |
| `GATEWAY_URL` | required | the egress proxy |
| `ENCRYPTION_SERVICE_URL` | required | called only for the agent's calls, with their scope tokens |
| `CALL_AGENT_PRIVATE_KEY` | required | the agent's P-256 key (PKCS#8 PEM), which signs its requests to the backend (`CALL_AGENT_PUBLIC_KEYS` there) and to the encryption service |
| `TRANSCRIPTION_BUCKET_NAME` | required | written with the pod's Google identity |
| `STORAGE_EMULATOR_HOST` | none | local only |
| `MAX_CALLS` | `200` | calls per pod; beyond it the pod reports itself full |
| `SECRETS_KMS_KEY_NAME` | none | on the cluster: the KMS key of the secrets (the API keys and the token above), each a file of ciphertext in `/etc/secrets/kms` |
| `PORT` | `8080` | `/health`: 200 only while registered with LiveKit; `/recordings/{callId}`: the backend's socket |

Network out: LiveKit (only `/agent` and `/rtc`, through `HTTPS_PROXY` where one is set; its media over
UDP), the four services above, GCS, KMS and the metadata server.

Network in: the backend, on `PORT`: `/health` before a call, and `/recordings/{callId}` for Scribe
recordings over its socket, at the same address (the default role's `url` in Superposition's
`transcription_agent_roles`, without `/health`).

```
go vet ./... && go test ./...
docker build -f apps/call-agent-backend/Dockerfile .   # from the repo root
```

## Layout

- `main.go`, `worker.go`, `secrets.go`: what any agent needs. The settings, `/health`, and the
  LiveKit worker, which registers, accepts calls and hands each to the agent.
- `transcriber/`: xyne-transcriber, all of it. `call.go` and `track.go` are the work on a recording;
  `livekit.go` and `socket.go` are its two inputs, a LiveKit room and the backend's socket.

Another agent is another package beside `transcriber/` with a `Run` like its own, given to the worker
in `main.go`. Run it as its own deployment, so that neither can take the other down and each holds
only the secrets and permissions it needs.

## Run it locally

It needs the encryption service and the gateway, which are not in this repository, as well as the
media service and the backend.
