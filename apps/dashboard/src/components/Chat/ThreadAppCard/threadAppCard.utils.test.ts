import { describe, expect, it } from 'vitest';
import { ClawApiError } from '../../../services/claw/clawRequest';
import { threadAppCardState, threadAppMeta, type ThreadAppData } from './threadAppCard.utils';

const link = { appId: 'app-1', versionId: 'ver-2', versionNumber: 2, title: 'Board' };
const manifest = { title: 'Board' } as ThreadAppData['versions'][number]['manifest'];

const data = (
  app: Partial<ThreadAppData['app']>,
  versionIds: string[],
  pictured: string[] = [],
): ThreadAppData => ({
  app: {
    isOwner: true,
    visibility: 'PRIVATE',
    publishedVersionId: null,
    headVersionId: 'ver-2',
    pendingVersionId: null,
    ...app,
  } as ThreadAppData['app'],
  versions: versionIds.map((id, index) => ({
    id,
    versionNumber: index + 1,
    manifest,
    sizeBytes: 1,
    createdAt: '',
    hasPicture: pictured.includes(id),
  })),
});

describe('threadAppCardState', () => {
  it('is loading until the app answers', () => {
    expect(threadAppCardState(link, undefined, null)).toEqual({ kind: 'loading' });
  });

  it('is locked when the app is refused and failed on any other error', () => {
    expect(threadAppCardState(link, undefined, new ClawApiError(403, 'no')).kind).toBe('locked');
    expect(threadAppCardState(link, undefined, new ClawApiError(404, 'no')).kind).toBe('locked');
    expect(threadAppCardState(link, undefined, new ClawApiError(500, 'no')).kind).toBe('failed');
  });

  it('falls back to the head build when this one is not listed yet', () => {
    const state = threadAppCardState(link, data({ headVersionId: 'ver-1' }, ['ver-1']), null);
    expect(state).toMatchObject({
      kind: 'ready',
      openVersionId: 'ver-2',
      manifest,
      pictureVersionId: null,
      needsCapture: false,
    });
  });

  it('asks the owner for a picture of this version until one exists', () => {
    expect(threadAppCardState(link, data({}, ['ver-1', 'ver-2']), null)).toMatchObject({
      pictureVersionId: null,
      needsCapture: true,
    });
    expect(threadAppCardState(link, data({}, ['ver-1', 'ver-2'], ['ver-2']), null)).toMatchObject({
      pictureVersionId: 'ver-2',
      needsCapture: false,
    });
  });

  it('shows a teammate the published version’s picture and never asks them to capture', () => {
    const state = threadAppCardState(
      link,
      data(
        { isOwner: false, visibility: 'WORKSPACE', publishedVersionId: 'ver-1' },
        ['ver-1'],
        ['ver-1'],
      ),
      null,
    );
    expect(state).toMatchObject({
      openVersionId: 'ver-1',
      pictureVersionId: 'ver-1',
      needsCapture: false,
    });
    const bare = threadAppCardState(
      link,
      data({ isOwner: false, visibility: 'WORKSPACE', publishedVersionId: 'ver-1' }, ['ver-1']),
      null,
    );
    expect(bare).toMatchObject({ pictureVersionId: null, needsCapture: false });
  });

  it('locks a teammate out of an unpublished app even when it answers', () => {
    expect(threadAppCardState(link, data({ isOwner: false }, ['ver-2'], ['ver-2']), null)).toEqual({
      kind: 'locked',
    });
  });

  it('waits on the owner only for this pending version that is not head', () => {
    const pending = data({ pendingVersionId: 'ver-2', headVersionId: 'ver-1' }, ['ver-1', 'ver-2']);
    expect(threadAppCardState(link, pending, null)).toMatchObject({ waiting: true });
    const accepted = data({ pendingVersionId: 'ver-2', headVersionId: 'ver-2' }, ['ver-2']);
    expect(threadAppCardState(link, accepted, null)).toMatchObject({ waiting: false });
  });

  it('fails when no build of the app can be found', () => {
    expect(threadAppCardState(link, data({}, []), null).kind).toBe('failed');
  });

  it('counts an app as published only once a version is pinned', () => {
    const shared = threadAppCardState(
      link,
      data({ visibility: 'WORKSPACE' }, ['ver-1', 'ver-2']),
      null,
    );
    expect(threadAppMeta(link, shared)).toBe('App · Version 2');
    const pinned = threadAppCardState(
      link,
      data({ visibility: 'WORKSPACE', publishedVersionId: 'ver-2' }, ['ver-1', 'ver-2']),
      null,
    );
    expect(threadAppMeta(link, pinned)).toBe('Published · Version 2');
  });

  it('labels a teammate card with the published version it shows', () => {
    const teammate = threadAppCardState(
      link,
      data({ isOwner: false, visibility: 'WORKSPACE', publishedVersionId: 'ver-1' }, [
        'ver-1',
        'ver-2',
      ]),
      null,
    );
    expect(teammate).toMatchObject({ openVersionId: 'ver-1', versionNumber: 1 });
    expect(threadAppMeta(link, teammate)).toBe('Published · Version 1');
  });
});
