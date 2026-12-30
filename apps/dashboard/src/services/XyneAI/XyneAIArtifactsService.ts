import { hasAnyMarker } from '../../../../../packages/xyne-claw-shared/src/text-refs';
import { apiInstance } from '../clients/apiClient';
import { openClawRuns } from '../claw/clawRequest';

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
  hasThumbnail?: boolean;
  favicon?: string | null;
  /** A canvas or link title is sealed: opened with `agentSlug`, or still a marker when it can't be. */
  title: string;
  /** The agent its sealed title opens with; null when this user can't open it. */
  agentSlug?: string | null;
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

export interface ConversationArtifactsList {
  artifacts: ConversationArtifact[];
}

interface ListResponse {
  success: boolean;
  artifacts: ConversationArtifact[];
}

interface SingleResponse {
  success: boolean;
  artifact: ConversationArtifact;
}

/** An artifact's title as shown: one this browser couldn't open stays a marker. */
export const artifactTitle = (artifact: Pick<ConversationArtifact, 'title'>): string =>
  hasAnyMarker(artifact.title) ? 'Encrypted title' : artifact.title;

async function openedArtifact(
  artifact: ConversationArtifact | undefined,
): Promise<ConversationArtifact | null> {
  return artifact ? (await openClawRuns([artifact]))[0]! : null;
}

export async function listConversationArtifacts(
  conversationId: string,
): Promise<ConversationArtifactsList> {
  const response = await apiInstance.get<ListResponse>(
    `/xyne-ai/v2/conversations/${encodeURIComponent(conversationId)}/artifacts`,
  );
  return { artifacts: await openClawRuns(response.data?.artifacts ?? []) };
}

export async function getConversationArtifact(
  artifactId: string,
): Promise<ConversationArtifact | null> {
  const response = await apiInstance.get<SingleResponse>(
    `/xyne-ai/v2/artifacts/${encodeURIComponent(artifactId)}`,
  );
  return openedArtifact(response.data?.artifact);
}

export async function patchConversationArtifact(
  artifactId: string,
  patch: ConversationArtifactPatch,
): Promise<ConversationArtifact | null> {
  const response = await apiInstance.patch<SingleResponse>(
    `/xyne-ai/v2/artifacts/${encodeURIComponent(artifactId)}`,
    patch,
  );
  return openedArtifact(response.data?.artifact);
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
  /** Where the sealed body and quote open: the artifact's agent and conversation. */
  agentSlug?: string | null;
  conversationId?: string;
}

export async function listArtifactComments(artifactId: string): Promise<ArtifactCommentRow[]> {
  const response = await apiInstance.get<{ comments?: ArtifactCommentRow[] }>(
    `/xyne-ai/v2/artifacts/${encodeURIComponent(artifactId)}/comments`,
  );
  return openClawRuns(response.data?.comments ?? []);
}

export async function addArtifactComment(
  artifactId: string,
  payload: { body: string; anchor?: ArtifactCommentAnchor },
): Promise<ArtifactCommentRow | null> {
  const response = await apiInstance.post<{ comment?: ArtifactCommentRow }>(
    `/xyne-ai/v2/artifacts/${encodeURIComponent(artifactId)}/comments`,
    payload,
  );
  const comment = response.data?.comment;
  return comment ? (await openClawRuns([comment]))[0]! : null;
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
