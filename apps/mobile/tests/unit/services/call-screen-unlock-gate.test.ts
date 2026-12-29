import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

/**
 * A call answered from the lock screen shows over it, so the call screen's actions that reach past
 * the call itself go through runWhenUnlocked. Read from source: the screen needs native modules a
 * logic test cannot load.
 */
const SOURCE = readFileSync(resolve(process.cwd(), 'src/screens/NativeCallScreenV2.tsx'), 'utf8');

describe('call screen unlock gate', () => {
  it('opens people, invite, share link and chat only after an unlock', () => {
    assert.match(SOURCE, /runWhenUnlocked\(\(\) => setIsParticipantsOpen\(true\)\)/);
    assert.match(SOURCE, /runWhenUnlocked\(\(\) => setIsInviteDrawerOpen\(true\)\)/);
    assert.match(SOURCE, /runWhenUnlocked\(handleShareLink\)/);
    assert.match(SOURCE, /runWhenUnlocked\(onOpenChat\)/);
  });

  it('admits a waiting person only after an unlock', () => {
    assert.match(
      SOURCE,
      /onAdmit=\{request => void runWhenUnlocked\(\(\) => lobby\.admit\(request\)\)\}/,
    );
  });

  it('wires no ungated opener into the screen', () => {
    assert.doesNotMatch(SOURCE, /onShareLink=\{shareableLink \? handleShareLink/);
    assert.doesNotMatch(SOURCE, /onOpenChat=\{onOpenChat\}/);
    assert.doesNotMatch(SOURCE, /useCallback\(\(\) => setIsParticipantsOpen\(true\), \[\]\)/);
    assert.doesNotMatch(SOURCE, /useCallback\(\(\) => setIsInviteDrawerOpen\(true\), \[\]\)/);
  });

  it('takes down the lock-screen cover once it is fully up', () => {
    assert.match(SOURCE, /navigation\.addListener\('transitionEnd' as never, release\)/);
    assert.match(SOURCE, /setTimeout\(release, LOCK_SCREEN_COVER_FALLBACK_MS\)/);
    assert.match(SOURCE, /const LOCK_SCREEN_COVER_FALLBACK_MS = 1_000;/);
  });
});
