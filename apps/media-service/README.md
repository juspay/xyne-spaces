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

**Scale.** A participant costs about 1% of a core while their microphone is on; a pod takes 80 per
core. Add pods on CPU (HPA): new connections reach them at once, and the agent renews each one after
ten minutes.

| Variable | Default | |
|---|---|---|
| `MEDIA_TRANSIT_CLIENT_KEY` | required | `<version>:<64 hex>`; its public half is in the encryption service's `media` row of service_keys |
| `MEDIA_TRANSIT_SERVER_KEYS` | required | `<version>:<base64 point>,…`: the encryption service's |
| `GATEWAY_PUBLIC_KEY` | required | the egress proxy's, which it logs at startup, with or without its `<version>:` |
| `MEDIA_SERVICE_TOKEN` | required | shared with the call agent |
| `SILERO_MODEL_PATH` | set in the image | Silero VAD v6.2 |
| `SECRETS_KMS_KEY_NAME` | none | on the cluster: the KMS key of the two secrets (the client key and the token), each a file of ciphertext in `/etc/secrets/kms` |
| `LISTEN_ADDR` | `0.0.0.0:8090` | |

Network: the call agent in; out, only KMS and the metadata server, at startup.

```
cargo test   # with --include-ignored: real speech through lost connections (src/track/tests.rs)
docker build -f apps/media-service/Dockerfile .   # from the repo root
```
