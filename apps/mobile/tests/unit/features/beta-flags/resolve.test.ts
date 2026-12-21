import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { betaFlags, untouchedBetaFlags } from '@/src/features/beta-flags/resolve';
import { FLAGS, FLAG_KEYS, type FlagKey } from '@/src/flags/registry';

describe('betaFlags', () => {
  it('lists every flag in the registry, in order, without asking a server', () => {
    assert.deepEqual(
      betaFlags().map(f => f.key),
      [...FLAG_KEYS],
    );
  });

  it('takes label and description from the registry', () => {
    const [flag] = betaFlags(['ui.shell']);
    assert.equal(flag?.label, FLAGS['ui.shell'].label);
    assert.equal(flag?.description, FLAGS['ui.shell'].description);
  });
});

describe('untouchedBetaFlags', () => {
  const flags = [
    { key: 'ui.shell' as FlagKey, label: 'New navigation', description: '' },
    { key: 'ui.dms' as FlagKey, label: 'New DMs screen', description: '' },
    { key: 'ui.channels' as FlagKey, label: 'New Channels screen', description: '' },
  ];

  it('lists every flag when none has been set', () => {
    assert.equal(untouchedBetaFlags(flags, () => false).length, 3);
  });

  it('lists only the flags never set, whatever the set ones hold', () => {
    const touched = new Set<FlagKey>(['ui.shell', 'ui.dms']);
    assert.deepEqual(
      untouchedBetaFlags(flags, key => touched.has(key)).map(f => f.key),
      ['ui.channels'],
    );
  });

  it('is empty once every flag has been set', () => {
    assert.deepEqual(
      untouchedBetaFlags(flags, () => true),
      [],
    );
  });

  it('is empty when there are no flags', () => {
    assert.deepEqual(
      untouchedBetaFlags([], () => false),
      [],
    );
  });
});
