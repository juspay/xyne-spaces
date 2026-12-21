import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationArtifact } from '../../services/XyneAI/XyneAIArtifactsService';

const announce = vi.hoisted(() => vi.fn());

const announceBrowser = vi.hoisted(() => vi.fn());
const requestPanel = vi.hoisted(() => vi.fn());
const sendCommand = vi.hoisted(() => vi.fn());
const closePanel = vi.hoisted(() => vi.fn());

vi.mock('../useThreadArtifactsPane', () => ({
  announceNewThreadArtifact: announce,
  announceThreadBrowser: announceBrowser,
  requestThreadPanel: requestPanel,
  sendThreadPanelCommand: sendCommand,
  closeThreadPanel: closePanel,
  setThreadArtifactCount: vi.fn(),
  setThreadArtifactsLoadFailed: vi.fn(),
}));

vi.mock('../useShowChannelAgentThreads', () => ({ useShowChannelAgentThreads: vi.fn() }));

vi.mock('../../services/clients/apiClient', () => ({ apiInstance: { get: vi.fn() } }));

vi.mock('../../components/AIScreen/Workspace/useConversationArtifacts', () => ({
  useConversationArtifacts: vi.fn(),
}));

const { openPanelFocus, takeThreadPreference } = await import('../useThreadArtifacts');

const file = { id: 'file-1', kind: 'FILE', title: 'report.pdf' } as ConversationArtifact;
const sent = (id: string, at: number): { id: string; at: number } => ({ id, at });

describe('openPanelFocus', () => {
  beforeEach(() => {
    announce.mockClear();
    announceBrowser.mockClear();
    requestPanel.mockClear();
    sendCommand.mockClear();
    closePanel.mockClear();
  });

  it('opens a focus once, in its workspace tab', () => {
    expect(openPanelFocus('thread-a', { artifact: file }, sent('k1', 10))).toBe(true);
    expect(announce).toHaveBeenCalledWith('thread-a', 'file-1', expect.any(String));
    expect(openPanelFocus('thread-a', { artifact: file }, sent('k1', 10))).toBe(false);
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it('runs a newer command and two from the same moment, never an older one', () => {
    openPanelFocus('thread-b', { artifact: file }, sent('k1', 10));
    expect(openPanelFocus('thread-b', { artifact: file }, sent('k0', 9))).toBe(false);
    expect(openPanelFocus('thread-b', { home: true }, sent('k2', 10))).toBe(true);
    expect(openPanelFocus('thread-b', { artifact: file }, sent('k3', 11))).toBe(true);
    expect(announce).toHaveBeenCalledTimes(2);
  });

  it('keeps conversations apart', () => {
    openPanelFocus('thread-c', { artifact: file }, sent('k1', 10));
    expect(openPanelFocus('thread-d', { artifact: file }, sent('k1', 10))).toBe(true);
  });

  it('opens an empty browser tab once', () => {
    expect(openPanelFocus('thread-e', { browser: true }, sent('k1', 10))).toBe(true);
    expect(openPanelFocus('thread-e', { browser: true }, sent('k1', 10))).toBe(false);
    expect(announceBrowser).toHaveBeenCalledTimes(1);
    expect(announceBrowser).toHaveBeenCalledWith('thread-e');
    expect(announce).not.toHaveBeenCalled();
  });

  it('asks for the panel with every new command', () => {
    openPanelFocus('thread-f', { artifact: file }, sent('k1', 10));
    openPanelFocus('thread-f', { artifact: file }, sent('k1', 10));
    expect(requestPanel).toHaveBeenCalledTimes(1);
    expect(requestPanel).toHaveBeenCalledWith('thread-f');
  });

  it('just opens the panel', () => {
    expect(openPanelFocus('thread-g', { panel: true }, sent('k1', 10))).toBe(true);
    expect(requestPanel).toHaveBeenCalledWith('thread-g');
    expect(announce).not.toHaveBeenCalled();
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('hands tab commands to the panel and opens it', () => {
    openPanelFocus('thread-h', { section: 'files' }, sent('k1', 10));
    openPanelFocus('thread-h', { closeTab: 'tasks.csv' }, sent('k2', 11));
    expect(sendCommand.mock.calls).toEqual([
      ['thread-h', { section: 'files' }],
      ['thread-h', { closeTab: 'tasks.csv' }],
    ]);
    expect(requestPanel).toHaveBeenCalledTimes(2);
  });

  it('closes the panel without opening it', () => {
    expect(openPanelFocus('thread-i', { closePanel: true }, sent('k1', 10))).toBe(true);
    expect(closePanel).toHaveBeenCalledWith('thread-i');
    expect(requestPanel).not.toHaveBeenCalled();
  });
});

describe('openPanelFocus after a reload', () => {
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

  it('does not run an applied command again once the page reloads', async () => {
    expect(openPanelFocus('thread-r', { browser: true }, sent('k1', 10))).toBe(true);
    vi.resetModules();
    const reloaded = await import('../useThreadArtifacts');
    expect(reloaded.openPanelFocus('thread-r', { browser: true }, sent('k1', 10))).toBe(false);
    expect(reloaded.openPanelFocus('thread-r', { home: true }, sent('k0', 8))).toBe(false);
    expect(reloaded.openPanelFocus('thread-r', { home: true }, sent('k2', 12))).toBe(true);
    expect(reloaded.openPanelFocus('thread-s', { home: true }, sent('k1', 10))).toBe(true);
  });

  it('keeps working when storage holds junk', async () => {
    window.localStorage.setItem('xyne:panel-commands-applied-at', 'not json');
    vi.resetModules();
    const reloaded = await import('../useThreadArtifacts');
    expect(reloaded.openPanelFocus('thread-t', { home: true }, sent('k1', 10))).toBe(true);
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
