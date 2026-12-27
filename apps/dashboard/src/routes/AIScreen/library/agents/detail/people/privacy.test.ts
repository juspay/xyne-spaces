import { QueryClient } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';

const update = vi.hoisted(() => vi.fn());
vi.mock('@/services/claw/clawAuthAgentsService', () => ({ updateClawAgent: update }));
vi.mock('@/hooks/useClawAgentDetail', () => ({
  clawAgentDetailKey: (slug: string) => ['agent', slug],
}));

import { readWhitelist, saveWhitelist } from './privacy';

const privacy = (...whitelist: string[]): object => ({ privacy: { mode: 'whitelist', whitelist } });
const cached = (): { config: Record<string, unknown> } | undefined =>
  client.getQueryData(['agent', 'helper']);
let client: QueryClient;
beforeEach(() => {
  client = new QueryClient();
  client.setQueryData(['agent', 'helper'], {
    slug: 'helper',
    config: { revision: 'r1', ...privacy('a', 'b') },
  });
  update.mockReset();
  update.mockImplementation((_slug: string, { config }: { config: object }) =>
    Promise.resolve({ slug: 'helper', config: { ...config, revision: 'r2' } }),
  );
});

it('saves on the agent as the cache has it, so an undo follows the save before it', async () => {
  await saveWhitelist(client, 'helper', ['a']);
  await saveWhitelist(client, 'helper', ['a', 'b']);
  expect(update).toHaveBeenLastCalledWith('helper', {
    config: { revision: 'r2', ...privacy('a', 'b') },
  });
  await saveWhitelist(client, 'helper', null);
  expect(cached()).toEqual({ slug: 'helper', config: { revision: 'r2' } });
});

it('takes a failed save back, but never puts an older agent in place of a newer one', async () => {
  update.mockRejectedValueOnce(new Error('down'));
  await expect(saveWhitelist(client, 'helper', [])).rejects.toThrow('down');
  expect(readWhitelist(cached()!.config)).toEqual(['a', 'b']);
  const newer = { config: { revision: 'r9', ...privacy('c') } };
  update.mockImplementationOnce(() => {
    client.setQueryData(['agent', 'helper'], newer);
    return Promise.reject(new Error('down'));
  });
  await expect(saveWhitelist(client, 'helper', [])).rejects.toThrow('down');
  expect(cached()).toEqual(newer);
});
