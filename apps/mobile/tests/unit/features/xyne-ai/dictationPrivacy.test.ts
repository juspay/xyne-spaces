import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  canDictateOnDevice,
  serverDictationMessage,
} from '@/src/features/xyne-ai/model/dictationPrivacy';

describe('dictation privacy', () => {
  it('keeps the voice on an iPhone that can turn speech into text itself', () => {
    assert.equal(
      canDictateOnDevice({ platform: 'ios', androidApiLevel: 0, supportsOnDevice: true }),
      true,
    );
    assert.equal(
      canDictateOnDevice({ platform: 'ios', androidApiLevel: 0, supportsOnDevice: false }),
      false,
    );
  });

  it('keeps it on Android 13 and later only, where the recogniser runs on the phone alone', () => {
    const android = (androidApiLevel: number, supportsOnDevice = true): boolean =>
      canDictateOnDevice({ platform: 'android', androidApiLevel, supportsOnDevice });
    assert.equal(android(33), true);
    assert.equal(android(37), true);
    // Below 13, "offline" is only a preference the service may ignore.
    assert.equal(android(32), false);
    assert.equal(android(34, false), false);
  });

  it('never counts other platforms as on the phone', () => {
    assert.equal(
      canDictateOnDevice({ platform: 'other', androidApiLevel: 0, supportsOnDevice: true }),
      false,
    );
  });

  it('names who gets the voice when it leaves the phone', () => {
    assert.match(serverDictationMessage('ios'), /sent to Apple to be turned into text/);
    assert.match(
      serverDictationMessage('android'),
      /sent to your phone's speech service \(such as Google\)/,
    );
  });
});
