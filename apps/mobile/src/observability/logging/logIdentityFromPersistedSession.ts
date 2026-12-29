export type PersistedLogIdentity = Readonly<{
  userId: string;
  workspaceId?: string;
}>;

/**
 * Builds logger identity from the persisted MMKV session. Headless Android
 * FCM emits before AuthContext mounts, so the identity must come from this cache.
 */
export function logIdentityFromPersistedSession(
  userId: string | null,
  userCacheJson: string | null,
): PersistedLogIdentity | null {
  const trimmedUserId = userId?.trim() ?? '';
  if (!trimmedUserId || !userCacheJson) {
    return null;
  }

  try {
    const parsed = JSON.parse(userCacheJson) as Partial<{
      user_id: string;
      workspaceId: string;
    }>;

    if (parsed.user_id !== trimmedUserId) {
      return null;
    }

    const workspaceId = typeof parsed.workspaceId === 'string' ? parsed.workspaceId.trim() : '';

    return {
      userId: trimmedUserId,
      ...(workspaceId ? { workspaceId } : {}),
    };
  } catch {
    return null;
  }
}
