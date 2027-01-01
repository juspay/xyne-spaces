import jwt from 'jsonwebtoken';
import { config } from '@/config/env';
import { verifyHs256 } from '@/auth/core/verify';

/** The header an agent sends its session in, beside its API key. */
export const AGENT_SESSION_HEADER = 'x-agent-session';

/** The audience keeps these apart from the other tokens signed with the same secret. */
const CLAIMS = { issuer: 'xyne-scoped-token', audience: 'xyne-agent-session' };
/** Longer than any call: the agent reports the transcript after the call ends. */
const TTL_SECONDS = 48 * 60 * 60;

/** An agent job's proof that /session accepted its dispatch, for the call it was dispatched to. */
export function signAgentSession(session: { callId: string; dispatchId: string }): string {
  return jwt.sign(session, config.jwt.secret, { ...CLAIMS, algorithm: 'HS256', expiresIn: TTL_SECONDS });
}

/** Whether `token` is the session of an agent dispatched to `callId`. */
export function isAgentSessionFor(token: unknown, callId: string): boolean {
  if (typeof token !== 'string' || !token) return false;
  try {
    const session = verifyHs256(token, config.jwt.secret, CLAIMS);
    return typeof session === 'object' && session.callId === callId;
  } catch {
    return false;
  }
}
