/** A reply's stored texts open only where the call says which rows it holds. */
import { afterEach, expect, it, vi } from 'vitest';

const opened = vi.hoisted(() => vi.fn((..._args: unknown[]) => Promise.resolve('opened')));
vi.mock('../../../../../packages/xyne-claw-shared/browser/transit', async original => ({
  ...(await original<typeof import('../../../../../packages/xyne-claw-shared/browser/transit')>()),
  openTextMarkers: opened,
}));

import { clawApiRequest, clawRequest } from './clawRequest';

afterEach(() => vi.unstubAllGlobals());

it('opens a reply for the kind the call names, and leaves the markers of any other', async () => {
  const data = { id: 'a1', systemPrompt: `⟦text:t_${'a'.repeat(24)}⟧` };
  const fetched = vi.fn((..._args: unknown[]) =>
    Promise.resolve(new Response(JSON.stringify({ success: true, data }))),
  );
  vi.stubGlobal('fetch', fetched);
  expect(await clawApiRequest('/agents/helper')).toEqual(data);
  expect(await clawRequest('/api/v1/agents/helper')).toEqual({ success: true, data });
  expect(opened).not.toHaveBeenCalled();
  expect(await clawApiRequest('/agents/helper', { texts: 'agent' })).toBe('opened');
  expect(opened).toHaveBeenCalledWith('/claw/api/v1', {}, data, 'agent');
  expect(fetched.mock.lastCall![1]).not.toHaveProperty('texts');
});
