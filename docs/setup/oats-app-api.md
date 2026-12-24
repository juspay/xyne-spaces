# The Xyne Oats app's API

Xyne Oats is a macOS app for dictation and meeting transcripts. With `OATS_APP_ENABLED=true` the backend
serves it at `/api/oats`, to the users whose `oats_app_enabled` flag is on (off by default). To use it, set the app's server address to `https://<your Xyne Spaces>/api/oats`.

Speech runs in the backend process with the [`@juspay/neurolink`](https://www.npmjs.com/package/@juspay/neurolink)
SDK, over the engines named in `NEUROLINK_STT_ENDPOINTS`. `apps/backend/.env.example` describes every setting.

## Flags

The environment says what is configured: engines, keys and the first choice of each model. These
Superposition keys then switch each part, and choose engines and models, while the server runs. Target them by
`userId`, `email` or `workspaceId`. A new live session or request takes the new value.

| Key | Without a value | What it does |
| --- | --- | --- |
| `oats_app_enabled` | `false` | Who may use the Xyne Oats app. Off: the app stays signed in and is refused |
| `speech_engine` | `NEUROLINK_STT_PROVIDER` | Speech engine when the app names none |
| `speech_fallback_engine` | `NEUROLINK_STT_FALLBACK_PROVIDER` | Engine to ask when the first one fails or hears nothing, unless the app names one |
| `speech_dictation_engine` | `NEUROLINK_STT_DICTATION_PROVIDER` | Engine for dictations, whatever the app names |
| `speech_known_languages_only` | `false` | Hold the engine to the user's own languages, once they are known |
| `speech_diarize_enabled` | `true` | Tell speakers apart |
| `speech_diarize_engine` | `NEUROLINK_STT_DIARIZE_PROVIDER` | The engine that does |
| `speech_rewrite_enabled` | `true` | Correct, format and translate with a text model |
| `speech_rewrite_model` | `NEUROLINK_REWRITE_MODEL` | That model, by its LiteLLM name |
| `speech_decide_enabled` | `true` | Ask the decision model (`JEV_MODEL`) whether a dictionary term was meant |
| `speech_strict_meaning_enabled` | `true` | Refuse a correction that changes a number or a "not" \* |
| `speech_sentence_pass_enabled` | `false` | Hear a dictation's sentences again as a whole, for fewer mistakes at pauses \* |
| `oats_voice_names_enabled` | `false` | Name a call's speakers by their voices. Needs `OATS_VOICE_ID_URL` |
| `oats_quality_reports_enabled` | `true` | Log how far two engines' transcripts of the same speech are apart |
| `oats_notes_enabled` | `true` | Meeting notes |
| `oats_notes_model` | `OATS_NOTES_MODEL` | The model that writes them |
| `oats_captions_enabled` | `true` | Live captions in other languages |
| `oats_language_learning_enabled` | `true` | Count the languages a user speaks and use them as a hint |
| `oats_stt_engine` | `OATS_STT_ENGINE` | What transcribes Oats recordings: `neurolink`, `neurolink-sdk` or `deepgram` |

\* These need the `@juspay/neurolink` release after 13.35.0, and so do
correcting and formatting a dictation in one call, the limit to a user's languages, hearing a call's unsure
lines again, and `timeoutExcludesQueue` and `skipDigitalSilence` of an engine. Until then the SDK ignores them.

The `speech_*` keys also apply to Oats recordings with `neurolink-sdk`. An engine is a name from
`NEUROLINK_STT_ENDPOINTS`, whose entry has the engine's model: to try another model, add an entry and name it in the
flag. A name that is not configured is ignored and logged. Without Superposition, set the keys in
`SUPERPOSITION_DEFAULTS`, for example `{"oats_app_enabled":true}`.

## Addresses

All are under `/api/oats` and, apart from the sign-in, need the app's own access token as a Bearer.
A browser cookie is refused.

| Address | What it does |
| --- | --- |
| `GET /api/auth/app/authorize`, `POST /api/auth/app/token` | Sign-in: OAuth 2 authorization code with PKCE, and refresh |
| `GET`, `POST /sign-in/:requestId` | What the consent page (`/sdk-sso/app`) shows and answers. Uses the browser session |
| `GET /api/auth/app/me`, `POST /api/auth/app/revoke` | Who is signed in; sign out |
| `WS /v1/audio/transcriptions/stream` | Live transcription. First message: the settings as JSON; then PCM16 frames; then `{"type":"end"}` |
| `POST /api/agent/transcribe` | One recording as JSON, with corrections and formatting |
| `POST /v1/audio/transcriptions` | One recording as a form, OpenAI's shape. A meeting is also split by speaker, and the names of its people corrected |
| `POST /v1/voices/confirm` | The user's answer about a voice: yes, no, or another name |
| `POST /api/agent/execute` | Meeting notes |
| `GET /api/dashboard/languages` | The languages heard in the user's own dictation, used to choose between engines' readings |
| `GET /api/dashboard/downloads/xyne-oats`, `…/file` | The newest build of the app |
| `POST /v1/evals/stt` | What two engines made of the same speech, to compare them |
| `POST /v1/evals/stt/events`, `POST /opentelemetry/v1/logs` | The app's usage events and diagnostics |

## Sign-in

The app opens `authorize` in the browser. The user signs in to Xyne Spaces if needed and allows the app
on `/sdk-sso/app`. The app then holds a session of that user: a short access token and a refresh token that
is replaced each time it is used. It is listed and ended like any other session. Approving gives the
app the user's own access to Xyne Spaces, which the page says.

## App releases

Put the disk image and its description in the main file bucket, under `xyne-oats-releases/`. Upload
`latest.json` last:

```json
{ "file": "XyneOats-1.2.0.dmg", "version": "1.2.0", "sha256": "<64 hex digits>" }
```

`build`, `minimumSystemVersion`, `notes` (a list) and `builtAt` are optional.

## Names for a call's speakers

`OATS_VOICE_ID_URL` is a service of your own that recognises voices. This server stores no voice. It sends
the service the audio of calls whose user has `oats_voice_names_enabled`, so turn that on only where people have
agreed to it. The service answers three JSON requests, with `OATS_VOICE_ID_API_KEY` as a Bearer if it is set:

| Request | Body | Answer |
| --- | --- | --- |
| `POST /v1/match` | `audio` (base64), `turns` (`speaker`, `start`, `end`), `owner`, `expected`, `exclude` | `{ speakers: [speaker] }` |
| `POST /v1/live` | `session`, `utterance`, `audio` (base64 PCM16, 16 kHz mono), `owner`, `expected`, `exclude`; at the end `session`, `end: true` | `{ events: [speaker and its utterance] }` |
| `POST /v1/confirm` | `owner`, `voice`, `answer` (`yes`, `no`, `renamed`), `name` | `{ ok }` |

A speaker is `{ speaker, decision, name, voice }`. `decision` is `sure` (shown), `ask` (the app asks its user) or
`unknown`; `voice` is the id that `confirm` takes. The service must keep each owner's voices apart: it may not
match, name or change a voice for any `owner` but its own. `owner` is the signed-in user, `expected` the names and title
of the call, and `exclude` who cannot be on that side of it. Without an answer in time the speakers have no names.

## Privacy

- Audio, transcripts and prompts are not stored or logged. Quality reports are compared and dropped: the log
  has word counts and shares. SDK calls run without trace spans, because
  the SDK writes prompts and answers on them.
- Engines, models and keys come only from this backend's settings. The SDK reads none from the environment.
- Redis keeps, per user, how many seconds of each language were heard (180 days).

## Limits

A user can have four live sessions per backend process. A recording can be up to 60 MB. Rewriting
and meeting notes need LiteLLM.

A deployment that loads transform rules from the encryption service needs a rule for each
`oats.*` route there, or the route answers `ENC_NO_MANIFEST_RULE`.
