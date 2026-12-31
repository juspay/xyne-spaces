# meet-bot: Xyne Automatic

The notetaker for Google Meet. The backend sends it to a meeting; it signs its own Google account in, joins
(or waits in the lobby), says who is speaking, and leaves when the meeting is over. The transcript lands on
the calendar call of each attendee who opted in (backend: `services/meetBotService.ts`).

This service decides and holds the secrets. It has no browser and no audio:

```
backend ── POST /sessions ──► meet-bot ── sign ──► Cloud KMS
   ▲  status, every few seconds  │ │
   └──────── {leave} ───────────►│ └── borrows and drives ──► meet-bot-runner (Chrome, one meeting)
                                 │                                    │ pages and media, its only way out
                                 └── ticket, who is speaking ──► Meet relay ──► Google Meet
                                                                      │ audio encrypted with the call's key
                                                                      └──► call-agent-backend ──► transcript
```

| | Has | Never has |
|---|---|---|
| **meet-bot** (here) | its API keys, use of the sign-in key, names and who speaks when | the meeting's audio, video or transcript; the call's key |
| **meet-bot-runner** | the page, and the Google session while the meeting lasts | any secret of ours; the meeting's audio or video |
| **Meet relay** (private repo, `transit-proxy/README.md`) | the meeting's audio, in memory; the call's key | the bot's sign-in |

This is not end-to-end encryption: Google has the audio, and so does the relay's memory.

## A meeting

1. `POST /sessions`. The bot reports `joining`, gets a ticket only the relay can open
   (`POST …/sessions/<id>/relay`) and opens a WebSocket to the relay with it.
2. It borrows a Chrome, whose proxy is that relay, signs in and joins.
3. `src/inpage/meet-relay.js` makes the relay Chrome's only way to Meet's media. Chrome gets no video, and
   a fixed tone while someone talks: Meet's talking animation needs a sound, and
   `src/inpage/meet-watch.js` reads the speaker from it.
4. The bot reports its status every few seconds. **The answer tells it to leave**, so nothing has to find
   the replica a meeting is on. A failed report is only logged: a backend that is down for a while ends no
   meeting.
5. It leaves when the meeting is over, when it is alone or removed, or at `MAX_MEETING_MINUTES`. The
   relay's WebSocket closes, and the transcript is stored.

Losing the relay ends the session (`relay_disconnected`).

## API

| | |
|---|---|
| `GET /health` | `{ ok, activeSessions, maxSessions }` (no key) |
| `POST /sessions` | `{ sessionId, meetingUrl, callbackToken }` → 202; 409 if running, 503 at capacity |

The backend shows `x-meet-bot-key: MEET_BOT_API_KEY`. The bot shows the backend another key,
`MEET_BOT_CALLBACK_KEY`, and `Authorization: Bearer <callbackToken>`, good for its own session only.
Callbacks go only to `BACKEND_URL`, never to a URL a request names.

## Run it locally

```bash
cp apps/meet-bot/.env.example apps/meet-bot/.env        # the two keys and the SSO values below
ALLOW_DIRECT=true pnpm --filter meet-bot-runner dev     # Chrome opens as a window you can watch
pnpm --filter meet-bot join <link>                      # joins one Meet: no backend, no audio
```

With the backend, run `pnpm --filter meet-bot dev`, a runner (without `ALLOW_DIRECT`) and the relay, and set
`MEET_BOT_URL=http://localhost:3010` and the same two keys in the backend's `.env.local`. It also needs
`TRANSCRIPT_SEALING_ENABLED` and the encryption service. A runner ends after each meeting: start it again.

## In the cluster

- **Secrets** are never in env: `MEET_BOT_API_KEY` and `MEET_BOT_CALLBACK_KEY` are Cloud KMS ciphertext, one
  file each in `/etc/secrets/kms`, decrypted at startup with `SECRETS_KMS_KEY_NAME` through Workload
  Identity (`src/kmsSecrets.ts`). In production it refuses to start without them.
- **Out:** the backend's `/internal/meet-bot/sessions/*`, the relay (3024), the runners (3011, 3012), Cloud
  KMS. No internet.
- **In:** the backend only.
- **Any number of replicas.** Each meeting stays in the one that took it. At a shutdown it leaves its
  meetings, so give it a grace period.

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

### The signing key

Whoever can sign with it can sign in as the bot. In production it is a Cloud KMS key that never leaves KMS
(`SSO_KMS_KEY_VERSION`, RSA 2048, PKCS#1, SHA-256): the bot asks KMS for each signature, and refuses to
start with a key from a file. `SSO_KMS_KEY_VERSION=… pnpm --filter meet-bot sso:setup` makes its
certificate, good for a year; only that goes to Google. On a laptop the pair is in `apps/meet-bot/sso/`
(git-ignored).

## Following a session in the logs

Every line is JSON with an `event` and, for a session, its `sessionId`: filter on it to see one meeting end
to end. In order:

| Step | Events |
|---|---|
| Request | `session_started` (meeting code), `request_refused` (401, 409, 503) |
| Reports | `session_status`, `backend_call` (path, HTTP status, attempt, ms), `backend_call_failed`, `status_report_failed`, `session_told_to_leave` |
| Steps | `session_step` with `step` and `elapsedMs` |
| Relay | `relay_ready`, `relay_lost` |
| Browser | `browser_borrowed`, `runner_refused` (tries the next), `runner_unavailable`, `browser_disconnected`, `page_crashed` |
| Every page | `page_navigated`, `page_load_failed` (Chrome's error), `page_http_error`, `page_host_failed` |
| Google sign-in | `sso_page` (each screen), `sso_action`, `sso_assertion_issued`, `sso_request_rejected`, `sso_signed_in` |
| Joining | `meet_state`, `meet_dialog_dismissed`, `meet_join_clicked`; `meet_join_diagnostics` when it never got in |
| In the call | `meeting_state` (on change), `audio_stats` (`relayedPackets`: what the relay heard since the last line), `meet_connection` |
| End | `session_failed` (reason, step, message), `session_finished` (status, reason, duration) |

No transcript although people talked? `relayedPackets` 0 while someone talks: the relay hears nothing, see
its `meet-relay meet call=<id>` lines. Rising: see the call agent's. No `session_started` at all: the
backend's `[MEET-BOT] dispatch_refused` says `bot_busy` (at capacity) or `bot_unreachable`.

Never logged: query strings (they carry SAML messages), keys, tokens, cookies, bodies, participants' names,
chat, and page text other than a Google sign-in screen's heading and buttons. URLs go through `safeUrl`
(`src/pageTrace.ts`), all other text through `redact` (`src/redact.ts`).
