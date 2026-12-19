import type { ConversationArtifact } from '../services/XyneAI/XyneAIArtifactsService';

export type LiveArtifactKind = 'LESSON' | 'REVIEW_ROOM' | 'DESIGN_HTML';

export interface LiveArtifactLink {
  kind: LiveArtifactKind;
  refId: string;
}

const LIVE_KINDS: readonly string[] = ['LESSON', 'REVIEW_ROOM', 'DESIGN_HTML'];
const MAX_LINKS = 20;

const isLiveKind = (value: unknown): value is LiveArtifactKind =>
  typeof value === 'string' && LIVE_KINDS.includes(value);

export function liveArtifactsByFileName(metadata: unknown): ReadonlyMap<string, LiveArtifactLink> {
  const byName = new Map<string, LiveArtifactLink>();
  if (typeof metadata !== 'object' || metadata === null) return byName;
  const links = (metadata as { clawArtifacts?: unknown }).clawArtifacts;
  if (!Array.isArray(links)) return byName;
  links.slice(0, MAX_LINKS).forEach(entry => {
    if (typeof entry !== 'object' || entry === null) return;
    const { fileName, kind, refId } = entry as Record<string, unknown>;
    if (typeof fileName !== 'string' || !fileName) return;
    if (typeof refId !== 'string' || !refId || !isLiveKind(kind)) return;
    byName.set(fileName, { kind, refId });
  });
  return byName;
}

export function findLiveArtifact(
  artifacts: readonly ConversationArtifact[],
  link: LiveArtifactLink,
): ConversationArtifact | undefined {
  return artifacts.find(
    artifact =>
      artifact.kind === link.kind &&
      (artifact.refId === link.refId || artifact.latestVersionRef === link.refId),
  );
}
