import { describe, expect, it } from 'vitest';
import type { ConversationArtifact } from '../services/XyneAI/XyneAIArtifactsService';
import { findLiveArtifact, liveArtifactsByFileName } from './clawLiveArtifacts';

const artifact = (overrides: Partial<ConversationArtifact>): ConversationArtifact =>
  ({
    id: 'art-1',
    kind: 'LESSON',
    refId: 'claw-att-1',
    latestVersionRef: 'claw-att-1',
    ...overrides,
  }) as ConversationArtifact;

describe('liveArtifactsByFileName', () => {
  it('reads the live artifact links the agent put on its post', () => {
    const links = liveArtifactsByFileName({
      contentFormat: 'markdown',
      clawArtifacts: [
        { fileName: 'ssrf.html', kind: 'LESSON', refId: 'claw-att-1' },
        { fileName: 'page.html', kind: 'DESIGN_HTML', refId: 'share-1' },
      ],
    });
    expect(links.get('ssrf.html')).toEqual({ kind: 'LESSON', refId: 'claw-att-1' });
    expect(links.get('page.html')).toEqual({ kind: 'DESIGN_HTML', refId: 'share-1' });
  });

  it('ignores older posts and anything malformed', () => {
    expect(liveArtifactsByFileName(null).size).toBe(0);
    expect(liveArtifactsByFileName({ contentFormat: 'markdown' }).size).toBe(0);
    expect(liveArtifactsByFileName({ clawArtifacts: 'x' }).size).toBe(0);
    const links = liveArtifactsByFileName({
      clawArtifacts: [
        { fileName: 'a.html', kind: 'FILE', refId: 'x' },
        { fileName: '', kind: 'LESSON', refId: 'x' },
        { fileName: 'b.html', kind: 'LESSON', refId: 7 },
        null,
      ],
    });
    expect(links.size).toBe(0);
  });
});

describe('findLiveArtifact', () => {
  it('finds a lesson or review room by its file and a design by its share', () => {
    const lesson = artifact({});
    const design = artifact({
      id: 'art-2',
      kind: 'DESIGN_HTML',
      refId: 'share-1',
      latestVersionRef: 'claw-att-9',
    });
    expect(findLiveArtifact([lesson, design], { kind: 'LESSON', refId: 'claw-att-1' })).toBe(
      lesson,
    );
    expect(findLiveArtifact([lesson, design], { kind: 'DESIGN_HTML', refId: 'share-1' })).toBe(
      design,
    );
  });

  it('finds nothing when the kind differs or the artifact is not visible', () => {
    expect(findLiveArtifact([artifact({})], { kind: 'REVIEW_ROOM', refId: 'claw-att-1' })).toBe(
      undefined,
    );
    expect(findLiveArtifact([], { kind: 'LESSON', refId: 'claw-att-1' })).toBe(undefined);
  });
});
