# meet-bot: Xyne Automatic

The Xyne Automatic notetaker bot. The backend sends it into a Google Meet; it signs its
own Google account in with SSO, joins (or waits in the lobby), and leaves when the meeting
is over. The meeting's audio reaches the transcription pipeline in one of two ways
(`src/meetingMedia.ts`), and the transcript lands on each opted-in attendee's calendar call
(backend: `services/meetBotService.ts`):

- **The gateway hears the meeting** (`MEET_RELAY_URL` set, `src/relayMedia.ts`): the bot never
  has the audio, and needs no internet access.
- **Through LiveKit** (without it, `src/livekitMedia.ts`): the bot captures the audio and
  streams it into the call's LiveKit room, one participant per speaker.

```
backend worker / "Send Xyne Automatic"  →  POST /sessions {sessionId, meetingUrl, callbackToken}
bot: fresh Chrome → SSO sign-in → Meet → join or lobby
  → POST {BACKEND_URL}/internal/meet-bot/sessions/<id>/status   joining | waiting_room | in_call | ended | failed
  → POST …/livekit {speaker?, publicKey, transitKeyVersion?}
        once in: the backend makes the room, sends the agent, returns a token and the call key
  → one LiveKit participant per speaker, named after them, publishing end-to-end encrypted
meeting over / alone / removed → leave → backend closes the room → transcript delivered
```

## The gateway hears the meeting

```
bot → POST {BACKEND_URL}/internal/meet-bot/sessions/<id>/relay     a ticket only the gateway can open
bot → WebSocket MEET_RELAY_URL {ticket}                            the relay's address, for Chrome
Chrome ── all pages ──► the gateway's port 3023 ──► Google sign-in and Meet
Chrome ── media ──────► the relay, same port ─────► Google's media server
             tone ◄──     └─ encrypted audio, who is speaking ──► call-agent-backend → transcript
bot → {speaker}, {people}                                          read off Meet's page
bot leaves, the WebSocket closes → the transcript is stored
```

`src/inpage/meet-relay.js` makes the relay Chrome's only way to Meet's media, which ends the
media encryption there. In place of the meeting, Chrome gets no video and a fixed tone while
someone talks: Meet's talking animation needs a sound, and the bot reads the speaker from it.

- **The bot has:** participants' names, who talks when and how loudly, Meet's chat, its Google session.
- **It never has:** the meeting's audio, video, transcript or the call's key.
- This is not end-to-end encryption: Google has the audio, and so does the gateway's memory.

Losing the WebSocket ends the session (`relay_disconnected`). The gateway's side, its settings and
the allowed hosts: "Google Meet relay" in the private repo's `transit-proxy/README.md`. The backend
needs `TRANSCRIPT_SEALING_ENABLED` and call keys from the encryption service, or `/relay` answers 409.

## API

| | |
|---|---|
| `GET /health` | `{ ok, activeSessions, maxSessions }` (no key) |
| `POST /sessions` | `{ sessionId, meetingUrl, callbackToken }` → 202; 409 if running, 503 at capacity |
| `GET /sessions/:id` | current status; 404 once forgotten (the backend then ends the session) |
| `DELETE /sessions/:id` | leave the meeting |

All but `/health` need `x-meet-bot-key: MEET_BOT_API_KEY`. Callbacks carry the same key and
`Authorization: Bearer <callbackToken>`: a token is good for its own session only, and
callbacks go only to `BACKEND_URL`, never to a URL a request names.

## Run it locally

```bash
cp apps/meet-bot/.env.example apps/meet-bot/.env   # MEET_BOT_API_KEY, BACKEND_URL, the SSO values below
pnpm --filter meet-bot dev                         # Chrome opens as a window you can watch
```

Backend `.env.local`: `MEET_BOT_URL=http://localhost:3010` and the same `MEET_BOT_API_KEY`.
With those set the worker sends the bot (instead of using the Meet REST API) to the Google
Meets of people who turned on "Google Meet transcripts" in Preferences, and a calendar
meeting's details offer "Send Xyne Automatic to take notes".

`pnpm --filter meet-bot join <link>` joins one Meet without the backend (no audio). With `MEET_RELAY_URL`
and a `MEET_TICKET` it goes through the gateway.

## The image

`Dockerfile`: Google Chrome (Chromium on arm64: Google ships no Linux arm64 Chrome) on
Xvfb (Meet and Google sign-in refuse headless Chrome), PulseAudio with a null sink (Chrome
needs an audio device to decode the meeting), non-root. Each meeting is one Chrome:
~0.25–1 CPU, ~1 GB memory, `shm_size` ≥ 1 GB. Nothing is kept on disk.

Chrome keeps its own sandbox on and runs under gVisor (GKE Sandbox) in the cluster.
`CHROME_PATH` is `chrome/meet-bot-chrome.sh`, which starts Chrome with
`chrome/netlink_groups_shim.c` preloaded: gVisor refuses the netlink change notifications
Chrome subscribes to, after which Chrome sees no network and WebRTC carries no audio. The
shim drops just that subscription; outside gVisor it does nothing.

`make push-meet-bot` builds it for amd64 and pushes `xyne-meet-bot:<commit>` (Jenkins).

## End-to-end encryption (through LiveKit)

The bot's call is always end-to-end encrypted, like every other call: the bot publishes the
meeting's audio encrypted with the call's key, so LiveKit forwards only ciphertext, and only
the bot and the transcription agent can hear it. Every `/livekit` answer carries the key for
the bot alone (`src/callKey.ts`):

- a key the encryption service issued comes encrypted to the bot's own transit key (role
  `meet-bot`, `MEET_BOT_TRANSIT_CLIENT_KEY`; the service pins its public half in
  `PROXY_MEET_BOT_CLIENT_KEYS`). The backend only relays it and can't open it.
- a key the backend derives (local runs) comes sealed to a one-time X25519 key the bot makes
  for that request.

No key, no audio: the backend refuses the request rather than answer without a key, and the
bot never connects to LiveKit without one. The key stays in memory and is never logged.

## In the cluster

As the other services (xyne-spaces-deployment, MANUAL-STEPS 4ap):

- **Secrets** are never in env: `MEET_BOT_API_KEY`, `SSO_PRIVATE_KEY`, `SSO_CERTIFICATE` and
  `MEET_BOT_TRANSIT_CLIENT_KEY` arrive as Cloud KMS ciphertext, one file each in `/etc/secrets/kms`, and are decrypted at
  startup with the key `SECRETS_KMS_KEY_NAME` names, through Workload Identity
  (`src/kmsSecrets.ts`). Without `SECRETS_KMS_KEY_NAME` they come from env or `.env`.
- **Out:** Chrome reaches Google only through Squid (`BROWSER_PROXY`, with `NO_PROXY`'s hosts
  direct); LiveKit signaling uses `HTTPS_PROXY`. With the relay, `BROWSER_PROXY` is the gateway's
  port 3023 and the bot needs no Squid: its NetworkPolicy must then allow that port on the gateway's
  **pods**, not only the Service, as Chrome reaches the relay by the pod's address.
- **In:** only the backend and the generic worker call it (mesh policy, plus the API key); it
  calls only the backend's `/internal/meet-bot/sessions/*`.
- **One replica.** Sessions live in the process, so a second one would split them.

## Google sign-in (SSO)

The bot has its own Google account (`scribe@notetaker.xyne.ai`; `scribe-test@` for
testing), in an OU of its own. A Google SSO profile is assigned to that OU only. The
bot acts as the profile's identity provider *inside its own Chrome*: when Google
redirects to the profile's sign-in page URL, Chrome request interception answers with
a signed SAML response for `SSO_EMAIL`. The sign-in URL never exists on the network,
so nothing outside the bot's browser can ask for an assertion.

```
bot's Chrome → accounts.google.com (email) → "this account uses SSO"
  → SSO_SIGN_IN_URL?SAMLRequest=…   ← answered in the bot's Chrome (src/sso.ts)
  → signed response posted to the profile's ACS URL → signed in
```

The bot only answers requests from the configured profile (`SSO_GOOGLE_ENTITY_ID`,
`SSO_GOOGLE_ACS_URL`), signs in only `SSO_EMAIL`, and each assertion is valid for 5
minutes.

### Check it

```bash
cp apps/meet-bot/.env.example apps/meet-bot/.env   # fill in the profile's values
pnpm --filter meet-bot sso:check                   # opens Chrome, signs in, exits
```

`sso:check` reports what went wrong if Google shows a password page (profile not
assigned to the account's OU), a verification challenge (post-SSO verification still
on), or rejects the response (certificate, IDP entity ID or sign-in URL don't match the
profile).

The key pair lives in `apps/meet-bot/sso/` (git-ignored). Only the certificate goes to
Google. Whoever holds `idp-key.pem` can sign in as the bot: production will sign with
a non-exportable Cloud KMS key instead.

## Following a session in the logs

Every line is JSON with an `event` and, for a session, its `sessionId`: filter on the
`sessionId` from `session_started` to see one meeting end to end. In order:

| Step | Events |
|---|---|
| Request | `session_started` (meeting code), `request_refused` (401/409/503: wrong key, already running, at capacity) |
| Each status report | `session_status`, then `backend_call` (path, HTTP status, attempt, ms) or `status_report_failed` |
| Steps | `session_step` with `step` (`browser_launch`, `sso_sign_in`, `open_meeting`, `join`, `waiting_room`, `start_streaming`, `in_call`, `leaving`) and `elapsedMs` |
| Chrome | `browser_launched` (version, sandbox, proxy, ms), `browser_disconnected`, `page_crashed` |
| Every page | `page_navigated` (URL), `page_load_failed` (URL and Chrome's error, e.g. `net::ERR_TUNNEL_CONNECTION_FAILED`), `page_http_error` |
| Google sign-in | `sso_page` (each screen: URL, heading, buttons), `sso_action` (`filled_email`, `clicked_next`, `clicked_interstitial`), `sso_assertion_issued`, `sso_request_rejected`, `sso_signed_in` |
| Joining | `meet_state` (phase `join` or `waiting_room`: flags and participant count), `meet_dialog_dismissed`, `meet_join_clicked` |
| In the call (relay) | `relay_ready`, `relay_lost`, `audio_stats` with `relayedPackets` (what the gateway heard since the last line) |
| In the call (LiveKit) | `livekit_publishing`, `speaker_joined_transcript` (a count), `meeting_state` (on change), `audio_stats` (after 10 s, then each minute: audio chunks and seconds captured, and how loud) and `audio_path` (what Chrome and the sound card report) |
| End | `livekit_audio_sent` (per LiveKit participant: seconds and loudness sent), `session_failed` (reason, the `step` it failed in, full message), `session_finished` (status, reason, duration) |

With the relay, `relayedPackets` 0 while someone talks means the gateway hears nothing: see its
`transit-proxy-egress meet call=<id>` lines. Rising with no transcript: see the call agent's.
`samplesDecoded` and `energy` say nothing about the meeting there, as Chrome only gets the tone.

Through LiveKit, no transcript although people talked? Compare these, in the order the sound travels
(`audio_path` counts are totals since joining):

| Seen while someone talks | The sound stops at |
|---|---|
| `packetsReceived` 0 or not rising | The network: Meet's media doesn't reach the bot (see `connections`) |
| `packetsReceived` rises, `samplesDecoded` doesn't | Chrome isn't playing the call: check `tracksPlaying` (it decodes only a track a media element plays), then `sinks`, `streams`, `deviceError` |
| `samplesDecoded` rises, `energy` stays about 0 | Decoding: what Chrome gets out of the packets is silence |
| `energy` rises, `audio_stats` levels are null or below about -60 | The page's mixer: check `tracksInMixer`, `audioContext` |
| `audio_stats` levels are fine, `livekit_audio_sent` isn't | The bot's LiveKit publisher |
| `livekit_audio_sent` is fine | After the bot, see the transcription agent's log (below) |

In the agent's log, for the bot's participants (`meet-bot-…`): `e2ee_state` `DECRYPTION_FAILED` or
`MISSING_KEY` means the call key doesn't match; no `speech_detected` means it heard only silence;
`speech_detected` without `transcription_generated` means speech-to-text failed (`STT_…` lines).

The bot never got in? `meet_join_diagnostics` has the screen it was stuck on, the media connections
and `iceErrors` (Meet's relay refused), and `page_host_failed` the hosts that couldn't be reached.
No `session_started` at all: the backend's `[MEET-BOT] dispatch_refused` says `bot_busy` (at capacity)
or `bot_unreachable` (not running).

What is never logged: query strings (they carry SAML messages and Google's sign-in
state) and the SSO profile's id (URLs go through `safeUrl` in `src/pageTrace.ts`),
keys, tokens, cookies, request or response bodies, participants' names, the meeting's
audio, chat or transcript, and page text other than a Google sign-in screen's heading and buttons.
Every text also goes through `redact` (`src/redact.ts`), which cuts URL queries, tokens and
email addresses out of errors. LiveKit lines call a participant `default` or `speaker`.
A failed session's message goes to the backend cut to 1,000 characters; the log keeps it whole.
