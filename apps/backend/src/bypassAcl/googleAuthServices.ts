import { authCallbackInScope } from '@/integrations/routes/google-auth';
import { inWorkspace } from './base';

// The Google integration OAuth callback's scope. Its own file: integrations/routes/google-auth.ts
// imports framework/api.ts, so keeping it in serviceLayerServices.ts (imported by core services)
// made an import cycle at startup.

/**
 * Relocated from integrations/routes/google-auth.ts's authCallback. Runs the OAuth callback in the
 * workspace, and as the user, that started the authorization (both stored in the OAuth state);
 * with no scope it runs unscoped (it can only answer with an error).
 */
export function runGoogleAuthCallbackInWorkspace(
  scope: { userId: string; workspaceId: string } | null,
  input: Parameters<typeof authCallbackInScope>[0],
  reply: Parameters<typeof authCallbackInScope>[1],
) {
  return inWorkspace(
    ['ExternalSource', 'Channel', 'User', 'ChannelParticipant'],
    'google integration oauth callback: connect the account, in the workspace that started it',
    scope,
    async () => await authCallbackInScope(input, reply),
  );
}
