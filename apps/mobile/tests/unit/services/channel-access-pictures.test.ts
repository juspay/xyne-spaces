import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  channelAccessScope,
  listLostChannels,
  nextSeenChannels,
} from '../../../src/utils/channelAccess';

/**
 * Pictures saved from channels are not kept by channel, so losing any channel (left, removed or
 * deleted, even while the app was closed) removes them all. The watcher and its callers need
 * native modules, so they are read from source.
 */
const read = (path: string): string => readFileSync(resolve(process.cwd(), path), 'utf8');
const SCOPE = channelAccessScope('ws-1', 'user-1');

describe('losing a channel', () => {
  it('is noticed when a channel seen before is missing', () => {
    const seen = { scope: SCOPE, ids: ['a', 'b'] };
    assert.deepEqual(listLostChannels(seen, SCOPE, ['a']), ['b']);
    assert.deepEqual(listLostChannels(seen, SCOPE, ['a', 'b', 'c']), []);
    assert.deepEqual(listLostChannels(seen, SCOPE, ['b', 'a']), []);
  });

  it('is assumed when nothing was noted for this account and workspace', () => {
    assert.deepEqual(listLostChannels(null, SCOPE, ['a']), null);
    assert.deepEqual(listLostChannels({ scope: 'ws-2:user-1', ids: [] }, SCOPE, ['a']), null);
    assert.deepEqual(listLostChannels({ scope: SCOPE } as never, SCOPE, ['a']), null);
  });

  it('keeps a sorted list, written only when it changes', () => {
    assert.deepEqual(nextSeenChannels(null, SCOPE, ['b', 'a', 'a']), {
      scope: SCOPE,
      ids: ['a', 'b'],
    });
    assert.equal(nextSeenChannels({ scope: SCOPE, ids: ['a', 'b'] }, SCOPE, ['b', 'a']), null);
    assert.deepEqual(nextSeenChannels({ scope: SCOPE, ids: ['a'] }, SCOPE, ['a', 'c']), {
      scope: SCOPE,
      ids: ['a', 'c'],
    });
  });

  it('removes chat previews, opened files and image caches', () => {
    const watch = read('src/services/channelAccessWatch.ts');
    for (const clear of [
      'clearMediaPreviewCache()',
      'clearMtlsAttachmentCache()',
      'Image.clearDiskCache()',
      'Image.clearMemoryCache()',
    ]) {
      assert.ok(watch.includes(clear), clear);
    }
    assert.match(watch, /if \(!lost \|\| lost\.length > 0\) void clearChannelPictures\(\)/);
  });

  it('looks at saved chats only once they are loaded', () => {
    assert.match(
      read('src/providers/InitialStateLoader.tsx'),
      /if \(!hasQueryCacheHydrated\) return;\n\s*void forgetUnreadableChats\(zero, channelIds, lostChannelIds\)/,
    );
  });

  it('is checked on every complete channel list, and the list is deleted at sign-out', () => {
    const loader = read('src/providers/InitialStateLoader.tsx');
    assert.match(
      loader,
      /visibleChannelsDetails\.type !== 'complete'\) return;\n\s*if \(!userID \|\| !activeWorkspaceId \|\| !zeroMatchesActiveWorkspace\) return;/,
    );
    assert.match(loader, /noteVisibleChannels\(activeWorkspaceId, userID, channelIds\)/);
    const auth = read('src/contexts/AuthContext.tsx');
    assert.equal(
      auth.split('SEEN_CHANNELS_KEY').length - 1,
      3,
      'imported and deleted on both sign-out paths',
    );
  });
});
