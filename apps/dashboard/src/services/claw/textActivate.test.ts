/** Making a version active is signed for the text of the row the page shows. */
import { beforeEach, expect, it, vi } from 'vitest';

const sign = vi.hoisted(() => vi.fn(() => Promise.resolve('a.b.c')));
const api = vi.hoisted(() => vi.fn());
vi.mock('./clawDevice', () => ({ clawTextActivateSignature: sign }));
vi.mock('./clawRequest', () => ({ clawApiRequest: api }));

import { resolveSkillUpdateRequest } from './clawAdminService';
import { activatePromptVersion } from './clawAuthAgentsService';

const id = `t_${'a'.repeat(24)}`;
beforeEach(() => vi.clearAllMocks());

it("signs a rollback for the agent's own prompt", async () => {
  api.mockResolvedValue({ id: 'another', systemPrompt: `⟦text:${id}⟧` });
  await activatePromptVersion({ id: 'a1', slug: 'helper' }, 2);
  const text = { kind: 'agent-prompt', slot: 'agents/a1/prompt' };
  expect(sign).toHaveBeenCalledWith(`${id}@2`, text, 'activate');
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
