import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── Scope tokens (/internal/scope-token): `x-s2s-key` login. ─────────────────────────────────
// For the backend's workers, which hold no signing key. Refusals are `{ error }`: 400 for a parent
// that is not `kind:id` of a known kind, 403 for a token that is not a scope token this backend signed
// or a parent in another workspace than the token's. Every answer is `no-store`.

/** `/scope-token`. Key order is the mount order. */
export const scopeToken = route('/scope-token', {
  /**
   * A scope token for the child record `parent` (`kind:id`), derived from the running job's scope token
   * sent as `x-scope-token`: same workspace, org and `sub`, the new parent. The parent must be in the
   * token's workspace; when `gone` (a search index delete) its row may be missing, but one that still exists in
   * another workspace is refused. Never a workspace login (400).
   */
  derive: {
    method: 'POST',
    path: '/derive',
    body: z.object({ parent: z.string().min(3), gone: z.boolean().optional() }),
    response: z.object({ scopeToken: z.string() }),
  },
});
