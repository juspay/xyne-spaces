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
      data: { success: true, artifacts: [page], focus: { artifactId: 'page-1', at: 5 } },
    });
    expect(await listConversationArtifacts('c1')).toEqual([page]);
    expect(heard).toHaveBeenCalledWith('c1', { artifact: page }, 5);
  });

  it('stays quiet without a focus', async () => {
    api.get.mockResolvedValue({ data: { success: true, artifacts: [page] } });
    await listConversationArtifacts('c1');
    expect(heard).not.toHaveBeenCalled();
  });

  it('ignores a focus on an artifact the list does not hold', async () => {
    api.get.mockResolvedValue({
      data: { success: true, artifacts: [page], focus: { artifactId: 'gone', at: 5 } },
    });
    await listConversationArtifacts('c1');
    expect(heard).not.toHaveBeenCalled();
  });

  it('ignores a malformed focus', async () => {
    api.get.mockResolvedValue({
      data: { success: true, artifacts: [page], focus: { artifactId: 'page-1' } },
    });
    await listConversationArtifacts('c1');
    expect(heard).not.toHaveBeenCalled();
  });

  it('reports an empty browser tab', async () => {
    api.get.mockResolvedValue({
      data: { success: true, artifacts: [], focus: { browser: true, at: 6 } },
    });
    await listConversationArtifacts('c1');
    expect(heard).toHaveBeenCalledWith('c1', { browser: true }, 6);
  });

  it('reports a plain panel open', async () => {
    api.get.mockResolvedValue({
      data: { success: true, artifacts: [], focus: { panel: true, at: 7 } },
    });
    await listConversationArtifacts('c1');
    expect(heard).toHaveBeenCalledWith('c1', { panel: true }, 7);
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
      data: { success: true, artifacts: [page], focus: { artifactId: 'page-1', at: 5 } },
    });
    await listConversationArtifacts('c1');
    expect(heard).not.toHaveBeenCalled();
  });
});
