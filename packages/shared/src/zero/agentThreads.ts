export const CHANNEL_AGENT_THREADS_LIMIT = 20;
export const CHANNEL_AGENT_THREADS_SHOWN = 7;
export const CHANNEL_AGENT_THREADS_VISIBLE = 3;
export const CONVERSATION_TITLE_MAX_LENGTH = 80;
export const AGENT_THREADS_RECENT_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

export const agentThreadsSince = (now: number): number =>
  Math.floor(now / DAY_MS) * DAY_MS - AGENT_THREADS_RECENT_DAYS * DAY_MS;
