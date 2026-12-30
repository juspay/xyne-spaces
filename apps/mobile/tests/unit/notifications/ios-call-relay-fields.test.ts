import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const NSE = readFileSync('plugins/notification-service/NotificationService.swift', 'utf8');

describe('iPhone missed-call and call-ended relay', () => {
  const relay = NSE.slice(
    NSE.indexOf('private func relayCallControlPush'),
    NSE.indexOf('override func serviceExtensionTimeWillExpire()'),
  );

  it('keeps only the call ids, type, reason and send time in the shared App Group', () => {
    assert.match(relay, /let payload = callControlFields\(userInfo, metadata: metadata\)/);
    assert.doesNotMatch(relay, /propertyListSafe\(userInfo\)/);
    const keys = relay.match(/callControlKeys = \[([\s\S]*?)\]/)?.[1] ?? '';
    assert.match(keys, /"callId"/);
    for (const name of ['callerName', 'msg_title', 'msg_body', 'handle', 'callerId', 'body']) {
      assert.doesNotMatch(keys, new RegExp(`"${name}"`), name);
    }
  });
});
