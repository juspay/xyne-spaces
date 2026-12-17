import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationArtifact } from '../../services/XyneAI/XyneAIArtifactsService';

const announce = vi.hoisted(() => vi.fn());

vi.mock('../useThreadArtifactsPane', () => ({
  announceNewThreadArtifact: announce,
  setThreadArtifactCount: vi.fn(),
}));

vi.mock('../../services/clients/apiClient', () => ({ apiInstance: { get: vi.fn() } }));

vi.mock('../../components/AIScreen/Workspace/useConversationArtifacts', () => ({
  useConversationArtifacts: vi.fn(),
}));

const { openPanelFocus } = await import('../useThreadArtifacts');

const file = { id: 'file-1', kind: 'FILE', title: 'report.pdf' } as ConversationArtifact;

describe('openPanelFocus', () => {
  beforeEach(() => {
    announce.mockClear();
  });

  it('opens a focus once, in its workspace tab', () => {
    expect(openPanelFocus('thread-a', file, 10)).toBe(true);
    expect(announce).toHaveBeenCalledWith('thread-a', 'file-1', expect.any(String));
    expect(openPanelFocus('thread-a', file, 10)).toBe(false);
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it('opens a newer focus again but never an older one', () => {
    openPanelFocus('thread-b', file, 10);
    expect(openPanelFocus('thread-b', file, 9)).toBe(false);
    expect(openPanelFocus('thread-b', file, 11)).toBe(true);
    expect(announce).toHaveBeenCalledTimes(2);
  });

  it('keeps conversations apart', () => {
    openPanelFocus('thread-c', file, 10);
    expect(openPanelFocus('thread-d', file, 10)).toBe(true);
  });
});
