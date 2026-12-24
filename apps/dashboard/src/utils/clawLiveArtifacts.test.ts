import { describe, expect, it } from 'vitest';
import type { ConversationArtifact } from '../services/XyneAI/XyneAIArtifactsService';
import {
  findLiveArtifact,
  liveArtifactsByFileName,
  threadAppsByFileName,
} from './clawLiveArtifacts';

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

describe('threadAppsByFileName', () => {
  it('reads the app build the agent put on its post', () => {
    const apps = threadAppsByFileName({
      clawArtifacts: [
        { fileName: 'page.html', kind: 'DESIGN_HTML', refId: 'share-1' },
        {
          fileName: 'artifact.json',
          kind: 'REACT_APP',
          refId: 'app-1',
          versionId: 'ver-2',
          versionNumber: 2,
          title: ' Tiny To-Do ',
        },
      ],
    });
    expect([...apps.keys()]).toEqual(['artifact.json']);
    expect(apps.get('artifact.json')).toEqual({
      appId: 'app-1',
      versionId: 'ver-2',
      versionNumber: 2,
      title: 'Tiny To-Do',
    });
  });

  it('still routes an app file to its app in the panel', () => {
    const links = liveArtifactsByFileName({
      clawArtifacts: [
        {
          fileName: 'artifact.json',
          kind: 'REACT_APP',
          refId: 'app-1',
          versionId: 'v',
          versionNumber: 1,
        },
      ],
    });
    expect(links.get('artifact.json')).toEqual({ kind: 'REACT_APP', refId: 'app-1' });
  });

  it('ignores an app link without a usable version', () => {
    const apps = threadAppsByFileName({
      clawArtifacts: [
        { fileName: 'a.json', kind: 'REACT_APP', refId: 'app-1', versionId: 'v', versionNumber: 0 },
        { fileName: 'b.json', kind: 'REACT_APP', refId: 'app-1', versionNumber: 1 },
        { fileName: 'c.json', kind: 'REACT_APP', refId: '', versionId: 'v', versionNumber: 1 },
        {
          fileName: 'd.json',
          kind: 'REACT_APP',
          refId: 'app-1',
          versionId: 'v',
          versionNumber: 1.5,
        },
      ],
    });
    expect(apps.size).toBe(0);
    expect(
      threadAppsByFileName({
        clawArtifacts: [
          {
            fileName: 'e.json',
            kind: 'REACT_APP',
            refId: 'app-1',
            versionId: 'v',
            versionNumber: 3,
          },
        ],
      }).get('e.json')?.title,
    ).toBeNull();
  });
});
