import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  CAC_REGISTRY,
  LotusUpdateConfigSchema,
  PlatformUpdateConfigSchema,
} from '@/src/services/cac/schemas';

const platformDefaults = {
  enabled: false,
  mode: 'optional',
  minSupportedVersion: '0.0.0',
  latestVersion: '0.0.0',
  latestBuildNumber: 0,
  title: '',
  message: '',
  storeUrl: '',
};

describe('PlatformUpdateConfigSchema', () => {
  it('applies safe defaults for a missing config', () => {
    assert.deepEqual(PlatformUpdateConfigSchema.parse({}), platformDefaults);
  });

  it('preserves provided values', () => {
    const parsed = PlatformUpdateConfigSchema.parse({
      enabled: true,
      mode: 'force',
      latestVersion: '2.1.0',
      latestBuildNumber: 42,
      storeUrl: 'https://example.test',
    });
    assert.equal(parsed.enabled, true);
    assert.equal(parsed.mode, 'force');
    assert.equal(parsed.latestVersion, '2.1.0');
    assert.equal(parsed.latestBuildNumber, 42);
    assert.equal(parsed.storeUrl, 'https://example.test');
  });

  it('rejects an unknown update mode', () => {
    assert.equal(PlatformUpdateConfigSchema.safeParse({ mode: 'nag' }).success, false);
  });
});

describe('LotusUpdateConfigSchema', () => {
  it('prefaults both platforms to full config defaults', () => {
    assert.deepEqual(LotusUpdateConfigSchema.parse({}), {
      android: platformDefaults,
      ios: platformDefaults,
    });
  });

  it('merges per-platform overrides while still defaulting the other platform', () => {
    const parsed = LotusUpdateConfigSchema.parse({ android: { enabled: true } });
    assert.equal(parsed.android?.enabled, true);
    assert.equal(parsed.android?.mode, 'optional');
    assert.deepEqual(parsed.ios, platformDefaults);
  });
});

describe('CAC_REGISTRY', () => {
  it('registers the lotus update config key with its schema and stale policy', () => {
    const entry = CAC_REGISTRY['lotus_update_config'];
    assert.ok(entry);
    assert.equal(entry.schema, LotusUpdateConfigSchema);
    assert.equal(entry.staleTimeMs, 60_000);
  });
});
