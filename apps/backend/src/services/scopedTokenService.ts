import jwt from 'jsonwebtoken';
import { config } from '@/config/env';

/**
 * Short tokens this backend gives out and later takes back, each good for one purpose only: the
 * audience keeps them apart from each other and from session tokens, which have their own.
 */
const ISSUER = 'xyne-scoped-token';

/** An agent job's proof that /session accepted its dispatch, for the call it was dispatched to. */
const AGENT_SESSION = 'xyne-agent-session';
/** The result SAM posts for one Google Meet: where it goes, decided when we asked for it. */
const MEET_CALLBACK = 'xyne-meet-callback';

/** Longer than any call: the agent reports the transcript after the call ends. */
const AGENT_SESSION_TTL_SECONDS = 48 * 60 * 60;
/** A Meet link is often shared weeks before the meeting. */
export const MEET_CALLBACK_TTL_SECONDS = 90 * 24 * 60 * 60;

export type AgentDispatchRole = 'transcription' | 'voice-agent' | 'media';
export type AgentSession = { callId: string; dispatchId: string; role: AgentDispatchRole };
export type MeetCallbackState = { workspaceId: string; xyneTicketId: string; threadId: string; meetCode: string };

function sign(audience: string, claims: object, expiresIn: number): string {
  return jwt.sign(claims, config.jwt.secret, { algorithm: 'HS256', issuer: ISSUER, audience, expiresIn });
}

function verify<T>(audience: string, token: unknown): T | null {
  if (typeof token !== 'string' || !token) return null;
  try {
    return jwt.verify(token, config.jwt.secret, { algorithms: ['HS256'], issuer: ISSUER, audience }) as T;
  } catch {
    return null;
  }
}

export const signAgentSession = (session: AgentSession): string => sign(AGENT_SESSION, session, AGENT_SESSION_TTL_SECONDS);

/** Whether `token` is the session of an agent with one of `roles`, dispatched to `callId`. */
export function isAgentSessionFor(token: unknown, callId: string, roles: readonly AgentDispatchRole[]): boolean {
  const session = verify<AgentSession>(AGENT_SESSION, token);
  return session !== null && session.callId === callId && roles.includes(session.role);
}

export const signMeetCallback = (state: MeetCallbackState): string => sign(MEET_CALLBACK, state, MEET_CALLBACK_TTL_SECONDS);
export const verifyMeetCallback = (token: unknown): MeetCallbackState | null => verify<MeetCallbackState>(MEET_CALLBACK, token);

/** The header an agent sends its session in, beside its API key. */
export const AGENT_SESSION_HEADER = 'x-agent-session';
