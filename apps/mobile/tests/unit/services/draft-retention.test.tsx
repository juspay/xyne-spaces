/**
 * Drafts left on the phone go 5 days after they last changed, for everyone who used the phone,
 * signed in or not; unsent messages stay. Storage is an in-memory map.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockStore = new Map<string, string>();

jest.mock('@/src/services/localStorage', () => ({
  lotusStorage: { getAllKeys: () => [...mockStore.keys()] },
  getString: (key: string) => mockStore.get(key) ?? null,
  setString: (key: string, value: string) => void mockStore.set(key, value),
  getJson: (key: string) => {
    const raw = mockStore.get(key);
    return raw ? JSON.parse(raw) : null;
  },
  setJson: (key: string, value: unknown) => void mockStore.set(key, JSON.stringify(value)),
  deleteKeys: (keys: string[]) => keys.forEach(key => mockStore.delete(key)),
}));

import {
  DRAFT_MAX_AGE_MS,
  deskDraftSavedAt,
  keepChatDraftTimes,
  pruneOldDrafts,
} from '@/src/services/draftRetention';
import {
  loadMailboxComposeDraft,
  saveMailboxComposeDraft,
} from '@/src/features/xyne-desks/detail/components/mailbox-reply/mailbox-compose-draft-store';

const NOW = 1_800_000_000_000;
const OLD = NOW - DRAFT_MAX_AGE_MS - 1;
const RECENT = NOW - 60_000;
const json = (key: string): Record<string, unknown> => JSON.parse(mockStore.get(key) ?? 'null');
const desk = { subject: 's', bodyHtml: '<p>b</p>', bodyText: 'b', to: [], cc: [], bcc: [] };

beforeEach(() => mockStore.clear());

describe('chat drafts', () => {
  it('drops drafts older than 5 days and what is noted about them, for every person', () => {
    mockStore.set(
      'a@x.com:channel-draft-message',
      JSON.stringify({
        old: { text: 'o', html: 'o', updatedAt: OLD },
        fresh: { text: 'f', html: 'f', updatedAt: RECENT },
      }),
    );
    mockStore.set('a@x.com:xyne-draft-sync:old', 'edited');
    mockStore.set('a@x.com:xyne-draft-files:old', '1');
    mockStore.set('a@x.com:xyne-draft-sync:fresh', 'synced');
    mockStore.set(
      'b@x.com:channel-draft-message',
      JSON.stringify({ gone: { text: 'g', html: 'g', updatedAt: OLD } }),
    );
    mockStore.set('u1:pendingMessages', JSON.stringify({ m1: { senderId: 'u1' } }));

    pruneOldDrafts(NOW);

    expect(Object.keys(json('a@x.com:channel-draft-message'))).toEqual(['fresh']);
    expect(mockStore.has('a@x.com:xyne-draft-sync:old')).toBe(false);
    expect(mockStore.has('a@x.com:xyne-draft-files:old')).toBe(false);
    expect(mockStore.get('a@x.com:xyne-draft-sync:fresh')).toBe('synced');
    expect(json('b@x.com:channel-draft-message')).toEqual({});
    // Unsent messages are kept.
    expect(mockStore.has('u1:pendingMessages')).toBe(true);
  });

  it('starts the 5 days now for a draft saved before drafts had a time', () => {
    mockStore.set(
      'a@x.com:channel-draft-message',
      JSON.stringify({ legacy: { text: 'l', html: 'l' } }),
    );
    pruneOldDrafts(NOW);
    expect(json('a@x.com:channel-draft-message')).toEqual({
      legacy: { text: 'l', html: 'l', updatedAt: NOW },
    });
  });

  it('keeps the time of a draft saved again unchanged, and renews an edited one', () => {
    const before = JSON.stringify({
      same: { text: 't', html: 'h', updatedAt: RECENT },
      edited: { text: 'old', html: 'old', updatedAt: RECENT },
    });
    const after = JSON.stringify({
      same: { text: 't', html: 'h', updatedAt: NOW },
      edited: { text: 'new', html: 'new', updatedAt: NOW },
      added: { text: 'a', html: 'a', updatedAt: NOW },
    });
    expect(JSON.parse(keepChatDraftTimes(before, after))).toEqual({
      same: { text: 't', html: 'h', updatedAt: RECENT },
      edited: { text: 'new', html: 'new', updatedAt: NOW },
      added: { text: 'a', html: 'a', updatedAt: NOW },
    });
    expect(keepChatDraftTimes(null, after)).toBe(after);
    expect(keepChatDraftTimes('not json', after)).toBe(after);
  });
});

describe('desk replies', () => {
  it('are dropped by the start-up clean-up once older than 5 days', () => {
    mockStore.set('mailbox-compose-draft:u1:old', JSON.stringify({ ...desk, savedAt: OLD }));
    mockStore.set('mailbox-compose-draft:u1:new', JSON.stringify({ ...desk, savedAt: RECENT }));
    mockStore.set('mailbox-compose-draft:legacy', JSON.stringify(desk));
    pruneOldDrafts(NOW);
    expect(mockStore.has('mailbox-compose-draft:u1:old')).toBe(false);
    expect(mockStore.has('mailbox-compose-draft:u1:new')).toBe(true);
    expect(json('mailbox-compose-draft:legacy')['savedAt']).toBe(NOW);
  });

  it('are not shown once too old, and keep their time while unchanged', () => {
    // Loading reads the real clock.
    mockStore.set(
      'mailbox-compose-draft:u1:c1',
      JSON.stringify({ ...desk, savedAt: Date.now() - DRAFT_MAX_AGE_MS - 1 }),
    );
    expect(loadMailboxComposeDraft('u1', 'c1')).toBeNull();
    expect(mockStore.has('mailbox-compose-draft:u1:c1')).toBe(false);

    expect(deskDraftSavedAt({ ...desk, savedAt: RECENT }, desk, NOW)).toBe(RECENT);
    expect(deskDraftSavedAt({ ...desk, savedAt: RECENT }, { ...desk, subject: 'x' }, NOW)).toBe(
      NOW,
    );
    expect(deskDraftSavedAt(null, desk, NOW)).toBe(NOW);
  });

  it('get a time when saved', () => {
    saveMailboxComposeDraft('u1', 'c2', desk);
    expect(typeof json('mailbox-compose-draft:u1:c2')['savedAt']).toBe('number');
  });
});
