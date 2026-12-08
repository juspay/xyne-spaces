// Every setting comes from the environment (see ../../.env.example).
const env = (key: string, fallback = ''): string => process.env[key] || fallback;

export const CFG = {
  port: Number(env('CONTROL_PORT', '7700')),
  host: env('CONTROL_HOST', '127.0.0.1'),
  joinFile: env('JOIN_FILE'),                        // set in a Kata sandbox: the call to join at startup
  mingHost: env('MING_HOST'),                        // the Ming server, host:port with no scheme
  mingModel: env('MING_MODEL', 'Ming-3.0-audio-flash-NVFP4'),
  voice: env('MING_VOICE') || null,
  silenceMs: Number(env('SILENCE_MS', '700')),       // a pause this long ends a speaker's turn
  chrome: env('CHROME_PATH', process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/chromium'),
  openUrl: env('OPEN_URL', 'https://duckduckgo.com'),
};

// Control characters (newlines included) are replaced, so text from outside (requests, the call,
// web pages) can't forge log lines.
export const log = (...args: unknown[]): void => console.log(new Date().toISOString().slice(11, 23),
  ...args.map((a) => (typeof a === 'string' ? a.replace(/[\u0000-\u001f\u007f]+/g, ' ') : a)));
