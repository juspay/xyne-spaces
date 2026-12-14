import { createOAuthStateService } from '../shared/oauthStateService';

export interface LinkedInOAuthState {
  purpose: 'linkedin_desk_setup';
  mode?: 'reconnect' | 'add-page';
  userId: string;
  workspaceId: string;
  channelId?: string;
  channelName: string;
  projectId: string;
  boardId?: string;
  assigneeUserGroupId?: string;
  visibility: 'PUBLIC' | 'PRIVATE';
  platform: 'web' | 'electron';
  /** The callback must send the exact redirect_uri used at authorize. */
  redirectUri: string;
  codeVerifier: string;
  createdAt: number;
  // Set on reconnect: the ExternalSource.id being reconnected and the organization URN it must match.
  sourceId?: string;
  expectedOrganizationUrn?: string;
}

export const linkedInOAuthStateService = createOAuthStateService<LinkedInOAuthState>({
  prefix: 'social-media:linkedin:oauth:',
  purpose: 'linkedin_desk_setup',
  validate: (state) =>
    (state.mode === undefined || state.mode === 'reconnect' || state.mode === 'add-page') &&
    !!state.userId &&
    !!state.workspaceId &&
    (state.mode === undefined || !!state.channelId) &&
    (state.mode !== 'reconnect' || (!!state.sourceId && !!state.expectedOrganizationUrn)) &&
    !!state.channelName &&
    !!state.projectId &&
    !!state.redirectUri &&
    (state.visibility === 'PUBLIC' || state.visibility === 'PRIVATE') &&
    (state.platform === 'web' || state.platform === 'electron'),
});
