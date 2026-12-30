/** Every op of the recording socket names its recording: without it the encryption service refuses its calls. */
import { currentJobParent } from '@/services/scopeContext';

const seen: unknown[] = [];
const op = async (..._args: unknown[]): Promise<null> => {
  seen.push(currentJobParent());
  return null;
};
jest.mock('./base', () => ({ inWorkspace: (_t: unknown, _r: unknown, _s: unknown, fn: () => unknown) => fn() }));
jest.mock('@/database/client', () => ({ db: { user: { findUnique: op } } }));
jest.mock('@/database/repositories', () => ({ repositories: { calls: { findByExternalId: op } } }));
jest.mock('@/database/repositories/noteTakerCallRepository', () => ({ noteTakerCallRepository: { touchCallActivity: op } }));
jest.mock('@/controllers/noteTakerWebhookController', () => ({
  noteTakerWebhookController: { activateRecording: op, finishRecording: op },
}));

import * as ops from '@/bypassAcl/scribeStreamServices';

it('runs each op for the recording', async () => {
  const scope = { userId: 'user-1', workspaceId: 'ws-1' };
  await ops.findScribeRecordingData(scope, 'rec-1');
  await ops.activateScribeRecordingData(scope, 'rec-1');
  await ops.touchScribeRecordingData(scope, 'rec-1', 'row-1');
  await ops.findScribeRecorderNameData(scope, 'rec-1');
  await ops.finishScribeRecordingData(scope, 'rec-1');
  expect(seen).toEqual(Array(5).fill({ kind: 'call', id: 'rec-1' }));
});
