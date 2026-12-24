# call-agent-backend

Transcribes calls as a LiveKit agent worker, or, as the keyless Xyne Colleague, talks in them (see
[Xyne Colleague](#xyne-colleague)). It decides what happens in a call and asks the other
services for the output. It holds no call key and sees no audio or text, only what those services
encrypted.

```
LiveKit ── encrypted audio ──► call-agent-backend ── encrypted captions ──► LiveKit
                                  │  1. media service:       a stream per participant: audio in, utterances out
                                  │  2. gateway:             have it transcribed
                                  │  3. encryption service:  caption packet, sealed transcript
                                  └► backend: session, transcript-ready     bucket: transcripts
```

- **Dispatch.** It registers with LiveKit under `AGENT_NAME`, `xyne-transcriber`. The backend's
  `TRANSCRIPTION_AGENT_NAME` must name it. The backend health-checks `PYTHON_AGENT_URL` before it dispatches.
- **Registering.** `POST /internal/transcription-agent/worker-token` gives a LiveKit token for each
  connection, which allows registering as a worker and nothing else. LiveKit gives the token for each
  call. This service holds no LiveKit key.
- **Session.** `POST /internal/transcription-agent/:callId/session` answers this agent's dispatches
  with the call key for the media service, the recogniser for the gateway and a grant for the
  encryption service. It also gives a token for this call, which `transcript-ready` must carry
  (`x-agent-session`), so deploy this and the backend together. This needs `CALL_E2EE_KEY_SOURCE=encryption-service` and
  `TRANSCRIPT_SEALING_ENABLED=true` in the backend; other calls are refused (409) and go untranscribed.
- **Transcript.** One sealed object (`transcriptions/<call>.sealed`), stored every 5 s while there are new lines. Two agents on one call
  keep each other's lines: a write that loses the race reloads and merges.
- **Audio.** A WebSocket to the media service for each participant, from when they are heard until
  they fall silent (mute). New frames go out every 200 ms.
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
| `BACKEND_URL`, `TRANSCRIPTION_AGENT_API_KEY` | required | |
| `MEDIA_SERVICE_URL`, `MEDIA_SERVICE_TOKEN` | required | |
| `GATEWAY_URL` | required | the egress proxy |
| `ENCRYPTION_SERVICE_URL` | required | only the routes a grant opens are called |
| `TRANSCRIPTION_BUCKET_NAME` | required (transcriber) | written with the pod's Google identity |
| `STORAGE_EMULATOR_HOST` | none | local only |
| `MAX_CALLS` | `200` | calls per pod; beyond it the pod reports itself full |
| `SECRETS_KMS_KEY_NAME` | none | on the cluster: the KMS key of the secrets (the API keys and the token above), each a file of ciphertext in `/etc/secrets/kms` |
| `PORT` | `8080` | `/health`: 200 only while registered with LiveKit |

Network out: LiveKit (only `/agent` and `/rtc`, through `HTTPS_PROXY` where one is set; its media over
UDP), the four services above, GCS, KMS and the metadata server.

```
go vet ./... && go test ./...
docker build -f apps/call-agent-backend/Dockerfile .   # from the repo root
```

## Xyne Colleague

With `AGENT_NAME=xyne-keyless-colleague` this service is Xyne Colleague, the voice agent people talk
to in a call, with no key either: it joins as `agent-voice-colleague-<job>` ("Xyne Colleague") and
publishes a microphone track.

```
LiveKit ── control msgs, encrypted ──► colleague ── encrypted status ──► LiveKit
LiveKit ── the controller's mic ─────►    │  ◄── its voice, encrypted ── media service
                                          │ 1. media service (/calls/{id}/voice): turns out, sealed for the gateway;
                                          │    Ming's reply in, Opus frames encrypted with the call key
                                          │ 2. gateway (/v1/voice): a Ming session, every frame sealed
                                          │ 3. encryption service: control messages opened, status sealed,
                                          │    a new Ming session told what was said
                                          └► backend: session
```

- **Relay and brain.** `colleague/call.go` carries what the services seal for one another;
  `colleague/brain.go` decides from intents alone (who asked for control, speech started, a turn
  ended, a reply started or finished) and never sees audio, text or a message's body.
- **Session.** The backend answers its dispatches (role `colleague`) with the call key for the media
  service, the encryption service's grant, and a Ming session: a ticket for the gateway and its key K
  for the media service. This needs `CALL_E2EE_KEY_SOURCE=encryption-service`, and the backend's
  `XYNE_COLLEAGUE_AGENT_NAME=xyne-keyless-colleague`.
- **Control.** As the dashboard's rules have it: anyone takes control when nobody has it, the person
  in control lets go or hands it on. Browsers encrypt their data messages and the colleague holds no
  key, so the dashboard also asks the backend (`POST /calls/:callId/colleague-control`), which sends
  the control to this colleague alone as a server data message. Who sent it is the backend's word,
  from their login, as an identity only (the backend reads no names): the colleague has each name
  from the room. It takes control only from the server, never from a participant.
- **Hearing and speaking.** Only the controller's microphone is subscribed. A turn ends after 0.9 s of
  silence and goes to Ming whole; talking over the colleague stops it. Ming's reply is played as it
  comes, 20 ms a frame.
- **Ming sessions.** A new one after 8 turns, when Ming refuses more audio, or when a connection is
  lost: the encryption service seals a new ticket and K, with what Ming said so far.
- **Leaving.** Its grant lasts 4 hours: it leaves before, and the backend dispatches another.

It needs the same settings as the transcriber, except the bucket.

## Layout

- `main.go`, `worker.go`, `secrets.go`: what any agent needs. The settings, `/health`, and the
  LiveKit worker, which registers, accepts calls and hands each to the agent.
- `transcriber/`: xyne-transcriber, all of it.
- `colleague/`: the keyless Xyne Colleague.

Another agent is another package beside `transcriber/` with a `Run` like its own, given to the worker
in `main.go`. Run it as its own deployment, so that neither can take the other down and each holds
only the secrets and permissions it needs.

## Run it locally

It needs the encryption service and the gateway, which are in the private repository. That one's
`node scripts/xyne-transcriber.mjs` starts them with this service and the media service
(`docker-compose.dev.yml`, profile `xyne-transcriber`). Its `DEV_SETUP.md` has the three settings to
put in `apps/backend/.env.local`.
