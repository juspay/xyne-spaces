import type { AuthenticatedUser } from '@/types/express';

/**
 * The `req.user` of an admitted member: their user row and org role, in the workspace and as the
 * member the token names. Each login adds what only it knows (the session's `sid`, `wsa`, expiry).
 */
export function requestUser(
  user: {
    id: string;
    providerUserId: string;
    email: string;
    name: string;
    displayName: string | null;
    role: string;
    authProvider: string;
  },
  orgRole: string,
  at: { workspaceId: string; memberId: string },
): AuthenticatedUser {
  return {
    id: user.id,
    googleId: user.providerUserId,
    email: user.email,
    name: user.name,
    displayName: user.displayName,
    workspaceId: at.workspaceId,
    role: user.role,
    orgRole,
    memberId: at.memberId,
    authProvider: user.authProvider,
  };
}
