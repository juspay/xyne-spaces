# call-agent-backend

Transcribes calls as a LiveKit agent worker, and Google Meet meetings the Meet bot is in. It decides what happens in a call and asks the other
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
- **Google Meet.** No LiveKit there: the Meet relay hears the meeting for the Meet bot and connects here,
  `GET /meetings/:callId/audio`, with `MEET_RELAY_TOKEN`. It sends the call's session, the audio encrypted
  with the call key, and who Meet shows speaking. A voice is named after whoever was shown for most of
  what it has said (`voices.go`). The rest is the same as for any call, without captions.
- **When something fails.** Frames stay here (about two minutes of a speaker) until the media service
  has answered for them; after a lost connection the next one, to any pod, gets them again. Requests
  to the other services are retried; an utterance is given up after its retries.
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
| `MEET_RELAY_TOKEN` | none | what the Meet relay connects with (its `MEET_RELAY_AGENT_TOKEN`); without it no Google Meet is taken |
| `MAX_CALLS` | `200` | calls per pod, and as many Google Meets; beyond it the pod reports itself full |
| `SECRETS_KMS_KEY_NAME` | none | on the cluster: the KMS key of the secrets (the API keys and the tokens above), each a file of ciphertext in `/etc/secrets/kms` |
| `PORT` | `8080` | `/health`: 200 only while registered with LiveKit |

Network out: LiveKit (only `/agent` and `/rtc`, through `HTTPS_PROXY` where one is set; its media over
UDP), the four services above, GCS, KMS and the metadata server.

```
go vet ./... && go test ./...
docker build -f apps/call-agent-backend/Dockerfile .   # from the repo root
```

## Layout

- `main.go`, `worker.go`, `secrets.go`: what any agent needs. The settings, `/health`, and the
  LiveKit worker, which registers, accepts calls and hands each to the agent.
- `transcriber/`: xyne-transcriber, all of it. `call.go` is what every call needs; `livekit.go` and
  `meet.go` are where its audio comes from.

Another agent is another package beside `transcriber/` with a `Run` like its own, given to the worker
in `main.go`. Run it as its own deployment, so that neither can take the other down and each holds
only the secrets and permissions it needs.

## Run it locally

It needs the encryption service and the gateway, which are not in this repository, as well as the
media service and the backend.
