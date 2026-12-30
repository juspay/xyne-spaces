jest.mock('../queries', () => ({
  zql: { canvases: { where: jest.fn(() => ({ one: jest.fn() })) } },
}));

import type { UnreadableTransaction } from '../unreadableTransaction';
import { assertOwnCanvas } from './canvasOwnership';

const user = { sub: 'user-1', workspaceId: 'workspace-1' };
const check = (canvas?: { createdBy: string; workspaceId: string }): Promise<void> =>
  assertOwnCanvas(
    { run: jest.fn().mockResolvedValue(canvas) } as unknown as UnreadableTransaction,
    'canvas-1',
    user,
  );

describe('assertOwnCanvas', () => {
  it('accepts a canvas the user created', async () => {
    await expect(check({ createdBy: 'user-1', workspaceId: 'workspace-1' })).resolves.toBeUndefined();
  });

  it.each([
    ['created by someone else', { createdBy: 'user-2', workspaceId: 'workspace-1' }],
    ['in another workspace', { createdBy: 'user-1', workspaceId: 'workspace-2' }],
    ['that does not exist', undefined],
  ])('refuses a canvas %s', async (_case, canvas) => {
    await expect(check(canvas)).rejects.toThrow('Canvas not found');
  });
});
