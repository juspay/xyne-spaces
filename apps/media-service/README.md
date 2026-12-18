# media-service

Opens call audio for the split transcription pipeline. The call agent (`apps/call-agent-backend`)
posts a call's encrypted frames; the answer says where the speech is, or is one utterance encrypted
for the gateway. It decides nothing about a call, calls no other service, and never sees text.

| Request | Body | Answer |
|---|---|---|
| `POST /calls/{callId}/speech` | `{key, state?, frames, end}` | `{state, speech: [{start, end}], resume, keep}` |
| `POST /calls/{callId}/utterance` | `{key, frames, start, end, hints}` | `{utterance}` |
| `GET /healthz` | | |

- `frames`: `{seq, ts, payload}`, the RTP sequence number and timestamp and LiveKit's encrypted Opus
  frame in base64. Times are RTP timestamps.
- `key`: the call key, sealed for this service's transit key by the encryption service. The caller
  only carries it. A call's opened key is kept in memory for five minutes after its last use.
- `state`: the speech detector's memory (Silero VAD), sealed with a key derived from the call key.
  The caller sends it back with the next frames, so any pod can answer any request.
- `resume`, `keep`: where the next search starts, and the oldest frame that can still be needed.
- `400`: the input can't be used (wrong call, damaged state). `401`: wrong token.

**Scale.** Nothing belongs to a pod: add pods on CPU (HPA), and lose one without losing a call.
Searching costs about 1% of a core per speaker.

| Variable | Default | |
|---|---|---|
| `MEDIA_TRANSIT_CLIENT_KEY` | required | `<version>:<64 hex>`; its public half is in the encryption service's `PROXY_MEDIA_CLIENT_KEYS` |
| `MEDIA_TRANSIT_SERVER_KEYS` | required | `<version>:<base64 point>,…`: the encryption service's |
| `GATEWAY_PUBLIC_KEY` | required | the egress proxy's, which it logs at startup |
| `MEDIA_SERVICE_TOKEN` | required | shared with the call agent |
| `SILERO_MODEL_PATH` | set in the image | Silero VAD v6.2 |
| `LISTEN_ADDR` | `0.0.0.0:8090` | |

Network: the call agent in, nothing out.

```
cargo test
docker build -f apps/media-service/Dockerfile .   # from the repo root
```
