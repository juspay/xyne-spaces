// @vitest-environment jsdom
/** A save of a row the page shows is sealed for that row's text and no other. */
import { beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => vi.fn());
vi.mock('../clients/apiClient', () => ({ apiInstance: {}, tabWorkspaceId: () => 'w' }));
vi.mock('../clients/queryClient', () => ({ queryClient: {} }));
vi.mock('../../machines/authMachine', () => ({
  authActor: {
    getSnapshot: () => ({ context: { user: { id: 'u', email: 'u@example.com', name: 'U' } } }),
  },
}));
vi.mock('../../utils/logger', () => ({ logger: {}, Event: {} }));
vi.mock('./clawRequest', async original => ({
  ...(await original<typeof import('./clawRequest')>()),
  clawApiRequest: api,
}));

import { rejectServerPublish, sealedNote } from './clawAdminService';
import { updateClawAgent } from './clawAuthAgentsService';
import { createDelegationGrant } from './clawDelegationService';
import { updateScheduledJob } from './clawScheduledJobsService';
import { replaceSkillFiles, updateSkill } from './clawSkillsService';
import { updateClawSubagent } from './clawSubagentsService';
import type { SubagentInputBody } from './clawSubagentsTypes';

const agent = { id: 'a1', systemPrompt: 'Help.', activePromptVersion: 1 };
const file = { id: 'f', relativePath: 'x.md', textId: 't_x', skillId: 's2', sizeBytes: 1 };
beforeEach(() =>
  api.mockReset().mockImplementation((path: string, init?: { body?: string }) => {
    if (path !== '/texts/intake') return Promise.resolve(agent);
    const { kind } = JSON.parse(init!.body!) as { kind: string };
    return Promise.resolve({ kind, slot: 'another/row', org: 'o', owner: { user: 'u' } });
  }),
);

it.each<[string, () => Promise<unknown>]>([
  ['a prompt', () => updateClawAgent('helper', { systemPrompt: 'Help more.' }, agent)],
  ['a skill', () => updateSkill({ id: 's1', slug: 'cite' }, { content: 'Cite.' }, 'u')],
  [
    'a skill file',
    () =>
      replaceSkillFiles({ id: 's1', slug: 'c' }, [{ relativePath: 'a.md', content: 'A' }], [], 'u'),
  ],
  [
    'a subagent',
    () =>
      updateClawSubagent({ id: 'd', name: 'n' }, { systemPrompt: 'S' } as SubagentInputBody, 'u'),
  ],
  ['a scheduled job', () => updateScheduledJob('j1', { task: 'Report.' })],
  ['a review note', () => sealedNote('r1', 'No.')],
  ['a connector note', () => rejectServerPublish('u', 'c1', 'No.')],
  [
    'a delegation reason',
    () =>
      createDelegationGrant(
        { id: 'a1', slug: 'a' },
        'u',
        { calleeSlug: 'b', requestReason: 'R' },
        'a2',
      ),
  ],
])("refuses to seal %s for another row's text", async (_what, save) => {
  await expect(save()).rejects.toThrow(/another text/);
  expect(api.mock.lastCall![0]).toBe('/texts/intake');
});

it("signs for no file of another skill's list", async () => {
  await expect(replaceSkillFiles({ id: 's1', slug: 'c' }, [], [file], 'u')).rejects.toThrow(
    /another skill/,
  );
  expect(api).not.toHaveBeenCalled();
});
