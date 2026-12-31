import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const SETUP = readFileSync('src/notifications/display/notificationSetup.ts', 'utf8');

describe('iPhone notification buttons', () => {
  it('all need the phone unlocked, SOS Acknowledge included', () => {
    const categories = SETUP.slice(
      SETUP.indexOf('async function ensureIosCategories'),
      SETUP.indexOf('export async function ensureNotificationSetup'),
    );
    // Each button runs from its id to the next one (or the end of the list).
    const starts = [...categories.matchAll(/id: ACTION_[A-Z_]+/g)].map(m => m.index ?? 0);
    assert.equal(starts.length, 3);
    starts.forEach((start, i) => {
      const action = categories.slice(start, starts[i + 1] ?? categories.length);
      assert.match(action, /authenticationRequired: true/, action);
    });
  });
});
