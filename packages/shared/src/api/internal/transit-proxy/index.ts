import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── The Xyne transit proxy's own routes (/internal/transit-proxy/...). Infra lets only the ─────
// ─── proxies reach them (Istio AuthorizationPolicy); they must never be routed from the edge. ──

/** `/internal/transit-proxy`: the proxy's token pre-check and manifest relay. Key order is the mount order. */
export const transitProxy = route('/transit-proxy', {
  /** The bot's own app token, verified as every app route does: who it is for. */
  verifyToken: {
    method: 'POST',
    path: '/verify-token',
    response: z.object({
      appId: z.string().optional(),
      installedAppId: z.string().optional(),
      userId: z.string().optional(),
      workspaceId: z.string().optional(),
    }),
  },
  /**
   * The client manifest for `tag`, encrypted by the encryption service to the proxy named by
   * `x-xyne-transit-proxy` (the controller checks the header and the query itself).
   */
  clientManifest: {
    method: 'GET',
    path: '/client-manifest',
    query: z.object({ tag: z.unknown().optional() }),
    response: z.object({ clientManifest: z.string() }),
  },
});
