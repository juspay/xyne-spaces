/**
 * Text typed in a new DM is saved under the drawer's one-off id (a UUID), which nothing opens again.
 * Such drafts are dropped; drafts of chats and threads (cuid ids) never are. Over the in-memory MMKV
 * from jest.setup, with a stand-in draft machine that keeps drafts as the shared one does: the real
 * one loads the whole database schema, which jest cannot.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('@xyne/shared/machines', () => {
  let drafts: Record<string, { html: string; text: string; updatedAt: number }> = {};
  return {
    stateMachineActor: {
      getSnapshot: () => ({ context: { drafts } }),
      send: (event: { type: string; lookupId: string; html?: string; text?: string }) => {
        if (event.type === 'SAVE_DRAFT') {
          drafts = {
            ...drafts,
            [event.lookupId]: { html: event.html ?? '', text: event.text ?? '', updatedAt: 0 },
          };
        } else if (event.type === 'REMOVE_DRAFT') {
          const { [event.lookupId]: _removed, ...rest } = drafts;
          drafts = rest;
        }
      },
    },
  };
});

import { stateMachineActor } from '@xyne/shared/machines';

import {
  discardNewDmDrafts,
  isDraftSynced,
  isNewDmDraftId,
  markDraftSynced,
  setDraft,
} from '@/src/components/input-composer/utils/drafts';
import { setStorageMember } from '@/src/services/registerSyncStorage';

const NEW_DM = '3f2b8c1e-9d4a-4b7e-8f21-6c0d5a9e7b13';
const CHANNEL = 'cmlgip2vx05oe95p792g2qybd';
const THREAD = `${CHANNEL}:cmlh0q1rt00ab12cd34ef56gh`;

const ids = (): string[] =>
  Object.keys(
    (stateMachineActor.getSnapshot() as { context: { drafts: object } }).context.drafts,
  ).sort();

beforeEach(() => {
  setStorageMember({ user_id: 'u-1', email: 'me@example.com' });
  for (const id of ids()) stateMachineActor.send({ type: 'REMOVE_DRAFT', lookupId: id });
});

describe('new-DM drafts', () => {
  it('tells the drawer’s one-off ids from chat and thread ids', () => {
    expect(isNewDmDraftId(NEW_DM)).toBe(true);
    expect(isNewDmDraftId(CHANNEL)).toBe(false);
    expect(isNewDmDraftId(THREAD)).toBe(false);
    expect(isNewDmDraftId(`${NEW_DM}:x`)).toBe(false);
  });

  it('drops unsent new-DM text and its note, keeping every chat and thread draft', () => {
    for (const id of [NEW_DM, CHANNEL, THREAD]) setDraft(id, { text: 'hi', html: '' });
    markDraftSynced(NEW_DM);

    discardNewDmDrafts();

    expect(ids()).toEqual([CHANNEL, THREAD].sort());
    expect(isDraftSynced(NEW_DM)).toBe(false);
  });
});
