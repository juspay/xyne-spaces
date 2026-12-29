import { api } from '@xyne/spec';
import { callController } from '@/controllers/callController';
import { controller } from '@/framework/api';
import { hasRequestUserToken } from '@/middleware/decryptionMiddleware';

// ─── Starting, joining and leaving a call (/calls/initiate, /calls/join, /calls/:callId/leave) ───
// Moved from routes/calls.ts. The SDK's /calls routes (api/sdk/direct.ts) run these through callTyped.
//
// Initiate and join answer the LiveKit token and, for an encrypted call, the call's media key:
// a derived key, or one the encryption service issued, which CallController encrypts to the
// session's transit key (the login of the request's access token, which the call to the encryption
// service carries as x-scope-token). The answer then carries `Cache-Control: no-store`, and
// goes through encryptResponseBodyMiddleware as every session answer does.

/** POST /calls/initiate: CallController.initiate. */
export const initiateCall = controller(api.calls.initiate, async ({ body, user, transitCaller }, reply) =>
  callController.initiate({ body, user, signedIn: !transitCaller.proxyClient && hasRequestUserToken() }, (name, value) => reply.header(name, value)),
);

/**
 * POST /calls/join: CallController.join. Workspace-scoped: the call link is the invitation, so
 * anyone in the call's workspace may join, invited or not. The per-user call ACL would hide an
 * uninvited call and answer 404; the handler checks the workspace itself.
 */
export const joinCall = controller(api.calls.join, { workspaceScoped: true }, async ({ body, user, transitCaller }, reply) =>
  callController.join({ body, user, signedIn: !transitCaller.proxyClient && hasRequestUserToken() }, (name, value) => reply.header(name, value)),
);

/** POST /calls/:callId/leave: the legacy leave answer (older app versions); the LiveKit webhook records the leave. */
export const leaveCall = controller(api.calls.call.leave, async () => callController.leave());
