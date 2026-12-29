import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { logIdentityFromPersistedSession } from '@/src/observability/logging/logIdentityFromPersistedSession';

describe('logIdentityFromPersistedSession', () => {
  const userId = 'user-1';
  const cache = JSON.stringify({
    user_id: 'user-1',
    email: 'ada@example.com',
    workspaceId: 'ws-1',
  });

  it('returns userId and workspaceId, without the email, from a matching cache', () => {
    assert.deepEqual(logIdentityFromPersistedSession(userId, cache), {
      userId: 'user-1',
      workspaceId: 'ws-1',
    });
  });

  it('returns null when the user id does not match the cache', () => {
    assert.equal(logIdentityFromPersistedSession('other-user', cache), null);
  });

  it('omits a blank workspaceId and ignores invalid JSON', () => {
    assert.deepEqual(
      logIdentityFromPersistedSession(
        userId,
        JSON.stringify({ user_id: 'user-1', email: 'ada@example.com', workspaceId: '' }),
      ),
      {
        userId: 'user-1',
      },
    );
    assert.equal(logIdentityFromPersistedSession(userId, '{'), null);
    assert.equal(logIdentityFromPersistedSession(null, cache), null);
  });
});
