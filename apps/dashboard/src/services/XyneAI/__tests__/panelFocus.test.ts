import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  listConversationArtifacts,
  subscribeToPanelFocus,
  subscribeToThreadPreference,
  type ConversationArtifact,
} from '../XyneAIArtifactsService';

const api = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('../../clients/apiClient', () => ({ apiInstance: api }));

const page = { id: 'page-1', kind: 'PAGE', title: 'example.com' } as ConversationArtifact;

describe('panel focus from the artifacts list', () => {
  const heard = vi.fn();
  let stop: () => void = () => undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    stop = subscribeToPanelFocus(heard);
  });

  afterEach(() => {
    stop();
  });

  it('reports the focused artifact with its time', async () => {
    api.get.mockResolvedValue({
      data: {
        success: true,
        artifacts: [page],
        commands: [{ artifactId: 'page-1', id: 'k1', at: 5 }],
      },
    });
    expect(await listConversationArtifacts('c1')).toEqual([page]);
    expect(heard).toHaveBeenCalledWith('c1', { artifact: page }, { id: 'k1', at: 5 });
  });

  it('stays quiet without commands', async () => {
    api.get.mockResolvedValue({ data: { success: true, artifacts: [page] } });
    await listConversationArtifacts('c1');
    expect(heard).not.toHaveBeenCalled();
  });

  it('ignores a focus on an artifact the list does not hold', async () => {
    api.get.mockResolvedValue({
      data: {
        success: true,
        artifacts: [page],
        commands: [{ artifactId: 'gone', id: 'k1', at: 5 }],
      },
    });
    await listConversationArtifacts('c1');
    expect(heard).not.toHaveBeenCalled();
  });

  it('ignores a command with no id', async () => {
    api.get.mockResolvedValue({
      data: { success: true, artifacts: [page], commands: [{ artifactId: 'page-1', at: 5 }] },
    });
    await listConversationArtifacts('c1');
    expect(heard).not.toHaveBeenCalled();
  });

  it('reports an empty browser tab', async () => {
    api.get.mockResolvedValue({
      data: { success: true, artifacts: [], commands: [{ browser: true, id: 'k2', at: 6 }] },
    });
    await listConversationArtifacts('c1');
    expect(heard).toHaveBeenCalledWith('c1', { browser: true }, { id: 'k2', at: 6 });
  });

  it('reports a plain panel open', async () => {
    api.get.mockResolvedValue({
      data: { success: true, artifacts: [], commands: [{ panel: true, id: 'k3', at: 7 }] },
    });
    await listConversationArtifacts('c1');
    expect(heard).toHaveBeenCalledWith('c1', { panel: true }, { id: 'k3', at: 7 });
  });

  it('reports panel commands in order and skips unknown ones', async () => {
    api.get.mockResolvedValue({
      data: {
        success: true,
        artifacts: [],
        commands: [
          { closeTab: 'tasks.csv', id: 'a', at: 1 },
          { section: 'settings', id: 'b', at: 2 },
          { section: 'files', id: 'c', at: 3 },
          { home: true, id: 'd', at: 4 },
          { newTab: true, id: 'e', at: 5 },
          { closePanel: true, id: 'f', at: 6 },
        ],
      },
    });
    await listConversationArtifacts('c1');
    expect(heard.mock.calls.map((call: unknown[]) => call[1])).toEqual([
      { closeTab: 'tasks.csv' },
      { section: 'files' },
      { home: true },
      { newTab: true },
      { closePanel: true },
    ]);
  });

  it('reports a sidebar preference change', async () => {
    const preferenceHeard = vi.fn();
    const stop = subscribeToThreadPreference(preferenceHeard);
    api.get.mockResolvedValue({
      data: {
        success: true,
        artifacts: [],
        preference: { showChannelAgentThreads: false, at: 8 },
      },
    });
    await listConversationArtifacts('c1');
    stop();
    expect(preferenceHeard).toHaveBeenCalledWith({ showChannelAgentThreads: false, at: 8 });
  });

  it('stops reporting after unsubscribing', async () => {
    stop();
    api.get.mockResolvedValue({
      data: {
        success: true,
        artifacts: [page],
        commands: [{ artifactId: 'page-1', id: 'k1', at: 5 }],
      },
    });
    await listConversationArtifacts('c1');
    expect(heard).not.toHaveBeenCalled();
  });
});
