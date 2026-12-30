// Fingerprint filter values (DLP spec section 7A.3): `fp` + textHash matches a stored text value
// without the text, in the Prisma and Zero paths. Run: npx tsx --env-file=.env.local --test <this file>
// (the hash helper loads config/env; nothing here connects to a database)
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyTypedDynamicFieldFilter, FormFieldType, isFingerprintFilterValue, toFingerprintFilterValue } from '@xyne/shared';
import { setTextHashKey, textHash } from '@xyne/transform';
import { typedDynamicFieldWhere } from '@/utils/formEntityValueFilters';
import { filterTextHash } from '@/utils/formEntityValueHash';

setTextHashKey('11'.repeat(32));
const PHONE = '9876543210';
const fp = toFingerprintFilterValue(textHash(PHONE));

/** Records the where() calls a Zero query builder gets. */
const recorder = () => {
  const calls: unknown[][] = [];
  const cmp = (...args: unknown[]) => ({ cmp: args });
  const or = (...args: unknown[]) => ({ or: args });
  const fev = {
    where: (...args: unknown[]) => {
      calls.push(typeof args[0] === 'function' ? [(args[0] as (h: unknown) => unknown)({ cmp, or })] : args);
      return fev;
    },
  };
  return { fev, calls };
};

describe('fingerprint filter values', () => {
  it('has the fp + 64 hex form and names the same hash as the typed value', () => {
    assert.match(fp, /^fp[0-9a-f]{64}$/);
    assert.ok(isFingerprintFilterValue(fp));
    assert.ok(!isFingerprintFilterValue(PHONE));
    assert.equal(filterTextHash(fp), textHash(PHONE));
    assert.equal(filterTextHash(` ${PHONE} `), textHash(PHONE));
  });

  it('Prisma: a typed value and its fingerprint select the same rows', () => {
    const typed = typedDynamicFieldWhere(FormFieldType.STRING, [PHONE]);
    assert.deepEqual(typed, { textHash: { in: [textHash(PHONE)] } });
    assert.deepEqual(typedDynamicFieldWhere(FormFieldType.STRING, [fp]), typed);
    assert.deepEqual(typedDynamicFieldWhere(FormFieldType.STRING, [fp, PHONE]), typed);
  });

  it('Zero with the key: both forms become one textHash IN', () => {
    const { fev, calls } = recorder();
    applyTypedDynamicFieldFilter(fev, { fieldType: FormFieldType.STRING, values: [fp, PHONE] }, filterTextHash);
    assert.deepEqual(calls, [['textHash', 'IN', [textHash(PHONE)]]]);
  });

  it('Zero without the key (browser): a fingerprint matches textHash, typed text matches the text', () => {
    const { fev, calls } = recorder();
    applyTypedDynamicFieldFilter(fev, { fieldType: FormFieldType.STRING, values: [fp, 'Acme'] }, null);
    assert.deepEqual(calls, [[{ or: [{ cmp: ['textHash', '=', textHash(PHONE)] }, { cmp: ['textValue', 'ILIKE', 'Acme'] }] }]]);
  });
});
