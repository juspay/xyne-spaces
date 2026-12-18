# audio-pool

The half of the split transcription pipeline that holds keys. For each call the receiver
streams to it, it decrypts the audio, decodes Opus, finds speech with Silero VAD, cuts it into
utterances, has each one transcribed through the gateway, publishes captions back into the call
encrypted, and keeps the transcript sealed in the bucket. **It has no internet**: speech to
text goes through the gateway (`transit-proxy` egress, `POST /deliver`), which never sees a call key.

```
call-receiver ──encrypted frames──► audio-pool ──sealed utterance──► gateway ──► Google STT
                                       │   ◄──────── sealed text ─────────┘
                                       ├─► backend: call key + transcript key, transcript-ready
                                       └─► bucket: transcriptions/<call>.sealed (XEF1)
```

- **Keys.** `POST /internal/transcription-agent/:callId/session` with `keyRole: "audio"`: the
  encryption service gives the call key and the transcript key grant to the `audio` transit role
  only (`PROXY_AUDIO_CLIENT_KEYS`). The session key is derived from the pool's transit key, the
  same on every pod, so a call can move between pods.
- **Speech to text.** As for call AI, the vendor's URL and config live in the encryption service
  (`STT_TARGET`). The session brings them sealed for the gateway (`sttTarget`); the pool sends that
  with each utterance, which it encrypts for the gateway, and only the pool can open the text.
- **Transcript.** Same object, format and stats as the transcription agent (`sealed.py`), so the
  backend and the dashboard read it unchanged. Stored within a second of each new line (at most
  one write a second) and at the end; a write that loses a race (`ifGenerationMatch`) reloads
  and merges.
- **Scale.** Stateless between calls: a call is one WebSocket, and `MAX_CALLS` bounds a pod
  (beyond it, 503 and the receiver redials). Scale on CPU with an HPA.
- **Stopping.** On SIGTERM each call's receiver is told to reconnect, which reaches another pod;
  this one finishes the speech it holds, stores it, and exits when every call has moved (at
  most 50 s: give the pod a 60 s grace period). A pod that dies instead loses only the speech
  it was holding; the next pod resumes from the stored transcript.
- **Crypto.** `transcript-crypto/` is a public stub; the private build overlays the real crate
  at the same path. With the stub the pool refuses to start.

| Variable | Default | |
|---|---|---|
| `AUDIO_TRANSIT_CLIENT_KEY` | required | `<version>:<64 hex>`: the pool's transit key (role `audio`) |
| `AUDIO_TRANSIT_SERVER_KEYS` | required | `<version>:<base64 point>,…`: the encryption service's |
| `GATEWAY_URL`, `GATEWAY_PUBLIC_KEY` | required | the egress proxy and its public key |
| `BACKEND_URL`, `TRANSCRIPTION_AGENT_API_KEY` | required | |
| `TRANSCRIPTION_BUCKET_NAME` | required | |
| `STORAGE_EMULATOR_HOST` | none | local only; otherwise the metadata server's token |
| `AUDIO_POOL_TOKEN` | required | shared with the receiver |
| `SILERO_MODEL_PATH` | set in the image | Silero VAD v6.2 |
| `MAX_CALLS` | `32` | |
| `LISTEN_ADDR` | `0.0.0.0:8090` | `/healthz`, `/calls/{callId}` |

Network: the receiver in; the backend, the gateway, GCS and the metadata server out. No
internet egress.

```
cargo test
docker build -f apps/audio-pool/Dockerfile .   # from the repo root (private build only)
```
