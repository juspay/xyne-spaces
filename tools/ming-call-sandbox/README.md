# Ming call sandbox

A Docker container that puts an AI participant in a Xyne call. It joins as a **LiveKit agent**
(identity `agent-voice-ming`, no Xyne account, no sign-in) and talks through **Ming**
(Ming-3.0-audio-flash, a speech-to-speech model). Ask it by voice to share its screen, browse the
web, or draw diagrams on the call whiteboard or Excalidraw.

Local development tool only: it targets the dev stack (`docker-compose.dev.yml`) on your machine.

## How it works

```mermaid
flowchart LR
  subgraph sandbox[Sandbox container]
    agent[agent<br/>Node: LiveKit rtc-node + Playwright]
    work[Work window<br/>Chromium]
    screen[Virtual screen<br/>Xvfb]
    ff[ffmpeg<br/>x11grab]
  end
  db[(Postgres)] -- new call --> auto[autojoin.sh] -- POST /join --> agent
  agent <-- the owner's audio, Ming's voice,<br/>ownership + whiteboard messages --> lk[LiveKit room]
  agent -- the owner's speech --> ming[Ming realtime]
  ming -- Ming's voice --> agent
  agent -- what you said --> router[Ming chat<br/>picks a tool]
  router -- tool call --> agent
  agent -- open, search, draw --> work --> screen --> ff -- frames --> agent
  agent -- screen share track --> lk
```

1. **Joining.** `autojoin.sh` polls Postgres for a new `ACTIVE` call and calls `POST /join`. The
   agent mints a LiveKit token from the LiveKit keys (identity `agent-voice-ming`, kind `agent`) for the
   room named after the call's id and connects with `@livekit/rtc-node` (`livekit/call.js`). The
   backend treats any `agent-*` identity as an agent; the dashboard always shows an `agent-voice-*`
   tile, under its own name. It leaves 15 s after the last person does.
2. **Who Ming hears.** One person owns Ming at a time, and Ming subscribes to that person's
   microphone only: LiveKit never sends it anyone else's audio, and with no owner it hears
   nobody. People take, ask for and pass Ming on with the control on its tile in the dashboard
   ("Talk to Ming", "Ask to talk", Allow / Deny, Stop); the host can take over without asking,
   and the owner leaving frees it. Ming decides (`livekit/control.js`) and broadcasts the state on
   the `voice-agent` data topic; the dashboard mirrors it (`apps/dashboard/src/stores/voiceAgentStore.ts`,
   `components/Call/VoiceAgentControl`). Every message names its agent, so this never mixes with
   Xyne Automatic's own controller. On a handover Ming drops the half-heard turn, keeps the
   conversation (the screen is shared, so the next owner can carry on), and greets the new owner.
3. **Voice.** The agent splits the owner's audio into 20 ms frames, decides when they have finished
   talking (0.7 s of silence), and sends the turn to Ming's realtime session. Ming's reply goes out
   on the agent's own microphone track, which everyone hears (`livekit/audio.js`).
4. **Tools.** Each turn is also transcribed. If it sounds like a request, a text call to Ming with
   the tool list picks a tool, the agent runs it, and Ming is told the result.
5. **Screen.** Sharing starts `ffmpeg -f x11grab` on the virtual screen and publishes its frames as
   a `SCREEN_SHARE` video track (`livekit/screen.js`). The work window is the only window on that
   screen, so it is what the call sees. It only starts when someone asks.
6. **Call whiteboard.** Ming sends the whiteboard's own LiveKit data messages (topic
   `call-whiteboard`): it opens the board for everyone and adds finished pen strokes, the same
   messages a person's pen sends (`livekit/whiteboard.js`, `tools/whiteboard/call-whiteboard.js`).

## Layout

```
tools/ming-call-sandbox/
├── Dockerfile, entrypoint.sh   the "laptop": Xvfb, fluxbox, Chromium, ffmpeg, noVNC
├── setup.sh                    one-time setup: .env, encryption check, LiveKit, image
├── run.sh                      build + (re)start the container, settings from .env
├── autojoin.sh                 send the bot into every new local call
├── test.sh                     end-to-end checks against the running bot (Docker or Kata)
├── kata/                       run the same image in a Kata microVM (Lima + k3s), like claw
├── .env.example                settings (copy to .env)
├── livekit/                    LiveKit config that works locally (see Setup)
└── agent/src/
    ├── main.js                 boots everything
    ├── config.js               all settings, from the environment
    ├── browsers.js             the work window (what the screen share shows)
    ├── control-server.js       HTTP API on :7700
    ├── livekit/
    │   ├── call.js             join/leave as an agent participant
    │   ├── audio.js            the owner's audio in, Ming's mic track out
    │   ├── control.js          who owns Ming: requests, handovers, owner-only subscription
    │   ├── screen.js           screen share: ffmpeg frames -> SCREEN_SHARE track
    │   └── whiteboard.js       the call whiteboard's data messages and state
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
            ├── call-whiteboard.js  draws on the call's own board with pen-stroke messages
            ├── hershey.js      text as pen strokes (single-line plotter font)
            └── excalidraw.js   pastes Excalidraw elements into excalidraw.com
```

## Setup (once)

You need Docker (tested on OrbStack, Apple silicon), `psql`, the dev stack running
(`docker-compose.dev.yml`, backend on :3001, dashboard on :5173), and the company VPN for the
Ming server. Add `LOCAL_DISABLE_CALL_E2EE=true` to the backend's `.env.local` and restart it (see
Known problems). Then:

```bash
cd tools/ming-call-sandbox
./setup.sh        # asks for the Ming server address; safe to re-run
./run.sh          # start the bot: it waits for a call
./autojoin.sh     # leave running: sends the bot into every new call
```

`setup.sh` checks the prerequisites, writes `.env`, checks the encryption switch, recreates the dev
LiveKit container with `livekit/livekit-local.yaml`, and builds the image. If your backend runs
from another checkout, point it there: `BACKEND_DIR=/path/to/apps/backend ./setup.sh`.

Why LiveKit is recreated: the stock `docker/livekit.yaml` sends media over UDP ports that aren't
published, so WebRTC fails ("PC manager is closed") for browsers and the agent alike.

Watch the bot's screen at http://localhost:6080/vnc.html?autoconnect=1&resize=scale and its
logs with `docker logs -f ming-call-sandbox`.

## Running it in a Kata microVM

The Docker container shares your Mac's network. To run the bot the way claw runs its sandboxes, in a
Kata microVM with its own kernel, see [kata/README.md](kata/README.md):
`./kata/setup-kata.sh` once, then `./kata/up.sh` instead of `./run.sh`. Needs an M3 or newer Mac.

## Testing

```bash
./test.sh            # router, browsing, Excalidraw, guards, ownership, and joining the newest active call
./test.sh --no-call  # everything except the real call
```

It talks to whichever bot is on localhost:7700. The router checks need the Ming server (VPN); the
call checks need a call you have started in the dashboard. The ownership checks
(`agent/test/ownership.mjs`) bring their own temporary room with three fake people who play tones
into their mics, so the bot must not be in a call when they run.

## Using it

Start a call in the dashboard; the bot joins within a few seconds. Click **Talk to Ming** on its
tile (Ming hears only whoever has it), then just talk:

- "Ming, share your screen" / "stop sharing your screen"
- "Search for LiveKit docs", "open the first link", "what does this page say?", "scroll down"
- "Draw how a request goes from the browser to the database" (call whiteboard)
- "Open Excalidraw and draw the login flow: user, login page, auth service, database"
- "Add a note saying follow up with design", "clear the whiteboard"

Control API, for scripts and debugging (`agent/src/control-server.js` lists every route):

```bash
curl -X POST 'localhost:7700/join?url=<call link>'
curl -X POST 'localhost:7700/owner?identity=<participant identity>'           # give Ming to someone (empty: nobody)
curl -G localhost:7700/route --data-urlencode 'text=open the first link'      # dry run, does nothing
curl -X POST -G localhost:7700/tool --data-urlencode name=add_note --data-urlencode 'args={"text":"hi"}'
curl -o shot.png localhost:7700/screenshot                                   # the work window
```

## Adding a tool

1. Describe it in `agent/src/tools/schemas.js` (name, description, parameters).
2. Implement it (in `browsing.js`, a whiteboard file, or a new file under `tools/`) and add a
   `case` for it in `tools/index.js`.
3. If people will ask for it with words the router never sees, add them to `COMMAND_WORDS` in
   `ming/router.js`.
4. Test the routing with `GET /route?text=…` and the tool with `POST /tool`.

Tools run one at a time on purpose: they share the work window's mouse and keyboard, and
whiteboard strokes must arrive in order.

## Known problems and gotchas

- **End-to-end encrypted calls.** Every call is encrypted, and the agent doesn't fetch the call
  key yet, so in an encrypted call it hears only noise and nobody hears or sees it. Locally, the
  backend's dev-only `LOCAL_DISABLE_CALL_E2EE=true` (`stateForNewCall()` in
  `apps/backend/src/services/callEncryptionService.ts`, ignored in production) creates new calls
  unencrypted. The real fix is to get the key the way the transcription agent does (a backend
  dispatch, then the key sealed to the agent's own X25519 key) and join with `encryption` options.
- **Voice agents vs the transcription agent.** An `agent-voice-*` identity is an agent to the
  backend (no user row, never counted as a person) but not the transcription agent: the dashboard
  always shows its tile under its own name (`apps/dashboard/src/utils/livekitAgent.ts`), the
  backend never counts it towards the transcription agent's dispatch, presence or redispatch
  (`apps/backend/src/services/livekitParticipants.ts`), and recordings include its screen share and
  tile (`RecordingTemplateApp.tsx`).
- **Joining is local only.** The sandbox holds the LiveKit API secret and mints its own token, which
  only makes sense against the dev LiveKit. Deployed environments need the backend to dispatch the
  agent instead.
- **`ENC_NOT_CONFIGURED` when joining channels** means the backend has client encryption on but
  DB encryption off; set `ZERO_CLIENT_ENCRYPTION_ENABLED` and `API_CLIENT_ENCRYPTION_ENABLED` to
  `false` in the backend's `.env.local` (or enable DB encryption).
- **Ming server limits.** At most 20 audio clips per session, so the agent starts a fresh session
  every 16 turns, carrying the conversation as text. Turns are manual (the agent detects them).
  The chat endpoint speaks every answer unless asked for `modalities: ["text"]`. A forced
  `tool_choice` isn't enforced, so diagrams are requested as JSON instead (`router.js`).
- **Screen share and the call whiteboard** can't be shown together: the call shows the whiteboard
  instead of any share while it is open, so Ming refuses to share then. The call whiteboard has
  no undo. Drawings are laid out for a 16:9 board and stretch on other shapes.
- **Google** shows a captcha to the automated browser; DuckDuckGo (default) and Bing work.
- **Long turns.** A turn only ends after 0.7 s of silence, so background noise can keep one open.
