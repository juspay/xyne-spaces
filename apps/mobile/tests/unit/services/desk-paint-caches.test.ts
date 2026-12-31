import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  getChannelTicketsPaintCache,
  setChannelTicketsPaintCache,
} from '../../../src/features/channel-tickets/utils/channel-tickets-paint-cache';
import {
  getTicketDetailPaintCache,
  setTicketDetailPaintCache,
} from '../../../src/features/xyne-desks/detail/utils/ticket-detail-paint-cache';
import {
  getDesksPaintCache,
  setDesksPaintCache,
} from '../../../src/features/xyne-desks/list/utils/desks-list-paint-cache';
import {
  getTicketsPaintCache,
  setTicketsPaintCache,
} from '../../../src/features/xyne-desks/tickets/utils/tickets-list-paint-cache';
import { clearDeskPaintCaches } from '../../../src/services/deskPaintCaches';

/**
 * Desk and ticket lists kept in memory so screens paint at once belong to the account and
 * workspace being left: sign-out and every workspace change empty them. AuthContext is read from
 * source, as it needs native modules a logic test cannot load.
 */
const SESSION = 'ws-1:user-1';
const CHANNEL = 'channel-1';
const row = <T>(value: object): T => value as T;

describe('desk paint caches', () => {
  it('are all emptied at once, for every account and workspace', () => {
    setDesksPaintCache(SESSION, [row({ id: 'desk' })]);
    setTicketsPaintCache(SESSION, CHANNEL, [row({ id: 'ticket' })]);
    setTicketDetailPaintCache(SESSION, CHANNEL, 'ticket', row({ id: 'ticket', emails: [] }));
    setChannelTicketsPaintCache('ws-2:user-2', CHANNEL, [row({ id: 'ticket' })]);
    assert.equal(getDesksPaintCache(SESSION).length, 1);
    assert.equal(getTicketsPaintCache(SESSION, CHANNEL).length, 1);
    assert.ok(getTicketDetailPaintCache(SESSION, CHANNEL, 'ticket'));
    assert.equal(getChannelTicketsPaintCache('ws-2:user-2', CHANNEL).length, 1);

    clearDeskPaintCaches();

    assert.deepEqual(getDesksPaintCache(SESSION), []);
    assert.deepEqual(getTicketsPaintCache(SESSION, CHANNEL), []);
    assert.equal(getTicketDetailPaintCache(SESSION, CHANNEL, 'ticket'), null);
    assert.deepEqual(getChannelTicketsPaintCache('ws-2:user-2', CHANNEL), []);
  });

  it('are emptied at sign-out and on a workspace change', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/contexts/AuthContext.tsx'), 'utf8');
    assert.match(source, /stage: 'clear_runtime_caches',\s*run: clearRuntimeCaches,/);
    const signOut = source.slice(source.indexOf('async function clearRuntimeCaches('));
    assert.match(signOut.slice(0, signOut.indexOf('\n}\n')), /clearDeskPaintCaches\(\);/);
    const start = source.indexOf('const clearWorkspaceRuntimeCaches = ');
    assert.match(
      source.slice(start, source.indexOf('\n  };\n', start)),
      /clearDeskPaintCaches\(\);/,
    );
  });
});
