import { isAccessToken, verifyScopeToken } from '@/services/encryption/scopeToken';
import { jwtService } from '@/services/jwtService';
import { parseParent, type Parent } from '@/services/scopeParent';

/** What a checked `x-scope-token` says: the workspace (or org) the work is in, and the record it is for. */
export type ForwardedClaims = { wid?: string; oid?: string; parent?: Parent };

/**
 * The claims of a token sent in `x-scope-token`, once it checks out; null otherwise. Either a scope token this
 * backend signed (signature and `typ`, naming a well-formed parent), or a user's unexpired access token signed with
 * the token key (HS256 access tokens are not taken here). Where neither key is set, nothing checks out.
 */
export function verifyForwardedToken(token: string): ForwardedClaims | null {
  if (isAccessToken(token)) {
    if (jwtService.isLegacyAccessToken(token)) return null;
    try {
      const payload = jwtService.verifyToken(token);
      return typeof payload.workspaceId === 'string' && payload.workspaceId ? { wid: payload.workspaceId } : {};
    } catch {
      return null;
    }
  }
  const claims = verifyScopeToken(token);
  const parent = claims && parseParent(claims.parent);
  if (!claims || !parent) return null;
  return { wid: claims.wid, oid: claims.oid, parent };
}
