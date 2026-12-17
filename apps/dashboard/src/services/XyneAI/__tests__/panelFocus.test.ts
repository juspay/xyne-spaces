import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  listConversationArtifacts,
  subscribeToPanelFocus,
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
    expect(heard).toHaveBeenCalledWith('c1', page, 5);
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

  it('stops reporting after unsubscribing', async () => {
    stop();
    api.get.mockResolvedValue({
      data: { success: true, artifacts: [page], focus: { artifactId: 'page-1', at: 5 } },
    });
    await listConversationArtifacts('c1');
    expect(heard).not.toHaveBeenCalled();
  });
});
