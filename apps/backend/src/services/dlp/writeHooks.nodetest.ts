// Run with: npx tsx --env-file=.env.local --test --test-force-exit src/services/dlp/writeHooks.nodetest.ts
// The parts of the write path and the settings that read no database: which scanned columns a
// write touches, what a failed call becomes, the email domain list, and the state hash.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { config } from '@/config/env';
import { ProviderRequestError } from '@/services/encryption/provider';
import { DlpSettingsError, normaliseEmailDomains } from './dlpConfig';
import { DLP_KEY_DESTROYED, DlpServiceError, dlpErrorOf } from './dlpErrors';
import { dlpRefsForWrite, dlpWriteOfZeroOp } from './enqueueHooks';
import { stateHash } from './storedValue';

describe('which scanned columns a write touches', () => {
  it('a message write names its content; a write of other columns names nothing', () => {
    assert.deepEqual(dlpRefsForWrite('messages', { content: 'x' }, 'm1', 'ws', true), [{ entityType: 'message', entityId: 'm1', workspaceId: 'ws' }]);
    assert.deepEqual(dlpRefsForWrite('messages', { edited: true }, 'm1', 'ws', false), []);
  });
  it('a ticket write can touch two scanned columns', () => {
    const refs = dlpRefsForWrite('tickets', { title: 't', description: 'd' }, 't1', 'ws', false);
    assert.deepEqual(refs.map(ref => ref.entityType).sort(), ['ticket', 'ticket_title']);
  });
  it('a write that names no row or no workspace is left to the sweeper', () => {
    assert.deepEqual(dlpRefsForWrite('messages', { content: 'x' }, null, 'ws', true), []);
    assert.deepEqual(dlpRefsForWrite('messages', { content: 'x' }, 'm1', null, true), []);
  });
  it('a ticket activity is scanned when it is made, and an upsert may have made it', () => {
    const activity = { activityType: 'TITLE_CHANGED', value: {} };
    const made = dlpRefsForWrite('ticket_activities', activity, 'a1', 'ws', true);
    const edited = dlpRefsForWrite('ticket_activities', activity, 'a1', 'ws', false);
    assert.equal(edited.length, 0);
    // whether this activity type is scanned at all is the registry's; when it is, a made row counts
    assert.ok(made.length === 0 || made[0].entityType === 'ticket_activity');
  });
});

describe('the Zero hook only works out what was written', () => {
  const on = config.enc.enableDbEncryption;
  it('with encryption on: an insert is a create, an update an update, an upsert may create', () => {
    config.enc.enableDbEncryption = true;
    try {
      assert.deepEqual(dlpWriteOfZeroOp('messages', 'insert', { messageId: 'm1', content: 'x' }, 'ws'), {
        refs: [{ entityType: 'message', entityId: 'm1', workspaceId: 'ws' }],
        reason: 'create',
      });
      assert.equal(dlpWriteOfZeroOp('messages', 'update', { messageId: 'm1', content: 'x' }, 'ws')?.reason, 'update');
      assert.equal(dlpWriteOfZeroOp('messages', 'delete', { messageId: 'm1' }, 'ws'), null);
      assert.equal(dlpWriteOfZeroOp('channels', 'insert', { id: 'c1' }, 'ws'), null);
      assert.equal(dlpWriteOfZeroOp('messages', 'update', { messageId: 'm1', edited: true }, 'ws'), null);
    } finally {
      config.enc.enableDbEncryption = on;
    }
  });
  it('with encryption off nothing is collected: DLP needs encryption', () => {
    config.enc.enableDbEncryption = false;
    try {
      assert.equal(dlpWriteOfZeroOp('messages', 'insert', { messageId: 'm1', content: 'x' }, 'ws'), null);
    } finally {
      config.enc.enableDbEncryption = on;
    }
  });
});

describe('a failed DLP call', () => {
  it('keeps the encryption service\'s own error code when it is a plain one', () => {
    assert.equal(dlpErrorOf(new ProviderRequestError('x', 502, { code: 'enc_dlp_unavailable' })).code, 'enc_dlp_unavailable');
    // the encryption service's own codes are upper-case and must survive: a destroyed key is told apart by its code
    assert.equal(dlpErrorOf(new ProviderRequestError('x', 410, { code: 'ENC_DLP_KEY_DESTROYED' })).code, DLP_KEY_DESTROYED);
    assert.equal(dlpErrorOf(new ProviderRequestError('x', 502, { error: { code: 'kms_unavailable' } })).code, 'kms_unavailable');
  });
  it('never carries text from an answer: anything else becomes a fixed code', () => {
    assert.equal(dlpErrorOf(new ProviderRequestError('x', 500, { code: 'call +91 98765 43210' })).code, 'encryption_service_error');
    assert.equal(dlpErrorOf(new ProviderRequestError('x', 500, 'plain body')).code, 'encryption_service_error');
    assert.equal(dlpErrorOf(Object.assign(new Error('t'), { name: 'TimeoutError' })).code, 'timeout');
    assert.equal(dlpErrorOf(new Error('socket hang up')).code, 'encryption_service_unreachable');
    const same = new DlpServiceError('bad_answer');
    assert.equal(dlpErrorOf(same), same);
  });
});

describe('the email domains that are not hidden', () => {
  it('are lower-cased, trimmed, without a leading @, with no repeats', () => {
    assert.deepEqual(normaliseEmailDomains([' Example.com ', '@example.com', 'mail.example.co.in']), ['example.com', 'mail.example.co.in']);
  });
  it('anything that is not a domain is refused', () => {
    for (const bad of ['', 'a@b.com', 'example', 'http://example.com', 'exa mple.com', '-a.com']) {
      assert.throws(() => normaliseEmailDomains([bad]), DlpSettingsError, bad);
    }
    assert.throws(() => normaliseEmailDomains(Array.from({ length: 51 }, (_, i) => `d${i}.example.com`)), DlpSettingsError);
  });
});

describe('the state hash', () => {
  it('is the same for the same stored value and differs when it changes', () => {
    const a = stateHash('ENC:v1|dek-1|abc');
    assert.match(a, /^[0-9a-f]{64}$/);
    assert.equal(a, stateHash('ENC:v1|dek-1|abc'));
    assert.notEqual(a, stateHash('ENC:v1|dek-1|abd'));
  });
});
