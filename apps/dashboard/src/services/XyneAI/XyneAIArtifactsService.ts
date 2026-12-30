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

export type PanelSection = 'changes' | 'previews' | 'artifacts' | 'files' | 'links';

const PANEL_SECTIONS: readonly string[] = ['changes', 'previews', 'artifacts', 'files', 'links'];

export type PanelTabCommand =
  | { home: true }
  | { newTab: true }
  | { section: PanelSection }
  | { closeTab: string };

export type PanelCommand = (
  | { artifactId: string }
  | { browser: true }
  | { panel: true }
  | { closePanel: true }
  | PanelTabCommand
) & { id: string; at: number };

export type PanelFocusTarget =
  | { artifact: ConversationArtifact }
  | { browser: true }
  | { panel: true }
  | { closePanel: true }
  | PanelTabCommand;

export interface ThreadPreference {
  showChannelAgentThreads: boolean;
  at: number;
}

export interface PanelFocusCommand {
  id: string;
  at: number;
  target: PanelFocusTarget;
}

export interface ConversationArtifactsList {
  artifacts: ConversationArtifact[];
  commands: PanelFocusCommand[];
  preference: ThreadPreference | null;
}

interface ListResponse {
  success: boolean;
  artifacts: ConversationArtifact[];
  commands?: PanelCommand[];
  preference?: ThreadPreference;
}

function threadPreferenceOf(preference: ThreadPreference | undefined): ThreadPreference | null {
  if (
    !preference ||
    typeof preference.showChannelAgentThreads !== 'boolean' ||
    typeof preference.at !== 'number'
  ) {
    return null;
  }
  return { showChannelAgentThreads: preference.showChannelAgentThreads, at: preference.at };
}

function panelFocusTarget(
  artifacts: readonly ConversationArtifact[],
  command: PanelCommand,
): PanelFocusTarget | null {
  if ('browser' in command) return command.browser === true ? { browser: true } : null;
  if ('panel' in command) return command.panel === true ? { panel: true } : null;
  if ('closePanel' in command) return command.closePanel === true ? { closePanel: true } : null;
  if ('home' in command) return command.home === true ? { home: true } : null;
  if ('newTab' in command) return command.newTab === true ? { newTab: true } : null;
  if ('section' in command) {
    return PANEL_SECTIONS.includes(command.section) ? { section: command.section } : null;
  }
  if ('closeTab' in command) {
    return typeof command.closeTab === 'string' ? { closeTab: command.closeTab } : null;
  }
  const artifact = artifacts.find(item => item.id === command.artifactId);
  return artifact ? { artifact } : null;
}

function panelFocusCommands(
  artifacts: readonly ConversationArtifact[],
  commands: PanelCommand[] | undefined,
): PanelFocusCommand[] {
  if (!Array.isArray(commands)) {
    return [];
  }
  const focus: PanelFocusCommand[] = [];
  for (const command of commands) {
    if (!command || typeof command.id !== 'string' || typeof command.at !== 'number') {
      continue;
    }
    const target = panelFocusTarget(artifacts, command);
    if (target) {
      focus.push({ id: command.id, at: command.at, target });
    }
  }
  return focus;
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
  const artifacts = await openClawRuns(response.data?.artifacts ?? []);
  return {
    artifacts,
    commands: panelFocusCommands(artifacts, response.data?.commands),
    preference: threadPreferenceOf(response.data?.preference),
  };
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
