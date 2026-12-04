# Ming call sandbox

A Docker container that acts like a laptop for an AI participant. Its Chromium signs in to Xyne
as a bot user, joins a call like anyone else, and talks through **Ming** (Ming-3.0-audio-flash, a
speech-to-speech model). Ask it by voice to share its screen, browse the web, or draw diagrams on
the call whiteboard or Excalidraw.

Local development tool only: it targets the dev stack (`docker-compose.dev.yml`) on your machine.

## How it works

```mermaid
flowchart LR
  subgraph sandbox[Sandbox container]
    agent[agent<br/>Node + Playwright]
    call[Call window<br/>Chromium, Xyne as the bot]
    work[Work window<br/>Chromium]
    screen[Virtual screen<br/>Xvfb]
    spk[Fake speaker<br/>call_out]
    mic[Fake mic<br/>ming_mic]
  end
  db[(Postgres)] -- new call --> auto[autojoin.sh] -- POST /join --> agent
  agent -- clicks, pen strokes --> call
  call <-- audio, screen, whiteboard --> lk[LiveKit]
  call -- plays the call --> spk -- recorded --> agent
  agent -- your speech --> ming[Ming realtime]
  ming -- Ming's voice --> agent -- played in --> mic --> call
  agent -- what you said --> router[Ming chat<br/>picks a tool]
  router -- tool call --> agent
  agent -- open, search, draw --> work --> screen -- Entire screen --> call
```

1. **Joining.** `autojoin.sh` polls Postgres for a new `ACTIVE` call and calls `POST /join`. The
   agent opens `/call/<id>` in the call window, the same link a person would open. Any workspace
   member can join through a link, so the bot needs no invite. Links join muted; the agent unmutes.
2. **Voice.** The call window plays the call into a fake speaker. The agent records it, decides
   when someone has finished talking (0.7 s of silence), and sends the turn to Ming's realtime
   session. Ming's reply goes into a separate fake mic, which Chromium sends into the call. Ming
   never hears itself because the speaker and mic are different devices.
3. **Tools.** Each turn is also transcribed. If it sounds like a request, a text call to Ming with
   the tool list picks a tool, the agent runs it, and Ming is told the result.
4. **Screen.** Screen sharing captures the whole virtual screen, so whatever the work window shows
   is what the call sees. It only starts when someone asks.

## Layout

```
tools/ming-call-sandbox/
├── Dockerfile, entrypoint.sh   the "laptop": Xvfb, fluxbox, Chromium, PulseAudio, noVNC
├── setup.sh                    one-time setup: .env, bot login, LiveKit, image
├── run.sh                      build + (re)start the container, settings from .env
├── autojoin.sh                 send the bot into every new local call
├── test.sh                     end-to-end checks against the running bot (Docker or Kata)
├── kata/                       run the same image in a Kata microVM (Lima + k3s), like claw
├── .env.example                settings (copy to .env)
├── livekit/                    LiveKit config that works locally (see Setup)
└── agent/src/
    ├── main.js                 boots everything
    ├── config.js               all settings, from the environment
    ├── browsers.js             the call window and the work window
    ├── control-server.js       HTTP API on :7700
    ├── xyne/
    │   ├── session.js          sign-in and onboarding
    │   └── call.js             join/leave, mic, screen share
    ├── ming/
    │   ├── bridge.js           the voice loop and turn detection
    │   ├── client.js           chat calls: transcription, tool-argument parsing
    │   └── router.js           words -> tool calls
    └── tools/
        ├── schemas.js          the tool list the router sees
        ├── index.js            runs tools, one at a time
        ├── browsing.js         open, search, click, type, read, scroll
        └── whiteboard/
            ├── index.js        picks the call whiteboard or Excalidraw
            ├── layout.js       diagram layout shared by both
            ├── call-whiteboard.js  draws with mouse strokes on the call's own board
            ├── hershey.js      text as pen strokes (single-line plotter font)
            └── excalidraw.js   pastes Excalidraw elements into excalidraw.com
```

## Setup (once)

You need Docker (tested on OrbStack, Apple silicon), `psql`, the dev stack running
(`docker-compose.dev.yml`, backend on :3001, dashboard on :5173), and the company VPN for the
Ming server. Then:

```bash
cd tools/ming-call-sandbox
./setup.sh        # asks for the Ming server address; safe to re-run
./run.sh          # start the bot: it signs in, then waits for a call
./autojoin.sh     # leave running: sends the bot into every new call
```

`setup.sh` checks the prerequisites, writes `.env` (generating a bot password), creates the bot's
Xyne login with `apps/backend/scripts/create-dev-login.ts`, recreates the dev LiveKit container
with `livekit/livekit-local.yaml`, and builds the image. If your backend runs from another
checkout, point it there: `BACKEND_DIR=/path/to/apps/backend ./setup.sh`.

Why LiveKit is recreated: the stock `docker/livekit.yaml` sends media over UDP ports that aren't
published, so browsers fail with "PC manager is closed" and calls stay pending.

Watch the bot's screen at http://localhost:6080/vnc.html?autoconnect=1&resize=scale and its
logs with `docker logs -f ming-call-sandbox`.

## Running it in a Kata microVM

The Docker container shares your Mac's network. To run the bot the way claw runs its sandboxes, in a
Kata microVM with its own kernel, see [kata/README.md](kata/README.md):
`./kata/setup-kata.sh` once, then `./kata/up.sh` instead of `./run.sh`. Needs an M3 or newer Mac.

## Testing

```bash
./test.sh            # router, browsing, Excalidraw, guards, and a real call the bot starts in #general
./test.sh --no-call  # everything except the call
```

It talks to whichever bot is on localhost:7700. The router checks need the Ming server (VPN).

## Using it

Start a call in the dashboard; the bot joins within a few seconds. Then just talk:

- "Ming, share your screen" / "stop sharing your screen"
- "Search for LiveKit docs", "open the first link", "what does this page say?", "scroll down"
- "Draw how a request goes from the browser to the database" (call whiteboard)
- "Open Excalidraw and draw the login flow: user, login page, auth service, database"
- "Add a note saying follow up with design", "clear the whiteboard"

Control API, for scripts and debugging (`agent/src/control-server.js` lists every route):

```bash
curl -X POST 'localhost:7700/join?url=<call link>'
curl -G localhost:7700/route --data-urlencode 'text=open the first link'      # dry run, does nothing
curl -X POST -G localhost:7700/tool --data-urlencode name=add_note --data-urlencode 'args={"text":"hi"}'
curl -o shot.png 'localhost:7700/screenshot?of=work'
```

## Adding a tool

1. Describe it in `agent/src/tools/schemas.js` (name, description, parameters).
2. Implement it (in `browsing.js`, a whiteboard file, or a new file under `tools/`) and add a
   `case` for it in `tools/index.js`.
3. If people will ask for it with words the router never sees, add them to `COMMAND_WORDS` in
   `ming/router.js`.
4. Test the routing with `GET /route?text=…` and the tool with `POST /tool`.

Tools run one at a time on purpose: they share one mouse, and a drawing holds the button down.

## Known problems and gotchas

- **End-to-end encrypted calls.** With call E2EE on, the bot joins and hears the call, but its mic
  and screen share never publish (no error is shown). We haven't found the cause yet. To test
  locally we made new calls unencrypted with a local, uncommitted change to the backend:
  `stateForNewCall()` in `apps/backend/src/services/callEncryptionService.ts` returning
  `undefined`. This must be fixed before the bot can join real calls.
- **`ENC_NOT_CONFIGURED` when joining channels** means the backend has client encryption on but
  DB encryption off; set `ZERO_CLIENT_ENCRYPTION_ENABLED` and `API_CLIENT_ENCRYPTION_ENABLED` to
  `false` in the backend's `.env.local` (or enable DB encryption).
- **Ming server limits.** At most 20 audio clips per session, so the agent starts a fresh session
  every 16 turns, carrying the conversation as text. Turns are manual (the agent detects them).
  The chat endpoint speaks every answer unless asked for `modalities: ["text"]`. A forced
  `tool_choice` isn't enforced, so diagrams are requested as JSON instead (`router.js`).
- **Screen share and the call whiteboard** can't be on together; the dashboard disables sharing
  while the whiteboard is open. The call whiteboard has no undo.
- **Google** shows a captcha to the automated browser; DuckDuckGo (default) and Bing work.
- **Don't add `--use-fake-ui-for-media-stream`** to Chromium: on Xvfb it breaks screen capture.
- **Long turns.** A turn only ends after 0.7 s of silence, so background noise can keep one open.
