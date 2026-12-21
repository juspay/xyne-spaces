import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listConversationArtifacts, type ConversationArtifact } from '../XyneAIArtifactsService';

const api = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('../../clients/apiClient', () => ({ apiInstance: api }));

const page = { id: 'page-1', kind: 'PAGE', title: 'example.com' } as ConversationArtifact;

const answer = (data: Record<string, unknown>): void => {
  api.get.mockResolvedValue({ data: { success: true, artifacts: [], ...data } });
};

describe('panel commands in the artifacts list', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns the focused artifact with its time', async () => {
    answer({ artifacts: [page], commands: [{ artifactId: 'page-1', id: 'k1', at: 5 }] });
    expect(await listConversationArtifacts('c1')).toEqual({
      artifacts: [page],
      commands: [{ id: 'k1', at: 5, target: { artifact: page } }],
      preference: null,
    });
  });

  it('returns no commands when there are none', async () => {
    answer({ artifacts: [page] });
    expect((await listConversationArtifacts('c1')).commands).toEqual([]);
  });

  it('drops a focus on an artifact the list does not hold', async () => {
    answer({ artifacts: [page], commands: [{ artifactId: 'gone', id: 'k1', at: 5 }] });
    expect((await listConversationArtifacts('c1')).commands).toEqual([]);
  });

  it('drops a command with no id', async () => {
    answer({ artifacts: [page], commands: [{ artifactId: 'page-1', at: 5 }] });
    expect((await listConversationArtifacts('c1')).commands).toEqual([]);
  });

  it('returns browser and plain panel opens', async () => {
    answer({
      commands: [
        { browser: true, id: 'k2', at: 6 },
        { panel: true, id: 'k3', at: 7 },
      ],
    });
    expect((await listConversationArtifacts('c1')).commands).toEqual([
      { id: 'k2', at: 6, target: { browser: true } },
      { id: 'k3', at: 7, target: { panel: true } },
    ]);
  });

  it('keeps panel commands in order and skips unknown ones', async () => {
    answer({
      commands: [
        { closeTab: 'tasks.csv', id: 'a', at: 1 },
        { section: 'settings', id: 'b', at: 2 },
        { section: 'files', id: 'c', at: 3 },
        { home: true, id: 'd', at: 4 },
        { newTab: true, id: 'e', at: 5 },
        { closePanel: true, id: 'f', at: 6 },
      ],
    });
    const { commands } = await listConversationArtifacts('c1');
    expect(commands.map(command => command.target)).toEqual([
      { closeTab: 'tasks.csv' },
      { section: 'files' },
      { home: true },
      { newTab: true },
      { closePanel: true },
    ]);
  });

  it('returns a valid sidebar preference and drops a malformed one', async () => {
    answer({ preference: { showChannelAgentThreads: false, at: 8 } });
    expect((await listConversationArtifacts('c1')).preference).toEqual({
      showChannelAgentThreads: false,
      at: 8,
    });
    answer({ preference: { showChannelAgentThreads: 'no', at: 8 } });
    expect((await listConversationArtifacts('c1')).preference).toBeNull();
  });

  it('copes with a response without a body', async () => {
    api.get.mockResolvedValue({ data: undefined });
    expect(await listConversationArtifacts('c1')).toEqual({
      artifacts: [],
      commands: [],
      preference: null,
    });
  });
});
