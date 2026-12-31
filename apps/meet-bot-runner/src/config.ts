export interface RunnerConfig {
  /** Where the runner listens: every interface in the cluster, this machine only by default. */
  host: string;
  port: number;
  /** Playwright's own server, on a path only the borrower is told. */
  browserPort: number;
  /** The Meet relay's port: Chrome's proxy for Google's pages, on the relay that hears the meeting. */
  relayPort: number;
  /** Local runs only: Chrome may be borrowed without a relay, and then has this machine's network. */
  allowDirect: boolean;
  chromePath: string | undefined;
  /** Chrome's own sandbox. It loads Meet, a page we didn't write; off only on a laptop where it can't start. */
  chromeSandbox: boolean;
  muteAudio: boolean;
  /** No meeting has the browser longer than this, whatever its borrower does. */
  maxLeaseMs: number;
}

const YES = new Set(["1", "true", "yes", "on"]);
const NO = new Set(["0", "false", "no", "off"]);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): RunnerConfig {
  const int = (name: string, fallback: number): number => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    if (!/^[1-9]\d{0,8}$/.test(raw)) throw new Error(`${name} must be a positive integer`);
    return Number(raw);
  };
  // A word it doesn't know is refused: a typo must not turn a protection off.
  const bool = (name: string, fallback: boolean): boolean => {
    const raw = env[name]?.trim().toLowerCase();
    if (!raw) return fallback;
    if (!YES.has(raw) && !NO.has(raw)) throw new Error(`${name} must be true or false`);
    return YES.has(raw);
  };
  const config: RunnerConfig = {
    host: env.HOST?.trim() || "127.0.0.1",
    port: int("PORT", 3011),
    browserPort: int("BROWSER_PORT", 3012),
    relayPort: int("RELAY_PORT", 3024),
    allowDirect: bool("ALLOW_DIRECT", false),
    chromePath: env.CHROME_PATH?.trim() || undefined,
    chromeSandbox: bool("CHROME_SANDBOX", true),
    muteAudio: bool("MUTE_AUDIO", true),
    maxLeaseMs: int("MAX_LEASE_MINUTES", 270) * 60_000,
  };
  if (env.NODE_ENV === "production" && (!config.chromeSandbox || config.allowDirect)) {
    throw new Error("CHROME_SANDBOX=false and ALLOW_DIRECT=true are for local runs, not production");
  }
  return config;
}
