import { QueryClient } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';

const update = vi.hoisted(() => vi.fn());
vi.mock('@/services/claw/clawAuthAgentsService', () => ({ updateClawAgent: update }));
vi.mock('@/hooks/useClawAgentDetail', () => ({
  clawAgentDetailKey: (slug: string) => ['agent', slug],
}));

import type { Agent } from '@/services/claw/clawAuthAgentTypes';
import { saveAgentConfig } from './saveAgentConfig';

const agent = { slug: 'helper', config: { revision: 'r1', planMode: true } } as unknown as Agent;
const newer = { slug: 'helper', config: { revision: 'r9' } };

it('shows the settings at once, and puts back only its own copy when the save fails', async () => {
  const client = new QueryClient();
  const cached = (): unknown => client.getQueryData(['agent', 'helper']);
  client.setQueryData(['agent', 'helper'], agent);
  update.mockImplementationOnce(() => {
    expect(cached()).toMatchObject({ config: { planMode: false } });
    return Promise.reject(new Error('down'));
  });
  const next = { revision: 'r1', planMode: false };
  await expect(saveAgentConfig(client, agent, next)).rejects.toThrow('down');
  expect(cached()).toEqual(agent);

  update.mockImplementationOnce(() => {
    client.setQueryData(['agent', 'helper'], newer);
    return Promise.reject(new Error('down'));
  });
  await expect(saveAgentConfig(client, agent, next)).rejects.toThrow('down');
  expect(cached()).toEqual(newer);
});
