import { createOAuthStateService } from '../shared/oauthStateService';

export interface ZernioConnectState {
  purpose: 'zernio_meta_connect';
  provider: 'facebook' | 'instagram';
  /** undefined: new desk; 'add': another account on channelId; 'reconnect': sourceId on channelId. */
  mode?: 'add' | 'reconnect';
  userId: string;
  workspaceId: string;
  profileId: string;
  channelId?: string;
  channelName: string;
  projectId: string;
  boardId?: string;
  assigneeUserGroupId?: string;
  visibility: 'PUBLIC' | 'PRIVATE';
  platform: 'web' | 'electron';
  codeVerifier: string;
  createdAt: number;
  sourceId?: string;
  /** Page id / Instagram user id the reconnect must come back with. */
  expectedPlatformId?: string;
}

export const zernioConnectStateService = createOAuthStateService<ZernioConnectState>({
  prefix: 'social-media:zernio:connect:',
  purpose: 'zernio_meta_connect',
  // Zernio's connect can include a Page/account picker, so allow longer than the 10 min default.
  ttlSeconds: 30 * 60,
  validate: (state) =>
    (state.provider === 'facebook' || state.provider === 'instagram') &&
    (state.mode === undefined || state.mode === 'add' || state.mode === 'reconnect') &&
    !!state.userId &&
    !!state.workspaceId &&
    !!state.profileId &&
    (state.mode === undefined || !!state.channelId) &&
    (state.mode !== 'reconnect' || (!!state.sourceId && !!state.expectedPlatformId)) &&
    !!state.channelName &&
    !!state.projectId &&
    (state.visibility === 'PUBLIC' || state.visibility === 'PRIVATE') &&
    (state.platform === 'web' || state.platform === 'electron'),
});
