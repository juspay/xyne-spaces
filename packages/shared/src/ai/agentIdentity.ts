/**
 * Voice agents (e.g. Xyne Colleague) join calls as `agent-voice-*`: agents like any other (no
 * user row, never a human), but not the call's transcription agent, so they never count towards
 * its dispatch status, presence checks or redispatch, and their tile always shows.
 */
export function isVoiceAgentIdentity(identity: string): boolean {
  return identity.startsWith('agent-voice-');
}
