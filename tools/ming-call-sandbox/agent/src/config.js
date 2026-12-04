// Every setting comes from the environment (see ../../.env.example).
const env = (key, fallback) => process.env[key] ?? fallback;

export const CFG = {
  // Xyne
  xyneUrl: env('XYNE_URL', 'http://localhost:5173'),
  email: env('BOT_EMAIL', 'ming-bot@xyne.ai'),
  password: env('BOT_PASSWORD', ''),
  callUrl: env('CALL_URL', ''),                    // join this call at startup (otherwise wait for POST /join)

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
