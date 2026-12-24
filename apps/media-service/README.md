# media-service

Opens call audio for the split transcription pipeline. The call agent (`apps/call-agent-backend`)
streams it a participant's encrypted frames and gets back what they said, piece by piece, encrypted
for the gateway. It decides nothing about a call, calls no other service, and never sees text.

`GET /calls/{callId}/audio` is a WebSocket for one participant. Each message gets one answer:

| | |
|---|---|
| agent | `{key?, hints?, frames, end}` |
| answer | `{speech: [{start, sealed}], keep}` |

- `frames`: `{seq, ts, payload}`, the RTP sequence number and timestamp and LiveKit's encrypted Opus
  frame in base64: those after the last message's. `end`: the speech in progress ends here.
- `key`: the call key, sealed for this service's transit key by the encryption service; in the first
  message. The agent only carries it. `hints`: names to expect, when they changed.
- `speech`: what was finished. `sealed` is its audio and the hints, which only the gateway opens.
- `keep`: the agent can drop the frames from before this RTP timestamp.

When a connection is lost, the agent opens another, to any pod, and sends the frames it still has.
They cover everything it got no answer for, so nothing is missed or heard twice. `401`: wrong token.
`503`: this pod is full.

`GET /calls/{callId}/voice` is a WebSocket for Xyne Colleague (`apps/call-agent-backend/colleague`),
which holds no key either: one per call, each message answered once.

| colleague | answer |
|---|---|
| `{type:"start", key, voiceKey}` (first) | `{type:"started"}` |
| `{type:"voice_key", voiceKey}` (a new Ming session) | `{type:"ok"}` |
| `{type:"hear", frames, end?, reset?}` | `{type:"heard", speaking, turns: [{ms, chunks: [{seq, data}]}], keep}` |
| `{type:"say", seq, data}` | `{type:"frames", frames, ms}` |
| `{type:"say_end"}` / `{type:"drop"}` | the reply's last frames / `{type:"ok"}` |

- `key` is the call key, as for `/audio`. `voiceKey` is the Ming session's key K, sealed for this
  service by the encryption service (`colleague/session`, `colleague/renew`); the egress gateway gets
  the same K in its ticket. HKDF of K gives one key per direction (`voice-in/v1`, `voice-out/v1`).
- `hear`: the person in control's frames, as for `/audio`; `reset` when someone else has control.
  Turns are cut with a longer pause than captions (0.9 s; at least 0.4 s of speech) and go out as
  200 ms chunks of 16-bit 24 kHz audio sealed for the gateway (AAD
  `voice-in/v1|<callId>|<streamId>|<seq>`, numbered from 0 for each stream). `speaking`: someone is
  talking now, so the colleague can stop its reply.
- `say`: a chunk of Ming's reply as the gateway sealed it (AAD `voice-out/v1|…|<seq>`, in order). The
  answer is 20 ms Opus frames encrypted with the call's key exactly as a LiveKit client sends them,
  for the colleague to publish unchanged. `say_end` sends the rest; `drop` throws it away.

**Scale.** A participant costs about 1% of a core while their microphone is on; a pod takes 80 per
core. Add pods on CPU (HPA): new connections reach them at once, and the agent renews each one after
ten minutes.

| Variable | Default | |
|---|---|---|
| `MEDIA_TRANSIT_CLIENT_KEY` | required | `<version>:<64 hex>`; its public half is in the encryption service's `PROXY_MEDIA_CLIENT_KEYS` |
| `MEDIA_TRANSIT_SERVER_KEYS` | required | `<version>:<base64 point>,…`: the encryption service's |
| `GATEWAY_PUBLIC_KEY` | required | the egress proxy's, which it logs at startup, with or without its `<version>:` |
| `MEDIA_SERVICE_TOKEN` | required | shared with the call agent |
| `SILERO_MODEL_PATH` | set in the image | Silero VAD v6.2 |
| `SECRETS_KMS_KEY_NAME` | none | on the cluster: the KMS key of the two secrets (the client key and the token), each a file of ciphertext in `/etc/secrets/kms` |
| `LISTEN_ADDR` | `0.0.0.0:8090` | |

Network: the call agent and Xyne Colleague in; out, only KMS and the metadata server, at startup.

```
cargo test   # with --include-ignored: real speech through lost connections (src/track/tests.rs)
docker build -f apps/media-service/Dockerfile .   # from the repo root
```
