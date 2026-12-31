/**
 * Whether a call participant is a guest admitted from the lobby under a name they typed. The
 * server sets `{"isExternal": true}` in the guest's LiveKit metadata when it issues the token,
 * so the name alone can't pass a guest off as a teammate.
 */
export function isGuestParticipantMetadata(metadata: string | undefined | null): boolean {
  if (!metadata) return false;
  try {
    const parsed: unknown = JSON.parse(metadata);
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      (parsed as { isExternal?: unknown }).isExternal === true
    );
  } catch {
    return false;
  }
}
