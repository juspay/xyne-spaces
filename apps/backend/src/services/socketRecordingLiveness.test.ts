/** The call validation worker and recordings without a room: alive ones are left alone. */
import type { DbCall } from '@/database/db';

import { currentJobParent } from '@/services/scopeContext';

const parents: unknown[] = [];
const finishRecording = jest.fn(async (..._args: unknown[]) => void parents.push(currentJobParent()));
jest.mock('@/controllers/noteTakerWebhookController', () => ({ noteTakerWebhookController: { finishRecording } }));
jest.mock('@/database/repositories/callRepository', () => ({
  isSocketRecording: (call: { metadata?: { transport?: string } }) => call.metadata?.transport === 'socket',
}));

import { settleSocketRecordings } from '@/services/socketRecordingLiveness';

const minutesAgo = (n: number): Date => new Date(Date.now() - n * 60_000);
const call = (externalId: string, metadata: object | null, lastActivityAt: Date): DbCall =>
  ({ externalId, metadata, lastActivityAt }) as unknown as DbCall;

it('ends only socket recordings without a recent heartbeat, and leaves the rest to the room check', async () => {
  const silentSince = minutesAgo(6);
  const room = call('room', null, minutesAgo(60));
  const rest = await settleSocketRecordings([
    call('alive', { transport: 'socket' }, minutesAgo(1)),
    call('abandoned', { transport: 'socket' }, silentSince),
    room,
  ]);
  expect(finishRecording.mock.calls).toEqual([['abandoned', silentSince]]);
  expect(parents).toEqual([{ kind: 'call', id: 'abandoned' }]); // else its encryption calls are refused
  expect(rest).toEqual([room]);
});
