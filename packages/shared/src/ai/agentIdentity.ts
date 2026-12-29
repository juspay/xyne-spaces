/**
 * Voice agents (e.g. Xyne Colleague) join calls as `agent-voice-*`: agents like any other (no
 * user row, never a human), but not the call's transcription agent, so they never count towards
 * its dispatch status, presence checks or redispatch, and their tile always shows.
 */
export function isVoiceAgentIdentity(identity: string): boolean {
  return identity.startsWith('agent-voice-');
}

/**
 * The Xyne Colleague's own identities (apps/call-agent-backend `colleague.IdentityPrefix`):
 * a voice agent, told apart from every other one (the Python Xyne Colleague joins as
 * `agent-voice-colleague-*`), so only its own jobs count for its dispatch, presence and redispatch.
 */
export const XYNE_COLLEAGUE_IDENTITY_PREFIX = 'agent-voice-xyne-colleague-';

export function isXyneColleagueIdentity(identity: string): boolean {
  return identity.startsWith(XYNE_COLLEAGUE_IDENTITY_PREFIX);
}
