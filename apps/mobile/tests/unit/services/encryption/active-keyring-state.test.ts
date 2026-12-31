import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { TransitKeyring } from '@xyne/shared';
import {
  getApiEncryptionState,
  markEncryptionSetupMounted,
  setActiveKeyring,
  setApiEncryptionPending,
  waitForApiEncryption,
} from '../../../../src/services/encryption/activeKeyring';

/**
 * Whether a request body that may need encrypting can go: only once the keyring is set, or the
 * server said encryption is off. A setup that is not known yet, a workspace switch or a sign-out
 * never lets it go in plaintext.
 */
const keyring = {} as TransitKeyring;
let unmount: (() => void) | null = null;

afterEach(() => {
  setActiveKeyring(null);
  unmount?.();
  unmount = null;
});

describe('API encryption state', () => {
  it('is unset with no setup mounted (signed out, or a closed app)', () => {
    assert.equal(getApiEncryptionState(), 'unset');
  });

  it('is pending once mounted, until the server answers', () => {
    unmount = markEncryptionSetupMounted();
    assert.equal(getApiEncryptionState(), 'pending');
  });

  it('is off only when the server says so', () => {
    unmount = markEncryptionSetupMounted();
    setApiEncryptionPending(false);
    assert.equal(getApiEncryptionState(), 'off');
  });

  it('is on with a keyring, and pending again while a workspace switch clears it', () => {
    unmount = markEncryptionSetupMounted();
    setActiveKeyring(keyring);
    assert.equal(getApiEncryptionState(), 'on');
    setActiveKeyring(null);
    assert.equal(getApiEncryptionState(), 'pending');
  });
});

describe('waitForApiEncryption', () => {
  it('resolves with the keyring when it is set during the wait', async () => {
    unmount = markEncryptionSetupMounted();
    const waiting = waitForApiEncryption(1_000);
    setActiveKeyring(keyring);
    assert.equal(await waiting, keyring);
  });

  it('resolves null when the server says off during the wait', async () => {
    unmount = markEncryptionSetupMounted();
    const waiting = waitForApiEncryption(1_000);
    setApiEncryptionPending(false);
    assert.equal(await waiting, null);
  });

  it('times out when nothing comes', async () => {
    unmount = markEncryptionSetupMounted();
    assert.equal(await waitForApiEncryption(20), 'timeout');
  });

  it('gives up at once, never null, when the setup goes away (sign-out) during the wait', async () => {
    const done = markEncryptionSetupMounted();
    const waiting = waitForApiEncryption(1_000);
    done();
    assert.equal(await waiting, 'timeout');
  });
});
