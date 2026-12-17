import { apiInstance } from '../clients/apiClient';

export type ConversationArtifactKind =
  | 'CANVAS'
  | 'REACT_APP'
  | 'DESIGN_HTML'
  | 'FILE'
  | 'DIFF'
  | 'PREVIEW'
  | 'SPEC'
  | 'LINK'
  | 'PAGE'
  | 'REVIEW_ROOM'
  | 'LESSON'
  | 'UPLOAD';

export type ArtifactRefService = 'SPACES' | 'CLAW' | 'EXTERNAL';

export type ConversationArtifactStatus = 'ACTIVE' | 'STALE' | 'DELETED';

export interface ConversationArtifactOpenRef {
  kind: ConversationArtifactKind;
  service: ArtifactRefService;
  refId: string;
  url?: string | null;
  versionRef?: string | null;
}

export interface ConversationArtifactApp {
  appId: string;
  versionId: string | null;
  title: string | null;
}

export interface ConversationArtifact {
  id: string;
  conversationId: string;
  messageId?: string | null;
  runId?: string | null;
  kind: ConversationArtifactKind;
  refService: ArtifactRefService;
  refId: string;
  url?: string | null;
  provider?: string | null;
  latestVersionRef?: string | null;
  mimeType?: string | null;
  size?: number | null;
  title: string;
  status: ConversationArtifactStatus;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  openRef: ConversationArtifactOpenRef;
  app?: ConversationArtifactApp;
}

export interface ConversationArtifactPatch {
  title?: string;
  pinned?: boolean;
  status?: ConversationArtifactStatus;
}

export type PanelFocus =
  | { artifactId: string; at: number }
  | { browser: true; at: number }
  | { panel: true; at: number };

export type PanelFocusTarget =
  | { artifact: ConversationArtifact }
  | { browser: true }
  | { panel: true };

export interface ThreadPreference {
  showChannelAgentThreads: boolean;
  at: number;
}

export type ThreadPreferenceListener = (preference: ThreadPreference) => void;

export type PanelFocusListener = (
  conversationId: string,
  target: PanelFocusTarget,
  at: number,
) => void;

interface ListResponse {
  success: boolean;
  artifacts: ConversationArtifact[];
  focus?: PanelFocus;
  preference?: ThreadPreference;
}

const panelFocusListeners = new Set<PanelFocusListener>();
const threadPreferenceListeners = new Set<ThreadPreferenceListener>();

export function subscribeToThreadPreference(listener: ThreadPreferenceListener): () => void {
  threadPreferenceListeners.add(listener);
  return () => {
    threadPreferenceListeners.delete(listener);
  };
}

function reportThreadPreference(preference: ThreadPreference | undefined): void {
  if (
    !preference ||
    typeof preference.showChannelAgentThreads !== 'boolean' ||
    typeof preference.at !== 'number'
  ) {
    return;
  }
  for (const listener of threadPreferenceListeners) {
    listener(preference);
  }
}

export function subscribeToPanelFocus(listener: PanelFocusListener): () => void {
  panelFocusListeners.add(listener);
  return () => {
    panelFocusListeners.delete(listener);
  };
}

function panelFocusTarget(
  artifacts: readonly ConversationArtifact[],
  focus: PanelFocus | undefined,
): PanelFocusTarget | null {
  if (!focus || typeof focus.at !== 'number') {
    return null;
  }
  if ('browser' in focus) {
    return focus.browser === true ? { browser: true } : null;
  }
  if ('panel' in focus) {
    return focus.panel === true ? { panel: true } : null;
  }
  const artifact = artifacts.find(item => item.id === focus.artifactId);
  return artifact ? { artifact } : null;
}

function reportPanelFocus(
  conversationId: string,
  artifacts: readonly ConversationArtifact[],
  focus: PanelFocus | undefined,
): void {
  const target = panelFocusTarget(artifacts, focus);
  if (!focus || !target) {
    return;
  }
  for (const listener of panelFocusListeners) {
    listener(conversationId, target, focus.at);
  }
}

interface SingleResponse {
  success: boolean;
  artifact: ConversationArtifact;
}

export async function listConversationArtifacts(
  conversationId: string,
): Promise<ConversationArtifact[]> {
  const response = await apiInstance.get<ListResponse>(
    `/xyne-ai/v2/conversations/${encodeURIComponent(conversationId)}/artifacts`,
  );
  const artifacts = response.data?.artifacts ?? [];
  reportPanelFocus(conversationId, artifacts, response.data?.focus);
  reportThreadPreference(response.data?.preference);
  return artifacts;
}

export async function getConversationArtifact(
  artifactId: string,
): Promise<ConversationArtifact | null> {
  const response = await apiInstance.get<SingleResponse>(
    `/xyne-ai/v2/artifacts/${encodeURIComponent(artifactId)}`,
  );
  return response.data?.artifact ?? null;
}

export async function patchConversationArtifact(
  artifactId: string,
  patch: ConversationArtifactPatch,
): Promise<ConversationArtifact | null> {
  const response = await apiInstance.patch<SingleResponse>(
    `/xyne-ai/v2/artifacts/${encodeURIComponent(artifactId)}`,
    patch,
  );
  return response.data?.artifact ?? null;
}

export const conversationArtifactsQueryKey = (conversationId: string): [string, string] => [
  'conversation-artifacts',
  conversationId,
];

export interface ArtifactCommentAnchor {
  quote: string;
  selector?: string;
  line?: number;
  offset?: number;
}

export interface ArtifactCommentRow {
  id: string;
  itemId: string;
  body: string;
  author: { id: string; name: string };
  createdAt: string;
  anchor?: ArtifactCommentAnchor;
  resolved?: boolean;
  byAgent?: boolean;
}

export async function listArtifactComments(artifactId: string): Promise<ArtifactCommentRow[]> {
  const response = await apiInstance.get<{ comments?: ArtifactCommentRow[] }>(
    `/xyne-ai/v2/artifacts/${encodeURIComponent(artifactId)}/comments`,
  );
  return response.data?.comments ?? [];
}

export async function addArtifactComment(
  artifactId: string,
  payload: { body: string; anchor?: ArtifactCommentAnchor },
): Promise<ArtifactCommentRow | null> {
  const response = await apiInstance.post<{ comment?: ArtifactCommentRow }>(
    `/xyne-ai/v2/artifacts/${encodeURIComponent(artifactId)}/comments`,
    payload,
  );
  return response.data?.comment ?? null;
}

export async function resolveArtifactComment(
  artifactId: string,
  commentId: string,
  resolved: boolean,
): Promise<void> {
  await apiInstance.patch(
    `/xyne-ai/v2/artifacts/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(commentId)}`,
    { resolved },
  );
}
