import type { ConversationArtifact } from '../services/XyneAI/XyneAIArtifactsService';

export type LiveArtifactKind = 'LESSON' | 'REVIEW_ROOM' | 'DESIGN_HTML' | 'REACT_APP';

export interface LiveArtifactLink {
  kind: LiveArtifactKind;
  refId: string;
}

export interface ThreadAppLink {
  appId: string;
  versionId: string;
  versionNumber: number;
  title: string | null;
}

const LIVE_KINDS: readonly string[] = ['LESSON', 'REVIEW_ROOM', 'DESIGN_HTML', 'REACT_APP'];
const MAX_LINKS = 20;

const isLiveKind = (value: unknown): value is LiveArtifactKind =>
  typeof value === 'string' && LIVE_KINDS.includes(value);

const linkEntries = (metadata: unknown): unknown[] => {
  if (typeof metadata !== 'object' || metadata === null) return [];
  const links = (metadata as { clawArtifacts?: unknown }).clawArtifacts;
  return Array.isArray(links) ? links.slice(0, MAX_LINKS) : [];
};

export function liveArtifactsByFileName(metadata: unknown): ReadonlyMap<string, LiveArtifactLink> {
  const byName = new Map<string, LiveArtifactLink>();
  linkEntries(metadata).forEach(entry => {
    if (typeof entry !== 'object' || entry === null) return;
    const { fileName, kind, refId } = entry as Record<string, unknown>;
    if (typeof fileName !== 'string' || !fileName) return;
    if (typeof refId !== 'string' || !refId || !isLiveKind(kind)) return;
    byName.set(fileName, { kind, refId });
  });
  return byName;
}

export function threadAppsByFileName(metadata: unknown): ReadonlyMap<string, ThreadAppLink> {
  const byName = new Map<string, ThreadAppLink>();
  linkEntries(metadata).forEach(entry => {
    if (typeof entry !== 'object' || entry === null) return;
    const { fileName, kind, refId, versionId, versionNumber, title } = entry as Record<
      string,
      unknown
    >;
    if (kind !== 'REACT_APP' || typeof fileName !== 'string' || !fileName) return;
    if (typeof refId !== 'string' || !refId || typeof versionId !== 'string' || !versionId) return;
    if (
      typeof versionNumber !== 'number' ||
      !Number.isInteger(versionNumber) ||
      versionNumber < 1
    ) {
      return;
    }
    byName.set(fileName, {
      appId: refId,
      versionId,
      versionNumber,
      title: typeof title === 'string' && title.trim() ? title.trim() : null,
    });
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
