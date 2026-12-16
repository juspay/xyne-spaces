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
    const unregisterHost = mode.registerArtifactPanelHost();
    const older = vi.fn(() => true);
    const newer = vi.fn(() => true);
    const unregisterOlder = mode.registerArtifactLinkOpener(older);
    const unregisterNewer = mode.registerArtifactLinkOpener(newer);

    expect(mode.openUrlInArtifactPanel('https://example.com/')).toBe(true);
    expect(newer).toHaveBeenCalledWith('https://example.com/');
    expect(older).not.toHaveBeenCalled();

    unregisterNewer();
    unregisterOlder();
    unregisterHost();
  });

  it('passes the link on when the newest opener declines it', async () => {
    const mode = await import('./artifactOpenMode');
    const unregisterHost = mode.registerArtifactPanelHost();
    const older = vi.fn(() => true);
    const unregisterOlder = mode.registerArtifactLinkOpener(older);
    const unregisterNewer = mode.registerArtifactLinkOpener(() => false);

    expect(mode.openUrlInArtifactPanel('https://example.com/')).toBe(true);
    expect(older).toHaveBeenCalledWith('https://example.com/');

    unregisterNewer();
    unregisterOlder();
    unregisterHost();
  });

  it('falls back to the older opener once the newer one is removed', async () => {
    const mode = await import('./artifactOpenMode');
    const unregisterHost = mode.registerArtifactPanelHost();
    const older = vi.fn(() => true);
    const newer = vi.fn(() => true);
    const unregisterOlder = mode.registerArtifactLinkOpener(older);
    const unregisterNewer = mode.registerArtifactLinkOpener(newer);
    unregisterNewer();

    mode.openUrlInArtifactPanel('https://example.com/');
    expect(older).toHaveBeenCalledTimes(1);
    expect(newer).not.toHaveBeenCalled();

    unregisterOlder();
    unregisterHost();
  });

  it('takes nothing when no opener accepts the link', async () => {
    const mode = await import('./artifactOpenMode');
    const unregisterHost = mode.registerArtifactPanelHost();
    const unregister = mode.registerArtifactLinkOpener(() => false);

    expect(mode.openUrlInArtifactPanel('https://example.com/')).toBe(false);

    unregister();
    unregisterHost();
  });
});
