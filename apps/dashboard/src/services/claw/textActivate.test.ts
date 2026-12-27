/** Making a version active is signed for the text of the row the page shows. */
import { beforeEach, expect, it, vi } from 'vitest';

const sign = vi.hoisted(() => vi.fn(() => Promise.resolve('a.b.c')));
const api = vi.hoisted(() => vi.fn());
vi.mock('./clawDevice', () => ({ clawTextActivateSignature: sign }));
vi.mock('./clawRequest', () => ({
  clawApiRequest: api,
  openClawTexts: (value: unknown) =>
    Promise.resolve(JSON.parse(JSON.stringify(value).replace(/⟦text:[^⟧]*⟧/g, 'Help.'))),
}));

import { listPendingRequests, resolveSkillUpdateRequest } from './clawAdminService';
import { activatePromptVersion, getPromptVersions } from './clawAuthAgentsService';
import type { PromptVersion } from './clawAuthAgentTypes';

const id = `t_${'a'.repeat(24)}`;
beforeEach(() => vi.clearAllMocks());

const listed = async (at: number): Promise<PromptVersion> => {
  api.mockResolvedValueOnce({
    activeVersion: 3,
    versions: [{ version: 2, systemPrompt: `⟦text:${id}@${at}⟧` }],
  });
  return (await getPromptVersions('helper')).versions[0]!;
};

it('signs a rollback for the text the row shows, without reading the agent again', async () => {
  const row = await listed(2);
  expect(row.systemPrompt).toBe('Help.');
  await activatePromptVersion({ id: 'a1', slug: 'helper' }, row);
  const text = { kind: 'agent-prompt', slot: 'agents/a1/prompt' };
  expect(sign).toHaveBeenCalledWith(`${id}@2`, text, 'activate');
  expect(api.mock.calls.map(([path]) => path as string)).toEqual([
    '/agents/helper/prompt-versions',
    '/agents/helper/prompt-versions/2/activate',
  ]);
});

it("signs nothing for a row whose text isn't at the row's version", async () => {
  const row = await listed(3);
  await expect(activatePromptVersion({ id: 'a1', slug: 'helper' }, row)).rejects.toThrow(
    /changed since/,
  );
  expect(sign).not.toHaveBeenCalled();
});

it.each([
  ['approve', 'activate'],
  ['reject', 'reject'],
] as const)("signs an %s for the skill's own text", async (decision, action) => {
  const request = { id: 'r1', skillId: 's1', proposedTextKey: `${id}@3` };
  await resolveSkillUpdateRequest('u', request, decision);
  const text = { kind: 'skill-body', slot: 'skills/s1/body' };
  expect(sign).toHaveBeenCalledWith(`${id}@3`, text, action);
  expect(api.mock.lastCall![0]).toBe(`/skills/skill-update-requests/r1/${decision}`);
});

it('signs for the text a listed proposal shows, and for none without one', async () => {
  const row = { id: 'r1', skillId: 's1', requestType: 'skill_update', proposedTextKey: `${id}@9` };
  api.mockResolvedValueOnce([
    { ...row, proposedContent: `⟦text:${id}@3⟧`, baseContentHash: 'v:2' },
    { ...row, proposedContent: 'Help.' },
  ]);
  const [sealed, plain] = await listPendingRequests('u', {} as never);
  await resolveSkillUpdateRequest('u', sealed!, 'approve');
  await resolveSkillUpdateRequest('u', plain!, 'approve');
  expect(sign.mock.calls.map(([key]: unknown[]) => key)).toEqual([`${id}@3`]);
});
