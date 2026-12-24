import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./electronApp', () => ({ isElectronApp: (): boolean => true }));

describe('artifact link openers', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('document', {
      body: { style: { pointerEvents: '' } },
      querySelector: (): null => null,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('gives the link to the newest opener first', async () => {
    const mode = await import('./artifactOpenMode');
    const older = vi.fn(() => true);
    const newer = vi.fn(() => true);
    const unregisterOlder = mode.registerArtifactLinkOpener(older);
    const unregisterNewer = mode.registerArtifactLinkOpener(newer);

    expect(mode.openUrlInArtifactPanel('https://example.com/')).toBe(true);
    expect(newer).toHaveBeenCalledWith('https://example.com/', null);
    expect(older).not.toHaveBeenCalled();

    unregisterNewer();
    unregisterOlder();
  });

  it('passes the link on when the newest opener declines it', async () => {
    const mode = await import('./artifactOpenMode');
    const older = vi.fn(() => true);
    const unregisterOlder = mode.registerArtifactLinkOpener(older);
    const unregisterNewer = mode.registerArtifactLinkOpener(() => false);

    expect(mode.openUrlInArtifactPanel('https://example.com/')).toBe(true);
    expect(older).toHaveBeenCalledWith('https://example.com/', null);

    unregisterNewer();
    unregisterOlder();
  });

  it('falls back to the older opener once the newer one is removed', async () => {
    const mode = await import('./artifactOpenMode');
    const older = vi.fn(() => true);
    const newer = vi.fn(() => true);
    const unregisterOlder = mode.registerArtifactLinkOpener(older);
    const unregisterNewer = mode.registerArtifactLinkOpener(newer);
    unregisterNewer();

    mode.openUrlInArtifactPanel('https://example.com/');
    expect(older).toHaveBeenCalledTimes(1);
    expect(newer).not.toHaveBeenCalled();

    unregisterOlder();
  });

  it('tells openers which pane the click came from', async () => {
    const handlers = new Map<string, (event: Event) => void>();
    vi.stubGlobal('document', {
      body: { style: { pointerEvents: '' } },
      querySelector: (): null => null,
      addEventListener: (type: string, handler: (event: Event) => void): void => {
        handlers.set(type, handler);
      },
    });
    const mode = await import('./artifactOpenMode');
    const opener = vi.fn(() => true);
    const unregister = mode.registerArtifactLinkOpener(opener);
    const clickIn = (source: string | null): void =>
      handlers.get('pointerdown')?.({
        target: {
          closest: () => (source === null ? null : { getAttribute: () => source }),
        },
      } as unknown as Event);

    clickIn('thread-1');
    mode.openUrlInArtifactPanel('https://example.com/a');
    clickIn('channel:c1');
    mode.openUrlInArtifactPanel('https://example.com/b');
    clickIn(null);
    mode.openUrlInArtifactPanel('https://example.com/c');

    expect(opener.mock.calls).toEqual([
      ['https://example.com/a', 'thread-1'],
      ['https://example.com/b', 'channel:c1'],
      ['https://example.com/c', null],
    ]);
    unregister();
  });

  it('takes no links when no opener is registered', async () => {
    const mode = await import('./artifactOpenMode');

    expect(mode.artifactPanelCanTakeLinks()).toBe(false);
    expect(mode.openUrlInArtifactPanel('https://example.com/')).toBe(false);
  });

  it('takes nothing when no opener accepts the link', async () => {
    const mode = await import('./artifactOpenMode');
    const unregister = mode.registerArtifactLinkOpener(() => false);

    expect(mode.openUrlInArtifactPanel('https://example.com/')).toBe(false);

    unregister();
  });
});
