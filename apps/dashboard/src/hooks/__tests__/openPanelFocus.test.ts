import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationArtifact } from '../../services/XyneAI/XyneAIArtifactsService';

const announce = vi.hoisted(() => vi.fn());

const announceBrowser = vi.hoisted(() => vi.fn());
const requestPanel = vi.hoisted(() => vi.fn());

vi.mock('../useThreadArtifactsPane', () => ({
  announceNewThreadArtifact: announce,
  announceThreadBrowser: announceBrowser,
  requestThreadPanel: requestPanel,
  setThreadArtifactCount: vi.fn(),
}));

vi.mock('../useShowChannelAgentThreads', () => ({ useShowChannelAgentThreads: vi.fn() }));

vi.mock('../../services/clients/apiClient', () => ({ apiInstance: { get: vi.fn() } }));

vi.mock('../../components/AIScreen/Workspace/useConversationArtifacts', () => ({
  useConversationArtifacts: vi.fn(),
}));

const { openPanelFocus, takeThreadPreference } = await import('../useThreadArtifacts');

const file = { id: 'file-1', kind: 'FILE', title: 'report.pdf' } as ConversationArtifact;

describe('openPanelFocus', () => {
  beforeEach(() => {
    announce.mockClear();
    announceBrowser.mockClear();
    requestPanel.mockClear();
  });

  it('opens a focus once, in its workspace tab', () => {
    expect(openPanelFocus('thread-a', { artifact: file }, 10)).toBe(true);
    expect(announce).toHaveBeenCalledWith('thread-a', 'file-1', expect.any(String));
    expect(openPanelFocus('thread-a', { artifact: file }, 10)).toBe(false);
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it('opens a newer focus again but never an older one', () => {
    openPanelFocus('thread-b', { artifact: file }, 10);
    expect(openPanelFocus('thread-b', { artifact: file }, 9)).toBe(false);
    expect(openPanelFocus('thread-b', { artifact: file }, 11)).toBe(true);
    expect(announce).toHaveBeenCalledTimes(2);
  });

  it('keeps conversations apart', () => {
    openPanelFocus('thread-c', { artifact: file }, 10);
    expect(openPanelFocus('thread-d', { artifact: file }, 10)).toBe(true);
  });

  it('opens an empty browser tab once', () => {
    expect(openPanelFocus('thread-e', { browser: true }, 10)).toBe(true);
    expect(openPanelFocus('thread-e', { browser: true }, 10)).toBe(false);
    expect(announceBrowser).toHaveBeenCalledTimes(1);
    expect(announceBrowser).toHaveBeenCalledWith('thread-e');
    expect(announce).not.toHaveBeenCalled();
  });

  it('asks for the panel with every focus', () => {
    openPanelFocus('thread-f', { artifact: file }, 10);
    openPanelFocus('thread-f', { artifact: file }, 10);
    expect(requestPanel).toHaveBeenCalledTimes(1);
    expect(requestPanel).toHaveBeenCalledWith('thread-f');
  });

  it('just opens the panel', () => {
    expect(openPanelFocus('thread-g', { panel: true }, 10)).toBe(true);
    expect(requestPanel).toHaveBeenCalledWith('thread-g');
    expect(announce).not.toHaveBeenCalled();
    expect(announceBrowser).not.toHaveBeenCalled();
  });
});

describe('takeThreadPreference', () => {
  beforeEach(() => {
    const saved = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => saved.get(key) ?? null,
        setItem: (key: string, value: string) => saved.set(key, value),
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('applies each saved change once, never an older one', () => {
    expect(takeThreadPreference({ showChannelAgentThreads: false, at: 10 })).toBe(true);
    expect(takeThreadPreference({ showChannelAgentThreads: false, at: 10 })).toBe(false);
    expect(takeThreadPreference({ showChannelAgentThreads: true, at: 9 })).toBe(false);
    expect(takeThreadPreference({ showChannelAgentThreads: true, at: 11 })).toBe(true);
  });
});
