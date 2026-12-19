import { describe, expect, it } from 'vitest';
import { readActivityValue } from '../activityFormatter';

describe('readActivityValue', () => {
  it('reads a plain object and the JSON text of a decrypted one', () => {
    const value = { field: 'customField', newValue: 'a' };
    expect(readActivityValue(value)).toBe(value);
    expect(readActivityValue(JSON.stringify(value))).toEqual(value);
  });

  it('gives null for a value that did not decrypt', () => {
    expect(readActivityValue('ENC:v1|tk-1|abc')).toBeNull();
    expect(readActivityValue(null)).toBeNull();
  });
});
