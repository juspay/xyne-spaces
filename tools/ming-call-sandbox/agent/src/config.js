// Every setting comes from the environment (see ../../.env.example).
const env = (key, fallback) => process.env[key] ?? fallback;

export const CFG = {
  // The call. Ming joins as a LiveKit agent participant with a token it mints from the LiveKit
  // keys (the local dev server's by default), so it needs no Xyne account.
  livekitUrl: env('LIVEKIT_URL', 'ws://localhost:7880'),
  livekitKey: env('LIVEKIT_API_KEY', 'localdevkey'),
  livekitSecret: env('LIVEKIT_API_SECRET', 'localdevsecret'),
  identity: env('AGENT_IDENTITY', 'agent-voice-ming'),   // agent-*: the backend treats it as an agent; agent-voice-*: the dashboard shows its tile
  displayName: env('AGENT_NAME', 'Ming'),
  callUrl: env('CALL_URL', ''),                      // join this call at startup (otherwise wait for POST /join)
  shareFps: Number(env('SHARE_FPS', '10')),          // frames per second of the screen share

  // Ming server (Ming-3.0-audio-flash on vLLM-Omni): host:port, no scheme
  mingHost: env('MING_HOST', ''),
  mingModel: env('MING_MODEL', 'Ming-3.0-audio-flash-NVFP4'),
  voice: env('MING_VOICE', '') || null,             // null = the server's default voice
  silenceMs: Number(env('SILENCE_MS', '700')),      // pause that ends a speaker's turn

  // Browsing
  openUrl: env('OPEN_URL', 'https://news.ycombinator.com'),   // shown when screen sharing starts with nothing open
  searchEngine: env('SEARCH_ENGINE', 'duckduckgo'),           // duckduckgo | bing | google (google shows a captcha to bots)

  // Sandbox
  controlPort: Number(env('CONTROL_PORT', '7700')),
  controlHost: env('CONTROL_HOST', '127.0.0.1'),     // 0.0.0.0 when reached through a pod's port (Kata)
  screenW: Number(env('SCREEN_W', '1440')),
  screenH: Number(env('SCREEN_H', '900')),
};
