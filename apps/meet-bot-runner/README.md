# meet-bot-runner: Chrome for one meeting

Lends a browser to the Meet bot ([apps/meet-bot](../meet-bot/README.md)) for one Google Meet, then ends.
Chrome loads Meet, a page we didn't write, so it runs here and not beside the bot's secrets: this
service has none, and Chrome's only way out is the Meet relay.

```
bot ── POST /browser {sessionId, relay} ──► runner starts Chrome, its proxy set to the relay
bot ◄── {port, path}, answer left open ──   the open answer is the loan
bot ── Playwright over port 3012 ─────────► Chrome
bot closes the answer, or is gone ────────► Chrome is killed, the process exits, the container restarts clean
```

| Port 3011 | |
|---|---|
| `GET /live` | the process runs |
| `GET /ready` | 200 while the browser can be borrowed, 503 once it is lent |
| `POST /browser` | `{ sessionId, relay }`, `relay` an IP address → `{ port, path }`; 409 when already lent |

There is no key on these ports: the runner holds no secret to check one with. In the cluster the
NetworkPolicy and the mesh must let in only the bot (3011 and 3012), and let out only the relay (3024).

## In the cluster

- **One pod is one meeting**: as many replicas as meetings at once, plus some to spare while used ones
  restart. The bot finds free ones through a headless Service, which lists only pods that are ready.
- No service account token, no cloud identity, no secrets, nothing kept on disk. Chrome keeps its own
  sandbox on and runs under gVisor (GKE Sandbox).
- About 0.25 to 1 CPU and 1 GB of memory, and `/dev/shm` of at least 1 GB.

## The image

Google Chrome, pinned by version and checksum, on Xvfb (Meet and Google's sign-in refuse headless Chrome)
and PulseAudio with a null sink (Chrome needs an audio output to decode audio). On arm64, for local use,
Debian's Chromium: Google ships no Linux arm64 Chrome.

`CHROME_PATH` is `chrome/meet-bot-chrome.sh`, which starts Chrome with `chrome/netlink_groups_shim.c`
preloaded: gVisor refuses the network change notifications Chrome subscribes to, after which Chrome sees no
network and WebRTC carries nothing. The shim drops just that subscription; elsewhere it does nothing.

**Chrome does not update itself here.** Move the version and checksum in the Dockerfile with Chrome's
stable releases, which carry security fixes.

Settings are in `.env.example`. Locally: `ALLOW_DIRECT=true pnpm --filter meet-bot-runner dev` lends one
Chrome without a relay, then ends.

## Logs

JSON, one `event` a line: `runner_ready`, `browser_lent`, `browser_returned` (`reason`: `returned`,
`time_up`, `chrome_closed`, `launch_failed`), `browser_launch_failed`, `audio_device`.
