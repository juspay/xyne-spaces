# Ming voice agent

Puts **Ming** (Ming-3.0-audio-flash, a speech-to-speech model) in a Xyne call as a LiveKit agent
(identity `agent-voice-ming`, no Xyne account). People add it from the call's People panel, talk to
it one at a time, and can ask it to search the web, open and read pages, and share its browser.

## How it works

- **Adding Ming** (`apps/backend/src/services/voiceAgentSandbox.ts`): the backend mints Ming's
  LiveKit token, reads the call's transcript so far, and starts the agent:
  - with `KATA_ROUTER_URL` set, in a fresh sandbox from **Claw's Kata template** (`@xyne/kata-sdk`,
    the same template, router and namespace Claw uses; its image already has Node and Chromium).
    The agent's files are copied in and started with a `JOIN_FILE`. Removing Ming, or the call
    ending, destroys the sandbox.
  - otherwise with `VOICE_AGENT_SANDBOX_URL` set (local development), through the control API of an
    agent you started yourself.
- **Who talks to Ming** reuses Xyne AI's ownership protocol on LiveKit data (`ai_voice_toggle`,
  `ai_control_request`, `ai_control_transfer`, `ai_controller_changed`), with an `agent` field naming
  Ming so Xyne AI and Ming never act on each other's messages. Ming subscribes to the controller's
  microphone only (`agent/src/ownership.ts`; dashboard: `roomMachine.ts`, `VoiceAgentControl.tsx`).
- **Voice** (`agent/src/bridge.ts`): an energy detector ends turns after 0.7 s of silence (the Ming
  server takes manual turns only), talking over Ming interrupts it, and the session is replaced
  every 16 turns (the server refuses more than 20 audio clips), carrying the conversation as text.
- **Context**: the transcript so far comes with the join; new lines come from Xyne's transcription
  agent (`transcriptions` topic). Both reach Ming as notes, never as requests.
- **Tools** (`agent/src/tools.ts`): each turn is transcribed; requests go to a text call with the tool
  list (search, open, open a result, read, scroll, back, share). The browser is headless Chromium.
- **Screen share** (`agent/src/screen.ts`): Chromium's screencast of that page, published as a
  `SCREEN_SHARE` track.

## Local development

Needs the dev stack (backend, dashboard, LiveKit) and the VPN for the Ming server.

```bash
cd tools/ming-call-sandbox
./livekit/up.sh                       # once: LiveKit with media ports that work locally
cp .env.example .env                  # set MING_HOST
cd agent && npm install && npm start  # Ming waits on localhost:7700
```

In the backend's `.env.local`: `VOICE_AGENT_SANDBOX_URL=http://localhost:7700` and
`LOCAL_DISABLE_CALL_E2EE=true`, then restart it. Start a call and add Ming from the People panel.

## In the cluster (Claw's Kata)

Set on the backend: `KATA_ROUTER_URL` (and `KATA_NAMESPACE` / `VOICE_AGENT_KATA_TEMPLATE` if not
Claw's defaults), `MING_HOST`, a kubeconfig or service account allowed to create `SandboxClaim`s,
and `VOICE_AGENT_DIR` pointing at this folder's `agent/` in the backend image. The sandbox needs to
reach LiveKit, the Ming server and the npm registry.

## Known gaps

- **Encrypted calls**: Ming doesn't get the call key yet, so calls must be created unencrypted
  (`LOCAL_DISABLE_CALL_E2EE=true`, ignored in production).
- One Ming per backend process locally; a Kata sandbox per call in the cluster.
- Google shows bots a captcha, so search uses DuckDuckGo.
